// XAIBO-PROD-639 (V1M-T09; design .handoff/v1m-t09-design.md, review H2/H3/L5-L7): the check containment profile and the
// containment record. Deny by default; literal narrow reads; writes only in SCRATCH; no network, no mach lookup, no system.sb import;
// exec and executable mapping only from the pinned install subpath. Checks run only while a record bound to the current profile,
// sandbox-exec, launcher and macOS build shows every control denied and every inverse allowed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { containmentValid, PROFILE, CONTROLS, type ContainmentRecord } from '../../src/service/missions/containment.ts';

test('the profile denies by default and allows only what the design lists', () => {
  assert.ok(PROFILE.startsWith('(version 1)\n(deny default)'));
  for (const never of ['(allow default', '(allow network', '(allow mach', '(import', 'system.sb', '(allow ipc', '(allow iokit', '(allow sysctl-write', '(allow file-write* (subpath "/', '(allow process-exec (subpath "/usr'])
    assert.ok(!PROFILE.includes(never), never);
  for (const want of ['(param "SNAPSHOT")', '(param "SCRATCH")', '(param "EXE")', '(param "EXECDIR")', '(subpath "/System/Library")', '(subpath "/usr/lib")', '(literal "/dev/null")',
    '(deny file-write-acl', 'file-map-executable']) assert.ok(PROFILE.includes(want), want);
  assert.ok(!/\(subpath "\/System"\)|\(subpath "\/usr"\)/.test(PROFILE), 'review H2: never the whole /System or /usr');
});

test('a containment record counts only when bound to the current hashes and build with every control denied and its inverse allowed', () => {
  const cur = { profileSha: 'a'.repeat(64), sandboxExecSha: 'b'.repeat(64), launcherSha: 'c'.repeat(64), macosBuild: '27C55' };
  const rec: ContainmentRecord = { ...cur, at: 1, positive: true, controls: CONTROLS.map((name) => ({ name, denied: true, inverseAllowed: true })) };
  assert.equal(containmentValid(rec, cur), true);
  assert.equal(containmentValid(null, cur), false);
  for (const k of Object.keys(cur) as (keyof typeof cur)[]) assert.equal(containmentValid(rec, { ...cur, [k]: 'x' }), false, k);
  assert.equal(containmentValid({ ...rec, positive: false }, cur), false, 'a real toolchain check must pass');
  assert.equal(containmentValid({ ...rec, controls: rec.controls.slice(1) }, cur), false, 'every control present');
  assert.equal(containmentValid({ ...rec, controls: rec.controls.map((c, i) => (i ? c : { ...c, denied: false })) }, cur), false);
  assert.equal(containmentValid({ ...rec, controls: rec.controls.map((c, i) => (i ? c : { ...c, inverseAllowed: false })) }, cur), false, 'a control that passes for the wrong reason');
  assert.equal(containmentValid({ ...rec, controls: [...rec.controls, { ...rec.controls[0]!, denied: false }] }, cur), false, 'code review L-11: one entry per control');
  assert.ok(PROFILE.includes('(param "SNAPPARENT")') && PROFILE.includes('(param "SCRATCHPARENT")'), 'code review M-2: metadata on the snapshot and scratch parents');
});
