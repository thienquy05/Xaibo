// XAIBO-PROD-651 (V1M-T15f; design .handoff/v1m-t15f-design.md v2 and its security review): mission check lines (owner-installed
// check-exe/check-cmd pairs with ids derived from their own fields, installed by a complete draft, never appended), the run's check
// digest, and main's production check runner: bound digests re-checked before every launch, acquire -> check -> clean inside the
// lease -> lease stop -> scratch absent, every wait bounded, a launcher refusal never counted as a denial. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { checkIds, checkPair, infraDigest, installProblem, matchPair, pairDigest, runCheckDigest, splitConfig } from '../../src/service/missions/checks.ts';
import { CANARIES, createCheckRunner, readContainment, resolveTool, secureChain } from '../../src/main/missions/checks.ts';
import { CONTROLS } from '../../src/service/missions/containment.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../helpers/tmp.ts';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const K = { executable: 'node', args: ['--test', 'test/a.test.mjs'], cwd: '.', timeoutSec: 60 };
const EXE = '/usr/local/bin/node'; // the real path main resolved for the bare name
const S = 'e'.repeat(64);
const BASE = 'root\t/x.noindex\nsandbox-exec\t/usr/bin/sandbox-exec\t' + 'a'.repeat(64) + '\ncheck-exe\tc-ls\t/bin/ls\t' + 'b'.repeat(64) + '\t/bin\ncheck-cmd\tcanary-run\tc-ls\t.\t.\n';

test('installProblem: a bare name is installable; any path (inside the repository or absolute) is not; control characters and over 40 arguments refused (T09 M4)', () => {
  assert.equal(installProblem(K), null);
  assert.equal(installProblem({ ...K, executable: 'npm' }), null);
  assert.equal(installProblem({ ...K, executable: 'scripts/test.sh' }), 'repo-executable');
  assert.equal(installProblem({ ...K, executable: '/usr/local/bin/node' }), 'repo-executable');
  assert.equal(installProblem({ ...K, executable: '..' }), 'bad-executable');
  assert.equal(installProblem({ ...K, cwd: '../x' }), 'bad-cwd');
  assert.equal(installProblem({ ...K, args: ['a\tb'] }), 'control-char');
  assert.equal(installProblem({ ...K, cwd: 'x\ny' }), 'control-char');
  assert.equal(installProblem({ ...K, args: Array.from({ length: 41 }, () => 'a') }), 'too-many-args');
});

test('checkPair: ids derived from the Check (exe from its name, cmd from name, cwd and args), the resolved real path and hash in the exe line, execdir = its folder', () => {
  const ids = checkIds(K);
  assert.match(ids.exe, /^x[0-9a-f]{16}$/);
  assert.match(ids.cmd, /^m[0-9a-f]{16}$/);
  assert.equal(ids.exe, 'x' + sha('exe\0node').slice(0, 16));
  assert.equal(ids.cmd, 'm' + sha(JSON.stringify([K.executable, K.cwd, K.args])).slice(0, 16));
  const p = checkPair(K, EXE, S);
  assert.equal(p.exe, ['check-exe', ids.exe, EXE, S, '/usr/local/bin'].join('\t'));
  assert.equal(p.cmd, ['check-cmd', ids.cmd, ids.exe, '.', '--test', 'test/a.test.mjs'].join('\t'));
  assert.equal(checkPair({ ...K, args: [] }, EXE, S).cmd.split('\t').length, 4, 'no trailing tab without arguments');
  assert.notEqual(checkIds({ ...K, args: ['--test'] }).cmd, ids.cmd);
  assert.equal(pairDigest(p), sha(p.cmd + '\n' + p.exe));
});

test('splitConfig: valid mission pairs are removed (base equals the draft) and indexed; malformed, duplicate, orphan-cmd and over-cap lines are problems (a line for other arguments is caught by matchPair)', () => {
  const p = checkPair(K, EXE, S), q = checkPair({ ...K, args: ['--test'] }, EXE, S);
  const text = BASE + p.exe + '\n' + p.cmd + '\n' + q.cmd + '\n';
  const s = splitConfig(text);
  assert.equal(s.problem, null);
  assert.equal(s.base, BASE);
  assert.deepEqual(s.pairs.get(checkIds(K).cmd), p);
  assert.equal(s.pairs.size, 2);
  const bad = (t: string) => splitConfig(t).problem;
  assert.equal(matchPair(K, [{ cmd: p.cmd.replace('test/a', 'test/b'), exe: p.exe }]), null, 'args changed under the same id never match');
  assert.ok(bad(BASE + p.exe + '\n' + p.cmd.replace('\t.\t', '\t/abs\t') + '\n'), 'an absolute cwd');
  assert.ok(bad(BASE + p.exe.replace('/usr/local/bin\n', '/\n') + '\n' + p.cmd + '\n') || bad(BASE + p.exe.replace(/\t\/usr\/local\/bin$/, '\t/') + '\n' + p.cmd + '\n'), 'execdir must be the folder');
  assert.ok(bad(BASE + p.cmd + '\n'), 'a cmd without its exe line');
  assert.ok(bad(BASE + p.exe + '\n' + p.cmd + '\n' + p.cmd + '\n'), 'duplicate id');
  assert.ok(bad(BASE + p.exe.replace(S, 'zz') + '\n' + p.cmd + '\n'), 'sha not 64 hex');
  const many = Array.from({ length: 32 }, (_, i) => checkPair({ ...K, args: [String(i)] }, EXE, S));
  assert.equal(bad(BASE + p.exe + '\n' + many.map((x) => x.cmd).join('\n') + '\n'), 'capacity', 'canary cmd + 32 > 32 check-cmd lines');
  assert.equal(splitConfig(BASE).pairs.size, 0);
});

test('infraDigest: the check-section lines that are not mission lines, in order; matchPair re-parses the pair and matches (executable, cwd, args) exactly; runCheckDigest binds infra and sorted pair digests', () => {
  const p = checkPair(K, EXE, S);
  const withMission = BASE + p.exe + '\n' + p.cmd + '\n';
  assert.equal(infraDigest(withMission), infraDigest(BASE), 'mission lines are not infra');
  assert.notEqual(infraDigest(BASE), infraDigest(BASE.replace('canary-run', 'canary-xx')));
  assert.deepEqual(matchPair(K, [p]), p);
  assert.equal(matchPair({ ...K, cwd: 'src' }, [p]), null);
  assert.equal(matchPair({ ...K, executable: 'deno' }, [p]), null, 'L2: a pair for another name never matches');
  assert.equal(matchPair(K, [{ cmd: p.cmd, exe: p.exe.replace(EXE, '/opt/node') }]), null, 'the exe line folder must be its path folder');
  assert.notEqual(pairDigest(checkPair(K, '/opt/bin/node', S)), pairDigest(p), 'the resolved path is bound through the digest');
  const q = checkPair({ ...K, args: [] }, EXE, S);
  assert.equal(runCheckDigest('i', [p, q]), runCheckDigest('i', [q, p]), 'order independent');
  assert.notEqual(runCheckDigest('i', [p]), runCheckDigest('j', [p]));
  assert.notEqual(runCheckDigest('i', [p]), runCheckDigest('i', [checkPair(K, EXE, 'f'.repeat(64))]), 'a new executable hash changes the binding');
});

test('secureChain: a root-owned chain with no links and nothing group/world writable; setuid/setgid files, "/" as the folder and paths under the mission root refused (review L1)', () => {
  const st = (o: Partial<{ uid: number; mode: number; link: boolean; dir: boolean }> = {}) => ({ uid: o.uid ?? 0, mode: o.mode ?? (o.dir === false ? 0o100755 : 0o040755), isSymbolicLink: () => o.link === true, isFile: () => o.dir === false, isDirectory: () => o.dir !== false });
  const table: Record<string, ReturnType<typeof st>> = { '/': st(), '/usr': st(), '/usr/local': st(), '/usr/local/bin': st(), '/usr/local/bin/node': st({ dir: false }) };
  const lstat = (p: string) => table[p] ?? null;
  const root = '/Library/Application Support/Xaibo/missions.noindex';
  assert.equal(secureChain('/usr/local/bin/node', lstat, root), true);
  table['/usr/local/bin/node'] = st({ dir: false, mode: 0o104755 });
  assert.equal(secureChain('/usr/local/bin/node', lstat, root), false, 'setuid');
  table['/usr/local/bin/node'] = st({ dir: false, uid: 501 });
  assert.equal(secureChain('/usr/local/bin/node', lstat, root), false, 'not root-owned');
  table['/usr/local/bin/node'] = st({ dir: false });
  table['/usr/local'] = st({ mode: 0o040775 });
  assert.equal(secureChain('/usr/local/bin/node', lstat, root), false, 'a group-writable folder above');
  table['/usr/local'] = st({ link: true });
  assert.equal(secureChain('/usr/local/bin/node', lstat, root), false, 'a link in the chain');
  table['/usr/local'] = st();
  table['/node'] = st({ dir: false });
  assert.equal(secureChain('/node', lstat, root), false, 'the folder is /');
  assert.equal(secureChain(root + '/w/node', () => st({ dir: false }), root), false, 'under the mission root');
  assert.equal(secureChain('/nope/x', lstat, root), false);
  // XAIBO-PROD-654 (V1M-T15i, D-M-18): an allow ACL on the file or any folder of its chain refuses (the launcher refuses them)
  const fresh: Record<string, ReturnType<typeof st>> = { '/usr/local/bin/node': st({ dir: false }), '/usr/local/bin': st(), '/usr/local': st(), '/usr': st(), '/': st() };
  const lstatOk = (p: string) => fresh[p] ?? null;
  const acl = (on: string) => (p: string) => p === on;
  assert.equal(secureChain('/usr/local/bin/node', lstatOk, root, acl('none')), true);
  assert.equal(secureChain('/usr/local/bin/node', lstatOk, root, acl('/usr/local/bin/node')), false, 'an ACL on the file');
  assert.equal(secureChain('/usr/local/bin/node', lstatOk, root, acl('/usr/local')), false, 'an ACL on a folder above');
});

test('readContainment: a record of the exact shape or null (absent, malformed, extra keys)', () => {
  const dir = tempDir('xct-');
  assert.equal(readContainment(dir), null);
  mkdirSync(join(dir, 'missions'), { recursive: true });
  const rec = { profileSha: 'a'.repeat(64), sandboxExecSha: 'b'.repeat(64), launcherSha: 'c'.repeat(64), macosBuild: '27C55', at: 1, positive: true, controls: CONTROLS.map((name) => ({ name, denied: true, inverseAllowed: true })) };
  writeFileSync(join(dir, 'missions', 'containment.json'), JSON.stringify(rec));
  assert.deepEqual(readContainment(dir), rec);
  for (const bad of ['{', JSON.stringify({ ...rec, extra: 1 }), JSON.stringify({ ...rec, profileSha: 'x' }), JSON.stringify({ ...rec, controls: 'all' })]) {
    writeFileSync(join(dir, 'missions', 'containment.json'), bad);
    assert.equal(readContainment(dir), null, bad.slice(0, 40));
  }
});

test('CANARIES: canary-run must run (positive), canary-write and canary-read must be denied', () => {
  assert.deepEqual(CANARIES, [{ id: 'canary-run', timeoutSec: 10, expect: 'run' }, { id: 'canary-write', timeoutSec: 10 }, { id: 'canary-read', timeoutSec: 10 }]);
});

// --- the runner ---
const ROOT = '/Library/Application Support/Xaibo/missions.noindex';
const SNAPNAME = 'ab'.repeat(16); // a synthetic freeze name (32 lowercase hex)
const SNAP = ROOT + '/snapshots/' + SNAPNAME;
type Exit = { code: number | null; signal: string | null; lines?: string[]; delayMs?: number; never?: boolean };
function rig(o: { check?: Exit; clean?: Exit; acquire?: 'fail'; acquireDelayMs?: number; throwOn?: 'check' | 'clean'; stop?: { stopped: boolean; survivors: string[] } | 'fail'; scratchLeft?: boolean; config?: string; stale?: Map<string, string>; user?: string } = {}) {
  const calls: string[] = [];
  let leaseN = 0;
  const p = checkPair(K, EXE, S);
  const config = { v: o.config ?? BASE + p.exe + '\n' + p.cmd + '\n' };
  const bound = { infra: infraDigest(BASE), pairs: { [checkIds(K).cmd]: pairDigest(p) } };
  const sup = {
    async acquire(c: { runId: string; slot: number; role: string }) {
      calls.push('acquire:' + c.role + ':' + c.runId);
      if (o.acquireDelayMs) await new Promise((r) => setTimeout(r, o.acquireDelayMs));
      return o.acquire === 'fail' ? { ok: false as const, code: 'no-principal' } : { ok: true as const, lease: { id: 'L' + (++leaseN), user: o.user ?? 'xaibo-check-1', role: 'check', runId: c.runId, slot: 0, state: 'active', at: 1 } };
    },
    launchCheck(id: string, c: { op: 'check' | 'clean'; cmd?: string; snapshot?: string; target?: string; onLine: (l: string) => void; onExit: (code: number | null, signal: string | null) => void }) {
      calls.push(c.op + ':' + id + (c.op === 'check' ? ':' + c.cmd + ':' + c.snapshot : c.target ? ':' + c.target : ''));
      if (o.throwOn === c.op) throw new Error('EAGAIN');
      const e = (c.op === 'check' ? o.check : o.clean) ?? { code: 0, signal: null };
      if (!e.never) setTimeout(() => { for (const l of e.lines ?? []) c.onLine(l); c.onExit(e.code, e.signal); }, e.delayMs ?? 1);
      return { ok: true as const, value: { held: { write: () => true, end() {}, pid: 77 } } };
    },
    async stop(id: string) { calls.push('stop:' + id); return o.stop === 'fail' ? { ok: false as const, code: 'not-active' } : { ok: true as const, value: { stopped: true, elapsedMs: 5, survivors: [], ...(o.stop ?? {}) } }; },
  };
  const exists = (p2: string) => { calls.push('lstat:' + p2); return o.scratchLeft === true; };
  const run = createCheckRunner({ supervisor: sup as never, root: ROOT, runId: 'run-1', bound, readConfig: () => config.v, exists, graceMs: 50, cleanMs: 200, acquireMs: 50, stale: o.stale ?? new Map() }); // code review L2: no set shared between tests
  return { run, calls, config, p, script: o };
}
const MID = checkIds(K).cmd;

test('runner: acquire -> check -> clean inside the lease -> stop -> scratch absent; output kept; exit 0 is a clean pass (review M1)', async () => {
  const r = rig({ check: { code: 0, signal: null, lines: ['ok 1', 'ok 2'] } });
  const out = await r.run({ id: MID, snapshotDir: SNAP, timeoutMs: 5_000 });
  assert.deepEqual(r.calls, ['acquire:check:run-1', 'check:L1:' + MID + ':' + SNAPNAME, 'clean:L1', 'stop:L1', 'lstat:' + ROOT + '/scratch/L1']);
  assert.deepEqual(out, { exit: 0, signal: null, timedOut: false, output: 'ok 1\nok 2', cut: false, cleaned: true, stopped: true, refused: false, denied: false });
});

test('runner: invalid id, snapshot path or timeout and a changed binding are refused before any lease (review M3)', async () => {
  for (const c of [{ id: 'npm test', snapshotDir: SNAP, timeoutMs: 1000 }, { id: MID, snapshotDir: ROOT + '/snapshots/../x', timeoutMs: 1000 }, { id: MID, snapshotDir: '/tmp/' + SNAPNAME, timeoutMs: 1000 },
    { id: MID, snapshotDir: SNAP, timeoutMs: 0 }, { id: 'm' + '0'.repeat(16), snapshotDir: SNAP, timeoutMs: 1000 }]) {
    const r = rig();
    const out = await r.run(c);
    assert.equal(out.refused, true, JSON.stringify(c));
    assert.deepEqual(r.calls, [], 'no lease: ' + JSON.stringify(c));
  }
  const changed = rig();
  changed.config.v = changed.config.v.replace('test/a.test.mjs', 'test/b.test.mjs');
  assert.equal((await changed.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 })).refused, true, 'a changed line under the id');
  const infra = rig();
  infra.config.v = infra.config.v.replace('canary-run\tc-ls\t.\t.', 'canary-run\tc-ls\t.\t/');
  assert.equal((await infra.run({ id: 'canary-run', snapshotDir: SNAP, timeoutMs: 1000 })).refused, true, 'a changed canary changes the infra digest');
  assert.deepEqual(infra.calls, []);
  const gone = rig();
  gone.config.v = null as never;
  assert.equal((await gone.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 })).refused, true);
});

test('runner: a launcher refusal (exit 2, no output or "refused exec") is refused and never denied; a sandbox EPERM with a non-zero exit is denied (review H1, L5)', async () => {
  const a = await rig({ check: { code: 2, signal: null } }).run({ id: 'canary-write', snapshotDir: SNAP, timeoutMs: 1000 });
  assert.equal(a.refused, true); assert.equal(a.denied, false);
  const b = await rig({ check: { code: 2, signal: null, lines: ['refused exec'] } }).run({ id: 'canary-write', snapshotDir: SNAP, timeoutMs: 1000 });
  assert.equal(b.refused, true); assert.equal(b.denied, false);
  const c = await rig({ check: { code: 1, signal: null, lines: ['mktemp: mkstemp failed on /private/tmp/xaibo-canary.Ab12: Operation not permitted'] } }).run({ id: 'canary-write', snapshotDir: SNAP, timeoutMs: 1000 }); // privacy-scan:allow the fixed macOS temp folder
  assert.equal(c.refused, false); assert.equal(c.denied, true);
  const d = await rig({ check: { code: 1, signal: null, lines: ['ls: /Users: Permission denied'] } }).run({ id: 'canary-read', snapshotDir: SNAP, timeoutMs: 1000 });
  assert.equal(d.denied, false, 'a file-permission failure is not a sandbox denial');
  const e = await rig({ check: { code: null, signal: 'SIGKILL', lines: ['Operation not permitted'] } }).run({ id: 'canary-read', snapshotDir: SNAP, timeoutMs: 1000 });
  assert.equal(e.denied, false, 'a signal is never a denial');
});

test('runner: a timeout stops the lease, waits a bounded grace and returns timed out; a check that never exits cannot hang the runner (review M2)', { timeout: 5_000 }, async () => {
  const r = rig({ check: { code: null, signal: null, never: true } });
  const out = await r.run({ id: MID, snapshotDir: SNAP, timeoutMs: 30 });
  assert.equal(out.timedOut, true);
  assert.equal(out.cleaned, false, 'no clean after a timeout (the lease is gone)');
  assert.ok(r.calls.includes('stop:L1'));
  assert.ok(!r.calls.includes('clean:L1'));
});

test('runner: a failed or unconfirmed stop, a failed clean, a clean that never ends and a scratch left behind are reported, never a clean result', { timeout: 5_000 }, async () => {
  assert.equal((await rig({ stop: { stopped: false, survivors: ['/tmp/x'] } }).run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 })).stopped, false);
  assert.equal((await rig({ stop: 'fail' }).run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 })).stopped, false);
  assert.equal((await rig({ clean: { code: 2, signal: null } }).run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 })).cleaned, false);
  const hung = rig({ clean: { code: null, signal: null, never: true } });
  const h = await hung.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 });
  assert.equal(h.cleaned, false);
  assert.ok(hung.calls.includes('stop:L1'), 'the lease is still stopped');
  assert.equal((await rig({ scratchLeft: true }).run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 })).cleaned, false, 'a survivor re-created the scratch');
  const noLease = rig({ acquire: 'fail' });
  const n = await noLease.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 });
  assert.equal(n.refused, true);
  assert.deepEqual(noLease.calls, ['acquire:check:run-1']);
});

test('runner: output is capped at 64 KiB and flagged as cut (ceiling checkOutputChars)', async () => {
  const line = 'x'.repeat(1000);
  const out = await rig({ check: { code: 0, signal: null, lines: Array.from({ length: 80 }, () => line) } }).run({ id: MID, snapshotDir: SNAP, timeoutMs: 5_000 });
  assert.equal(out.cut, true);
  assert.ok(out.output.length <= 64 * 1024);
});

test('XAIBO-PROD-651 code review M2: a launch that throws never leaks the lease (check -> refused and stopped; clean -> not cleaned, still stopped)', async () => {
  const a = rig({ throwOn: 'check' });
  const ra = await a.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 });
  assert.equal(ra.refused, true);
  assert.ok(a.calls.includes('stop:L1'));
  const b = rig({ throwOn: 'clean' });
  const rb = await b.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 });
  assert.equal(rb.cleaned, false);
  assert.ok(b.calls.includes('stop:L1'));
});

test('XAIBO-PROD-651 code review M3: an acquire that resolves after the timeout is refused and its lease is stopped when it arrives', { timeout: 5_000 }, async () => {
  const r = rig({ acquireDelayMs: 120 });
  assert.equal((await r.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 })).refused, true);
  await new Promise((res) => setTimeout(res, 250));
  assert.ok(r.calls.includes('stop:L1'), JSON.stringify(r.calls));
  assert.ok(!r.calls.some((c) => c.startsWith('check:')));
});

test('XAIBO-PROD-651 review L1 (both): an EPERM from sandbox-exec itself (sandbox_apply, execvp) is never a denial', async () => {
  for (const line of ['sandbox-exec: sandbox_apply: Operation not permitted', "sandbox-exec: execvp() of '/usr/bin/mktemp' failed: Operation not permitted"]) {
    const r = await rig({ check: { code: 71, signal: null, lines: [line] } }).run({ id: 'canary-write', snapshotDir: SNAP, timeoutMs: 1000 });
    assert.equal(r.denied, false, line);
  }
});

test('XAIBO-PROD-651 security review M1: a timed-out lease scratch is cleaned at the start of the next check lease and confirmed gone', { timeout: 5_000 }, async () => {
  const r = rig({ check: { code: null, signal: null, never: true } });
  assert.equal((await r.run({ id: MID, snapshotDir: SNAP, timeoutMs: 30 })).timedOut, true);
  r.script.check = { code: 0, signal: null };
  r.calls.length = 0;
  const out = await r.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 });
  assert.deepEqual(r.calls.slice(0, 3), ['acquire:check:run-1', 'clean:L2:L1', 'lstat:' + ROOT + '/scratch/L1']);
  assert.equal(out.cleaned, true);
  r.calls.length = 0;
  await r.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 });
  assert.ok(!r.calls.some((c) => c.endsWith(':L1') && c.startsWith('clean:')), 'once gone, never cleaned again');
});

test('XAIBO-PROD-651 code review L8: resolveTool falls through an insecure folder to a secure copy; with none secure it returns the first so the owner sees not-secure', () => {
  const have = new Set(['/usr/local/bin/node', '/usr/bin/node']);
  const exists = (p: string) => have.has(p);
  assert.equal(resolveTool('node', exists, (p) => p, (p) => p === '/usr/bin/node'), '/usr/bin/node');
  assert.equal(resolveTool('node', exists, (p) => p, () => false), '/usr/local/bin/node');
  assert.equal(resolveTool('../x', exists, (p) => p, () => true), null);
  assert.equal(resolveTool('deno', exists, (p) => p, () => true), null);
});

// XAIBO-PROD-658 (V1M-T16c): the setup page's containment line: names and a time only (never hashes or paths)
test('XAIBO-PROD-658: containmentSummary: none without a record; current when it matches this Mac; stale otherwise', async () => {
  const m = await import('../../src/main/missions/checks.ts') as Record<string, unknown>;
  const summary = m.containmentSummary as (r: unknown, c: unknown) => unknown;
  assert.equal(typeof summary, 'function');
  const rec = { profileSha: 'a'.repeat(64), sandboxExecSha: 'b'.repeat(64), launcherSha: 'c'.repeat(64), macosBuild: '27C55', at: 1, positive: true, controls: CONTROLS.map((name) => ({ name, denied: true, inverseAllowed: true })) };
  const cur = { profileSha: 'a'.repeat(64), sandboxExecSha: 'b'.repeat(64), launcherSha: 'c'.repeat(64), macosBuild: '27C55' };
  assert.deepEqual(summary(null, cur), { containment: 'none', containmentAt: null });
  assert.deepEqual(summary(rec, cur), { containment: 'current', containmentAt: 1 });
  assert.deepEqual(summary(rec, { ...cur, macosBuild: '28A1' }), { containment: 'stale', containmentAt: 1 });
  assert.deepEqual(summary(rec, null), { containment: 'stale', containmentAt: 1 });
});

test('XAIBO-PROD-666 ceiling staleScratch: a timed-out lease\'s scratch is cleaned by the next runner sharing the set (a runner lives for one verification)', { timeout: 5_000 }, async () => {
  const stale = new Map<string, string>();
  const a = rig({ check: { code: null, signal: null, never: true }, stale });
  assert.equal((await a.run({ id: MID, snapshotDir: SNAP, timeoutMs: 30 })).timedOut, true);
  assert.deepEqual([...stale], [['L1', 'xaibo-check-1']], 'kept with its owner (only that user can remove it)');
  const b = rig({ stale });
  const out = await b.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 });
  assert.ok(b.calls.indexOf('clean:L1:L1') >= 0 && b.calls.indexOf('clean:L1:L1') < b.calls.indexOf('check:L1:' + MID + ':' + SNAPNAME), b.calls.join());
  assert.equal(out.refused, false);
  assert.equal(stale.size, 0, 'gone once lstat says so');
});

const owned = (n: number, user: string) => new Map(Array.from({ length: n }, (_, i): [string, string] => ['old-' + user + '-' + i, user]));

test('XAIBO-PROD-666 ceiling staleScratch: with the lease user\'s folders full after the sweep, the check is refused, nothing runs and the lease is stopped', { timeout: 5_000 }, async () => {
  const stale = owned(64, 'xaibo-check-1');
  const r2 = rig({ scratchLeft: true, stale });
  const out = await r2.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 });
  assert.equal(out.refused, true);
  assert.ok(!r2.calls.some((c) => c.startsWith('check:')), r2.calls.join());
  assert.ok(r2.calls.includes('stop:L1'));
  assert.equal(stale.size, 64);
  const s63 = owned(63, 'xaibo-check-1');
  const t2 = rig({ check: { code: null, signal: null, never: true }, stale: s63, scratchLeft: true });
  assert.equal((await t2.run({ id: MID, snapshotDir: SNAP, timeoutMs: 30 })).timedOut, true);
  assert.equal(s63.size, 64, 'a timeout always records its folder');
});

test('XAIBO-PROD-666 code and security review M: another check user\'s folders are never cleaned by this lease and never block it (the launcher cleans only its own user\'s scratch)', { timeout: 5_000 }, async () => {
  const stale = owned(64, 'xaibo-check-2');
  const r1 = rig({ scratchLeft: true, stale });
  const out = await r1.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 });
  assert.equal(out.refused, false, 'check-1 runs although check-2 has 64 folders');
  assert.ok(!r1.calls.some((c) => c.startsWith('clean:L1:old-')), r1.calls.join());
  assert.equal(stale.size, 64);
  const r2 = rig({ scratchLeft: true, stale, user: 'xaibo-check-2' });
  assert.equal((await r2.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 })).refused, true, 'check-2 is refused by its own backlog');
  assert.equal(r2.calls.filter((c) => c.startsWith('clean:L1:old-')).length, 64, 'its own folders are tried first');
});

test('XAIBO-PROD-666 re-review L1: the stale sweep stops at the first clean that fails or hangs, so a backlog costs at most one clean wait', { timeout: 5_000 }, async () => {
  const hung = rig({ clean: { code: null, signal: null, never: true }, stale: owned(3, 'xaibo-check-1') });
  await hung.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 });
  assert.equal(hung.calls.filter((c) => c.startsWith('clean:L1:old-')).length, 1, hung.calls.join());
  const failing = rig({ clean: { code: 1, signal: null }, stale: owned(3, 'xaibo-check-1') });
  await failing.run({ id: MID, snapshotDir: SNAP, timeoutMs: 1000 });
  assert.equal(failing.calls.filter((c) => c.startsWith('clean:L1:old-')).length, 1, failing.calls.join());
});
