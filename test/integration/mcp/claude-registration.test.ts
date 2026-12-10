// V1C-J-E2 (record M r2.1, D-C-14; scope .handoff/v1c-je2-scope.md sections 1-8, security review S1-S10): the Claude MCP plugin route
// (claude-mcp-plugin, xaibo-mcp@xaibo-mcp) wired into Connect: offer states behind MCP_VERIFIED.claude (2.1.340 since J-Q, XAIBO-PROD-774; 2.1.341, XAIBO-PROD-776) and MCP_PLUGIN_REAL
// (shipped false), preview and main's confirmation (kind mcp), an empty Claude grant before the first CLI step and the consented scope after
// it, the whole CLI transaction under the external writer lock, revoke-first removal (a failed revocation runs no CLI), Disconnect and
// Uninstall beside the hooks plugin, reconcile, sweep and no-CLI recovery. Engine cases stay in test/unit/claude-mcp-plugin.test.ts. A fake
// claude (test/helpers/fake-claude.ts) plays 2.1.340's verbs; a spy line added to it records the lock writer and the grants each CLI call
// sees. Synthetic temp profiles only; HOME, CLAUDE_CONFIG_DIR and XAIBO_DATA_DIR isolated.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeContext, FAKE_CLAUDE } from '../../helpers/fake-claude.ts';
import { createConnect, type ConnectContext } from '../../../src/service/integrations/connect.ts';
import { connectContext } from '../../../src/service/integrations-ipc.ts';
import { MCP_ROUTES, readManifest, recordEntry, type ManifestEntry } from '../../../src/service/config/transaction.ts';
import { MCP_CONNECT_AGENTS, MCP_ROUTE, mcpCommand, registered, sweepMcp } from '../../../src/service/integrations/mcp.ts';
import { createGrant } from '../../../src/service/mcp-grants.ts';
import { deployShim, installMcpPlugin, previewMcpPlugin, uninstallMcpPlugin, type PluginOptions } from '../../../src/service/adapters/claude/setup.ts';
import * as plans from '../../../src/service/catalog/setup-plans.ts';
import { readGrants, type Scope } from '../../../src/mcp/grants.ts';
import type { Profile } from '../../../src/service/catalog/detect.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) { try { chmodSync(d, 0o700); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); } });
const iso = mkdtempSync(join(tmpdir(), 'xcr-env-'));
dirs.push(iso);
for (const k of ['HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'XAIBO_DATA_DIR']) process.env[k] = join(iso, k.toLowerCase());

const REPO = join(import.meta.dirname, '..', '..', '..');
const ROUTE = 'claude-mcp-plugin' as const;
const REF = 'xaibo-mcp@xaibo-mcp';
const VERSION = '2.1.340';
const P = '00000000-0000-4000-8000-0000000e9301';
const R1 = '/tmp/xaibo-fixture/r1/.git', R2 = '/tmp/xaibo-fixture/r2/.git';
type R = { status: string; [k: string]: unknown };
type Proposal = { sessions: Scope | null; usage: string[]; control: boolean };
type Outcome = { status: string; reverted: { entry: string; route: string; result: string }[]; remaining: { entry: string; route: string; reason: string }[]; conflicts: unknown[] };
type Spy = { argv: string[]; writer: string | null; grants: { id: string; agent: string; profile: string; revision: number; sessions: unknown; usage: string[]; control: boolean }[] | null };
const SCOPE: Proposal = { sessions: { profiles: [{ agent: 'claude', profile: P }], projects: [{ kind: 'repo', key: R1 }] }, usage: [], control: false };
const BUSY = ['busy', 'lock-unknown']; // lock-unknown: inside a sandbox that hides ps

/** The fake claude plus one spy line: every call appends the lock writer and the grant records (never a credential) it sees, and on the
 *  MCP plugin install may bump the claude grant's revision (an updateGrant failure) or make the grant file unreadable (spy.mode.json). */
function writeSpyClaude(file: string, dataDir: string) {
  const anchor = "const fs = require('fs'), path = require('path');";
  const lock = JSON.stringify(join(dataDir, 'integrations', 'operation.lock')), grants = JSON.stringify(join(dataDir, 'mcp-grants.json'));
  const spy = [
    '{ const side0 = path.dirname(process.env.CLAUDE_CONFIG_DIR), a0 = process.argv.slice(2);',
    '  const rd = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };',
    '  const lk = rd(' + lock + '), g = rd(' + grants + ');',
    '  const regs = g ? g.registrations.map((r) => ({ id: r.id, agent: r.client.agent, profile: r.client.profile, revision: r.revision, sessions: r.sessions, usage: r.usage, control: r.control })) : null;',
    '  fs.appendFileSync(path.join(side0, "spy.log"), JSON.stringify({ argv: a0, writer: lk ? lk.writer : null, grants: regs }) + "\\n");',
    '  const sm = rd(path.join(side0, "spy.mode.json"));',
    '  if (sm && g && a0.join(" ") === "plugin install ' + REF + ' -s user") {',
    '    if (sm.grants === "bump") { g.registrations = g.registrations.map((r) => (r.client.agent === "claude" ? Object.assign({}, r, { revision: r.revision + 4 }) : r)); fs.writeFileSync(' + grants + ', JSON.stringify(g)); }',
    '    if (sm.grants === "chmod") fs.chmodSync(' + grants + ', 0o640);',
    '  } }',
  ].join('\n');
  if (!FAKE_CLAUDE.includes(anchor)) throw new Error('fake-claude changed: spy anchor missing');
  writeFileSync(file, FAKE_CLAUDE.replace(anchor, () => anchor + '\n' + spy), { mode: 0o755 });
}

interface WorldOpts { verified?: readonly string[] | null; version?: string; manual?: boolean; undetected?: boolean; real?: boolean; pluginReal?: boolean }
async function world(o: WorldOpts = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'xcr-')));
  dirs.push(base);
  const helpers = join(base, 'helpers'), managed = join(base, 'managed'), dataDir = join(base, 'data'), side = join(base, 'a'), cfg = join(side, '.claude');
  for (const d of [helpers, managed, dataDir, cfg]) mkdirSync(d, { recursive: true, mode: 0o755 });
  writeFileSync(join(cfg, 'settings.json'), JSON.stringify({ theme: 'dark' }, null, 2) + '\n');
  writeFileSync(join(cfg, '.claude.json'), JSON.stringify({ numStartups: 1 }, null, 2) + '\n');
  for (const h of ['xaibo-hook', 'xaibo-report', 'xaibo-forwarder', 'xaibo-statusline', 'xaibo-notify', 'xaibo-mcp', 'xaibo-mcp-server']) writeFileSync(join(helpers, h), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const fake = join(base, 'fake-claude');
  writeSpyClaude(fake, dataDir);
  const cc = await claudeContext({ route: 'plugin', version: o.version ?? VERSION, exe: fake, ...(o.manual ? { manual: true } : {}) });
  // real: the profile's own folder is a known real root on the denylist and nothing is disposable (real-profile.test.ts)
  const denied = o.real ? [cfg, join(base, 'real')] : [join(base, 'real')];
  const ctx: ConnectContext = { ...cc, dataDir, denied, allowed: o.real ? [] : [base], claudeManagedDir: managed,
    ...(o.undetected ? { detection: () => undefined } : {}),
    helpers: { hook: join(helpers, 'xaibo-hook'), forwarder: join(helpers, 'xaibo-forwarder'), statusline: join(helpers, 'xaibo-statusline'), notify: join(helpers, 'xaibo-notify'),
      mcp: join(helpers, 'xaibo-mcp'), mcpServer: join(helpers, 'xaibo-mcp-server') },
    realRoots: { claude: [cfg] }, realProfiles: true,
    ...(o.verified === null ? {} : { mcpVerified: { claude: o.verified ?? [VERSION] } }), ...(o.pluginReal === undefined ? {} : { mcpPluginReal: o.pluginReal }),
    mcpCandidate: () => true, mcpLabel: (x) => (x.kind === 'profile' ? 'Profile Label' : x.kind === 'usage' ? null : 'Project Label') };
  const profiles: Profile[] = [{ id: P, agent: 'claude', root: cfg, origin: 'default' }];
  const lines = <T,>(f: string): T[] => (existsSync(join(side, f)) ? readFileSync(join(side, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as T) : []);
  return {
    c: createConnect(ctx), ctx, base, dataDir, cfg, fake, profiles, p: profiles[0]!,
    settings: join(cfg, 'settings.json'), lockFile: join(dataDir, 'integrations', 'operation.lock'), grantsFile: join(dataDir, 'mcp-grants.json'),
    spy: () => lines<Spy>('spy.log'), calls: () => lines<Spy>('spy.log').map((l) => l.argv.slice(0, 3).join(' ')),
    setMode: (m: string) => writeFileSync(join(side, 'fake-claude.mode'), m), setSpy: (m: object) => writeFileSync(join(side, 'spy.mode.json'), JSON.stringify(m)),
    cache: join(cfg, 'plugins', 'cache', 'xaibo-mcp', 'xaibo-mcp', '1.0.0', '.mcp.json'), det: cc.detection('claude')!,
  };
}
type W = Awaited<ReturnType<typeof world>>;

const offerOf = (w: W, c = w.c) => (c.mcpView(w.p) as { offer: unknown }).offer;
const claudeGrants = (w: W) => (readGrants(w.dataDir) ?? []).filter((g) => g.client.agent === 'claude');
const entryOf = (w: W) => readManifest(w.dataDir).find((e) => e.route === ROUTE);
const enabled = (w: W) => (JSON.parse(readFileSync(w.settings, 'utf8')) as { enabledPlugins?: Record<string, unknown> }).enabledPlugins ?? {};
async function until(ok: () => boolean, ms = 5000) { for (const end = Date.now() + ms; !ok() && Date.now() < end;) await new Promise((r) => setTimeout(r, 2)); return ok(); }
/** Preview, main's offer, then main's confirmation (the only apply path for kind mcp). */
async function optIn(w: W, proposal: Proposal = SCOPE) {
  const owner = {};
  const pv = w.c.previewMcp(w.p, proposal, owner) as R;
  assert.equal(pv.status, 'preview', JSON.stringify(pv));
  const o = w.c.applyOffer('mcp', pv['previewId'] as string, w.profiles);
  assert.equal(o.status, 'offer', JSON.stringify(o));
  const done = await w.c.applyConfirmed('mcp', pv['previewId'] as string, o.status === 'offer' ? o.offer.binding : '', w.profiles) as { status: string; reply: R };
  return { pv, offer: o.status === 'offer' ? o.offer : null, done };
}
async function connected(w: W) {
  const { done } = await optIn(w);
  assert.equal(done.reply.status, 'applied', JSON.stringify(done));
}
/** The route-scoped removal of the MCP row (a disposable profile: no main confirmation). */
async function removeMcp(w: W, c = w.c) {
  const owner = {};
  const rm = c.previewRemoval(w.profiles, w.p, owner, false, ROUTE) as R;
  assert.equal(rm.status, 'preview', JSON.stringify(rm));
  return { preview: rm, out: await c.applyRemoval(rm['previewId'] as string, owner, w.profiles) as unknown as Outcome };
}
/** The engine options Connect would use for this disposable profile (for crash windows Connect cannot inject). */
const engineOpts = (w: W, extra: Partial<PluginOptions> = {}): PluginOptions => ({
  dataDir: w.dataDir, profileKey: P, configDir: w.cfg, claude: w.det.path, bounds: { root: w.cfg, denied: [join(w.base, 'real')] }, path: '/usr/bin:/bin', expect: w.det.id, ...extra,
});
const crashAt = (at: string): Partial<PluginOptions> => ({ afterStep: (s) => { if (s === at) throw new Error('simulated crash at ' + at); } });

// --- gates and offers -------------------------------------------------------------------------------------------------------------

test('J-E2 gates: the claude route, agent and transaction route; MCP_VERIFIED.claude lists exactly 2.1.340 and 2.1.341 (J-Q, XAIBO-PROD-774, XAIBO-PROD-776) and MCP_PLUGIN_REAL stays false ((a) negative); the service context sets no test-only override (S3)', () => {
  assert.equal(MCP_ROUTE.claude, ROUTE);
  assert.ok(MCP_CONNECT_AGENTS.has('claude'));
  assert.ok(MCP_ROUTES.has(ROUTE));
  assert.deepEqual(plans.MCP_VERIFIED.claude, ['2.1.340', '2.1.341']); // J-Q passes on claude-a (774: 9953d17; 776: cd153e4), spikes/v1c-mcp-q/evidence/v1c-mcp-q-jq-claude.json
  assert.equal(plans.MCP_PLUGIN_REAL, false); // a namespace import: a missing export fails this test, not the file
  const ctx = connectContext({ dataDir: iso, login: { PATH: '/usr/bin:/bin' }, bin: '', catalog: null, detection: () => undefined });
  assert.ok(!('mcpVerified' in ctx) && !('mcpPluginReal' in ctx));
  const ipc = readFileSync(join(REPO, 'src', 'service', 'integrations-ipc.ts'), 'utf8');
  assert.ok(!ipc.includes('mcpVerified') && !ipc.includes('mcpPluginReal'), 'never set by the production context');
});

test('offer: the shipped list offers exactly 2.1.340 and 2.1.341 on a disposable profile (never a real one) and is unverified for an inexact version or an empty list; absent with the override; not-verified for a manual, out-of-range or undetected Claude; another agent\'s list never qualifies Claude', { timeout: 60_000 }, async () => {
  const w0 = await world({ verified: null }); // the shipped MCP_VERIFIED.claude
  assert.deepEqual(offerOf(w0), { state: 'absent' });
  const wr = await world({ verified: null, real: true }); // MCP_PLUGIN_REAL false: a real profile is never offered
  assert.deepEqual(offerOf(wr), { state: 'pending-qualification' }); // V1C-J-R Claude (XAIBO-PROD-775): the row's real-profile reason
  assert.equal((wr.c.previewMcp(wr.p, SCOPE, {}) as R).status, 'refused');
  assert.deepEqual(offerOf(await world({ version: '2.1.341', verified: null })), { state: 'absent' }); // XAIBO-PROD-776
  for (const v of ['2.1.3400', '2.1.342']) assert.deepEqual(offerOf(await world({ version: v, verified: null })), { state: 'unverified' }, v);
  const we = await world({ verified: [] });
  assert.deepEqual(offerOf(we), { state: 'unverified' });
  assert.deepEqual(we.c.previewMcp(we.p, SCOPE, {}), { status: 'refused', code: 'unverified' });
  const wx = await world({ verified: [] });
  const cx = createConnect({ ...wx.ctx, mcpVerified: { ...wx.ctx.mcpVerified, codex: [VERSION], agy: [VERSION] } });
  assert.deepEqual(offerOf(wx, cx), { state: 'unverified' }, 'codex and agy lists never qualify claude');
  const w = await world();
  assert.deepEqual(offerOf(w), { state: 'absent' });
  for (const o of [{ manual: true }, { version: '2.1.300' }, { undetected: true }] as WorldOpts[]) {
    const wn = await world(o);
    assert.deepEqual(offerOf(wn), { state: 'not-verified' }, JSON.stringify(o));
    assert.equal((wn.c.previewMcp(wn.p, SCOPE, {}) as R).status, 'refused', JSON.stringify(o));
    assert.deepEqual([wn.calls(), readManifest(wn.dataDir), claudeGrants(wn)], [[], [], []], JSON.stringify(o));
  }
  assert.deepEqual(w.calls(), [], 'a view or a preview never runs the CLI');
});

test('M5/S3: while MCP_PLUGIN_REAL is false a real profile is pending-qualification at view and refused at preview; a profile that turned real after its preview is refused at apply before any grant or CLI step', { timeout: 60_000 }, async () => {
  const w = await world({ real: true });
  const before = readFileSync(w.settings);
  assert.deepEqual(offerOf(w), { state: 'pending-qualification' });
  assert.equal((w.c.previewMcp(w.p, SCOPE, {}) as R).status, 'refused');
  const on = await world({ real: true, pluginReal: true }); // the test-only override: the same real profile is offered
  assert.deepEqual(offerOf(on), { state: 'absent' });
  // disposable at preview; the folder then becomes a known real root (denied, nothing allowed): the apply recomputes the class
  const d = await world();
  const owner = {};
  const pv = d.c.previewMcp(d.p, SCOPE, owner) as R;
  assert.equal(pv.status, 'preview', JSON.stringify(pv));
  d.ctx.allowed.length = 0;
  d.ctx.denied!.push(d.cfg);
  const o = d.c.applyOffer('mcp', pv['previewId'] as string, d.profiles);
  if (o.status === 'offer') {
    const done = await d.c.applyConfirmed('mcp', pv['previewId'] as string, o.offer.binding, d.profiles) as { reply?: R };
    assert.notEqual(done.reply?.status, 'applied', JSON.stringify(done));
  }
  assert.deepEqual([d.calls(), claudeGrants(d), entryOf(d)], [[], [], undefined]);
  assert.deepEqual(readFileSync(w.settings), before, 'nothing written');
  assert.deepEqual([w.calls(), readManifest(w.dataDir)], [[], []]);
});

// --- opt-in --------------------------------------------------------------------------------------------------------------------------

test('opt-in: preview, main\'s items, then the plugin installs through claude plugin with an empty claude grant under the external lock; scoped after; view connected', { timeout: 60_000 }, async () => {
  const w = await world();
  const { pv, offer, done } = await optIn(w);
  assert.deepEqual(pv['step'], { route: ROUTE, target: w.settings, diff: [{ pointer: '/enabledPlugins/' + REF, new: true }] });
  const items = offer!.items;
  for (const it of [['agent', 'claude'], ['profile', P], ['file', w.settings], ['value', '/enabledPlugins/' + REF + ' = true'], ['helper', mcpCommand(w.dataDir)], ['grant', 'After — Control: Off']]) {
    assert.ok(items.some((x) => x[0] === it[0] && x[1] === it[1]), JSON.stringify(it));
  }
  assert.ok(items.some(([l, v]) => l === 'change' && v.startsWith(ROUTE + ': ')), JSON.stringify(items));
  const e = entryOf(w)!;
  assert.deepEqual(done.reply, { status: 'applied', entry: e.id }, 'the entry id only');
  assert.deepEqual([e.route, e.target, e.state], [ROUTE, w.settings, 'applied']);
  assert.equal(enabled(w)[REF], true);
  // every CLI step ran under the external writer lock and saw exactly one empty claude grant (created before the first step)
  const spy = w.spy();
  assert.deepEqual(spy.map((s) => s.argv.slice(0, 3).join(' ')), ['plugin marketplace add', 'plugin install ' + REF]);
  for (const s of spy) {
    assert.equal(s.writer, 'external', s.argv.join(' '));
    assert.deepEqual(s.grants?.map((g) => [g.agent, g.profile, g.revision, g.sessions, g.usage, g.control]), [['claude', P, 1, null, [], false]], s.argv.join(' '));
  }
  const g = claudeGrants(w);
  assert.equal(g.length, 1);
  assert.equal(g[0]!.id, e.registration);
  assert.equal(g[0]!.id, spy[0]!.grants![0]!.id);
  assert.deepEqual({ client: g[0]!.client, sessions: g[0]!.sessions, revision: g[0]!.revision }, { client: { agent: 'claude', profile: P }, sessions: SCOPE.sessions, revision: 2 });
  assert.equal(existsSync(w.lockFile), false, 'the lock is released');
  const v = w.c.mcpView(w.p) as unknown as Record<string, unknown>;
  assert.deepEqual({ offer: v['offer'], entry: (v['entry'] as { state: string }).state, grant: v['grant'] },
    { offer: { state: 'connected' }, entry: 'configured', grant: { revision: 2, sessions: { profiles: 1, projects: 1 }, usage: 0, control: false } });
  // S5: never the registration id, the credential or a .claude.json key name in what leaves the service
  for (const x of [pv, offer, done, v]) { const j = JSON.stringify(x); assert.ok(!j.includes(g[0]!.id) && !j.includes(g[0]!.credential) && !j.includes('fakeCliPluginState'), j.slice(0, 300)); }
});

test('S2/L5: while the CLI runs, Revoke, a grant edit and another preview are refused busy; the lock is the external writer', { timeout: 60_000 }, async () => {
  const w = await world();
  const owner = {};
  const pv = w.c.previewMcp(w.p, SCOPE, owner) as R;
  assert.equal(pv.status, 'preview', JSON.stringify(pv));
  const o = w.c.applyOffer('mcp', pv['previewId'] as string, w.profiles);
  assert.equal(o.status, 'offer', JSON.stringify(o));
  const pending = w.c.applyConfirmed('mcp', pv['previewId'] as string, o.status === 'offer' ? o.offer.binding : '', w.profiles);
  assert.ok(await until(() => existsSync(w.lockFile)), 'the lock is taken');
  assert.equal((JSON.parse(readFileSync(w.lockFile, 'utf8')) as { writer: string }).writer, 'external');
  for (const r of [w.c.revokeMcp(w.p, 1), w.c.proposeGrant(w.p, 1, SCOPE, {}), w.c.previewMcp(w.p, SCOPE, {})] as R[]) {
    assert.equal(r.status, 'refused', JSON.stringify(r));
    assert.ok(BUSY.includes(r['code'] as string), JSON.stringify(r));
  }
  const done = await pending as { reply: R };
  assert.equal(done.reply.status, 'applied', JSON.stringify(done));
  assert.ok(w.spy().length > 0 && w.spy().every((s) => s.writer === 'external'));
});

test('S1: failures leave no live grant: a failed install (entry dropped), no effect (pending entry kept naming a revoked grant), a failed scope write (entry kept, grant gone), a failed revocation (refused grant, entry kept)', { timeout: 60_000 }, async () => {
  const w = await world();
  w.setMode('mcp-fail-install');
  const { done } = await optIn(w);
  assert.equal(done.reply.status, 'refused', JSON.stringify(done));
  assert.ok(w.spy().length > 0 && w.spy().every((s) => s.grants?.some((g) => g.agent === 'claude')), 'the empty grant existed during the CLI');
  assert.deepEqual([claudeGrants(w), entryOf(w)], [[], undefined]);

  const n = await world();
  n.setMode('mcp-no-enable');
  assert.equal((await optIn(n)).done.reply.status, 'refused');
  assert.equal(entryOf(n)?.state, 'pending', 'residue naming the plugin keeps a pending entry');
  assert.deepEqual(claudeGrants(n), []);
  const nv = n.c.mcpView(n.p) as unknown as { entry: { state: string } | null; grant: unknown };
  assert.deepEqual([nv.entry?.state, nv.grant], ['pending', 'missing']);
  n.setMode('');
  assert.equal((await removeMcp(n)).out.status, 'disconnected');
  assert.equal(entryOf(n), undefined);

  const b = await world();
  b.setSpy({ grants: 'bump' }); // updateGrant at revision 1 fails (stale) after the install succeeded
  assert.notEqual((await optIn(b)).done.reply.status, 'applied');
  assert.equal(entryOf(b)?.state, 'applied', 'the entry is kept');
  assert.deepEqual(claudeGrants(b), [], 'the grant is dropped');
  assert.equal((b.c.mcpView(b.p) as unknown as { grant: unknown }).grant, 'missing');
  assert.equal((await removeMcp(b)).out.status, 'disconnected');

  const u = await world();
  u.setSpy({ grants: 'chmod' }); // the grant file becomes unreadable during the install: neither the scope nor the revocation persists
  const r = (await optIn(u)).done.reply;
  assert.deepEqual(r, { status: 'refused', code: 'grant' });
  assert.ok(entryOf(u), 'the entry is kept, the row visible');
  chmodSync(u.grantsFile, 0o600);
  assert.equal(claudeGrants(u).length, 1, 'state unknown: revoke or remove');
  assert.equal((await removeMcp(u)).out.status, 'disconnected');
  assert.deepEqual([claudeGrants(u), entryOf(u)], [[], undefined]);
});

// --- removal -------------------------------------------------------------------------------------------------------------------------

test('M6/S5: removal revokes the grant before any CLI call, removes through claude plugin under the external lock; preview and result carry no registration id or .claude.json key', { timeout: 60_000 }, async () => {
  const w = await world();
  await connected(w);
  const id = claudeGrants(w)[0]!.id, n = w.spy().length;
  const { preview, out } = await removeMcp(w);
  assert.deepEqual((preview['items'] as { route: string }[]).map((x) => x.route), [ROUTE]);
  assert.equal(out.status, 'disconnected', JSON.stringify(out));
  assert.deepEqual(out.reverted.map((x) => [x.route, x.result]), [[ROUTE, 'removed']]);
  const rm = w.spy().slice(n);
  assert.deepEqual(rm.map((s) => s.argv.slice(0, 3).join(' ')), ['plugin uninstall ' + REF, 'plugin marketplace remove']);
  for (const s of rm) {
    assert.equal(s.writer, 'external');
    assert.ok(!s.grants?.some((g) => g.id === id), 'revoked before ' + s.argv.join(' '));
  }
  assert.deepEqual([claudeGrants(w), entryOf(w), enabled(w)[REF]], [[], undefined, undefined]);
  assert.ok(existsSync(join(w.cfg, 'plugins', 'cache')), 'residue stays (D-C-12)');
  for (const x of [preview, out]) {
    const j = JSON.stringify(x);
    for (const s of [id, 'fakeCliPluginState', 'extraKnownMarketplaces', 'plugins/cache']) assert.ok(!j.includes(s), s + ' in ' + j.slice(0, 300));
  }
});

test('M6: a revocation that does not persist runs no CLI and keeps the entry, the plugin and the grant', { timeout: 60_000 }, async () => {
  const w = await world();
  await connected(w);
  const n = w.spy().length, e = entryOf(w);
  chmodSync(w.grantsFile, 0o640); // not ours to read: dropGrant cannot prove the revocation
  try {
    const { out } = await removeMcp(w);
    assert.equal(out.status, 'partial', JSON.stringify(out));
    assert.deepEqual(out.remaining.map((x) => [x.route, x.reason]), [[ROUTE, 'grant']]);
  } finally { chmodSync(w.grantsFile, 0o600); }
  assert.equal(w.spy().length, n, 'no CLI call');
  assert.deepEqual(entryOf(w), e);
  assert.equal(enabled(w)[REF], true);
  assert.equal(claudeGrants(w).length, 1);
});

test('S9: Uninstall removes the MCP plugin with the hooks plugin in both install orders; Disconnect too', { timeout: 120_000 }, async () => {
  for (const order of ['hooks then MCP', 'MCP then hooks', 'Disconnect'] as const) {
    const w = await world();
    const hooks = async () => {
      const pv = w.c.previewConnect(w.p, { retention: false, tee: false });
      assert.equal(pv.status, 'preview', order + JSON.stringify(pv));
      assert.equal((await w.c.applyConnect(pv.status === 'preview' ? pv.previewId : '')).status, 'applied', order);
    };
    if (order === 'MCP then hooks') { await connected(w); await hooks(); } else { await hooks(); await connected(w); }
    assert.deepEqual([enabled(w)['xaibo-hooks@xaibo'], enabled(w)[REF]], [true, true], order);
    const out = (order === 'Disconnect' ? await w.c.disconnect(w.p) : await w.c.uninstall(w.profiles)) as Outcome;
    assert.equal(out.status, 'disconnected', order + ' ' + JSON.stringify(out));
    assert.deepEqual(out.reverted.map((x) => x.route).sort(), ['claude-mcp-plugin', 'claude-plugin'], order);
    assert.deepEqual([readManifest(w.dataDir), claudeGrants(w), Object.keys(enabled(w))], [[], [], []], order);
  }
});

test('S9: residue naming the MCP plugin keeps its entry (residue) and blocks the older hooks entry on settings.json; the grant is revoked; a retry finishes', { timeout: 120_000 }, async () => {
  const w = await world();
  const pv = w.c.previewConnect(w.p, { retention: false, tee: false });
  assert.equal((await w.c.applyConnect(pv.status === 'preview' ? pv.previewId : '')).status, 'applied');
  await connected(w);
  w.setMode('mcp-residue');
  const out = await w.c.uninstall(w.profiles) as Outcome;
  assert.equal(out.status, 'partial', JSON.stringify(out));
  assert.deepEqual(out.remaining.map((x) => [x.route, x.reason]), [[ROUTE, 'residue'], ['claude-plugin', 'blocked']]);
  assert.deepEqual(claudeGrants(w), [], 'revoked although kept');
  assert.equal(readManifest(w.dataDir).length, 2);
  w.setMode('');
  assert.equal((await w.c.uninstall(w.profiles) as Outcome).status, 'disconnected');
  assert.deepEqual(readManifest(w.dataDir), []);
});

// --- reconcile, cleanup, sweep, recovery ------------------------------------------------------------------------------------------

test('reconcile: connected, drifted (enabled changed), disconnected-externally with no cleanup items; cleanup never forgets the record; removal finishes it without the CLI', { timeout: 60_000 }, async () => {
  const w = await world();
  await connected(w);
  const id = entryOf(w)!.id;
  const state = () => { const r = w.c.reconcile(w.profiles) as { status: string; entries: { entry: string; state: string; cleanup: string[] }[] }; assert.equal(r.status, 'ready'); return r.entries.find((x) => x.entry === id)!; };
  assert.equal(state().state, 'connected');
  const s = JSON.parse(readFileSync(w.settings, 'utf8'));
  writeFileSync(w.settings, JSON.stringify({ ...s, enabledPlugins: { ...s.enabledPlugins, [REF]: false } }));
  assert.equal(state().state, 'drifted');
  writeFileSync(w.settings, JSON.stringify(s));
  assert.equal(state().state, 'connected');
  // the user removed it with claude plugin (the fake, outside Xaibo)
  const env = { CLAUDE_CONFIG_DIR: w.cfg, PATH: '/usr/bin:/bin' };
  execFileSync(w.fake, ['plugin', 'uninstall', REF, '-s', 'user'], { env });
  execFileSync(w.fake, ['plugin', 'marketplace', 'remove', 'xaibo-mcp'], { env });
  assert.deepEqual([state().state, state().cleanup], ['disconnected-externally', []]);
  const owner = {};
  const cp = w.c.previewCleanup(w.profiles, [id], owner) as R;
  if (cp.status === 'preview') assert.deepEqual(await w.c.applyCleanup(cp['previewId'] as string, owner), { status: 'refused', code: 'route' });
  assert.ok(entryOf(w), 'cleanup never forgets a claude-mcp-plugin record');
  const n = w.spy().length;
  const { out } = await removeMcp(w);
  assert.equal(out.status, 'disconnected', JSON.stringify(out));
  assert.equal(w.spy().length, n, 'nothing left: no CLI call');
  assert.deepEqual([entryOf(w), claudeGrants(w)], [undefined, []]);
});

test('sweepMcp drops an orphan claude grant and keeps the one an applied, pending or cleanup-phase entry names; both are pending-recovery', { timeout: 60_000 }, async () => {
  const w = await world();
  const orphan = createGrant(w.dataDir, { client: { agent: 'claude', profile: P } });
  assert.equal(sweepMcp(w.dataDir), 1);
  assert.ok(!(readGrants(w.dataDir) ?? []).some((g) => g.id === orphan.id));
  await connected(w);
  const e = entryOf(w)!;
  for (const next of [e, { ...e, state: 'pending' }, { ...e, phase: 'cleanup' }] as ManifestEntry[]) {
    recordEntry(w.dataDir, next);
    assert.equal(sweepMcp(w.dataDir), 0, JSON.stringify([next.state, next.phase]));
    assert.equal(claudeGrants(w).length, 1);
    if (next !== e) {
      const r = w.c.reconcile(w.profiles) as { entries: { entry: string; state: string }[] };
      assert.equal(r.entries.find((x) => x.entry === e.id)?.state, 'pending-recovery', JSON.stringify([next.state, next.phase]));
    }
  }
});

test('S4: a prepare-phase or cleanup-phase entry is removed with Claude not detected and no login PATH; no CLI call', { timeout: 60_000 }, async () => {
  const w = await world();
  const blind = createConnect({ ...w.ctx, detection: () => undefined, cliPath: null });
  // a crash after the plugin dir was written, before any CLI step (the engine directly: Connect has no crash hook)
  deployShim(w.dataDir, { hook: w.ctx.helpers.hook, forwarder: w.ctx.helpers.forwarder, mcp: w.ctx.helpers.mcp!, mcpServer: w.ctx.helpers.mcpServer! });
  const g = createGrant(w.dataDir, { client: { agent: 'claude', profile: P } });
  const o = engineOpts(w);
  await assert.rejects(installMcpPlugin({ ...o, ...crashAt('written') }, previewMcpPlugin(o), g.id));
  assert.equal(entryOf(w)?.phase, 'prepare');
  const { out } = await removeMcp(w, blind);
  assert.equal(out.status, 'disconnected', JSON.stringify(out));
  assert.deepEqual([w.calls(), entryOf(w), claudeGrants(w)], [[], undefined, []]);
  assert.ok(!existsSync(join(w.dataDir, 'integrations', 'claude-mcp-plugin', P)));
  // a crash after the CLI removal, once the durable cleanup phase began
  await connected(w);
  await assert.rejects(uninstallMcpPlugin(engineOpts(w, crashAt('cleanup'))));
  assert.equal(entryOf(w)?.phase, 'cleanup');
  const n = w.spy().length;
  const r2 = await removeMcp(w, blind);
  assert.equal(r2.out.status, 'disconnected', JSON.stringify(r2.out));
  assert.deepEqual([w.spy().length, entryOf(w), claudeGrants(w)], [n, undefined, []]);
});

test('S10: a connected offer never reaches the CLI install; after dequalification the entry stays connected and Revoke and removal stay reachable', { timeout: 60_000 }, async () => {
  const w = await world();
  await connected(w);
  const n = w.spy().length;
  assert.deepEqual(w.c.previewMcp(w.p, SCOPE, {}), { status: 'refused', code: 'connected' });
  assert.equal(w.spy().length, n);
  const c2 = createConnect({ ...w.ctx, mcpVerified: { ...w.ctx.mcpVerified, claude: [] } });
  assert.deepEqual(offerOf(w, c2), { state: 'connected' });
  assert.deepEqual(c2.revokeMcp(w.p, 2), { status: 'revoked' });
  assert.deepEqual(claudeGrants(w), []);
  assert.equal((await removeMcp(w, c2)).out.status, 'disconnected');
  assert.equal(entryOf(w), undefined);
});

test('S7: registered(e, dataDir) is yes only while the cached .mcp.json names our command and registration; drift refuses widening, narrowing still saves', { timeout: 60_000 }, async () => {
  const w = await world();
  await connected(w);
  const e = entryOf(w)!;
  assert.equal(registered(e, w.dataDir), 'yes');
  const wider: Proposal = { ...SCOPE, sessions: { profiles: SCOPE.sessions!.profiles, projects: [{ kind: 'repo', key: R1 }, { kind: 'repo', key: R2 }] } };
  const owner = {};
  const ask = w.c.proposeGrant(w.p, 2, wider, owner) as R;
  assert.equal(ask.status, 'confirm', JSON.stringify(ask));
  const o = w.c.applyOffer('mcp-grant', ask['proposalId'] as string, w.profiles);
  assert.equal(o.status, 'offer', JSON.stringify(o));
  const saved = await w.c.applyConfirmed('mcp-grant', ask['proposalId'] as string, o.status === 'offer' ? o.offer.binding : '', w.profiles) as { reply: R };
  assert.deepEqual(saved.reply, { status: 'saved', revision: 3 });
  const cached = readFileSync(w.cache, 'utf8');
  const j = JSON.parse(cached);
  j.mcpServers.xaibo.args = ['--registration', '00000000-0000-4000-8000-0000000e93ff'];
  writeFileSync(w.cache, JSON.stringify(j));
  assert.equal(registered(e, w.dataDir), 'drift');
  assert.equal((w.c.mcpView(w.p) as unknown as { entry: { state: string } }).entry.state, 'drift');
  const wider2: Proposal = { ...wider, control: true };
  assert.deepEqual(w.c.proposeGrant(w.p, 3, wider2, {}), { status: 'refused', code: 'changed' });
  assert.deepEqual(w.c.proposeGrant(w.p, 3, SCOPE, {}), { status: 'saved', revision: 4 });
  writeFileSync(w.cache, cached);
  assert.equal(registered(e, w.dataDir), 'yes');
});

// --- Codex review of J-E2 (findings 1-3) -----------------------------------------------------------------------------------------------

test('review 1 (high): plugins/ swapped for a link to an outside registry copy that would read as connected: reconcile, the view and registered() never read it (fail closed)', { timeout: 60_000 }, async () => {
  const w = await world();
  await connected(w);
  const e = entryOf(w)!;
  // the outside copy holds exactly the registries that read as connected; only a confined read refuses it
  const outside = join(w.base, 'outside-plugins');
  cpSync(join(w.cfg, 'plugins'), outside, { recursive: true });
  rmSync(join(w.cfg, 'plugins'), { recursive: true });
  symlinkSync(outside, join(w.cfg, 'plugins'));
  const r = w.c.reconcile(w.profiles) as { status: string; entries: { entry: string; state: string }[] };
  assert.equal(r.status, 'ready');
  const x = r.entries.find((y) => y.entry === e.id)!;
  assert.notEqual(x.state, 'connected', JSON.stringify(x));
  assert.equal(x.state, 'unreadable', JSON.stringify(x));
  assert.notEqual(registered(e, w.dataDir), 'yes');
  assert.notEqual((w.c.mcpView(w.p) as unknown as { entry: { state: string } }).entry.state, 'configured');
});

test('review 2 (medium): a conflict from an extra plugin-dir file whose name holds the registration id and a .claude.json key never crosses in the removal result', { timeout: 60_000 }, async () => {
  const w = await world();
  await connected(w);
  const reg = entryOf(w)!.registration!;
  writeFileSync(join(w.dataDir, 'integrations', 'claude-mcp-plugin', P, 'xaibo-mcp', reg + '-fakeCliPluginState.json'), '{}');
  const { out } = await removeMcp(w);
  assert.equal(out.status, 'partial', JSON.stringify(out));
  assert.deepEqual(out.remaining.map((x) => [x.route, x.reason]), [[ROUTE, 'conflict']]);
  assert.ok(out.conflicts.length > 0, 'the conflict is reported');
  const j = JSON.stringify(out);
  assert.ok(!j.includes(reg) && !j.includes('fakeCliPluginState'), j.slice(0, 400));
  const owned = /^(file:(\.claude-plugin\/marketplace\.json|xaibo-mcp\/\.claude-plugin\/plugin\.json|xaibo-mcp\/\.mcp\.json)|marketplace:xaibo-mcp|\/enabledPlugins\/xaibo-mcp@xaibo-mcp|\/|[a-z-]+)$/;
  for (const c of out.conflicts as { pointer: string }[]) assert.match(c.pointer, owned, 'Xaibo-owned names or a fixed enum only');
  assert.deepEqual(claudeGrants(w), [], 'revoked first');
});

test('review 3 (medium): detection switched to a hardlink of the same claude (same identity) after the preview: needs-preview before any grant or CLI step', { timeout: 60_000 }, async () => {
  const w = await world();
  const link = join(w.base, 'claude-hardlink');
  linkSync(w.fake, link);
  const st = statSync(w.fake); // a new link changes the inode's ctime: the detection records the identity both paths now share
  w.det.id = { dev: st.dev, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs };
  const owner = {};
  const pv = w.c.previewMcp(w.p, SCOPE, owner) as R;
  assert.equal(pv.status, 'preview', JSON.stringify(pv));
  w.det.path = realpathSync(link);
  const o = w.c.applyOffer('mcp', pv['previewId'] as string, w.profiles);
  assert.equal(o.status, 'offer', JSON.stringify(o));
  const done = await w.c.applyConfirmed('mcp', pv['previewId'] as string, o.status === 'offer' ? o.offer.binding : '', w.profiles) as { reply: R };
  assert.equal(done.reply.status, 'needs-preview', JSON.stringify(done.reply).slice(0, 300));
  assert.deepEqual([w.calls(), claudeGrants(w), entryOf(w)], [[], [], undefined]);
  assert.equal(readGrants(w.dataDir)?.length ?? 0, 0, 'no grant of any client left');
});

// --- Gate C round 1 (b12) -----------------------------------------------------------------------------------------------------------

test('b12: the removal result carries a bounded summary of the engine evidence on the reverted item: counts and evidence status, never labels', { timeout: 60_000 }, async () => {
  const w = await world();
  w.setMode('mcp-unrelated'); // the install also changes the unrelated settings key theme
  await connected(w);
  w.setMode('');
  const { out } = await removeMcp(w);
  assert.equal(out.status, 'disconnected', JSON.stringify(out));
  const item = out.reverted[0] as Outcome['reverted'][number] & { summary?: Record<string, unknown> };
  assert.equal(item.result, 'removed');
  const s = item.summary;
  assert.ok(s && typeof s === 'object', 'a summary on the reverted item: ' + JSON.stringify(item));
  assert.equal(s.evidence, 'complete');
  assert.ok(Number.isSafeInteger(s.changes) && (s.changes as number) >= 1, 'the unrelated settings change is counted: ' + JSON.stringify(s));
  assert.ok(Number.isSafeInteger(s.residue) && (s.residue as number) >= 1, 'residue is counted (cache, .claude.json key, backups): ' + JSON.stringify(s));
  assert.equal(s.kept, 0);
  for (const [k, v] of Object.entries(s)) assert.ok(k === 'evidence' ? ['complete', 'missing', 'truncated'].includes(v as string) : Number.isSafeInteger(v) && (v as number) >= 0, k);
  const j = JSON.stringify(out);
  for (const x of ['theme', 'fakeCliPluginState', 'plugins/cache', 'settings.json#']) assert.ok(!j.includes(x), x + ' in ' + j.slice(0, 300));
});
