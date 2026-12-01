// S18-T3 as the disposable user: a run started as xaibo-s18 is stopped by signalling every process of that user (kill -1 run
// as that user), so a grandchild that clears its environment, starts a new session and detaches cannot escape. Needs the
// owner's narrow sudoers rule (run as xaibo-s18 without a password) and /bin/ps: run outside the command sandbox. Skipped
// when the rule is absent. Spike code, never imported by src/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { psLines } from './ps.ts';

const U = 'xaibo-s18';
const as = (argv: string[]) => spawnSync('/usr/bin/sudo', ['-n', '-u', U, ...argv], { cwd: '/', encoding: 'utf8' });
const ruled = as(['/usr/bin/true']).status === 0;
const DAEMONS = new Set(['/usr/sbin/distnoted', '/usr/sbin/cfprefsd', '/usr/libexec/secd', '/usr/libexec/trustd', '/usr/libexec/lsd']); // launchd's per-user daemons
const userProcs = () => { const r = spawnSync('/bin/ps', ['-U', U, '-o', 'ppid=,comm=,command='], { encoding: 'utf8' }); return psLines(r).filter((l) => { const t = l.trim().split(/\s+/); return t.length >= 2 && !(t[0] === '1' && DAEMONS.has(t[1]!)); }); };
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('S18-T3 as xaibo-s18: the detached, env-cleared, new-session grandchild is stopped with the whole user within 5 s; the owner\'s process survives', { skip: !ruled && 'no sudoers rule for xaibo-s18' }, async () => {
  const t = `s18${randomBytes(6).toString('hex')}`;
  const other = spawn('/bin/sleep', ['60'], { stdio: 'ignore' }); // an unrelated process of the owner
  const leader = spawn('/usr/bin/sudo', ['-n', '-u', U, '/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', '/usr/bin/perl', '-MPOSIX', '-e',
    `if (fork()==0) { POSIX::setsid(); if (fork()==0) { %ENV = (); exec { "/bin/sleep" } "${t}", 60 } exit 0 } exec { "/bin/sleep" } "${t}", 60`], { cwd: '/', stdio: 'ignore' });
  try {
    await settle(600);
    assert.ok(userProcs().filter((l) => l.includes(t)).length >= 2, 'leader and the detached grandchild run as the user');
    const t0 = performance.now();
    as(['/bin/kill', '-TERM', '-1']);
    for (let i = 0; i < 80 && userProcs().length; i++) await settle(25);
    if (userProcs().length) as(['/bin/kill', '-KILL', '-1']);
    for (let i = 0; i < 80 && userProcs().length; i++) await settle(25);
    const elapsed = performance.now() - t0;
    assert.deepEqual(userProcs(), [], 'nothing of the user is left');
    assert.ok(elapsed <= 5_000, 'within M20\'s 5 s');
    assert.equal(other.exitCode, null, "the owner's unrelated process still runs");
  } finally { as(['/bin/kill', '-KILL', '-1']); other.kill('SIGKILL'); leader.kill('SIGKILL'); }
});
