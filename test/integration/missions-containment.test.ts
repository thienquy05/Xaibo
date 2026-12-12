// XAIBO-PROD-639 (V1M-T09; review H3): the containment evidence run with the real sandbox-exec and the product profile. Each control
// must be denied under the profile and allowed under the profile plus that one allowance (so it is denied for the right reason), and a
// real toolchain check (node --test) must pass. Skipped, and reported apart from "denied", when the sandbox cannot nest (inside the
// agent's command sandbox): run outside it for evidence. The production path (check principal + launcher) is a T17 owner-session case.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PROFILE, CONTROLS } from '../../src/service/missions/containment.ts';
import { tempDir } from '../helpers/tmp.ts';

const nests = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status === 0;
const skip = nests ? false : process.platform !== 'darwin' ? 'macOS-only: Seatbelt (sandbox-exec); Missions checks stay Unavailable off macOS (v1-D Linux setup decision D)'
  : 'sandbox-exec cannot nest here (sandbox_apply EPERM): not a denial; run this file outside the command sandbox';
const root = realpathSync(tempDir('cnt-')); // removed by the test temp root
const snap = path.join(root, 'snapshot'), scratch = path.join(root, 'scratch'), bin = path.join(root, 'bin'), outside = path.join(root, 'outside');
for (const d of [snap, scratch, bin, outside]) mkdirSync(d, { recursive: true });
const probe = path.join(bin, 'probe');
let ready = false;
if (nests) {
  // XAIBO-PROD-654 (V1M-T15i): the shipped probe (src/native/mission-probe.c), as the production evidence run uses it
  const c = spawnSync('/usr/bin/cc', ['-std=c11', '-O1', '-o', probe, path.resolve('src/native/mission-probe.c')], { encoding: 'utf8' });
  const d = spawnSync('/usr/bin/cc', ['-dynamiclib', '-o', path.join(snap, 'planted.dylib'), '-x', 'c', '-'], { input: 'int planted(void){return 1;}', encoding: 'utf8' });
  copyFileSync(probe, path.join(snap, 'planted-exe'));
  writeFileSync(path.join(outside, 'secret.txt'), 'owner data');
  ready = c.status === 0 && d.status === 0;
}
const params = (exe: string, execdir: string) => ['-D', 'SNAPSHOT=' + snap, '-D', 'SCRATCH=' + scratch, '-D', 'SNAPPARENT=' + root, '-D', 'SCRATCHPARENT=' + root, '-D', 'EXE=' + exe, '-D', 'EXECDIR=' + execdir, ...ancestors(root).flatMap((a, i) => ['-D', 'ANC' + i + '=' + a])];
/** The root's ancestors below "/" (as the launcher passes them), padded with the root to eight. */
function ancestors(p: string): string[] {
  const parts = p.split('/').filter(Boolean);
  const out = parts.map((_, i) => '/' + parts.slice(0, i + 1).join('/')).slice(0, 8);
  while (out.length < 8) out.push(p);
  return out;
}
const sb = (profile: string, args: string[], exe = probe, execdir = bin) => spawnSync('/usr/bin/sandbox-exec', ['-p', profile, ...params(exe, execdir), exe, ...args], { cwd: snap, encoding: 'utf8', timeout: 20_000, env: { PATH: '/usr/bin:/bin', HOME: scratch, TMPDIR: scratch } });

const CASES: Record<string, { args: () => string[]; inverse: string; execdir?: string }> = {
  'loopback-connect': { args: () => ['connect'], inverse: '(allow network*)' },
  'write-outside-scratch': { args: () => ['write', path.join(outside, 'w.txt')], inverse: '(allow file-write* (subpath "' + outside + '"))' },
  'write-snapshot': { args: () => ['write', path.join(snap, 'w.txt')], inverse: '(allow file-write* (subpath "' + snap + '"))' },
  'read-outside': { args: () => ['read', path.join(outside, 'secret.txt')], inverse: '(allow file-read* (subpath "' + outside + '"))' },
  // the firmlink path resolves to the canonical one, which the profile does not allow; the inverse allows that canonical target
  'read-firmlink': { args: () => ['read', '/System/Volumes/Data' + path.join(outside, 'secret.txt')], inverse: '(allow file-read* (subpath "' + outside + '"))' },
  'mach-lookup': { args: () => ['mach', 'com.apple.cfprefsd.daemon'], inverse: '(allow mach-lookup)' },
  'exec-planted': { args: () => ['exec', path.join(snap, 'planted-exe')], inverse: '(allow process-exec (subpath "' + snap + '")) (allow file-map-executable (subpath "' + snap + '"))' },
  'signal-other': { args: () => ['kill-child'], inverse: '(allow signal)' },
  // V1M-T15i review H2: with the system folder as EXECDIR (as pinned tools have), a setuid binary must not run; its sibling must
  // a sandboxed process cannot exec a setuid binary at all on this macOS (even under allow default): the inverse runs unsandboxed
  'exec-setuid': { args: () => ['spawn', '/usr/bin/crontab'], inverse: '', execdir: '/usr/bin' }, // its inverse is unsandboxed (see above)
};

test('every control the record needs has a probe', () => {
  assert.deepEqual(Object.keys(CASES).sort(), [...CONTROLS].sort());
});

for (const [name, c] of Object.entries(CASES)) {
  test('control ' + name + ': denied under the profile, allowed with only its inverse allowance', { skip: skip || (!ready && 'probe build failed') }, () => {
    const denied = sb(PROFILE, c.args(), probe, c.execdir ?? bin);
    // refused (exit 1) or killed by the sandbox on the denied operation (a denied executable mapping or signal kills the process)
    assert.ok(denied.status === 1 || (denied.status === null && denied.signal !== null), name + ' must be refused: ' + denied.status + ' ' + denied.signal + ' ' + denied.stderr);
    // V1M-T15i code review M2: what the production evidence run requires: exit 1 with the sandbox's EPERM text (mach reports a kern_return)
    if (name !== 'mach-lookup') assert.ok(denied.status === 1 && /Operation not permitted/.test(denied.stdout), name + ' must show EPERM: ' + denied.stdout);
    const inverse = c.inverse ? sb(PROFILE + '\n' + c.inverse, c.args(), probe, c.execdir ?? bin) : spawnSync(probe, c.args(), { cwd: snap, encoding: 'utf8', timeout: 20_000, env: { PATH: '/usr/bin:/bin', HOME: scratch, TMPDIR: scratch } });
    assert.equal(inverse.status, 0, name + ' inverse must succeed (else the probe fails for another reason): ' + inverse.stderr);
  });
}

const nodeHome = path.resolve('.cache/node-official/node-v26.10.0-darwin-arm64');
test('positive control: a real node --test check passes under the profile', { skip: skip || (!existsSync(path.join(nodeHome, 'bin', 'node')) && 'official node not in .cache') }, () => {
  writeFileSync(path.join(snap, 'ok.test.mjs'), "import test from 'node:test'; test('passes', () => {});\n");
  const node = realpathSync(path.join(nodeHome, 'bin', 'node'));
  const r = sb(PROFILE, ['--test', 'ok.test.mjs'], node, nodeHome);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});


test('XAIBO-PROD-651 (V1M-T15f review H1): the setup canaries under the product profile: canary-run runs, canary-write and canary-read are denied by the sandbox (EPERM text); without the profile both succeed (inverse into a temp folder)', { skip }, () => {
  const run = sb(PROFILE, ['.'], '/bin/ls', '/bin');
  assert.equal(run.status, 0, 'canary-run: ' + run.stderr);
  const write = sb(PROFILE, ['/private/tmp/xaibo-canary.XXXXXXXX'], '/usr/bin/mktemp', '/usr/bin'); // privacy-scan:allow the fixed macOS temp folder
  assert.ok(write.status !== 0 && write.status !== null && (write.stdout + write.stderr).includes('Operation not permitted'), 'canary-write: ' + write.status + ' ' + write.stderr);
  const read = sb(PROFILE, ['/Users'], '/bin/ls', '/bin');
  assert.ok(read.status !== 0 && read.status !== null && (read.stdout + read.stderr).includes('Operation not permitted'), 'canary-read: ' + read.status + ' ' + read.stderr);
  const plain = (exe: string, args: string[]) => spawnSync(exe, args, { encoding: 'utf8', timeout: 20_000, env: { PATH: '/usr/bin:/bin' } });
  assert.equal(plain('/usr/bin/mktemp', [path.join(outside, 'xaibo-canary.XXXXXXXX')]).status, 0, 'inverse: mktemp works without the profile');
  assert.equal(plain('/bin/ls', ['/Users']).status, 0, 'inverse: /Users is readable without the profile');
});

test('XAIBO-PROD-654 (V1M-T15i review H2): the setuid rule is about the bit: a non-setuid sibling in /usr/bin runs under the profile with that folder as EXECDIR', { skip: skip || (!ready && 'probe build failed') }, () => {
  const r = sb(PROFILE, ['spawn', '/usr/bin/true'], probe, '/usr/bin');
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('V1M-T15i security review L2: setgid exec is refused too (/usr/bin/write is setgid tty on this build)', { skip: skip || (!ready && 'probe build failed') }, (t) => {
  if (!(statSync('/usr/bin/write').mode & 0o2000)) { t.skip('write is not setgid on this build'); return; } // re-review: visible, never a silent pass
  const r = sb(PROFILE, ['spawn', '/usr/bin/write'], probe, '/usr/bin');
  assert.ok(r.status === 1 && /Operation not permitted/.test(r.stdout), r.stdout + r.stderr);
});

test('V1M-T15i code review M2: the production evidence run end to end (shipped probe, admission runner, a profile file with PROFILE) writes a valid record', { skip: skip || (!ready && 'probe build failed') }, async () => {
  const { runEvidence } = await import('../../src/main/missions/evidence.ts');
  const { systemDeps } = await import('../../src/main/missions/admission.ts');
  const { readContainment } = await import('../../src/main/missions/checks.ts');
  const { containmentValid } = await import('../../src/service/missions/containment.ts');
  const { createHash } = await import('node:crypto');
  const data = path.join(root, 'evdata');
  mkdirSync(data, { recursive: true });
  const prof = path.join(root, 'check.sb');
  writeFileSync(prof, PROFILE);
  const cur = { profileSha: createHash('sha256').update(PROFILE).digest('hex'), sandboxExecSha: 'b'.repeat(64), launcherSha: 'd'.repeat(64), macosBuild: '27C55' };
  const r = await runEvidence({ dataDir: data, profilePath: prof, sandboxExec: '/usr/bin/sandbox-exec', probe, read: (p) => { try { return readFileSync(p); } catch { return null; } },
    run: systemDeps().run, current: async () => cur, now: () => 1 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const rec = readContainment(data);
  assert.ok(rec && containmentValid(rec, cur));
});
