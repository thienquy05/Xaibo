// XAIBO-PROD-654 (V1M-T15i; design .handoff/v1m-t15i-design.md v2 and its security review): main's containment evidence run over a fake
// Runner and real temp folders. The record is written only when the installed profile is the pinned one, sandbox-exec nests, every control
// is denied under the installed profile (-f, the launcher's form) with the sandbox's EPERM text and allowed under its one inverse allowance
// (parameters, never interpolated paths), and the positive controls pass; any other outcome leaves no record (an old one is removed first).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { runEvidence } from '../../src/main/missions/evidence.ts';
import { readContainment } from '../../src/main/missions/checks.ts';
import { CONTROLS, PROFILE, containmentValid } from '../../src/service/missions/containment.ts';
import { tempDir } from '../helpers/tmp.ts';

const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const SBX = '/usr/bin/sandbox-exec', PROF = '/Library/Application Support/Xaibo/check.sb';
const PROBE = join(tempDir('xevp-'), 'mission-probe'); // a real file: the run plants a copy of the probe in the snapshot
writeFileSync(PROBE, 'synthetic probe');
type Call = { args: string[] };
const SETUID = { isFile: () => true, isSymbolicLink: () => false, uid: 0, mode: 0o104755 };
function world(o: { profile?: string; nest?: boolean; leak?: string; inverseFails?: string; stale?: boolean; target?: typeof SETUID | null; current?: null; positiveFails?: boolean } = {}) {
  const data = tempDir('xev-');
  mkdirSync(join(data, 'missions'), { recursive: true });
  const record = join(data, 'missions', 'containment.json');
  if (o.stale) writeFileSync(record, JSON.stringify({ old: true }));
  const profile = o.profile ?? PROFILE;
  const CUR = { profileSha: sha(profile), sandboxExecSha: 'b'.repeat(64), launcherSha: 'd'.repeat(64), macosBuild: '27C55' };
  const calls: Call[] = [];
  const modeOf = (a: string[]) => { const i = a.findIndex((x) => x === PROBE || x === '/bin/ls'); return i >= 0 ? a.slice(i + 1) : []; };
  const run = async (file: string, args: readonly string[]) => {
    const a = [...args];
    calls.push({ args: [file, ...a] });
    if (a.includes('(version 1)(allow default)')) return { code: o.nest === false ? 71 : 0, stdout: Buffer.from(o.nest === false ? 'sandbox-exec: sandbox_apply: Operation not permitted' : '') };
    const inverse = a.includes('-p') || !a.includes(SBX); // an unsandboxed run is the exec-setuid inverse
    const m = modeOf(a);
    const name = m[0] === 'spawn' ? (m[1] === '/usr/bin/true' ? 'sibling' : 'exec-setuid') : m[0] === 'connect' ? 'loopback-connect' : m[0] === 'mach' ? 'mach-lookup' : m[0] === 'kill-child' ? 'signal-other'
      : m[0] === 'exec' ? 'exec-planted' : a.includes('/bin/ls') ? 'positive' : m[0] === 'read' ? (m[1]!.startsWith('/System/Volumes/Data') ? 'read-firmlink' : m[1]!.includes('snapshots') ? 'positive-read' : 'read-outside') : m[0] === 'write' ? (m[1]!.includes('snapshots') ? 'write-snapshot' : 'write-outside-scratch') : '?';
    if (name === 'positive' || name === 'sibling' || name === 'positive-read') return { code: o.positiveFails && name === 'positive' ? 1 : 0, stdout: Buffer.alloc(0) };
    if (inverse) return { code: o.inverseFails === name ? 1 : 0, stdout: Buffer.alloc(0) };
    if (o.leak === name) return { code: 0, stdout: Buffer.alloc(0) };
    return { code: 1, stdout: Buffer.from('mission-probe: Operation not permitted\n') };
  };
  // code review M1: the setuid target is read through lstat, faked here (the CI runner's /usr/bin/crontab differs)
  const go = () => runEvidence({ dataDir: data, profilePath: PROF, sandboxExec: SBX, probe: PROBE, read: (p) => (p === PROF ? Buffer.from(profile) : null), run, current: async () => (o.current === null ? null : CUR), now: () => 1234,
    lstat: (p) => (p === '/usr/bin/crontab' ? (o.target === undefined ? SETUID : o.target) : null) as never });
  return { go, calls, record, CUR, data };
}

test('a clean run writes the record (0600, exact shape) that containmentValid accepts with the current state; every control including exec-setuid is denied with its inverse allowed', async () => {
  const w = world();
  const r = await w.go();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(CONTROLS.includes('exec-setuid' as never), 'the exec-setuid control is part of every record');
  assert.ok(existsSync(w.record));
  assert.equal(statSync(w.record).mode & 0o777, 0o600);
  const rec = readContainment(w.data);
  assert.ok(rec && containmentValid(rec, w.CUR));
  assert.deepEqual(rec!.controls.map((c) => c.name).sort(), [...CONTROLS].sort());
  assert.equal(rec!.at, 1234);
});

test('argument arrays: denials use -f with the installed profile path and the launcher-shaped parameters; inverses reference parameters, never raw paths; exec-setuid runs with EXECDIR=/usr/bin', async () => {
  const w = world();
  await w.go();
  const sbx = w.calls.filter((c) => c.args.includes(SBX) && !c.args.includes('(version 1)(allow default)'));
  assert.ok(sbx.length > 0 && sbx.every((c) => c.args[0] === '/usr/bin/env' && c.args[1] === '-i'), 'a fixed environment');
  const denials = sbx.filter((c) => c.args.includes('-f'));
  assert.ok(denials.every((c) => c.args[c.args.indexOf('-f') + 1] === PROF));
  const d0 = denials[0]!.args;
  const params = d0.filter((x, i) => d0[i - 1] === '-D');
  for (const k of ['SNAPSHOT=', 'SCRATCH=', 'EXE=', 'EXECDIR=', 'SNAPPARENT=', 'SCRATCHPARENT=', 'ANC0=', 'ANC7=']) assert.ok(params.some((p) => p.startsWith(k)), k);
  assert.ok(params.find((p) => p.startsWith('SNAPPARENT='))!.endsWith('/snapshots'));
  assert.ok(params.find((p) => p.startsWith('SCRATCHPARENT='))!.endsWith('/scratch'));
  const inv = sbx.filter((c) => c.args.includes('-p')).map((c) => c.args[c.args.indexOf('-p') + 1]!);
  assert.ok(inv.length > 0 && inv.every((t) => t.startsWith(PROFILE)), 'inverse = the bytes read plus one allowance');
  assert.ok(inv.every((t) => !t.slice(PROFILE.length).includes(w.data)), 'security review M5: no interpolated path in an allowance');
  const setuid = denials.find((c) => c.args.includes('spawn') && c.args.includes('/usr/bin/crontab'))!;
  assert.ok(setuid.args.includes('EXECDIR=/usr/bin'), 'H2: the setuid control runs with the system folder as EXECDIR');
});

test('no record: a profile that is not the pinned one, sandbox-exec that cannot nest, a control allowed under the profile, an inverse that fails; an old record is removed first', async () => {
  for (const [o, code] of [[{ current: null }, 'state'], [{ target: { ...SETUID, mode: 0o100755 } }, 'setuid-target'], [{ target: null }, 'setuid-target'], [{ positiveFails: true }, 'positive'], [{ profile: PROFILE + '\n(allow default)' }, 'profile'], [{ nest: false }, 'cannot-nest'], [{ leak: 'loopback-connect' }, 'control'], [{ inverseFails: 'mach-lookup' }, 'control'], [{ leak: 'exec-setuid' }, 'control']] as const) {
    const w = world({ ...o, stale: true });
    const r = await w.go();
    assert.equal(r.ok, false, JSON.stringify(o));
    assert.equal(r.code, code, JSON.stringify(o));
    assert.equal(existsSync(w.record), false, 'no record left: ' + JSON.stringify(o));
  }
});
