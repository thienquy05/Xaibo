// V1C SG block record H: the collector on synthetic temp profiles only (env overrides; never ~/.xaibo-spike-profiles or the real repo
// .cache). Round trip through the production install/removal, recovery after a kill at each journal step, confinement refusals, C1
// inventories, key diffs and restore.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGrants } from '../../src/mcp/grants.ts';
import { activePart, ctx, diffInv, endOwned, finish, gated, init, inventory, journal, keyDiff, noLinks, op, qAuditOf, qInstall, qRemove, restoreS0, seedCase, snap, version, type Ctx, type Launch } from './block.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const ORIGINAL = 'model = "o3"\n\n[tui]\nx = 1\n';
function world(): Ctx & { base: string } {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'v1cq-')));
  dirs.push(base);
  const profiles = join(base, 'profiles'), res = join(base, 'res');
  for (const a of ['codex', 'claude']) {
    const p = join(profiles, a + '-a');
    mkdirSync(join(p, 'home', '.' + a), { recursive: true });
    writeFileSync(join(p, '.xaibo-temp-profile'), '');
    writeFileSync(join(p, 'versions.log'), '2026-12-09T00:00:00Z\tx ' + (a === 'codex' ? '0.160.0' : '2.1.337') + '\tx ' + (a === 'codex' ? '0.160.0' : '2.1.337') + '\n');
  }
  writeFileSync(join(profiles, 'codex-a', 'home', '.codex', 'config.toml'), ORIGINAL);
  writeFileSync(join(profiles, 'claude-a', 'home', '.claude', '.claude.json'), JSON.stringify({ numStartups: 1, projects: {} }, null, 2) + '\n');
  mkdirSync(res);
  for (const h of ['xaibo-mcp', 'xaibo-mcp-server']) writeFileSync(join(res, h), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return { ...ctx({ XAIBO_V1CQ_RAW: join(base, 'raw'), XAIBO_V1CQ_PROFILES: profiles, XAIBO_V1CQ_PROJECT: join(base, 'proj'), XAIBO_V1CQ_RESOURCES: res }), base };
}
const toml = (w: Ctx) => readFileSync(join(w.profiles, 'codex-a', 'home', '.codex', 'config.toml'), 'utf8');

test('Part Q: production install then production removal gives the original bytes back and revokes the grant', async () => {
  const w = world();
  await init(w, 'codex');
  version(w, 'codex', 'pre');
  qInstall(w);
  assert.match(toml(w), /\[mcp_servers\.xaibo\]/);
  const id = journal(w, 'codex').entry!.registration!;
  assert.ok(readGrants(join(w.raw, 'codex', 'data'))!.some((g) => g.id === id && g.sessions !== null));
  qRemove(w);
  assert.equal(toml(w), ORIGINAL);
  assert.deepEqual(JSON.parse(readFileSync(join(w.raw, 'codex', 'removal.json'), 'utf8')), { bytesEqual: true, grantGone: true });
  assert.deepEqual(journal(w, 'codex').steps, ['init-intent', 'init', 'install-intent', 'installed', 'remove-intent', 'removed']);
});

test('Part Q: a run killed after install is recovered by the production removal; a damaged config by the emergency restore', async () => {
  const w = world();
  await init(w, 'codex');
  version(w, 'codex', 'pre');
  qInstall(w);
  assert.equal(activePart(w), 'codex');
  await assert.rejects(init(w, 'codex'), /recover/);
  assert.equal(await finish(w, true), true);
  assert.equal(toml(w), ORIGINAL);
  const j = journal(w, 'codex');
  assert.equal(j.recovered, true);
  assert.equal(j.emergency, undefined);
  assert.equal(activePart(w), null);
  assert.equal(existsSync(join(w.raw, 'codex', 'data')), false);

  const w2 = world();
  await init(w2, 'codex');
  version(w2, 'codex', 'pre');
  qInstall(w2);
  writeFileSync(join(w2.profiles, 'codex-a', 'home', '.codex', 'config.toml'), toml(w2) + 'stray = 1\n'); // drifted: no production removal
  await finish(w2, true);
  assert.equal(toml(w2), ORIGINAL);
  assert.equal(journal(w2, 'codex').emergency, true);
});

test('Part Q: refuses a profile without the sentinel, a version not under test, and a config that already has a Xaibo block', async () => {
  const w = world();
  rmSync(join(w.profiles, 'codex-a', '.xaibo-temp-profile'));
  await assert.rejects(init(w, 'codex'), /sentinel/);
  const w2 = world();
  writeFileSync(join(w2.profiles, 'codex-a', 'home', '.codex', 'config.toml'), ORIGINAL + '# >>> xaibo mcp\n');
  await assert.rejects(init(w2, 'codex'), /already has a Xaibo block/);
  await finish(w2);
  const w3 = world();
  await init(w3, 'codex');
  writeFileSync(join(w3.profiles, 'codex-a', 'versions.log'), 'd\tcodex-cli 0.161.0\tcodex-cli 0.161.0\n');
  version(w3, 'codex', 'pre');
  assert.throws(() => qInstall(w3), /not the one under test/);
});

test('confinement: symbolic links on a path (dangling too) and escapes are refused', () => {
  const w = world();
  symlinkSync('/nonexistent-target', join(w.base, 'dangling'));
  symlinkSync(w.profiles, join(w.base, 'link'));
  assert.throws(() => noLinks(w.base, join(w.base, 'dangling', 'x')), /symbolic link/);
  assert.throws(() => noLinks(w.base, join(w.base, 'link', 'codex-a')), /symbolic link/);
  assert.throws(() => noLinks(w.base, join(w.base, '..', 'x')), /escapes/);
  assert.equal(noLinks(w.base, join(w.profiles, 'missing', 'x')), join(w.profiles, 'missing', 'x'));
});

test('inventory / keyDiff: additions, deletions, modifications and modes; links recorded, never followed', () => {
  const w = world(), root = join(w.base, 't');
  mkdirSync(join(root, 'd'), { recursive: true });
  writeFileSync(join(root, 'a'), '1');
  writeFileSync(join(root, 'd', 'b'), '2');
  symlinkSync('/etc', join(root, 'l'));
  const s0 = inventory(root);
  assert.equal(s0.l!.t, 'l');
  writeFileSync(join(root, 'a'), '3');
  rmSync(join(root, 'd', 'b'));
  writeFileSync(join(root, 'c'), '4');
  chmodSync(join(root, 'd'), 0o700);
  assert.deepEqual(diffInv('project', s0, inventory(root)).map((x) => x.rel + ':' + x.kind).sort(), ['a:modified', 'c:added', 'd/b:deleted', 'd:modified'].sort());
  assert.throws(() => inventory(root, () => true, { entries: 2, bytes: 1 << 20 }), /too many entries/);
  assert.deepEqual(keyDiff(Buffer.from('{"a":1,"m":{}}'), Buffer.from('{"a":1,"m":{"xaibo":{"args":["x"]}}}')), { added: ['/m/xaibo/args/0'], removed: ['/m'], changed: [] });
  assert.equal(keyDiff(Buffer.from('{'), null), null);
});

test('Part C1: op records the change set and key diff; seeding and restore-s0 give the init state back', async () => {
  const w = world();
  await init(w, 'claude');
  const f = join(w.profiles, 'claude-a', 'home', '.claude', '.claude.json');
  const s0 = readFileSync(f);
  const doc = JSON.parse(s0.toString('utf8'));
  writeFileSync(f, JSON.stringify({ ...doc, mcpServers: { xaibo: { type: 'stdio', command: '/x', args: ['--registration', 'r'] } } }, null, 2) + '\n');
  writeFileSync(join(w.raw, 'claude', 'data', 'integrations', 'cli-home', 'stray.json'), '{}');
  op(w, 'add', 0, 's0');
  const rec = JSON.parse(readFileSync(join(w.raw, 'claude', 'op-add.json'), 'utf8'));
  assert.deepEqual(rec.changes.map((x: { tree: string; rel: string }) => x.tree + ':' + x.rel).sort(), ['cli-home:stray.json', 'profile:.claude/.claude.json']);
  assert.equal(rec.keys, null); // two JSON files changed: no single key diff
  seedCase(w, 'foreign');
  assert.equal(JSON.parse(readFileSync(f, 'utf8')).mcpServers.xaibo.command, '/usr/bin/true');
  assert.equal(restoreS0(w), true);
  assert.ok(readFileSync(f).equals(s0));
  assert.equal(existsSync(join(w.raw, 'claude', 'data', 'integrations', 'cli-home', 'stray.json')), false);
  assert.equal(restoreS0(w), false);
  snap(w, 'again');
  await finish(w);
  assert.equal(activePart(w), null);
});

test('review #1/#2: the live CLI refuses test overrides; a symbolic link in a checked C1 tree refuses init before any change', async () => {
  const r = spawnSync(process.execPath, [join(import.meta.dirname, 'block.ts'), 'active'], { env: { ...process.env, XAIBO_V1CQ_RAW: '/tmp/x' }, encoding: 'utf8' });
  assert.equal(r.status, 3);
  assert.match(r.stderr, /refused in the live block/);
  const w = world();
  symlinkSync('/etc/hosts', join(w.profiles, 'claude-a', 'home', '.claude', 'linked.json'));
  await assert.rejects(init(w, 'claude'), /symbolic link or special file/);
  assert.equal(existsSync(join(w.raw, 'claude', 'backup')), false);
});

test('J-Q second fix-check 3: a helper launch is journaled before it can run; a failed identity never runs it and verifies its group gone', { timeout: 60_000 }, async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'v1cq-gate-')));
  dirs.push(base);
  const j = join(base, 'a-pids.json'), marker = join(base, 'ran'), env = { PATH: '/usr/bin:/bin' };
  await assert.rejects(gated(['/usr/bin/touch', marker], { env, cwd: base, stdin: 'pipe', journal: j, ident: () => null }), /never ran/);
  const [r] = JSON.parse(readFileSync(j, 'utf8')) as Launch[];
  assert.deepEqual([r!.cmd, r!.lstart, r!.pgid === r!.pid], [['/usr/bin/touch', marker], null, true]); // the unresolved launch stays journaled
  assert.equal(existsSync(marker), false);
  assert.throws(() => process.kill(-r!.pid!, 0), /ESRCH/);
  await endOwned(j); // its group is gone: resolved
  // identified: the record (pid, group, start time) is written before "go", then the command runs
  const { child: ok } = await gated(['/usr/bin/touch', marker], { env, cwd: base, stdin: 'pipe', journal: j, ident: () => 'Tue Dec  9 02:25:47 2026' });
  await new Promise((res) => ok.on('exit', res));
  const recs = JSON.parse(readFileSync(j, 'utf8')) as Launch[];
  assert.deepEqual([recs.length, recs[1]!.pid === ok.pid, recs[1]!.lstart, existsSync(marker)], [2, true, 'Tue Dec  9 02:25:47 2026', true]);
  // a live group behind a never-identified record keeps endOwned failing (fail closed); legacy {pid, lstart} records still read
  const live = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' }), exited = new Promise((res) => live.on('exit', res));
  writeFileSync(j, JSON.stringify([{ pid: live.pid, pgid: live.pid, lstart: null }]));
  await assert.rejects(endOwned(j), /still present/);
  process.kill(-live.pid!, 'SIGKILL');
  await exited;
  await endOwned(j);
  writeFileSync(j, JSON.stringify([{ pid: live.pid, lstart: 'Tue Dec  9 02:25:47 2026' }]));
  await endOwned(j);
});

test('J-Q third fix-check 1: a group is signalled only while its leader is alive with the journaled start time; a reused id is never signalled', { timeout: 60_000 }, async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'v1cq-sig-')));
  dirs.push(base);
  const LS = 'Tue Dec  9 02:25:47 2026', j = join(base, 'a-pids.json');
  const live = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' }), exited = new Promise((res) => live.on('exit', res));
  writeFileSync(j, JSON.stringify([{ cmd: ['/bin/sleep', '30'], pid: live.pid, pgid: live.pid, lstart: LS }]));
  // the probe sees another start time: the journaled leader is gone and its id reused, so nothing is sent and recovery fails closed
  await assert.rejects(endOwned(j, () => 'Wed Dec 10 03:00:00 2026'), /never signalled by number/);
  process.kill(live.pid!, 0); // still running: no signal reached it
  await assert.rejects(endOwned(j, () => null), /never signalled by number/); // an unidentifiable leader: the same
  process.kill(live.pid!, 0);
  await endOwned(j, () => LS); // the leader identifiably ours: its group is ended and verified gone
  await exited;
  assert.throws(() => process.kill(-live.pid!, 0), /ESRCH/);
});

test('GC-2 e1: inventory never reads a credential-named file (metadata only: type, mode, size, a change marker)', () => {
  const w = world(), root = join(w.base, 'creds');
  mkdirSync(join(root, '.claude'), { recursive: true });
  mkdirSync(join(root, 'tokens'));
  const creds = ['auth.json', '.claude/.credentials.json', 'tokens/x', 'oauth_creds.json'];
  for (const f of creds) { writeFileSync(join(root, f), 'secret'); chmodSync(join(root, f), 0o000); } // a content read would fail (EACCES)
  writeFileSync(join(root, 'plain.json'), '{}');
  const s0 = inventory(root);
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  for (const f of creds) assert.deepEqual([s0[f]!.t, s0[f]!.mode, s0[f]!.size, s0[f]!.h === sha('secret')], ['f', 0, 6, false], f);
  assert.equal(s0['plain.json']!.h, sha('{}'));
  utimesSync(join(root, 'auth.json'), new Date(1000), new Date(1000)); // same size, new mtime: still seen as a change
  assert.deepEqual(diffInv('project', s0, inventory(root)).map((x) => x.rel + ':' + x.kind), ['auth.json:modified']);
});

test('GC-2 e2: restore-s0 and the final cleanup never delete a credential file or a directory holding one', async () => {
  const w = world();
  await init(w, 'claude');
  const home = join(w.profiles, 'claude-a', 'home');
  writeFileSync(join(home, '.claude', '.credentials.json'), '{}'); // added by a CLI call after S0
  mkdirSync(join(home, 'extra'));
  writeFileSync(join(home, 'extra', 'auth.json'), '{}');
  writeFileSync(join(home, 'extra', 'junk.txt'), 'x');
  writeFileSync(join(home, '.claude', 'stray.json'), '{}');
  assert.throws(() => restoreS0(w), /credential/);
  assert.deepEqual([existsSync(join(home, '.claude', '.credentials.json')), existsSync(join(home, 'extra', 'auth.json'))], [true, true]);
  assert.deepEqual([existsSync(join(home, 'extra', 'junk.txt')), existsSync(join(home, '.claude', 'stray.json'))], [false, false]); // everything else restored
  const w2 = world();
  await init(w2, 'codex');
  writeFileSync(join(w2.raw, 'codex', 'data', 'auth.json'), '{}');
  writeFileSync(join(w2.raw, 'codex', 'data', 'junk.txt'), 'x');
  assert.equal(await finish(w2), true);
  assert.deepEqual([existsSync(join(w2.raw, 'codex', 'data', 'auth.json')), existsSync(join(w2.raw, 'codex', 'data', 'junk.txt')), activePart(w2)], [true, false, null]);
});

test('GC-2 e4: the start A audit judges the complete exchange: duplicate, extra or malformed frames and a tail are invalid', () => {
  const text = JSON.stringify({ items: [{ ref: 's1' }, { ref: 's2' }] });
  const ok = [{ jsonrpc: '2.0', id: 1, result: {} }, { jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'sessions' }] } }, { jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text }] } }];
  const x = (frames: unknown[], tail = '') => qAuditOf({ frames, code: 0, signal: null, tail });
  assert.deepEqual(x(ok), { exchangeValid: true, list: true, refs: ['s1', 's2'], exit: { code: 0, signal: null } });
  for (const bad of [x([...ok, ok[2]]), x([...ok, null]), x([...ok, { jsonrpc: '2.0', id: 4, result: {} }]), x(ok, '{"jsonrpc"'), x(ok.slice(0, 2))]) assert.equal(bad.exchangeValid, false);
});

test('E1 (V1C-CL): finish measures codex-home credential entries (metadata only): unchanged -> false, an mtime change -> true', async () => {
  for (const touch of [false, true]) {
    const w = world(), auth = join(w.profiles, 'codex-a', 'home', '.codex', 'auth.json');
    writeFileSync(auth, 'secret-1');
    await init(w, 'codex');
    if (touch) utimesSync(auth, new Date(1_000_000), new Date(1_000_000)); // a sign-in refresh: same bytes, new mtime
    assert.equal(await finish(w), true);
    assert.equal(journal(w, 'codex').credentialChanged, touch);
    assert.equal(readFileSync(auth, 'utf8'), 'secret-1'); // never read for content, copied or rewritten
  }
});
