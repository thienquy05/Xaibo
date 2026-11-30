// XAIBO-PROD-636 (V1M-T05; owner-approved design .handoff/v1m-t05-design.md, D-M-06; code review fixes H1-H5, M2, M3): the
// main-owned supervisor. A lease is journaled before its watcher starts; a user is never shared; every leased user has a watcher
// holding a heartbeat pipe. Stop refuses new launches, asks the watcher to sweep, falls back to the launcher's kill (freeze then
// KILL, no grace) when the watcher does not answer, waits for every launch to end, and confirms with the launcher's own process
// verdicts, an outside ps and the persistence probes; an unknown survivor is never "stopped". A lost heartbeat or a dead watcher
// stops the user and quarantines it; takeover keeps the user out of the pool; restore sweeps before re-admitting; restart
// reconciles journaled leases first. A fake user process table stands in for the launcher (the real one: mission-exec.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSupervisor, type Held, type HoldOptions } from '../../src/main/missions/supervisor.ts';

const L = '/Library/Application Support/Xaibo/mission-exec';
const PRINCIPALS = { author: ['xaibo-author-1'], reviewer: ['xaibo-reviewer-1'], check: ['xaibo-check-1'] };
const UID: Record<string, number> = { 'xaibo-author-1': 601, 'xaibo-reviewer-1': 602, 'xaibo-check-1': 603 };
const BASE = 'com.apple.cfprefsd.xpc.agent';
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean, ms = 2_000) { const end = Date.now() + ms; while (!f() && Date.now() < end) await settle(5); return f(); }
const section = (name: string, exit: number, body: string) => 'section\t' + name + '\t' + exit + '\t' + Buffer.byteLength(body) + '\n' + body + '\n';

interface Proc { pid: number; path: string; excused?: boolean; unkillable?: boolean; ppid?: number }
interface Opts { watcher?: 'ready' | 'silent' | 'no-beat' | 'frozen'; dataDir?: string; sweepDelayMs?: number; stopDelayMs?: number; probeFail?: boolean; launchDelayMs?: number; now?: () => number }
function harness(o: Opts = {}) {
  const dataDir = o.dataDir ?? mkdtempSync(path.join(tmpdir(), 'msup-'));
  const procs: Record<string, Proc[]> = {};
  const persistent: Record<string, boolean> = {};
  const launches: { user: string; exit: () => void; pid: number; started: boolean }[] = [];
  const runs: string[][] = [];
  let leaseFileAtHold: string | null = null;
  const sweep = (user: string) => {
    procs[user] = (procs[user] ?? []).filter((p) => p.excused || p.unkillable);
    for (const l of launches.filter((x) => x.user === user && x.started && !(procs[user] ?? []).some((p) => p.pid === x.pid))) l.exit();
    return (procs[user] ?? []).filter((p) => !p.excused).length;
  };
  const hold = (file: string, args: readonly string[], ho: HoldOptions): Held => {
    try { leaseFileAtHold = readFileSync(path.join(dataDir, 'missions', 'leases.json'), 'utf8'); } catch { leaseFileAtHold = null; }
    const user = String(args[2]);
    let exited = false;
    const exit = (code = 0) => { if (!exited) { exited = true; ho.onExit(code, null); } };
    if (args.includes('watch')) {
      const mode = o.watcher ?? 'ready';
      if (mode !== 'silent') setTimeout(() => ho.onLine('ready'), 1);
      fakes.push({ args, o: ho, written: [], exit });
      const me = fakes[fakes.length - 1]!;
      return {
        write(s: string) {
          me.written.push(s);
          if (s === 'B' && (mode === 'ready' || mode === 'frozen')) setTimeout(() => ho.onLine('beat'), 1);
          if (s === 'S' && mode !== 'frozen') setTimeout(() => { const n = sweep(user); for (const p of procs[user] ?? []) if (p.excused) ho.onLine('excused\t' + p.pid); ho.onLine('swept\t' + n + '\tstop'); exit(n ? 3 : 0); }, o.sweepDelayMs ?? 2);
          return true;
        },
        end() { /* EOF */ },
      };
    }
    // a launch: its process appears (after launchDelayMs) and runs until a sweep removes it
    const pid = 900 + launches.length;
    fakes.push({ args, o: ho, written: [], exit });
    const entry = { user, pid, exit: () => exit(137), started: false };
    launches.push(entry);
    setTimeout(() => { if (!exited) { (procs[user] ??= []).push({ pid, path: '/usr/local/xaibo/claude' }); entry.started = true; } }, o.launchDelayMs ?? 0);
    return { write: () => true, end() { /* stdin closed */ } };
  };
  const fakes: { args: readonly string[]; o: HoldOptions; written: string[]; exit: (code?: number) => void }[] = [];
  const run = async (file: string, args: readonly string[]) => {
    runs.push([file, ...args]);
    if (file === '/bin/ps') {
      const user = Object.keys(UID).find((u) => String(UID[u]) === args[1])!;
      const rows = (procs[user] ?? []).map((p) => '  ' + p.pid + '     ' + (p.ppid ?? 1) + ' ' + p.path + '\n').join('');
      return { code: rows ? 0 : 1, stdout: Buffer.from(rows) };
    }
    const user = String(args[2]);
    if (args[4] === 'probe') {
      if (o.probeFail) return null;
      const uid = UID[user]!;
      const procLines = (procs[user] ?? []).map((p) => 'proc\t' + p.pid + '\t' + (p.excused ? 'excused' : 'foreign') + '\t' + p.path + '\n').join('');
      const labels = [BASE, ...(persistent[user] ? ['com.apple.lookalike'] : [])].map((l) => '\t\t0\t-\t' + l + '\n').join('');
      return { code: 0, stdout: Buffer.from('uid=' + uid + '\ngid=' + uid + '\ngroups=' + uid + ',12,61\numask=0077\n' + procLines +
        section('crontab', 1, 'crontab: no crontab for ' + user + '\n') + section('atq', 0, '') +
        section('launchd-user', 0, 'user/' + uid + ' = {\n\tservices = {\n' + labels + '\t}\n}\n') + section('launchd-gui', 113, 'Could not find domain for user gui: ' + uid + '\n')) };
    }
    if (args[4] === 'stop' || args[4] === 'kill') {
      await settle(o.stopDelayMs ?? 0);
      const n = sweep(user);
      return { code: n ? 3 : 0, stdout: Buffer.from((procs[user] ?? []).filter((p) => p.excused).map((p) => 'excused\t' + p.pid + '\n').join('') + 'swept\t' + n + '\t' + args[4] + '\n') };
    }
    throw new Error('unexpected run ' + [file, ...args].join(' '));
  };
  let n = 0;
  const lost: [string, string, boolean][] = [];
  const sup = createSupervisor({ dataDir, launcher: L, principals: PRINCIPALS, services: [BASE], hold, run, beatMs: 20, budgetMs: 5_000, readyMs: 200,
    newId: () => '00000000-0000-4000-8000-00000000000' + (++n), ...(o.now ? { now: o.now } : {}), onLost: (lease, why, contained) => lost.push([lease.id, why, contained]) });
  return { sup, fakes, runs, dataDir, lost, procs, persistent, leaseFileAtHold: () => leaseFileAtHold };
}
const ok = <T extends { ok: boolean }>(r: T) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const ran = (h: { runs: string[][] }, sub: string, id: string) => h.runs.some((r) => r.join(' ') === '/usr/bin/sudo -n -u xaibo-author-1 ' + L + ' ' + sub + ' ' + id);

test('acquire journals the lease before starting the watcher through the narrow sudo rule with an empty environment', async () => {
  const h = harness();
  assert.deepEqual(ok(await h.sup.reconcile()).value, []);
  const r = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  assert.equal(r.lease.user, 'xaibo-author-1');
  const w = h.fakes[0]!;
  assert.deepEqual(w.args, ['-n', '-u', 'xaibo-author-1', L, 'watch', r.lease.id]);
  assert.deepEqual(w.o.env, {});
  assert.ok(h.leaseFileAtHold()?.includes(r.lease.id), 'the lease was durable before the watcher started');
  assert.ok(await until(() => w.written.filter((s) => s === 'B').length >= 3), 'heartbeats flow');
  assert.equal(ok(await h.sup.stop(r.lease.id, 'done')).value.stopped, true);
});

test('a user is never shared: the second author lease is refused while the first is held, and returns after Stop', async () => {
  const h = harness();
  ok(await h.sup.reconcile());
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  assert.deepEqual(await h.sup.acquire({ runId: 'r2', slot: 0, role: 'author' }), { ok: false, code: 'no-principal' });
  ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'reviewer' }));
  assert.equal(ok(await h.sup.stop(a.lease.id, 'done')).value.stopped, true);
  ok(await h.sup.acquire({ runId: 'r2', slot: 0, role: 'author' }));
  await h.sup.stopAll('test');
});

test('no lease before reconciliation, and a malformed or future lease journal leaves the supervisor unavailable', async () => {
  const h = harness();
  assert.deepEqual(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }), { ok: false, code: 'unavailable' });
  for (const body of ['{', JSON.stringify({ schema: 2, leases: [] }), JSON.stringify({ schema: 1, leases: [{ id: 1 }] })]) {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'msup-'));
    mkdirSync(path.join(dataDir, 'missions'), { mode: 0o700 });
    writeFileSync(path.join(dataDir, 'missions', 'leases.json'), body, { mode: 0o600 });
    const g = harness({ dataDir });
    assert.deepEqual(await g.sup.reconcile(), { ok: false, code: 'unavailable' }, body);
    assert.deepEqual(await g.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }), { ok: false, code: 'unavailable' });
  }
});

test('launch: the launcher builds the argv from the contract; main passes only lease, contract id, cwd and session', async () => {
  const h = harness();
  ok(await h.sup.reconcile());
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  ok(h.sup.launch(a.lease.id, { contract: 'claude-author', cwd: '/Library/Application Support/Xaibo/missions.noindex/w1', session: '00000000-0000-4000-8000-0000000000aa', onLine() {}, onExit() {} }));
  const l = h.fakes[1]!;
  assert.deepEqual(l.args, ['-n', '-u', 'xaibo-author-1', L, 'run', a.lease.id, 'claude-author', '/Library/Application Support/Xaibo/missions.noindex/w1', '00000000-0000-4000-8000-0000000000aa']);
  assert.deepEqual(l.o.env, {});
  assert.deepEqual(h.sup.launch(a.lease.id, { contract: 'claude-author', cwd: '/w', onLine() {}, onExit() {} }), { ok: false, code: 'busy' }, 'V1M-T07 review M2: one live launch per lease');
  for (const bad of [{ contract: 'a b', cwd: '/x' }, { contract: 'c', cwd: 'relative' }, { contract: 'c', cwd: '/x', session: '../x' }, { contract: 'c', cwd: '/x\n' }, { contract: 'c', cwd: '/x', paths: ['a b'] }])
    assert.deepEqual(h.sup.launch(a.lease.id, { ...bad, onLine() {}, onExit() {} }), { ok: false, code: 'invalid' }, JSON.stringify(bad));
  assert.deepEqual(h.sup.launch('00000000-0000-4000-8000-0000000000ff', { contract: 'c', cwd: '/x', onLine() {}, onExit() {} }), { ok: false, code: 'not-found' });
  assert.equal(ok(await h.sup.stop(a.lease.id, 'done')).value.stopped, true);
  assert.deepEqual(h.sup.launch(a.lease.id, { contract: 'c', cwd: '/x', onLine() {}, onExit() {} }), { ok: false, code: 'not-found' }, 'an ended lease leaves the journal');
});

test('V1M-T07: claimed paths follow the session as launcher arguments', async () => {
  const h = harness();
  ok(await h.sup.reconcile());
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  ok(h.sup.launch(a.lease.id, { contract: 'claude-author', cwd: '/w', session: '00000000-0000-4000-8000-0000000000aa', paths: ['src/a.ts', 'lib/b.ts'], onLine() {}, onExit() {} }));
  assert.deepEqual(h.fakes[1]!.args.slice(-3), ['00000000-0000-4000-8000-0000000000aa', 'src/a.ts', 'lib/b.ts']);
  await h.sup.stopAll('test');
});

test('review H2: a launch that starts after the watcher swept is waited for and killed before Stop reports', async () => {
  const h = harness({ launchDelayMs: 60 });
  ok(await h.sup.reconcile());
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  let exited = false;
  ok(h.sup.launch(a.lease.id, { contract: 'claude-author', cwd: '/w', onLine() {}, onExit() { exited = true; } }));
  const s = ok(await h.sup.stop(a.lease.id, 'done')).value;
  assert.equal(s.stopped, true, JSON.stringify(s));
  assert.ok(exited, 'the launch ended before Stop reported');
  assert.ok(ran(h, 'kill', a.lease.id), 'the late launch was killed by the launcher');
  assert.deepEqual(h.procs['xaibo-author-1'], []);
});

test('review H2: a launch that never ends fails the stop', async () => {
  const h = harness();
  ok(await h.sup.reconcile());
  (h.sup as unknown as { budgetMs: number }).budgetMs = 300;
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  ok(h.sup.launch(a.lease.id, { contract: 'claude-author', cwd: '/w', onLine() {}, onExit() {} }));
  await settle(5);
  h.procs['xaibo-author-1']![0]!.unkillable = true;
  assert.equal(ok(await h.sup.stop(a.lease.id, 'done')).value.stopped, false);
  assert.equal(h.sup.leases()[0]?.state, 'failed');
});

test('review H1: a watcher frozen by mission code is backed by the launcher kill (freeze then KILL)', async () => {
  const h = harness({ watcher: 'frozen' });
  ok(await h.sup.reconcile());
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  h.procs['xaibo-author-1'] = [{ pid: 400, path: '/bin/sleep' }];
  const s = ok(await h.sup.stop(a.lease.id, 'done')).value;
  assert.equal(s.stopped, true);
  assert.ok(ran(h, 'kill', a.lease.id));
  assert.ok(s.elapsedMs < 5_000);
});

test('Stop confirms with the launcher\'s verdicts and an outside ps: a survivor or a daemon spoofed by ps text fails it (review H5)', async () => {
  const h = harness();
  ok(await h.sup.reconcile());
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  h.procs['xaibo-author-1'] = [{ pid: 321, path: '/usr/sbin/cfprefsd', excused: true }];
  assert.equal(ok(await h.sup.stop(a.lease.id, 'done')).value.stopped, true, 'a daemon the launcher excused');
  const b = ok(await h.sup.acquire({ runId: 'r2', slot: 0, role: 'author' }));
  h.procs['xaibo-author-1'] = [{ pid: 321, path: '/usr/sbin/cfprefsd', excused: true }, { pid: 555, path: '/usr/sbin/cfprefsd', unkillable: true }];
  const s2 = ok(await h.sup.stop(b.lease.id, 'done')).value;
  assert.equal(s2.stopped, false);
  assert.deepEqual(s2.survivors, ['/usr/sbin/cfprefsd']);
  assert.equal(h.sup.leases().find((l) => l.id === b.lease.id)?.state, 'failed');
  assert.deepEqual(await h.sup.acquire({ runId: 'r3', slot: 0, role: 'author' }), { ok: false, code: 'no-principal' }, 'quarantined');
  assert.deepEqual(await h.sup.restore('xaibo-author-1'), { ok: false, code: 'busy' }, 'the renamed payload still runs');
  h.procs['xaibo-author-1'] = [{ pid: 321, path: '/usr/sbin/cfprefsd', excused: true }]; // the owner ended it with the root fallback
  ok(await h.sup.restore('xaibo-author-1'));
  ok(await h.sup.acquire({ runId: 'r3', slot: 0, role: 'author' }));
  await h.sup.stopAll('test');
});

test('restore sweeps before re-admitting: a process hidden from the first look is killed, not trusted', async () => {
  const h = harness();
  ok(await h.sup.reconcile());
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  ok(await h.sup.takeover(a.lease.id));
  ok(await h.sup.restore('xaibo-author-1'));
  assert.ok(h.runs.some((r) => r.join(' ').endsWith(' kill restore')), 'restore ran the launcher kill');
});

test('Stop: a persistence job, a failed observation or a stop past the budget is never "stopped" (review H3)', async () => {
  const h1 = harness();
  ok(await h1.sup.reconcile());
  const a = ok(await h1.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  h1.persistent['xaibo-author-1'] = true;
  assert.equal(ok(await h1.sup.stop(a.lease.id, 'done')).value.stopped, false);
  const h2 = harness({ probeFail: true });
  ok(await h2.sup.reconcile());
  const b = ok(await h2.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  assert.equal(ok(await h2.sup.stop(b.lease.id, 'done')).value.stopped, false);
  const h3 = harness({ sweepDelayMs: 400, stopDelayMs: 400 });
  ok(await h3.sup.reconcile());
  (h3.sup as unknown as { budgetMs: number }).budgetMs = 100;
  const c = ok(await h3.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  assert.equal(ok(await h3.sup.stop(c.lease.id, 'done')).value.stopped, false, 'over budget');
});

test('a lost heartbeat or a dead watcher kills the user at once, quarantines it and reports containment', async () => {
  const h = harness({ watcher: 'no-beat' });
  ok(await h.sup.reconcile());
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  assert.ok(await until(() => h.lost.length > 0), 'heartbeat loss noticed');
  assert.deepEqual(h.lost[0], [a.lease.id, 'silent', true]);
  assert.ok(ran(h, 'kill', a.lease.id));
  assert.equal(h.sup.leases().find((l) => l.id === a.lease.id)?.state, 'failed');
  const g = harness();
  ok(await g.sup.reconcile());
  const b = ok(await g.sup.acquire({ runId: 'r1', slot: 0, role: 'reviewer' }));
  g.procs['xaibo-reviewer-1'] = [{ pid: 401, path: '/bin/sleep', unkillable: true }];
  g.fakes[0]!.exit(1);
  assert.ok(await until(() => g.lost.length > 0));
  assert.deepEqual(g.lost[0], [b.lease.id, 'watcher-exit', false], 'containment failed: the owner needs the root fallback');
});

test('review M2: the heartbeat uses a monotonic clock, so a wall-clock jump is not a lost watcher', async () => {
  let jump = 0;
  const h = harness({ now: () => Date.now() + jump });
  ok(await h.sup.reconcile());
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  jump = 3_600_000;
  await settle(150);
  assert.deepEqual(h.lost, []);
  assert.equal(ok(await h.sup.stop(a.lease.id, 'done')).value.stopped, true);
});

test('a watcher that never becomes ready fails the lease without launching anything', async () => {
  const h = harness({ watcher: 'silent' });
  ok(await h.sup.reconcile());
  assert.deepEqual(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'check' }), { ok: false, code: 'watcher' });
  assert.equal(h.fakes.length, 1);
  assert.ok(h.runs.some((r) => r.includes('kill')));
  assert.deepEqual(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'check' }), { ok: false, code: 'no-principal' }, 'quarantined');
});

test('takeover stops the lease and keeps the user out of the pool until the takeover is confirmed over', async () => {
  const h = harness();
  ok(await h.sup.reconcile());
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  ok(await h.sup.takeover(a.lease.id));
  assert.equal(h.sup.leases().find((l) => l.id === a.lease.id)?.state, 'takeover');
  assert.deepEqual(await h.sup.acquire({ runId: 'r2', slot: 0, role: 'author' }), { ok: false, code: 'no-principal' });
  h.procs['xaibo-author-1'] = [{ pid: 500, path: '/usr/local/bin/claude' }]; // the owner's takeover process runs as the user
  assert.deepEqual(await h.sup.restore('xaibo-author-1'), { ok: false, code: 'busy' });
  assert.equal(h.procs['xaibo-author-1']!.length, 1, 'a running takeover is never swept');
  h.procs['xaibo-author-1'] = [];
  ok(await h.sup.restore('xaibo-author-1'));
  ok(await h.sup.acquire({ runId: 'r2', slot: 0, role: 'author' }));
  await h.sup.stopAll('test');
});

test('restart: journaled leases are stopped through the launcher and confirmed before any new lease', async () => {
  const h = harness();
  ok(await h.sup.reconcile());
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  const g = harness({ dataDir: h.dataDir }); // main restarted: the old watcher saw EOF; the journal still says active
  const rec = ok(await g.sup.reconcile()).value;
  assert.deepEqual(rec.map((x) => [x.id, x.stopped]), [[a.lease.id, true]]);
  assert.ok(ran(g, 'kill', a.lease.id), 're-review B: restart kills (no grace) and retries');
  assert.equal(g.sup.leases().length, 0, 'ended leases leave the journal');
  ok(await g.sup.acquire({ runId: 'r2', slot: 0, role: 'author' }));
  await g.sup.stopAll('test');
  const bad = harness();
  ok(await bad.sup.reconcile());
  const b = ok(await bad.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  const g2 = harness({ dataDir: bad.dataDir });
  g2.procs['xaibo-author-1'] = [{ pid: 402, path: '/bin/sleep', unkillable: true }];
  assert.deepEqual(ok(await g2.sup.reconcile()).value.map((x) => [x.id, x.stopped]), [[b.lease.id, false]]);
  assert.equal(g2.sup.leases()[0]?.state, 'failed');
  assert.deepEqual(await g2.sup.acquire({ runId: 'r2', slot: 0, role: 'author' }), { ok: false, code: 'no-principal' });
});

test('V1M-T11 review H2/N1/N2: a blocked run gets no lease and no launch; in-flight launches are listed; stopRun reports every lease, awaiting one already stopping', async () => {
  const h = harness();
  ok(await h.sup.reconcile());
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  const W = '/Library/Application Support/Xaibo/missions.noindex/w1';
  h.sup.blockRun('r1');
  assert.equal(h.sup.blocked('r1'), true);
  assert.deepEqual(await h.sup.acquire({ runId: 'r1', slot: 1, role: 'reviewer' }), { ok: false, code: 'blocked' });
  assert.deepEqual(h.sup.launch(a.lease.id, { contract: 'claude-author', cwd: W, launch: { kind: 'attempt', id: 'A1' }, onLine() {}, onExit() {} }), { ok: false, code: 'blocked' });
  h.sup.unblockRun('r1');
  ok(h.sup.launch(a.lease.id, { contract: 'claude-author', cwd: W, launch: { kind: 'attempt', id: 'A1' }, onLine() {}, onExit() {} }));
  assert.deepEqual(h.sup.inflight('r1'), [{ kind: 'attempt', id: 'A1' }], 'marked in the same tick as the spawn');
  assert.deepEqual(h.sup.leases().map((l) => [l.id, l.runId]), [[a.lease.id, 'r1']]);
  h.sup.blockAll();
  assert.deepEqual(await h.sup.acquire({ runId: 'r2', slot: 0, role: 'reviewer' }), { ok: false, code: 'blocked' }, 'blockAll covers runs not yet known');
  h.sup.clearAll();
  const first = h.sup.stop(a.lease.id, 'monitor');
  const res = await h.sup.stopRun('r1', 'authority');
  assert.deepEqual(res.map((r) => [r.leaseId, r.runId, r.stopped]), [[a.lease.id, 'r1', true]], 'a stop already in progress is awaited, not reported as not-active');
  ok(await first);
  assert.deepEqual(h.sup.inflight('r1'), [], 'the launch ended');
  assert.deepEqual(await h.sup.stopRun('r1', 'again'), [], 'no lease left');
});

test('V1M-T11 code review M5: a takeover arriving during an end stop is refused, never turned into an end', async () => {
  const h = harness();
  ok(await h.sup.reconcile());
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  const end = h.sup.stop(a.lease.id, 'end');
  assert.deepEqual(await h.sup.takeover(a.lease.id), { ok: false, code: 'not-active' });
  ok(await end);
});


test('XAIBO-PROD-651 (V1M-T15f): launchCheck runs only a check-role lease, as its user, with the launcher check or clean argv; launch() refuses a check lease; bad ids refused', async () => {
  const h = harness();
  ok(await h.sup.reconcile());
  const c = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'check' }));
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  const snap = 'ab'.repeat(16), cmd = 'm' + 'cd'.repeat(8); // synthetic snapshot name and mission check id
  const exits: (number | null)[] = [];
  const r = h.sup.launchCheck(c.lease.id, { op: 'check', cmd, snapshot: snap, onLine: () => {}, onExit: (code) => { exits.push(code); } });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(h.fakes.at(-1)!.args, ['-n', '-u', 'xaibo-check-1', L, 'check', c.lease.id, cmd, snap]);
  assert.deepEqual(h.fakes.at(-1)!.o.env, {});
  assert.deepEqual(h.sup.launchCheck(c.lease.id, { op: 'clean', onLine: () => {}, onExit: () => {} }), { ok: false, code: 'busy' }, 'one launch per lease');
  h.fakes.at(-1)!.exit(0);
  assert.ok(await until(() => exits.length === 1));
  assert.ok(h.sup.launchCheck(c.lease.id, { op: 'clean', onLine: () => {}, onExit: () => {} }).ok);
  assert.deepEqual(h.fakes.at(-1)!.args, ['-n', '-u', 'xaibo-check-1', L, 'clean', c.lease.id]);
  h.fakes.at(-1)!.exit(0);
  const rr0 = h.sup.launchCheck(c.lease.id, { op: 'clean', target: 'old-lease-1', onLine: () => {}, onExit: () => {} });
  assert.ok(rr0.ok, 'security review M1: a stale lease scratch ' + JSON.stringify(rr0));
  assert.deepEqual(h.fakes.at(-1)!.args, ['-n', '-u', 'xaibo-check-1', L, 'clean', 'old-lease-1']);
  h.fakes.at(-1)!.exit(0);
  assert.deepEqual(h.sup.launchCheck(c.lease.id, { op: 'clean', target: '../x', onLine: () => {}, onExit: () => {} } as never), { ok: false, code: 'invalid' });
  assert.deepEqual(h.sup.launchCheck(a.lease.id, { op: 'check', cmd, snapshot: snap, onLine: () => {}, onExit: () => {} }), { ok: false, code: 'role' });
  assert.deepEqual(h.sup.launch(c.lease.id, { contract: 'claude-author', cwd: '/tmp', onLine: () => {}, onExit: () => {} }), { ok: false, code: 'role' });
  for (const bad of [{ op: 'check', cmd: 'npm test', snapshot: snap }, { op: 'check', cmd, snapshot: '../x' }, { op: 'check', cmd, snapshot: 'ABC' }, { op: 'other' }])
    assert.deepEqual(h.sup.launchCheck(c.lease.id, { ...bad, onLine: () => {}, onExit: () => {} } as never), { ok: false, code: 'invalid' }, JSON.stringify(bad));
  await h.sup.stopAll('test');
});

test('XAIBO-PROD-667 (V1M-T17b4, D-M-32 item 2): a stop whose leases.json write fails is never reported stopped; the lease stays held and its user is not reused', async () => {
  const h = harness();
  ok(await h.sup.reconcile());
  const a = ok(await h.sup.acquire({ runId: 'r1', slot: 0, role: 'author' }));
  const file = path.join(h.dataDir, 'missions', 'leases.json');
  rmSync(file);
  mkdirSync(path.join(file, 'blocker'), { recursive: true }); // the atomic rename onto a non-empty directory fails
  const r = ok(await h.sup.stop(a.lease.id, 'test'));
  assert.equal(r.value.stopped, false, 'unconfirmed: the journal does not say the lease ended');
  assert.ok(h.sup.leases().some((l) => l.id === a.lease.id && l.state === 'active'), 'still held in memory');
  assert.deepEqual(await h.sup.acquire({ runId: 'r2', slot: 0, role: 'author' }), { ok: false, code: 'no-principal' }, 'the user is not reused');
  rmSync(file, { recursive: true });
  assert.equal(ok(await h.sup.stop(a.lease.id, 'again')).value.stopped, true, 'a later stop with a working journal ends it');
  ok(await h.sup.acquire({ runId: 'r2', slot: 0, role: 'author' }));
  await h.sup.stopAll('test');
});
