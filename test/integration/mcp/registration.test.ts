// V1C-T09a (XAIBO-PROD-762; plan V1C-T09 record G r4; EC-37): Xaibo MCP registration through Connect on synthetic disposable Codex profiles.
// The codex-mcp route writes only the profile's config.toml (never a repository file), installs in two phases (an empty grant, the config,
// then the consented scope), always through main's confirmation (offered kind mcp), revokes before any skip on every removal path, and
// classifies grant edits: narrowing commits at the expected revision, any widening needs main's confirmation (kind mcp-grant).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { parse } from 'smol-toml';
import { claudeContext } from '../../helpers/fake-claude.ts';
import { createConnect, type ConnectContext } from '../../../src/service/integrations/connect.ts';
import { readManifest } from '../../../src/service/config/transaction.ts';
import { sweepMcp } from '../../../src/service/integrations/mcp.ts';
import { createGrant, widens } from '../../../src/service/mcp-grants.ts';
import { deployShim } from '../../../src/service/adapters/claude/setup.ts';
import { statSync, existsSync } from 'node:fs';
import { readGrants, type Scope } from '../../../src/mcp/grants.ts';
import { MCP_VERIFIED } from '../../../src/service/catalog/setup-plans.ts';
import { mcpEstimate } from '../../../src/service/mcp-estimate.ts';
import { parseApplyAsk, parseMcpGrantReply } from '../../../src/shared/ipc.ts';
import type { Profile } from '../../../src/service/catalog/detect.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) { try { chmodSync(d, 0o700); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); } });
const iso = mkdtempSync(join(tmpdir(), 'xmr-env-'));
dirs.push(iso);
for (const k of ['HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'XAIBO_DATA_DIR']) process.env[k] = join(iso, k.toLowerCase());

const P1 = '00000000-0000-4000-8000-0000000e9101', CX = '00000000-0000-4000-8000-0000000e9102', AG = '00000000-0000-4000-8000-0000000e9103';
const R1 = '/tmp/xaibo-fixture/r1/.git', R2 = '/tmp/xaibo-fixture/r2/.git';
type R = { status: string; [k: string]: unknown };
type Proposal = { sessions: Scope | null; usage: string[]; control: boolean };
const SCOPE: Proposal = { sessions: { profiles: [{ agent: 'codex', profile: CX }], projects: [{ kind: 'repo', key: R1 }, { kind: 'repo', key: R2 }] }, usage: [], control: false };
const ORIGINAL = 'model = "o3"\n\n[tui]\nx = 1\n';

async function world(o: { verified?: readonly string[] | null; codexVersion?: string; codexRoot?: (base: string) => string; candidate?: (c: unknown) => boolean; afterMcpApply?: () => void; afterRename?: (f: string) => void } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'xmr-')));
  dirs.push(base);
  const helpers = join(base, 'helpers'), managed = join(base, 'managed'), dataDir = join(base, 'data'), project = join(base, 'proj');
  const claude = join(base, 'a', '.claude'), codex = o.codexRoot ? o.codexRoot(base) : join(base, 'c', '.codex');
  for (const d of [claude, codex, helpers, managed, dataDir, join(project, '.git'), join(base, 'g', '.gemini', 'antigravity-cli')]) mkdirSync(d, { recursive: true, mode: 0o755 });
  writeFileSync(join(project, '.mcp.json'), '{"mcpServers":{}}\n');
  for (const h of ['xaibo-hook', 'xaibo-report', 'xaibo-forwarder', 'xaibo-statusline', 'xaibo-notify', 'xaibo-mcp', 'xaibo-mcp-server']) writeFileSync(join(helpers, h), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const c = await claudeContext({ version: '2.1.337' });
  const codexDet = { agent: 'codex', state: 'detected' as const, path: join(helpers, 'xaibo-hook'), manual: false, version: o.codexVersion ?? '0.160.0', id: { dev: 1, ino: 1, size: 1, mtimeMs: 1, ctimeMs: 1 } };
  const otlp = { hold: async () => ({ port: 39318, release: () => {} }), sync: async () => {}, receiver: () => ({ port: 39318 }) };
  let t = 1000;
  const ctx: ConnectContext = { dataDir, denied: [join(base, 'real')], allowed: [base], claudeManagedDir: managed, ...c,
    detection: (a) => (a === 'codex' ? codexDet : c.detection(a)), now: () => t, otlp: () => otlp,
    helpers: { hook: join(helpers, 'xaibo-hook'), forwarder: join(helpers, 'xaibo-forwarder'), statusline: join(helpers, 'xaibo-statusline'), notify: join(helpers, 'xaibo-notify'),
      mcp: join(helpers, 'xaibo-mcp'), mcpServer: join(helpers, 'xaibo-mcp-server') },
    ...(o.verified === null ? {} : { mcpVerified: { codex: o.verified ?? ['0.160.0'] } }),
    mcpCandidate: o.candidate ?? (() => true), mcpLabel: (c) => (c.kind === 'profile' ? 'Profile Label' : c.kind === 'usage' ? null : 'Project Label'),
    ...(o.afterMcpApply ? { afterMcpApply: o.afterMcpApply } : {}), ...(o.afterRename ? { afterRename: o.afterRename } : {}) };
  const profiles: Profile[] = [{ id: P1, agent: 'claude', root: claude, origin: 'manual' }, { id: CX, agent: 'codex', root: codex, origin: 'manual' },
    { id: AG, agent: 'agy', root: join(base, 'g', '.gemini', 'antigravity-cli'), origin: 'manual' }];
  const toml = join(realpathSync.native(codex), 'config.toml');
  return { c: createConnect(ctx), ctx, base, dataDir, project, profiles, p: (id: string) => profiles.find((x) => x.id === id)!, toml, codex, helpers,
    tick: (ms: number) => { t += ms; } };
}
type W = Awaited<ReturnType<typeof world>>;

/** Opt-in through main's confirmation (the only apply path). */
async function optIn(w: W, proposal: Proposal = SCOPE, owner: unknown = {}) {
  const pv = w.c.previewMcp(w.p(CX), proposal, owner) as R;
  assert.equal(pv.status, 'preview', JSON.stringify(pv));
  const o = w.c.applyOffer('mcp', pv['previewId'] as string, w.profiles);
  assert.equal(o.status, 'offer', JSON.stringify(o));
  const done = await w.c.applyConfirmed('mcp', pv['previewId'] as string, o.status === 'offer' ? o.offer.binding : '', w.profiles) as { status: string; reply: R };
  return { pv, offer: o.status === 'offer' ? o.offer : null, done };
}
const codexGrants = (w: W) => (readGrants(w.dataDir) ?? []).filter((g) => g.client.agent === 'codex');
const mcpEntry = (w: W) => readManifest(w.dataDir).find((e) => e.route === 'codex-mcp');
const xaiboServer = (file: string) => ((structuredClone(parse(readFileSync(file, 'utf8'))) as Record<string, Record<string, unknown>>)['mcp_servers'] ?? {})['xaibo'] as { command: string; args: string[] } | undefined;
function tree(root: string, skip: string[] = []): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => { for (const n of readdirSync(d)) { const f = join(d, n); if (skip.some((s) => f === s || f.startsWith(s + '/'))) continue; const st = lstatSync(f);
    if (st.isDirectory()) walk(f); else out.set(relative(root, f), st.isSymbolicLink() ? 'link' : createHash('sha256').update(readFileSync(f)).digest('hex') + ':' + (st.mode & 0o777)); } };
  walk(root);
  return out;
}
const changed = (a: Map<string, string>, b: Map<string, string>) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort();

test('EC-37: opt-in with a repository as cwd changes only config.toml and private files; removal is byte-identical', async () => {
  const w = await world();
  writeFileSync(w.toml, ORIGINAL);
  process.chdir(w.project);
  const before = tree(w.base), proj = tree(w.project);
  const { pv, offer, done } = await optIn(w);
  assert.equal(done.reply.status, 'applied', JSON.stringify(done));
  assert.deepEqual(tree(w.project), proj, 'nothing under the repository');
  const touched = changed(before, tree(w.base));
  assert.ok(touched.every((f) => f === relative(w.base, w.toml) || f.startsWith('data/')), touched.join(', '));
  assert.ok(touched.includes(relative(w.base, w.toml)));
  // the block: command + the grant's id only; the grant has the consented scope at revision 2 (created empty, then scoped)
  const s = xaiboServer(w.toml)!, g = codexGrants(w);
  assert.equal(g.length, 1);
  assert.deepEqual(s, { command: join(w.dataDir, 'integrations', 'bin', 'xaibo-mcp'), args: ['--registration', g[0]!.id] });
  assert.deepEqual({ sessions: g[0]!.sessions, usage: g[0]!.usage, control: g[0]!.control, revision: g[0]!.revision, client: g[0]!.client },
    { ...SCOPE, revision: 2, client: { agent: 'codex', profile: CX } });
  assert.ok(!readFileSync(w.toml, 'utf8').includes(g[0]!.credential), 'no credential in config');
  // nothing secret or real-id in the preview, the offer or the view
  for (const x of [pv, offer, w.c.mcpView(w.p(CX))]) { const j = JSON.stringify(x); assert.ok(!j.includes(g[0]!.credential) && !j.includes(g[0]!.id), j.slice(0, 200)); }
  assert.ok(JSON.stringify(offer).includes('<registration id>'));
  assert.ok(JSON.stringify(offer).includes(R1) && JSON.stringify(offer).includes('Control: Off'), 'the grant after, by identity');
  assert.equal(readFileSync(join(w.dataDir, 'integrations', 'bin', 'xaibo-mcp-server'), 'utf8'), '#!/bin/sh\nexit 0\n', 'helpers deployed');
  const v = w.c.mcpView(w.p(CX)) as unknown as Record<string, unknown>;
  assert.deepEqual({ offer: v['offer'], entry: (v['entry'] as { state: string }).state, grant: v['grant'] },
    { offer: { state: 'connected' }, entry: 'configured', grant: { revision: 2, sessions: { profiles: 1, projects: 2 }, usage: 0, control: false } });
  // removal: revoke first, then the exact bytes back
  const rmOwner = {};
  const rm = w.c.previewRemoval(w.profiles, w.p(CX), rmOwner, false, 'codex-mcp') as R;
  assert.equal(rm.status, 'preview', JSON.stringify(rm));
  const out = { reply: await w.c.applyRemoval(rm['previewId'] as string, rmOwner, w.profiles) as R }; // a disposable profile: no main confirmation
  assert.equal(out.reply.status, 'disconnected', JSON.stringify(out));
  assert.equal(readFileSync(w.toml, 'utf8'), ORIGINAL);
  assert.equal(codexGrants(w).length, 0, 'revoked');
  assert.equal(mcpEntry(w), undefined);
  assert.deepEqual(tree(w.project), proj);
});

test('Q1/X10 (V1C-T09e, D-C-09): MCP_VERIFIED.codex lists exactly 0.160.0; the shipped default offers 0.160.0 and no other version', async () => {
  assert.deepEqual(MCP_VERIFIED.codex, ['0.160.0']);
  const w = await world({ verified: null }); // no test override: the shipped list decides
  assert.deepEqual((w.c.mcpView(w.p(CX)) as { offer: unknown }).offer, { state: 'absent' });
  const other = await world({ verified: null, codexVersion: '0.160.1' });
  assert.deepEqual(other.c.previewMcp(other.p(CX), SCOPE, {}), { status: 'refused', code: 'unverified' });
  assert.deepEqual((other.c.mcpView(other.p(CX)) as { offer: unknown }).offer, { state: 'unverified' });
  const w2 = await world({ verified: ['0.159.0'] });
  assert.deepEqual(w2.c.previewMcp(w2.p(CX), SCOPE, {}), { status: 'refused', code: 'unverified' });
  // V1C-J-E2 (scope section 2): Claude goes through its own offer; this fixture qualifies only the settings fallback, so the plugin route is not-verified
  assert.deepEqual((w.c.mcpView(w.p(P1)) as { offer: unknown }).offer, { state: 'not-verified' });
  assert.deepEqual((w.c.mcpView(w.p(AG)) as { offer: unknown }).offer, { state: 'not-verified' });
});

test('refusals: conflict, missing final newline, two-EOL otel prefix, repository CODEX_HOME (X6), empty scope, unseen candidate', async () => {
  const w = await world();
  writeFileSync(w.toml, '[mcp_servers.xaibo]\ncommand = "other"\n');
  assert.deepEqual(w.c.previewMcp(w.p(CX), SCOPE, {}), { status: 'refused', code: 'conflict' });
  assert.deepEqual((w.c.mcpView(w.p(CX)) as { offer: unknown }).offer, { state: 'conflict' });
  writeFileSync(w.toml, 'model = "o3"');
  assert.deepEqual(w.c.previewMcp(w.p(CX), SCOPE, {}), { status: 'refused', code: 'layout' });
  // otel added to a file without a final newline (its prefix is two EOLs): mcp refuses
  const owner = {};
  const tp = await w.c.previewTelemetry(w.p(CX), false, owner) as R;
  assert.equal(tp.status, 'preview', JSON.stringify(tp));
  assert.equal((await w.c.applyTelemetry(tp['previewId'] as string, owner) as R).status, 'applied');
  assert.deepEqual(w.c.previewMcp(w.p(CX), SCOPE, {}), { status: 'refused', code: 'layout' });
  for (const p of [{ sessions: null, usage: [], control: false }, { sessions: null, usage: [], control: true }]) {
    const w2 = await world();
    assert.deepEqual(w2.c.previewMcp(w2.p(CX), p, {}), { status: 'refused', code: 'scope' });
  }
  const w3 = await world({ candidate: (c) => JSON.stringify(c).includes(R1) || JSON.stringify(c).includes('profile') });
  assert.deepEqual(w3.c.previewMcp(w3.p(CX), SCOPE, {}), { status: 'refused', code: 'scope' }, 'R2 is not a current candidate');
  for (const git of ['dir', 'file']) {
    const w4 = await world({ codexRoot: (base) => { const repo = join(base, 'repo'); mkdirSync(join(repo, '.codex'), { recursive: true });
      if (git === 'dir') mkdirSync(join(repo, '.git')); else writeFileSync(join(repo, '.git'), 'gitdir: elsewhere\n');
      symlinkSync(join(repo, '.codex'), join(base, 'codex-link')); return join(base, 'codex-link'); } });
    assert.deepEqual(w4.c.previewMcp(w4.p(CX), SCOPE, {}), { status: 'refused', code: 'repository' }, git);
  }
});

test('two-phase: a failure before the scope persists reverts the config and revokes; a crash after the rename leaves a pending entry and no access', async () => {
  const w = await world({ afterMcpApply: () => { throw new Error('injected'); } });
  writeFileSync(w.toml, ORIGINAL);
  const { done } = await optIn(w);
  assert.deepEqual(done.reply, { status: 'refused', code: 'failed' });
  assert.equal(readFileSync(w.toml, 'utf8'), ORIGINAL);
  assert.equal(codexGrants(w).length, 0);
  assert.equal(mcpEntry(w), undefined);
  const w2 = await world({ afterRename: () => { throw new Error('crash'); } });
  writeFileSync(w2.toml, ORIGINAL);
  const r2 = await optIn(w2);
  assert.equal(r2.done.reply.status, 'refused');
  assert.equal(mcpEntry(w2)?.state, 'pending');
  assert.ok(codexGrants(w2).every((g) => g.sessions === null && g.usage.length === 0 && !g.control), 'never a scope without a completed apply');
  const v = w2.c.mcpView(w2.p(CX)) as { entry: { state: string } };
  assert.equal(v.entry.state, 'pending');
});

test('sweepMcp revokes Connect-managed (Codex client) grants no entry names and keeps other clients', async () => {
  const w = await world();
  const orphan = createGrant(w.dataDir, { client: { agent: 'codex', profile: CX } });
  const other = createGrant(w.dataDir, { client: { agent: 'gemini', profile: P1 } }); // V1C-J-E2: claude grants are Connect-managed now
  assert.equal(sweepMcp(w.dataDir), 1);
  const ids = (readGrants(w.dataDir) ?? []).map((g) => g.id);
  assert.ok(!ids.includes(orphan.id) && ids.includes(other.id));
  writeFileSync(w.toml, ORIGINAL);
  await optIn(w);
  assert.equal(sweepMcp(w.dataDir), 0, 'an applied entry keeps its grant');
  assert.equal(codexGrants(w).length, 1);
});

test('widens: anything that is not a subset is widening', () => {
  const g = { sessions: SCOPE.sessions, usage: ['k1'], control: false };
  assert.equal(widens(g, g), false);
  assert.equal(widens(g, { ...g, usage: [] }), false);
  assert.equal(widens(g, { ...g, sessions: { profiles: SCOPE.sessions!.profiles, projects: [{ kind: 'repo', key: R1 }] } }), false);
  assert.equal(widens(g, { ...g, sessions: null }), false);
  assert.equal(widens(g, { ...g, control: true }), true);
  assert.equal(widens(g, { ...g, usage: ['k1', 'k2'] }), true);
  assert.equal(widens(g, { ...g, sessions: { profiles: [...SCOPE.sessions!.profiles, { agent: 'claude', profile: P1 }], projects: SCOPE.sessions!.projects } }), true);
  assert.equal(widens(g, { ...g, sessions: { profiles: SCOPE.sessions!.profiles, projects: [{ kind: 'cwd', path: '/x' }] } }), true, 'mixed narrow + widen');
  assert.equal(widens({ ...g, sessions: null }, g), true, 'null to a scope');
  assert.equal(widens(g, { ...g, sessions: { profiles: SCOPE.sessions!.profiles, projects: [{ kind: 'cwd', path: R1 }] } }), true, 'same text, other kind');
});

test('P8 pin: widens fails closed on an invalid next (empty sessions lists over null)', () => {
  assert.equal(widens({ sessions: null, usage: [], control: false }, { sessions: { profiles: [], projects: [] }, usage: [], control: false }), true);
});

test('grant edits: narrowing saves at the revision, widening needs main (single use), stale and unseen additions refused, a write drops held proposals', async () => {
  const w = await world({ candidate: (c) => !JSON.stringify(c).includes('/tmp/xaibo-fixture/r3') });
  writeFileSync(w.toml, ORIGINAL);
  await optIn(w);
  const narrow = { ...SCOPE, sessions: { ...SCOPE.sessions!, projects: [{ kind: 'repo' as const, key: R1 }] } };
  assert.deepEqual(w.c.proposeGrant(w.p(CX), 2, narrow, {}), { status: 'saved', revision: 3 });
  assert.deepEqual(w.c.proposeGrant(w.p(CX), 2, narrow, {}), { status: 'refused', code: 'stale' });
  const wide = w.c.proposeGrant(w.p(CX), 3, { ...SCOPE, control: true }, {}) as R;
  assert.equal(wide.status, 'confirm');
  assert.equal(codexGrants(w)[0]!.revision, 3, 'nothing written before main');
  const o = w.c.applyOffer('mcp-grant', wide['proposalId'] as string, w.profiles);
  assert.equal(o.status, 'offer');
  const items = JSON.stringify(o.status === 'offer' ? o.offer.items : null);
  assert.ok(items.includes('Control: On') && items.includes(R2), items);
  const done = await w.c.applyConfirmed('mcp-grant', wide['proposalId'] as string, o.status === 'offer' ? o.offer.binding : '', w.profiles) as { reply: R };
  assert.deepEqual(done.reply, { status: 'saved', revision: 4 });
  assert.equal(codexGrants(w)[0]!.control, true);
  assert.deepEqual(w.c.applyOffer('mcp-grant', wide['proposalId'] as string, w.profiles), { status: 'refused', code: 'preview-invalid' }, 'single use');
  // an unseen addition is refused; an unchanged unavailable selection may stay while narrowing another
  assert.deepEqual(w.c.proposeGrant(w.p(CX), 4, { ...SCOPE, sessions: { ...SCOPE.sessions!, projects: [...SCOPE.sessions!.projects, { kind: 'repo', key: '/tmp/xaibo-fixture/r3/.git' }] } }, {}),
    { status: 'refused', code: 'scope' });
  // a held proposal is dropped by any grant write (revoke included)
  const held = w.c.proposeGrant(w.p(CX), 4, { ...SCOPE, control: true, usage: ['k1'] }, {}) as R;
  assert.equal(held.status, 'confirm');
  assert.deepEqual(w.c.revokeMcp(w.p(CX), 4), { status: 'revoked' });
  assert.deepEqual(w.c.applyOffer('mcp-grant', held['proposalId'] as string, w.profiles), { status: 'refused', code: 'preview-invalid' });
  assert.equal(codexGrants(w).length, 0);
  const v = w.c.mcpView(w.p(CX)) as { grant: unknown };
  assert.equal(v.grant, 'missing');
  assert.deepEqual(w.c.previewMcp(w.p(CX), SCOPE, {}), { status: 'refused', code: 'connected' }, 'R7: re-enable needs the removal first');
});

test('S3: narrowing keeps an unchanged unavailable selection', async () => {
  let r2ok = true;
  const w = await world({ candidate: (c) => r2ok || !JSON.stringify(c).includes(R2) });
  writeFileSync(w.toml, ORIGINAL);
  await optIn(w, { ...SCOPE, usage: ['k1'] });
  r2ok = false; // R2 is no longer a candidate
  assert.deepEqual(w.c.proposeGrant(w.p(CX), 2, { ...SCOPE, usage: [] }, {}), { status: 'saved', revision: 3 });
});

test('R2: drift (the block edited) refuses widening, allows narrowing and Revoke', async () => {
  const w = await world();
  writeFileSync(w.toml, ORIGINAL);
  await optIn(w);
  writeFileSync(w.toml, readFileSync(w.toml, 'utf8').replace(/--registration", "[0-9a-f-]+"/, `--registration", "${randomUUID()}"`));
  assert.equal((w.c.mcpView(w.p(CX)) as { entry: { state: string } }).entry.state, 'drift');
  assert.deepEqual(w.c.proposeGrant(w.p(CX), 2, { ...SCOPE, control: true }, {}), { status: 'refused', code: 'changed' });
  assert.deepEqual(w.c.proposeGrant(w.p(CX), 2, { ...SCOPE, sessions: { ...SCOPE.sessions!, projects: [{ kind: 'repo', key: R1 }] } }, {}), { status: 'saved', revision: 3 });
  assert.deepEqual(w.c.revokeMcp(w.p(CX), 3), { status: 'revoked' });
});

test('R1: Disconnect revokes even when a newer conflicting entry blocks the file; an unreadable grant file keeps the entry; cleanup revokes before forgetting', async () => {
  const w = await world();
  writeFileSync(w.toml, ORIGINAL);
  await optIn(w);
  const owner = {};
  const np = await w.c.previewNotify(w.p(CX), owner) as R;
  assert.equal((await w.c.applyNotify(np['previewId'] as string, owner) as R).status, 'applied');
  writeFileSync(w.toml, readFileSync(w.toml, 'utf8').replace(`"${CX}"]`, '"changed"]')); // the newer notify entry conflicts
  const out = await w.c.disconnect(w.p(CX)) as { remaining: { route: string; reason: string }[] };
  assert.ok(out.remaining.some((r) => r.route === 'codex-mcp' && r.reason === 'blocked'), JSON.stringify(out));
  assert.equal(codexGrants(w).length, 0, 'revoked although blocked');

  const w2 = await world();
  writeFileSync(w2.toml, ORIGINAL);
  await optIn(w2);
  writeFileSync(join(w2.dataDir, 'mcp-grants.json'), 'garbage', { mode: 0o600 });
  const o2 = {};
  const rm = w2.c.previewRemoval(w2.profiles, w2.p(CX), o2, false, 'codex-mcp') as R;
  const res = await w2.c.applyRemoval(rm['previewId'] as string, o2, w2.profiles) as { status: string; remaining: { reason: string }[] };
  assert.equal(res.status, 'partial', JSON.stringify(res));
  assert.ok(res.remaining.some((r) => r.reason === 'grant'));
  assert.ok(mcpEntry(w2), 'the entry is kept');

  const w3 = await world();
  writeFileSync(w3.toml, ORIGINAL);
  await optIn(w3);
  const id = mcpEntry(w3)!.id;
  writeFileSync(w3.toml, ORIGINAL); // removed by hand
  const o3 = {};
  const cp = w3.c.previewCleanup(w3.profiles, [id], o3) as R;
  assert.equal(cp.status, 'preview', JSON.stringify(cp));
  assert.equal((await w3.c.applyCleanup(cp['previewId'] as string, o3) as R).status, 'cleaned');
  assert.equal(codexGrants(w3).length, 0);
  assert.equal(mcpEntry(w3), undefined);
});

test('M10: the view carries the server tools/list estimates (read-only and with control)', async () => {
  const w = await world();
  const e = mcpEstimate();
  assert.ok(e && e.read > 0 && e.control > e.read, JSON.stringify(e));
  assert.deepEqual((w.c.mcpView(w.p(CX)) as { estimates: unknown }).estimates, e);
  assert.deepEqual((w.c.previewMcp(w.p(CX), SCOPE, {}) as { estimates: unknown }).estimates, e);
});

test('IPC: the new apply kinds parse; a grant save reply is a revision or a refusal, nothing else', () => {
  for (const kind of ['mcp', 'mcp-grant']) assert.deepEqual(parseApplyAsk({ kind, previewId: CX }), { kind, previewId: CX });
  assert.deepEqual(parseMcpGrantReply({ status: 'saved', revision: 4 }), { status: 'saved', revision: 4 });
  assert.deepEqual(parseMcpGrantReply({ status: 'refused', code: 'stale' }), { status: 'refused', code: 'stale' });
  for (const bad of [{ status: 'saved', revision: 0 }, { status: 'saved', revision: 1, credential: 'x' }, { status: 'saved' }, null]) assert.equal(parseMcpGrantReply(bad), null);
});

test('code reviews C1/C6: a grant write that may have committed is unknown; a failed rollback still revokes; Uninstall with refused bounds revokes', async () => {
  const w = await world();
  writeFileSync(w.toml, ORIGINAL);
  await optIn(w);
  chmodSync(w.dataDir, 0o500); // the grant file's rename fails: not a GrantError
  try {
    assert.deepEqual(w.c.proposeGrant(w.p(CX), 2, { ...SCOPE, sessions: { ...SCOPE.sessions!, projects: [{ kind: 'repo', key: R1 }] } }, {}), { status: 'refused', code: 'unknown' });
    assert.deepEqual(w.c.revokeMcp(w.p(CX), 2), { status: 'refused', code: 'unknown' });
  } finally { chmodSync(w.dataDir, 0o700); }
  assert.equal(codexGrants(w)[0]!.revision, 2, 'reread shows what happened');
  // a failure after the config holds the block whose rollback conflicts: the grant is still revoked
  const w2 = await world({ afterMcpApply: () => { writeFileSync(w2.toml, readFileSync(w2.toml, 'utf8') + 'extra = 1\n'); throw new Error('injected'); } });
  writeFileSync(w2.toml, ORIGINAL);
  assert.deepEqual((await optIn(w2)).done.reply, { status: 'refused', code: 'failed' });
  assert.equal(codexGrants(w2).length, 0, 'revoked although the revert conflicted');
  assert.equal(mcpEntry(w2)?.partial, true);
  // Uninstall where the entry's bounds are refused: revoked first, the entry left
  const w3 = await world();
  writeFileSync(w3.toml, ORIGINAL);
  await optIn(w3);
  const out = await createConnect({ ...w3.ctx, allowed: [] }).uninstall(w3.profiles) as { remaining: { route: string; reason: string }[] };
  assert.ok(out.remaining.some((r) => r.route === 'codex-mcp' && r.reason === 'refused'), JSON.stringify(out));
  assert.equal(codexGrants(w3).length, 0);
  assert.ok(mcpEntry(w3));
});

test('code review S4: a recorded registration stays connected when the version is no longer verified; an unreadable manifest is unknown', async () => {
  const w = await world();
  writeFileSync(w.toml, ORIGINAL);
  await optIn(w);
  const v = createConnect({ ...w.ctx, mcpVerified: { ...w.ctx.mcpVerified, codex: [] } }).mcpView(w.p(CX));
  assert.deepEqual({ offer: v.offer, entry: v.entry?.state }, { offer: { state: 'connected' }, entry: 'configured' });
  writeFileSync(join(w.dataDir, 'integrations', 'manifest.json'), 'garbage', { mode: 0o600 });
  const u = w.c.mcpView(w.p(CX));
  assert.deepEqual({ offer: u.offer, entry: u.entry }, { offer: { state: 'unknown' }, entry: null });
});

test('code reviews C4/C5: reordered identity keys keep an unavailable selection; confirmation items carry labels beside identities', async () => {
  let r2ok = true;
  const w = await world({ candidate: (c) => r2ok || !JSON.stringify(c).includes(R2) });
  writeFileSync(w.toml, ORIGINAL);
  const { offer } = await optIn(w, { ...SCOPE, usage: ['k1'] });
  const items = JSON.stringify(offer?.items);
  assert.ok(items.includes(`profile: Profile Label (codex · ${CX})`) && items.includes(`project: Project Label (repository ${R1})`) && items.includes('usage scope: unknown (k1)'), items);
  r2ok = false;
  const reordered = { profiles: [{ profile: CX, agent: 'codex' }], projects: [{ key: R1, kind: 'repo' }, { key: R2, kind: 'repo' }] };
  assert.deepEqual(w.c.proposeGrant(w.p(CX), 2, { usage: [], control: false, sessions: reordered }, {}), { status: 'saved', revision: 3 });
});

test('code review S7: a deployed MCP helper is kept only when our own, mode 0755 and the same SHA-256; a failed copy leaves no temp file', async () => {
  const w = await world();
  const from = { hook: join(w.helpers, 'xaibo-hook'), forwarder: join(w.helpers, 'xaibo-forwarder'), mcp: join(w.helpers, 'xaibo-mcp'), mcpServer: join(w.helpers, 'xaibo-mcp-server') };
  deployShim(w.dataDir, from);
  const bin = join(w.dataDir, 'integrations', 'bin'), ino = () => statSync(join(bin, 'xaibo-mcp-server')).ino;
  const first = ino();
  deployShim(w.dataDir, from);
  assert.equal(ino(), first, 'same content: kept');
  chmodSync(join(bin, 'xaibo-mcp-server'), 0o775);
  deployShim(w.dataDir, from);
  assert.notEqual(ino(), first, 'other mode: copied again');
  assert.equal(statSync(join(bin, 'xaibo-mcp-server')).mode & 0o777, 0o755);
  writeFileSync(join(bin, 'xaibo-mcp-server'), 'planted', { mode: 0o755 });
  deployShim(w.dataDir, from);
  assert.equal(readFileSync(join(bin, 'xaibo-mcp-server'), 'utf8'), '#!/bin/sh\nexit 0\n', 'other content: replaced');
  assert.throws(() => deployShim(w.dataDir, { ...from, mcpServer: join(w.helpers, 'missing') }));
  assert.deepEqual(readdirSync(bin).filter((n) => n.endsWith('.tmp')), [], 'no temp left');
  assert.ok(existsSync(join(bin, 'xaibo-mcp')));
});
