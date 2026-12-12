// XAIBO-PROD-688 (V1A-T03a; review H2, M1, M2, L1): teardown targets only processes proven to belong to the PTY: the tty and the
// process group only while the shell (pid + start) still holds that tty; otherwise only identities recorded earlier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { anchored, collect, parsePs, teardown, type Snapshot } from '../../src/main/pty/teardown.ts';

const S = (rows: [number, number, string, string][]): Snapshot => new Map(rows.map(([pid, ppid, tty, start]) => [pid, { ppid, tty, start }]));
const anchor = { pid: 100, start: 'T1', tty: 'ttys007' };

test('parsePs reads pid, ppid, tty and the full lstart', () => {
  const s = parsePs('  100     1 ttys007  Mon Dec  1 10:00:00 2026\n  101   100 ttys007  Mon Dec  1 10:00:01 2026\n  bad line\n');
  assert.deepEqual(s.get(100), { ppid: 1, tty: 'ttys007', start: 'Mon Dec  1 10:00:00 2026' });
  assert.equal(s.get(101)?.ppid, 100);
  assert.equal(s.size, 2);
});

test('anchored only when the shell pid has its recorded start on the recorded tty', () => {
  assert.equal(anchored(S([[100, 1, 'ttys007', 'T1']]), anchor), true);
  assert.equal(anchored(S([[100, 1, 'ttys007', 'T9']]), anchor), false, 'pid reused');
  assert.equal(anchored(S([[100, 1, 'ttys009', 'T1']]), anchor), false);
  assert.equal(anchored(S([]), anchor), false);
});

test('anchored: every process on the tty and every descendant of the shell (also off the tty) is collected', () => {
  const k = collect(S([[100, 1, 'ttys007', 'T1'], [101, 100, 'ttys007', 'T2'], [102, 1, 'ttys007', 'T3'], [103, 101, '??', 'T4'], [200, 1, 'ttys001', 'T5']]), anchor, new Map());
  assert.deepEqual([...k.keys()].sort(), [100, 101, 102, 103]);
});

test('not anchored (shell gone, tty name reused): nothing new by tty; only earlier identities that still match, and their descendants', () => {
  const known = new Map([[101, 'T2'], [102, 'T3']]);
  const k = collect(S([[300, 1, 'ttys007', 'X1'], [101, 1, '??', 'T2'], [102, 1, '??', 'OTHER'], [104, 101, '??', 'T6']]), anchor, known);
  assert.deepEqual([...k.keys()].sort(), [101, 104]);
});

test('shell pid reused by an unrelated group leader: zero signals', async () => {
  const sent: [number, string][] = [];
  const r = await teardown({ anchor, known: new Map(), ps: () => S([[100, 1, 'ttys001', 'NEW']]), kill: (p, s) => { sent.push([p, s]); return true; }, sleep: async () => {} });
  assert.deepEqual(sent, []);
  assert.equal(r.targets, 0);
});

test('anchored teardown: HUP to the group and each target; KILL only survivors whose pid and start still match', async () => {
  const sent: [number, string][] = [];
  let tick = 0;
  const snaps = [
    S([[100, 1, 'ttys007', 'T1'], [101, 100, 'ttys007', 'T2'], [102, 1, 'ttys007', 'T3']]),
    S([[102, 1, 'ttys007', 'T3']]),
    S([[102, 1, 'ttys007', 'T3']]),
  ];
  const r = await teardown({ anchor, known: new Map(), ps: () => snaps[Math.min(tick++, snaps.length - 1)]!, kill: (p, s) => { sent.push([p, s]); return true; }, sleep: async () => {}, graceMs: 100, tickMs: 50 });
  assert.ok(sent.some(([p, s]) => p === -100 && s === 'SIGHUP'));
  for (const p of [100, 101, 102]) assert.ok(sent.some(([q, s]) => q === p && s === 'SIGHUP'), String(p));
  assert.deepEqual(sent.filter(([, s]) => s === 'SIGKILL'), [[102, 'SIGKILL']]);
  assert.equal(r.killed, 1);
});

test('a survivor whose start changed before KILL is never killed (pid reuse during the grace period)', async () => {
  const sent: [number, string][] = [];
  let tick = 0;
  const snaps = [S([[100, 1, 'ttys007', 'T1'], [102, 100, 'ttys007', 'T3']]), S([[102, 1, '??', 'REUSED']])];
  await teardown({ anchor, known: new Map(), ps: () => snaps[Math.min(tick++, 1)]!, kill: (p, s) => { sent.push([p, s]); return true; }, sleep: async () => {}, graceMs: 50, tickMs: 50 });
  assert.equal(sent.some(([p, s]) => p === 102 && s === 'SIGKILL'), false);
});

test('a HUP-ignoring process that forks during the grace period: the new child is collected and killed too', async () => {
  const sent: [number, string][] = [];
  let tick = 0;
  const snaps = [
    S([[100, 1, 'ttys007', 'T1'], [102, 100, 'ttys007', 'T3']]),
    S([[102, 1, 'ttys007', 'T3'], [105, 102, '??', 'T7']]),
    S([[102, 1, 'ttys007', 'T3'], [105, 102, '??', 'T7']]),
  ];
  await teardown({ anchor, known: new Map(), ps: () => snaps[Math.min(tick++, 2)]!, kill: (p, s) => { sent.push([p, s]); return true; }, sleep: async () => {}, graceMs: 100, tickMs: 50 });
  assert.ok(sent.some(([p, s]) => p === 105 && s === 'SIGKILL'));
});

test('ps unavailable: failed, nothing signalled, never reported as stopped', async () => {
  const sent: unknown[] = [];
  const r = await teardown({ anchor, known: new Map([[101, 'T2']]), ps: () => null, kill: (p, s) => { sent.push([p, s]); return true; }, sleep: async () => {} });
  assert.equal(r.failed, true);
  assert.deepEqual(sent, []);
});

test('code review M-b: a survivor that cannot be killed makes the teardown failed (never reported as stopped)', async () => {
  let tick = 0;
  const snaps = [S([[100, 1, 'ttys007', 'T1'], [102, 100, 'ttys007', 'T3']]), S([[102, 1, 'ttys007', 'T3']])];
  const r = await teardown({ anchor, known: new Map(), ps: () => snaps[Math.min(tick++, 1)]!, kill: (_p, s) => s === 'SIGHUP', sleep: async () => {}, graceMs: 50, tickMs: 50 });
  assert.equal(r.failed, true);
});

test('code review M-d: ps may be asynchronous', async () => {
  const sent: [number, string][] = [];
  // GA-1 a2: the KILL takes effect (the teardown re-checks after it)
  const r = await teardown({ anchor, known: new Map(), ps: async () => S(sent.some(([, s]) => s === 'SIGKILL') ? [] : [[100, 1, 'ttys007', 'T1']]), kill: (p, s) => { sent.push([p, s]); return true; }, sleep: async () => {}, graceMs: 50, tickMs: 50 });
  assert.ok(sent.some(([p]) => p === -100));
  assert.equal(r.failed, false);
});

test('GA-1 a2: a target still there with the same pid and start after an accepted SIGKILL makes the teardown failed', async () => {
  const r = await teardown({ anchor, known: new Map(), ps: () => S([[100, 1, 'ttys007', 'T1'], [102, 100, 'ttys007', 'T3']]), kill: () => true, sleep: async () => {}, graceMs: 50, tickMs: 50 });
  assert.equal(r.failed, true, 'a signal accepted is not a process stopped');
});

// XAIBO-PROD-790 (V1D-T04a; design review L5): procps (Linux) derives lstart from the boot time, which moves when the clock is stepped.
// The shell pid still on its tty with another start is then unprovable either way: no signal, and a failure (never "stopped").
test('the shell pid on its recorded tty with a shifted start: zero signals, reported failed', async () => {
  const sent: [number, string][] = [];
  const r = await teardown({ anchor, known: new Map(), ps: () => S([[100, 1, 'ttys007', 'T1+1s'], [101, 100, 'ttys007', 'T2']]), kill: (p, s) => { sent.push([p, s]); return true; }, sleep: async () => {} });
  assert.deepEqual(sent, []);
  assert.equal(r.failed, true);
});

const realPs = spawnSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,tty=,lstart='], { env: { LC_ALL: 'C' }, encoding: 'utf8' });
test('parsePs reads this machine\'s real ps (procps on Linux, BSD ps on macOS): this process and its parent', { skip: realPs.status !== 0 && '/bin/ps is denied here (Claude sandbox)' }, () => {
  const s = parsePs(realPs.stdout);
  assert.equal(s.get(process.pid)?.ppid, process.ppid);
  assert.match(s.get(process.pid)!.start, /^(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [ \d]\d \d\d:\d\d:\d\d \d{4}$/);
});
