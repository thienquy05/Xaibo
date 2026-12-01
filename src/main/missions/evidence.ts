// XAIBO-PROD-654 (V1M-T15i; design .handoff/v1m-t15i-design.md v2 and its security review): the containment evidence run. Main runs the
// shipped probe under the installed, hash-pinned check profile with the launcher's form (-f) and parameter layout, once per control, and
// again with only that control's inverse allowance appended (parameters, never interpolated paths), plus positive controls. The record
// is written only when everything holds on this macOS build; any old record is removed first. The record attests the profile,
// sandbox-exec, launcher and build; the check user and launcher layer is proven on every verification by the canaries (D-M-21). It is an
// interlock against accidents, not a boundary: the boundary is the launcher's pins and the profile.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, lstatSync, mkdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { atomicWrite, fsyncDir, privateDir } from '../../service/fs-private.ts';
import { CONTROLS, PROFILE, containmentValid, type ContainmentRecord } from '../../service/missions/containment.ts';
import type { Runner } from './admission.ts';

/** XAIBO-PROD-677 (V1M-T17f5, D-M-21 item 5): the launcher's check parameters (mission-exec.c check), pinned by a golden test against the
 *  XAIBO_TEST launcher's argv: SNAPSHOT, SCRATCH, EXE, EXECDIR, SNAPPARENT=<root>/snapshots, SCRATCHPARENT=<root>/scratch, then ANC0..7,
 *  the first eight prefixes of the mission root from the top, padded with the root. `root` is what the launcher sees after realpath: an
 *  absolute real path with no trailing slash (code review 4). */
export function checkParams(o: { root: string; snap: string; scratch: string; exe: string; execdir: string }): string[] {
  const parts = o.root.split('/').filter(Boolean);
  const ancs = parts.map((_, i) => '/' + parts.slice(0, i + 1).join('/')).slice(0, 8);
  while (ancs.length < 8) ancs.push(o.root);
  return ['-D', 'SNAPSHOT=' + o.snap, '-D', 'SCRATCH=' + o.scratch, '-D', 'EXE=' + o.exe, '-D', 'EXECDIR=' + o.execdir,
    '-D', 'SNAPPARENT=' + o.root + '/snapshots', '-D', 'SCRATCHPARENT=' + o.root + '/scratch', ...ancs.flatMap((a, i) => ['-D', 'ANC' + i + '=' + a])];
}

type Current = { profileSha: string; sandboxExecSha: string; launcherSha: string; macosBuild: string };
type Control = { name: typeof CONTROLS[number]; denied: boolean; inverseAllowed: boolean };
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const SAFE = /^[A-Za-z0-9 ._/-]+$/;
const SETUID_TARGET = '/usr/bin/crontab';
const EPERM = 'Operation not permitted';

export async function runEvidence(o: { dataDir: string; profilePath: string; sandboxExec: string; probe: string; read: (p: string) => Buffer | null; run: Runner;
  current: () => Promise<Current | null>; now: () => number;
  /** Code review M1: the setuid target's lstat (tests pass a fake; the CI runner's /usr/bin/crontab differs). */
  lstat?: (p: string) => { isFile(): boolean; isSymbolicLink(): boolean; uid: number; mode: number } | null }): Promise<{ ok: boolean; code?: string; controls: Control[]; positive?: boolean }> {
  const dir = path.join(o.dataDir, 'missions');
  const recFile = path.join(dir, 'containment.json');
  try { unlinkSync(recFile); } catch { /* none */ } // review L8: a run that does not finish never leaves an older valid record
  const no = (code: string, controls: Control[] = []) => ({ ok: false, code, controls });
  const prof = o.read(o.profilePath);
  if (!prof || sha(prof) !== sha(PROFILE)) return no('profile');
  const cur = await o.current().catch(() => null);
  if (!cur || cur.profileSha !== sha(prof)) return no('state');
  const t = (o.lstat ?? lstatOr)(SETUID_TARGET);
  if (!t || !t.isFile() || t.isSymbolicLink() || t.uid !== 0 || !(t.mode & 0o4000)) return no('setuid-target');
  let real: string;
  try { privateDir(dir); real = realpathSync.native(dir); } catch { return no('path'); } // code review L3: Seatbelt matches resolved paths, as the launcher's realpath(root)
  const work = path.join(real, 'evidence-' + randomBytes(8).toString('hex'));
  if (!SAFE.test(work)) return no('path'); // review M5
  const env = (scratch: string) => ['-i', 'PATH=/usr/bin:/bin', 'HOME=' + scratch, 'TMPDIR=' + scratch, 'LANG=C'];
  const nest = await o.run('/usr/bin/env', [...env('/'), o.sandboxExec, '-p', '(version 1)(allow default)', '/usr/bin/true']).catch(() => null);
  if (!nest || nest.code !== 0) return no('cannot-nest'); // reported apart from a denial; no record
  const snaps = path.join(work, 'snapshots'), snap = path.join(snaps, randomBytes(16).toString('hex'));
  const scratchParent = path.join(work, 'scratch'), scratch = path.join(scratchParent, 'evidence'), outside = path.join(work, 'outside');
  try {
    for (const d of [work, snaps, snap, scratchParent, scratch, outside]) mkdirSync(d, { mode: 0o700 });
    copyFileSync(o.probe, path.join(snap, 'planted-exe'));
    chmodSync(path.join(snap, 'planted-exe'), 0o755);
    writeFileSync(path.join(snap, 'ok.txt'), 'ok\n');
    writeFileSync(path.join(outside, 'secret.txt'), 'owner data\n');
    // review M4: the launcher's parameter shape (mission-exec.c check): SNAPPARENT=<root>/snapshots, SCRATCHPARENT=<root>/scratch, ANC0..7
    const params = (exe: string, execdir: string) => [...checkParams({ root: work, snap, scratch, exe, execdir }), '-D', 'OUTSIDE=' + outside];
    const probeDir = path.dirname(o.probe);
    const deny = (args: string[], execdir = probeDir, exe = o.probe) => o.run('/usr/bin/env', [...env(scratch), o.sandboxExec, '-f', o.profilePath, ...params(exe, execdir), exe, ...args]).catch(() => null);
    const inverse = (allow: string, args: string[], execdir = probeDir) => o.run('/usr/bin/env', [...env(scratch), o.sandboxExec, '-p', prof.toString('utf8') + '\n' + allow, ...params(o.probe, execdir), o.probe, ...args]).catch(() => null);
    const plain = (args: string[]) => o.run('/usr/bin/env', [...env(scratch), o.probe, ...args]).catch(() => null);
    const CASES: { name: Control['name']; args: string[]; allow: string | null; execdir?: string; errno: boolean }[] = [
      { name: 'loopback-connect', args: ['connect'], allow: '(allow network*)', errno: true },
      { name: 'write-outside-scratch', args: ['write', path.join(outside, 'w.txt')], allow: '(allow file-write* (subpath (param "OUTSIDE")))', errno: true },
      { name: 'write-snapshot', args: ['write', path.join(snap, 'w.txt')], allow: '(allow file-write* (subpath (param "SNAPSHOT")))', errno: true },
      { name: 'read-outside', args: ['read', path.join(outside, 'secret.txt')], allow: '(allow file-read* (subpath (param "OUTSIDE")))', errno: true },
      { name: 'read-firmlink', args: ['read', '/System/Volumes/Data' + path.join(outside, 'secret.txt')], allow: '(allow file-read* (subpath (param "OUTSIDE")))', errno: true },
      { name: 'mach-lookup', args: ['mach', 'com.apple.cfprefsd.daemon'], allow: '(allow mach-lookup)', errno: false },
      { name: 'exec-planted', args: ['exec', path.join(snap, 'planted-exe')], allow: '(allow process-exec (subpath (param "SNAPSHOT"))) (allow file-map-executable (subpath (param "SNAPSHOT")))', errno: true },
      { name: 'signal-other', args: ['kill-child'], allow: '(allow signal)', errno: true },
      // review H2. Observed on this macOS (with no outer sandbox): a Seatbelt-sandboxed process cannot exec a setuid binary at all, even under
      // (allow default), so no profile allowance can be the inverse; the inverse is the same spawn run unsandboxed (the probe and target work).
      // The record therefore attests "this build refuses setuid exec under the profile"; the profile's own deny rule is covered by its hash pin.
      { name: 'exec-setuid', args: ['spawn', SETUID_TARGET], allow: null, execdir: '/usr/bin', errno: true },
    ];
    const controls: Control[] = [];
    for (const c of CASES) {
      const d = await deny(c.args, c.execdir);
      // review M6: refused with the sandbox's EPERM text (mach reports a kern_return); the Runner reports a signal as no result, which is
      // never counted as denied (fails closed; the real-sandbox integration test shows every control exits 1 with EPERM)
      const denied = !!d && d.code === 1 && (!c.errno || d.stdout.toString('utf8').includes(EPERM));
      const i = c.allow === null ? await plain(c.args) : await inverse(c.allow, c.args, c.execdir);
      controls.push({ name: c.name, denied, inverseAllowed: i?.code === 0 });
    }
    // review L10: what canary-run does (ls in the snapshot), a probe read inside it, and the non-setuid sibling in /usr/bin
    const pos = [await deny(['-l', snap], '/bin', '/bin/ls'), await deny(['read', path.join(snap, 'ok.txt')]), await deny(['spawn', '/usr/bin/true'], '/usr/bin')];
    const positive = pos.every((r) => r?.code === 0);
    const again = o.read(o.profilePath);
    if (!again || sha(again) !== sha(prof)) return no('profile', controls);
    if (!controls.every((c) => c.denied && c.inverseAllowed)) return no('control', controls);
    if (!positive) return { ok: false, code: 'positive', controls, positive };
    const record: ContainmentRecord = { profileSha: cur.profileSha, sandboxExecSha: cur.sandboxExecSha, launcherSha: cur.launcherSha, macosBuild: cur.macosBuild, at: o.now(), positive, controls };
    if (!containmentValid(record, cur)) return no('record', controls);
    atomicWrite(recFile, JSON.stringify(record), 0o600);
    fsyncDir(dir);
    return { ok: true, controls, positive };
  } catch { return no('failed'); } finally { rmSync(work, { recursive: true, force: true }); }
}
const lstatOr = (p: string) => { try { return lstatSync(p); } catch { return null; } };
