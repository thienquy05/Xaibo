// V1B-S8-T1 S-tests for collect.ts waitsup (r4-1/r5-1): fail closed on damaged or over-cap registration records and on a
// live pid that cannot be identified; pass for a gone pid or a validly reused one. Needs ps(1) for other processes, so it
// runs under npm run spike:test:unsandboxed. Synthetic temp dirs only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = (env: Record<string, string>, ...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, 'collect.ts'), ...args], { env: { ...process.env, XAIBO_S8_WAIT_MS: '500', ...env }, encoding: 'utf8' });

test('r4-1/r5-1: waitsup fails closed on damaged records and unidentifiable live pids; a gone or validly reused pid passes', () => {
  const root = mkdtempSync(join(tmpdir(), 's8w-')), profiles = join(root, 'profiles');
  const env = { XAIBO_S8_RAW: join(root, 'raw'), XAIBO_S8_PROFILES: profiles, XAIBO_S8_EVIDENCE: join(root, 'e.json') };
  const p = join(profiles, 'claude-a');
  mkdirSync(p, { recursive: true });
  writeFileSync(join(p, '.xaibo-temp-profile'), '');
  assert.equal(cli(env, 'waitsup', 'claude', 'a').status, 0, 'no registration: nothing was launched');
  writeFileSync(join(p, 'pids'), 'garbage-without-tab\n');
  assert.equal(cli(env, 'waitsup', 'claude', 'a').status, 1, 'an unparseable record counts as running');
  writeFileSync(join(p, 'pids'), '999999\tMon Jan  1 00:00:00 2001\n');
  assert.equal(cli(env, 'waitsup', 'claude', 'a').status, 0, 'a gone pid is gone');
  writeFileSync(join(p, 'pids'), process.pid + '\tnot-a-start-time\n');
  assert.equal(cli(env, 'waitsup', 'claude', 'a').status, 1, 'a live pid with a malformed start time is unknown: running');
  writeFileSync(join(p, 'pids'), process.pid + '\tMon Jan  1 00:00:00 2001\n');
  assert.equal(cli(env, 'waitsup', 'claude', 'a').status, 0, 'a live pid whose valid start time differs was reused');
  for (const bad of ['Mon Jan 99 99:99:99 2001', 'Mon Jan  1 00:00:00 2001xyz', 'Abc Def  1 00:00:00 2001']) {
    writeFileSync(join(p, 'pids'), process.pid + '\t' + bad + '\n');
    assert.equal(cli(env, 'waitsup', 'claude', 'a').status, 1, 'r6-1: an impossible or junk-tailed start time is unknown: ' + bad);
  }
  writeFileSync(join(p, 'pids'), process.pid + '\tMon Jan  1 00:00:00 2001    \t1\tperl supervise.pl\n');
  assert.equal(cli(env, 'waitsup', 'claude', 'a').status, 0, 'the real record shape (trailing padding, more fields) with a different valid start time: reused');
  // the real format: a live child's own ps start time and a supervise.pl command must read as running (ours)
  const child = spawn('/usr/bin/perl', ['-e', 'sleep 30', 'supervise.pl'], { stdio: 'ignore' });
  try {
    let ls = '';
    for (let i = 0; i < 20 && !ls.trim(); i++) ls = spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(child.pid)], { encoding: 'utf8' }).stdout;
    writeFileSync(join(p, 'pids'), child.pid + '\t' + ls.replace(/^\s+/, '').replace(/\n$/, '') + '\t1\tperl supervise.pl\n');
    assert.equal(cli(env, 'waitsup', 'claude', 'a').status, 1, 'a live owned supervisor with its real recorded start time is running');
  } finally { child.kill('SIGKILL'); }
  writeFileSync(join(p, 'pids'), 'x'.repeat((1 << 20) + 1));
  assert.equal(cli(env, 'waitsup', 'claude', 'a').status, 1, 'an over-cap record is unreadable: running');
});
