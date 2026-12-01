// XAIBO-PROD-639 (V1M-T09; plan v1-M, design .handoff/v1m-t09-design.md and its security review H2/H3/M2/M3/L5-L7): the check
// containment profile (installed root-owned beside the launcher and pinned by hash in its config) and the containment record that
// gates check execution. Deny by default; literal narrow reads; writes only in SCRATCH, with ACL/owner/flag/xattr/setugid changes
// denied there; exec and executable mapping only of the pinned check executable's install subpath; no network (loopback included), no
// mach lookup, no IPC, no IOKit, no system.sb import. The file-map-executable rule does not stop a dlopen of an ad-hoc-signed library on
// this macOS (evidence run): it is kept, but the boundary is the rest of the profile. Parameters come only from the launcher's root-owned config (-D).
// Seatbelt applies the LAST matching rule, so a later metadata-only rule must never name a path an earlier read rule allows (the
// ANCn parameters are the mission root's ancestors below "/", padded with the root itself).
// Risk (plan): sandbox-exec is deprecated; a record bound to the macOS build turns checks off again after any OS change until the
// evidence run is repeated.
export const PROFILE = [
  '(version 1)',
  '(deny default)',
  '(allow process-fork)',
  '(allow process-exec (literal (param "EXE")) (subpath (param "EXECDIR")))',
  '(allow file-read* (subpath "/usr/lib") (subpath "/usr/share") (subpath "/usr/bin") (subpath "/bin") (subpath "/System/Library") (subpath "/System/Cryptexes")',
  '  (subpath "/System/Volumes/Preboot/Cryptexes") (subpath "/private/var/db/dyld") (subpath "/private/var/db/timezone") (subpath "/private/etc")', // privacy-scan:allow fixed macOS system paths, never a home
  '  (subpath (param "EXECDIR")) (subpath (param "SNAPSHOT")) (subpath (param "SCRATCH"))',
  '  (literal "/") (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom") (subpath "/dev/fd"))', // "/" itself: node lists it at startup (top-level names only)
  '(allow file-read-metadata (literal (param "SNAPPARENT")) (literal (param "SCRATCHPARENT")) (literal (param "ANC0")) (literal (param "ANC1")) (literal (param "ANC2")) (literal (param "ANC3"))',
  '  (literal (param "ANC4")) (literal (param "ANC5")) (literal (param "ANC6")) (literal (param "ANC7")) (literal "/private") (literal "/private/var") (literal "/var") (literal "/etc") (literal "/tmp"))', // privacy-scan:allow fixed macOS system paths, never a home
  '(allow file-map-executable (subpath "/usr/lib") (subpath "/System/Library") (subpath "/System/Cryptexes") (subpath "/System/Volumes/Preboot/Cryptexes")',
  '  (subpath "/private/var/db/dyld") (subpath (param "EXECDIR")))', // privacy-scan:allow fixed macOS system paths, never a home
  '(allow file-write* (subpath (param "SCRATCH")) (literal "/dev/null"))',
  '(deny file-write-acl file-write-owner file-write-flags file-write-xattr file-write-setugid (subpath (param "SCRATCH")))',
  '(allow sysctl-read)',
  '(allow process-info* (target self))',
  '(allow signal (target self))',
  // XAIBO-PROD-654 (V1M-T15i review H2): pinned tools put /usr/bin and /bin in EXECDIR, which hold setuid/setgid binaries (sudo, su, login,
  // crontab, at, newgrp, write, top); no setuid or setgid exec at all. Last, so it wins over the exec allowance above. Defense in depth:
  // on this macOS a sandboxed process cannot exec a setuid binary even under (allow default) (observed 2026-11-29).
  '(deny process-exec* (file-mode #o4000) (file-mode #o2000))',
].join('\n');

/** The adversarial controls every containment record must show denied, each with its inverse allowed (design H3, test list). */
export const CONTROLS = ['loopback-connect', 'write-outside-scratch', 'write-snapshot', 'read-outside', 'read-firmlink', 'mach-lookup', 'exec-planted', 'signal-other', 'exec-setuid'] as const;
// Evidence run (2026-11-28): a dlopen of an ad-hoc-signed dylib planted in the snapshot is NOT stopped by the file-map-executable rule
// on this macOS. Accepted deviation from review M3: native code in the snapshot runs under the same profile as the interpreted
// repository code a check executes by design; the profile (network, mach, files, exec, signals), not the code type, is the boundary.

export interface ContainmentRecord {
  profileSha: string; sandboxExecSha: string; launcherSha: string; macosBuild: string; at: number; positive: boolean;
  controls: { name: string; denied: boolean; inverseAllowed: boolean }[];
}
/** Checks may run only while the record matches the current hashes and build, the positive control passed and every control was
 *  denied for the right reason. */
export function containmentValid(rec: ContainmentRecord | null, cur: { profileSha: string; sandboxExecSha: string; launcherSha: string; macosBuild: string }): boolean {
  if (!rec || rec.profileSha !== cur.profileSha || rec.sandboxExecSha !== cur.sandboxExecSha || rec.launcherSha !== cur.launcherSha || rec.macosBuild !== cur.macosBuild) return false;
  if (rec.positive !== true || !Array.isArray(rec.controls)) return false;
  if (rec.controls.length !== CONTROLS.length) return false; // code review L-11: exactly one entry per control
  return CONTROLS.every((name) => { const c = rec.controls.filter((x) => x.name === name); return c.length === 1 && c[0]!.denied === true && c[0]!.inverseAllowed === true; });
}
