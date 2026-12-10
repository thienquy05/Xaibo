// V1C-J-C2 (XAIBO-PROD-768; record L r2.1, D-C-13): Xaibo MCP registration through Connect on a synthetic agy default profile.
// The agy-mcp route writes only <home>/.gemini/config/mcp_config.json (never agy's settings.json, hooks.json or a repository file), through
// main's confirmation, with an agy-attributed grant; removal revokes first and puts the file back; nothing is offered while the shipped
// MCP_VERIFIED.agy list is empty. Synthetic temp homes only.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { claudeContext } from '../../helpers/fake-claude.ts';
import { createConnect, type ConnectContext } from '../../../src/service/integrations/connect.ts';
import { readManifest } from '../../../src/service/config/transaction.ts';
import { sweepMcp } from '../../../src/service/integrations/mcp.ts';
import { createGrant } from '../../../src/service/mcp-grants.ts';
import { readGrants, type Scope } from '../../../src/mcp/grants.ts';
import { MCP_VERIFIED } from '../../../src/service/catalog/setup-plans.ts';
import type { Profile } from '../../../src/service/catalog/detect.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) { try { chmodSync(d, 0o700); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); } });
const iso = mkdtempSync(join(tmpdir(), 'xar-env-'));
dirs.push(iso);
for (const k of ['HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'XAIBO_DATA_DIR']) process.env[k] = join(iso, k.toLowerCase());

const GM = '00000000-0000-4000-8000-0000000e9205', AG = '00000000-0000-4000-8000-0000000e9203', AM = '00000000-0000-4000-8000-0000000e9204', CX = '00000000-0000-4000-8000-0000000e9202';
const R1 = '/tmp/xaibo-fixture/r1/.git';
type R = { status: string; [k: string]: unknown };
type Proposal = { sessions: Scope | null; usage: string[]; control: boolean };
const SCOPE: Proposal = { sessions: { profiles: [{ agent: 'agy', profile: AG }], projects: [{ kind: 'repo', key: R1 }] }, usage: [], control: false };

async function world(o: { verified?: readonly string[] | null; codexVerified?: readonly string[]; config?: 'absent-dir' | 'repo'; agyVersion?: string } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'xar-')));
  dirs.push(base);
  const helpers = join(base, 'helpers'), managed = join(base, 'managed'), dataDir = join(base, 'data');
  const home = join(base, 'g'), root = join(home, '.gemini', 'antigravity-cli'), cfg = join(home, '.gemini', 'config');
  for (const d of [helpers, managed, dataDir, root, join(base, 'm', '.gemini', 'antigravity-cli'), join(base, 'c', '.codex')]) mkdirSync(d, { recursive: true, mode: 0o755 });
  if (o.config !== 'absent-dir') mkdirSync(cfg, { recursive: true, mode: 0o755 });
  if (o.config === 'repo') mkdirSync(join(home, '.git'));
  for (const h of ['xaibo-hook', 'xaibo-report', 'xaibo-forwarder', 'xaibo-statusline', 'xaibo-notify', 'xaibo-mcp', 'xaibo-mcp-server']) writeFileSync(join(helpers, h), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const c = await claudeContext({ version: '2.1.337' });
  const det = (agent: string, version: string) => ({ agent, state: 'detected' as const, path: join(helpers, 'xaibo-hook'), manual: false, version, id: { dev: 1, ino: 1, size: 1, mtimeMs: 1, ctimeMs: 1 } });
  const ctx: ConnectContext = { dataDir, denied: [join(base, 'real')], allowed: [base], claudeManagedDir: managed, ...c,
    detection: (a) => (a === 'agy' ? det('agy', o.agyVersion ?? '1.5.6') : a === 'codex' ? det('codex', '0.160.0') : c.detection(a)),
    helpers: { hook: join(helpers, 'xaibo-hook'), forwarder: join(helpers, 'xaibo-forwarder'), statusline: join(helpers, 'xaibo-statusline'), notify: join(helpers, 'xaibo-notify'),
      mcp: join(helpers, 'xaibo-mcp'), mcpServer: join(helpers, 'xaibo-mcp-server') },
    mcpVerified: { ...(o.verified === null ? {} : { agy: o.verified ?? ['1.5.6'] }), ...(o.codexVerified ? { codex: o.codexVerified } : {}) },
    mcpCandidate: () => true, mcpLabel: (x) => (x.kind === 'profile' ? 'Profile Label' : x.kind === 'usage' ? null : 'Project Label') };
  const profiles: Profile[] = [{ id: AG, agent: 'agy', root, origin: 'default' }, { id: AM, agent: 'agy', root: join(base, 'm', '.gemini', 'antigravity-cli'), origin: 'manual' },
    { id: CX, agent: 'codex', root: join(base, 'c', '.codex'), origin: 'manual' }, { id: GM, agent: 'gemini', root: join(home, '.gemini'), origin: 'default' }];
  return { c: createConnect(ctx), ctx, base, dataDir, profiles, p: (id: string) => profiles.find((x) => x.id === id)!, file: join(cfg, 'mcp_config.json'), cfg, home };
}
type W = Awaited<ReturnType<typeof world>>;
async function optIn(w: W, owner: unknown = {}) {
  const pv = w.c.previewMcp(w.p(AG), SCOPE, owner) as R;
  assert.equal(pv.status, 'preview', JSON.stringify(pv));
  const o = w.c.applyOffer('mcp', pv['previewId'] as string, w.profiles);
  assert.equal(o.status, 'offer', JSON.stringify(o));
  return await w.c.applyConfirmed('mcp', pv['previewId'] as string, o.status === 'offer' ? o.offer.binding : '', w.profiles) as { status: string; reply: R };
}
const agyGrants = (w: W) => (readGrants(w.dataDir) ?? []).filter((g) => g.client.agent === 'agy');
const entry = (w: W) => readManifest(w.dataDir).find((e) => e.route === 'agy-mcp');
const offer = (w: W, id = AG) => (w.c.mcpView(w.p(id)) as { offer: unknown }).offer;
function tree(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => { for (const n of readdirSync(d)) { const f = join(d, n); const st = lstatSync(f);
    if (st.isDirectory()) walk(f); else out.set(relative(root, f), createHash('sha256').update(readFileSync(f)).digest('hex')); } };
  walk(root);
  return out;
}
const changed = (a: Map<string, string>, b: Map<string, string>) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort();
async function remove(w: W) {
  const owner = {};
  const rm = w.c.previewRemoval(w.profiles, w.p(AG), owner, false, 'agy-mcp') as R;
  assert.equal(rm.status, 'preview', JSON.stringify(rm));
  return await w.c.applyRemoval(rm['previewId'] as string, owner, w.profiles) as R;
}

test('J-Q (XAIBO-PROD-769): the shipped MCP_VERIFIED.agy lists exactly 1.5.6: offered by default for 1.5.6 only; manual origins are not verified', async () => {
  assert.deepEqual(MCP_VERIFIED.agy, ['1.5.6']);
  assert.deepEqual(MCP_VERIFIED.codex, ['0.160.0']);
  const w = await world({ verified: null });
  writeFileSync(w.file, '');
  assert.deepEqual(offer(w), { state: 'absent' });
  const w0 = await world({ verified: null, agyVersion: '1.5.7' });
  writeFileSync(w0.file, '');
  assert.deepEqual(offer(w0), { state: 'unverified' });
  assert.deepEqual(w0.c.previewMcp(w0.p(AG), SCOPE, {}), { status: 'refused', code: 'unverified' });
  for (const v of ['1.5.60', '1.5.6-beta', ' 1.5.6']) { const wv = await world({ verified: null, agyVersion: v }); writeFileSync(wv.file, ''); assert.deepEqual(offer(wv), { state: 'unverified' }, v); }
  const w2 = await world();
  assert.deepEqual(offer(w2, AM), { state: 'not-verified' });
  assert.equal((w2.c.previewMcp(w2.p(AM), SCOPE, {}) as R).status, 'refused');
  const w3 = await world({ agyVersion: '1.5.7' });
  assert.deepEqual(offer(w3), { state: 'unverified' });
});

test('J-C2: opt-in on a 0-byte mcp_config.json writes only that file and private data, an agy grant; removal is byte-identical and revokes', async () => {
  const w = await world();
  writeFileSync(w.file, '');
  writeFileSync(join(w.cfg, 'hooks.json'), '{"x":1}\n');
  mkdirSync(join(w.home, '.gemini', 'antigravity-cli'), { recursive: true });
  writeFileSync(join(w.home, '.gemini', 'antigravity-cli', 'settings.json'), '{"colorScheme":"dark"}\n');
  assert.deepEqual(offer(w), { state: 'absent' });
  const before = tree(w.base);
  const done = await optIn(w);
  assert.equal(done.reply.status, 'applied', JSON.stringify(done));
  const touched = changed(before, tree(w.base));
  assert.ok(touched.every((f) => f === relative(w.base, w.file) || f.startsWith('data/')), touched.join(', '));
  const g = agyGrants(w);
  assert.equal(g.length, 1);
  assert.deepEqual(g[0]!.client, { agent: 'agy', profile: AG });
  assert.deepEqual(JSON.parse(readFileSync(w.file, 'utf8')), { mcpServers: { xaibo: { command: join(w.dataDir, 'integrations', 'bin', 'xaibo-mcp'), args: ['--registration', g[0]!.id] } } });
  assert.deepEqual({ sessions: g[0]!.sessions, revision: g[0]!.revision }, { sessions: SCOPE.sessions, revision: 2 });
  assert.deepEqual(offer(w), { state: 'connected' });
  const v = w.c.mcpView(w.p(AG)) as unknown as { entry: { state: string } };
  assert.equal(v.entry.state, 'configured');
  const out = await remove(w);
  assert.equal(out.status, 'disconnected', JSON.stringify(out));
  assert.equal(readFileSync(w.file).length, 0);
  assert.deepEqual([agyGrants(w).length, entry(w)], [0, undefined]);
  assert.equal(readFileSync(join(w.cfg, 'hooks.json'), 'utf8'), '{"x":1}\n');
});

test('J-C2: refusals: existing xaibo entry (conflict), missing .gemini/config (layout), a repository home (repository)', async () => {
  const w = await world();
  writeFileSync(w.file, JSON.stringify({ mcpServers: { xaibo: { command: '/bin/true' } } }));
  assert.deepEqual(offer(w), { state: 'conflict' });
  assert.deepEqual(w.c.previewMcp(w.p(AG), SCOPE, {}), { status: 'refused', code: 'conflict' });
  const w2 = await world({ config: 'absent-dir' }); // the profile's own folder check refuses first: never offered, nothing written
  assert.notDeepEqual(offer(w2), { state: 'absent' });
  assert.equal((w2.c.previewMcp(w2.p(AG), SCOPE, {}) as R).status, 'refused');
  assert.equal(existsSync(w2.cfg), false);
  const w3 = await world({ config: 'repo' });
  assert.deepEqual(w3.c.previewMcp(w3.p(AG), SCOPE, {}), { status: 'refused', code: 'repository' });
  assert.equal(existsSync(w3.file), false);
});

test('J-C2: sweepMcp drops an orphan agy grant and keeps the one an agy-mcp entry names; codex and agy grants stay apart', async () => {
  const w = await world();
  const orphan = createGrant(w.dataDir, { client: { agent: 'agy', profile: AG } });
  assert.equal(sweepMcp(w.dataDir), 1);
  assert.ok(!(readGrants(w.dataDir) ?? []).some((g) => g.id === orphan.id));
  writeFileSync(w.file, '{}');
  assert.equal((await optIn(w)).reply.status, 'applied');
  assert.equal(sweepMcp(w.dataDir), 0);
  assert.equal(agyGrants(w).length, 1);
  assert.deepEqual(offer(w, CX), { state: 'absent' }, 'the agy entry is not the codex profile\'s');
});

test('J-C2: an entry the user removed with agy mcp remove: removal revokes and forgets it, writing nothing; or cleanup forgets it; a changed entry stays a conflict', async () => {
  let w = await world();
  writeFileSync(w.file, '');
  assert.equal((await optIn(w)).reply.status, 'applied');
  writeFileSync(w.file, '{"mcpServers":{}}'); // what agy mcp remove leaves
  const out = await remove(w);
  assert.equal(out.status, 'disconnected', JSON.stringify(out));
  assert.deepEqual([agyGrants(w).length, entry(w), readFileSync(w.file, 'utf8')], [0, undefined, '{"mcpServers":{}}']);
  w = await world();
  writeFileSync(w.file, '');
  assert.equal((await optIn(w)).reply.status, 'applied');
  const changedArgs = JSON.parse(readFileSync(w.file, 'utf8'));
  changedArgs.mcpServers.xaibo.args = ['--registration', '00000000-0000-4000-8000-0000000000ff'];
  writeFileSync(w.file, JSON.stringify(changedArgs));
  const out2 = await remove(w);
  assert.notEqual(out2.status, 'disconnected', JSON.stringify(out2));
  assert.equal(agyGrants(w).length, 0, 'revoked first');
  assert.ok(entry(w), 'a changed entry is kept as a conflict');
  w = await world();
  writeFileSync(w.file, '');
  assert.equal((await optIn(w)).reply.status, 'applied');
  const id = entry(w)!.id;
  writeFileSync(w.file, '{"mcpServers":{}}');
  const o3 = {};
  const cp = w.c.previewCleanup(w.profiles, [id], o3) as R;
  assert.equal(cp.status, 'preview', JSON.stringify(cp));
  assert.equal((await w.c.applyCleanup(cp['previewId'] as string, o3) as R).status, 'cleaned');
  assert.equal(entry(w), undefined);
  assert.equal(readFileSync(w.file, 'utf8'), '{"mcpServers":{}}');
});

test('J-C2: Disconnect revokes the agy grant and puts the file back', async () => {
  const w = await world();
  writeFileSync(w.file, '{}');
  assert.equal((await optIn(w)).reply.status, 'applied');
  const g = agyGrants(w)[0]!;
  const out = await w.c.disconnect(w.p(AG)) as { status: string };
  assert.ok(['disconnected', 'partial'].includes(out.status), JSON.stringify(out));
  assert.ok(!(readGrants(w.dataDir) ?? []).some((x) => x.id === g.id));
  assert.equal(readFileSync(w.file, 'utf8'), '{}');
});

test('J-C2 (security review 1, 3, 4): a codex-only override never qualifies agy; Gemini is refused; a grant of another agent is never acted on', async () => {
  const w = await world({ verified: [], codexVerified: ['0.160.0', '1.5.6'] }); // agy's own list empty, codex's lists 1.5.6
  writeFileSync(w.file, '');
  assert.deepEqual(offer(w), { state: 'unverified' });
  assert.equal((w.c.previewMcp(w.p(GM), SCOPE, {}) as R).status, 'refused');
  const w2 = await world();
  writeFileSync(w2.file, '');
  assert.equal((await optIn(w2)).reply.status, 'applied');
  const cg = createGrant(w2.dataDir, { client: { agent: 'codex', profile: CX } });
  // a hand-edited manifest points the agy entry at the codex grant (file kept consistent): no revoke, no edit through it
  const man = join(w2.dataDir, 'integrations', 'manifest.json');
  const old = agyGrants(w2)[0]!.id;
  writeFileSync(man, readFileSync(man, 'utf8').replaceAll(old, cg.id));
  writeFileSync(w2.file, readFileSync(w2.file, 'utf8').replaceAll(old, cg.id));
  assert.equal((w2.c.revokeMcp(w2.p(AG), 1) as R).status, 'refused');
  assert.ok((readGrants(w2.dataDir) ?? []).some((g) => g.id === cg.id), 'the codex grant is untouched');
  assert.deepEqual(w2.c.previewRemoval(w2.profiles, w2.p(CX), {}, false, 'agy-mcp'), { status: 'refused', code: 'not-connected' });
});

test('J-C2 (security review 2, 6): after dequalification the recorded entry stays connected and Revoke and removal stay reachable', async () => {
  const w = await world();
  writeFileSync(w.file, '');
  assert.equal((await optIn(w)).reply.status, 'applied');
  const c2 = createConnect({ ...w.ctx, mcpVerified: { ...w.ctx.mcpVerified, agy: [] } });
  assert.deepEqual((c2.mcpView(w.p(AG)) as { offer: unknown }).offer, { state: 'connected' });
  const rev = agyGrants(w)[0]!.revision;
  assert.deepEqual(c2.revokeMcp(w.p(AG), rev), { status: 'revoked' });
  const owner = {};
  const rm = c2.previewRemoval(w.profiles, w.p(AG), owner, false, 'agy-mcp') as R;
  assert.equal(rm.status, 'preview', JSON.stringify(rm));
  assert.equal((await c2.applyRemoval(rm['previewId'] as string, owner, w.profiles) as R).status, 'disconnected');
  assert.equal(readFileSync(w.file).length, 0);
});

test('J-C2 (security review 10): a foreign xaibo entry written between preview and apply is never overwritten and leaves no grant', async () => {
  const w = await world();
  writeFileSync(w.file, '{}');
  const owner = {};
  const pv = w.c.previewMcp(w.p(AG), SCOPE, owner) as R;
  assert.equal(pv.status, 'preview');
  const foreign = JSON.stringify({ mcpServers: { xaibo: { command: '/bin/true' } } });
  writeFileSync(w.file, foreign);
  const o = w.c.applyOffer('mcp', pv['previewId'] as string, w.profiles);
  const done = o.status === 'offer' ? await w.c.applyConfirmed('mcp', pv['previewId'] as string, o.offer.binding, w.profiles) as { reply: R } : { reply: o as unknown as R };
  assert.notEqual(done.reply.status, 'applied', JSON.stringify(done));
  assert.equal(readFileSync(w.file, 'utf8'), foreign);
  assert.equal(agyGrants(w).length, 0);
  assert.equal(entry(w), undefined);
});

test('J-C2 (code review 1): the native confirmation shows the pointer agy-mcp writes, never the codex one', async () => {
  const w = await world();
  writeFileSync(w.file, '');
  const pv = w.c.previewMcp(w.p(AG), SCOPE, {}) as R;
  const o = w.c.applyOffer('mcp', pv['previewId'] as string, w.profiles);
  const j = JSON.stringify(o);
  assert.ok(j.includes('/mcpServers/xaibo = ') && !j.includes('/mcp_servers/'), j.slice(0, 400));
});
