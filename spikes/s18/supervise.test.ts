// S18-T3: process-tree stop within M20's 5 s (synthetic trees; needs /bin/ps, so run outside the command sandbox).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { backstop, same, startRun, type Proc } from './supervise.ts';

const tok = () => `s18${randomBytes(6).toString('hex')}`;
const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const sleeper = (t: string) => `exec -a ${t} /bin/sleep 60`; // a unique argv[0] for the backstop
const kill = (procs: Proc[]) => { for (const p of procs) { try { process.kill(p.pid, 'SIGKILL'); } catch { /* gone */ } } };

test('S18-T3 identity: a pid with another start time is not the tracked process', () => {
  const p = { pid: 4242, start: 'Thu Jan  1 00:00:00 2026' };
  assert.equal(same(p, [{ pid: 4242, ppid: 1, pgid: 4242, start: 'Thu Jan  1 00:00:00 2026', marked: false, command: '' }]), true);
  assert.equal(same(p, [{ pid: 4242, ppid: 1, pgid: 4242, start: 'Fri Jan  2 00:00:00 2026', marked: false, command: '' }]), false, 'a reused pid');
});

for (const [name, script, wantTermOnly] of [
  ['ordinary children and a background job', (t: string) => `(${sleeper(t)}) & (${sleeper(t)}) & wait`, true],
  ['children that ignore TERM (KILL inside the budget)', (t: string) => `trap '' TERM; (${sleeper(t)}) & (${sleeper(t)}) & wait`, false],
  ['a child in a new session and process group', (t: string) => `/usr/bin/perl -MPOSIX -e 'if (fork()==0) { POSIX::setsid(); exec { "/bin/sleep" } "${t}", 60 } sleep 60'`, true],
] as const) {
  test(`S18-T3 stop within 5 s: ${name}; an unrelated process survives`, async () => {
    const t = tok(), other = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
    const run = startRun(['/bin/sh', '-c', script(t)], `S18_RUN_${t}`);
    try {
      await settle();
      run.poll();
      assert.ok(backstop(t).length >= 1, 'the tree is running');
      const r = await run.stop();
      assert.equal(r.stopped, true, JSON.stringify(r));
      assert.ok(r.elapsedMs <= 5_000);
      assert.equal(r.termOnly, wantTermOnly);
      assert.deepEqual(backstop(t), [], 'nothing of the run is left');
      assert.equal(other.exitCode, null, 'the unrelated process still runs');
    } finally { kill(backstop(t)); other.kill('SIGKILL'); }
  });
}

test('S18-T3 limit: a grandchild that clears its environment, starts a new session and detaches at once is found by the backstop', async (ctx) => {
  const t = tok();
  const run = startRun(['/usr/bin/perl', '-MPOSIX', '-e', `if (fork()==0) { POSIX::setsid(); if (fork()==0) { %ENV = (); exec { "/bin/sleep" } "${t}", 60 } exit 0 } sleep 60`], `S18_RUN_${t}`);
  try {
    await settle();
    const r = await run.stop();
    const escaped = backstop(t);
    // either the poll caught it (stopped and nothing left) or the backstop reports it: never silently unaccounted
    assert.ok((r.stopped && escaped.length === 0) || escaped.length === 1, JSON.stringify({ r, escaped: escaped.length }));
    ctx.diagnostic(`detached grandchild: ${escaped.length ? 'escaped the poll, found by the backstop' : 'caught by the poll'}`);
  } finally { kill(backstop(t)); }
});
