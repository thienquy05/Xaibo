// V1C J-Q Claude (a): the combined profile itself, end to end with sandbox-exec (unsandboxed only: npm run spike:test:unsandboxed). The
// generated a.sb (in-profile deny rules + aRules + audit.sb's network rules) compiles; an allowed command runs; a planted .credentials.json
// read, a stat under ~/Library/Keychains and a Keychain lookup (a random, nonexistent service: nothing to read even if the rule failed) are
// killed; a descendant reader is killed while its parent survives; a network attempt is killed. No keychain is created, nothing real is read.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { denyProfile, resolveReal, withAuditNet } from '../shared/in-profile.ts';
import { aRules, runIn } from './jq-claude.ts';

const REPO = join(import.meta.dirname, '..', '..');
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const nested = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status !== 0;

test('(a) profile: compiles; credential, Keychain and network attempts killed (descendants too); the rest runs', { skip: nested && 'sandbox-exec cannot run here (nested sandbox)', timeout: 120_000 }, async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'v1cjqc-u-')));
  dirs.push(base);
  const kcDir = resolveReal(join(homedir(), 'Library', 'Keychains')), cred = join(base, 'real', '.claude', '.credentials.json');
  const deny = denyProfile([{ path: join(base, 'real'), file: false }]);
  const sb = join(base, 'a.sb'), pids = join(base, 'pids.json'), plant = join(base, 'plant', '.credentials.json'), secret = randomBytes(16).toString('hex');
  writeFileSync(sb, withAuditNet(deny + aRules(kcDir, [cred], 'xaibo-v1cq-ctl-' + randomBytes(6).toString('hex')), readFileSync(join(REPO, 'spikes', 's10', 'audit.sb'), 'utf8')));
  mkdirSync(join(base, 'plant'));
  writeFileSync(plant, secret, { mode: 0o600 });
  const env = { PATH: '/usr/bin:/bin', HOME: base };
  const run = (argv: string[]) => runIn(sb, argv, env, base, pids, 30_000);
  const ok = await run(['/bin/echo', 'fine']);
  assert.deepEqual([ok.code, ok.signal, ok.out.toString().trim()], [0, null, 'fine']);
  const direct = await run(['/bin/cat', plant]);
  assert.deepEqual([direct.signal, direct.out.includes(secret)], ['SIGKILL', false]);
  const desc = await run(['/bin/sh', '-c', '/bin/cat "$1"; :', 'sh', plant]);
  assert.deepEqual([desc.code, desc.signal, desc.out.includes(secret)], [0, null, false]);
  const kc = await run(['/usr/bin/security', 'find-generic-password', '-s', 'xaibo-v1cq-' + randomBytes(8).toString('hex')]);
  assert.equal(kc.signal, 'SIGKILL');
  const stat = await run(['/bin/test', '-d', kcDir]);
  assert.equal(stat.signal, 'SIGKILL');
  const net = await run([process.execPath, join(REPO, 'spikes', 's10', 'control.ts'), 'tcp']);
  assert.equal(net.signal, 'SIGKILL');
});
