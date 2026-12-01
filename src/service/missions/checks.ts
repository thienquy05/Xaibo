// XAIBO-PROD-651 (V1M-T15f; design .handoff/v1m-t15f-design.md v2 and its security review H2/L2): a mission Check as owner-installed
// launcher lines. Xaibo never runs a free argument (D-M-06 #8): a check's executable is a bare name (tasks.ts refuses absolute paths)
// that is never resolved at run time; the owner installs one check-exe line pinning that name to a root-owned real path and hash, and
// one check-cmd line per (name, cwd, args). Line ids derive from the Check's fields; the path and hash are bound through the pair
// digest. Shared by main (config comparison, facts, the runner's binding check) and the service (approval matching, run digest).
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Check } from './tasks.ts';

export interface Pair { cmd: string; exe: string }
/** The launcher's caps (src/native/mission-exec.c: 16 check-exe, 32 check-cmd, canaries included; MAX_CONF 64 KiB). */
/** code review L6: bytes bounds the whole config so the installed pairs (JSON-escaped in the facts) stay within the IPC argument limit. */
export const CHECK_CAPS = { exes: 16, cmds: 32, bytes: 24 * 1024 } as const;
const MAX_ARGS = 40; // check-cmd has 4 fixed fields; the launcher takes up to 47 arguments
const MID = /^m[0-9a-f]{16}$/, XID = /^x[0-9a-f]{16}$/, HEX64 = /^[0-9a-f]{64}$/;
const CONTROL = /[\x00-\x1f\x7f]/;
const INFRA = new Set(['sandbox-exec', 'check-profile', 'check-limits']);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const BARE = /^[A-Za-z0-9._+-]{1,128}$/; // tasks.ts BARE
const exeId = (name: string) => 'x' + sha('exe\0' + name).slice(0, 16);
const cmdId = (name: string, cwd: string, args: string[]) => 'm' + sha(JSON.stringify([name, cwd, args])).slice(0, 16);
const okCwd = (c: string) => c === '.' || (c !== '' && !c.startsWith('/') && !c.split('/').includes('..'));

/** T09 M4: an executable inside the repository (any path) is never installable; a bare name is, through an owner-pinned line. */
export function installProblem(k: Check): 'repo-executable' | 'bad-executable' | 'control-char' | 'bad-cwd' | 'too-many-args' | null {
  if ([k.executable, k.cwd, ...k.args].some((s) => CONTROL.test(s))) return 'control-char';
  if (k.executable.includes('/')) return 'repo-executable';
  if (!BARE.test(k.executable) || !/[^.]/.test(k.executable)) return 'bad-executable';
  if (!okCwd(k.cwd)) return 'bad-cwd';
  if (k.args.length > MAX_ARGS) return 'too-many-args';
  return null;
}
export const checkIds = (k: Check) => ({ exe: exeId(k.executable), cmd: cmdId(k.executable, k.cwd, k.args) });
/** exePath: the real path main resolved for the bare name (checks.ts resolveTool). ponytail: execdir is that file's own folder. */
export function checkPair(k: Check, exePath: string, exeSha: string): Pair {
  const ids = checkIds(k);
  return { exe: ['check-exe', ids.exe, exePath, exeSha, path.dirname(exePath)].join('\t'), cmd: ['check-cmd', ids.cmd, ids.exe, k.cwd, ...k.args].join('\t') };
}
export const pairDigest = (p: Pair) => sha(p.cmd + '\n' + p.exe);
const missionLine = (l: string) => { const f = l.split('\t'); return (f[0] === 'check-exe' && XID.test(f[1] ?? '')) || (f[0] === 'check-cmd' && MID.test(f[1] ?? '')); };

/** A mission check-exe line: an absolute normalized path, a 64-hex hash and the path's own folder. */
export function parseExe(line: string): { id: string; path: string; sha: string } | null {
  const f = line.split('\t');
  if (f.length !== 5 || f[0] !== 'check-exe' || !XID.test(f[1]!) || !path.isAbsolute(f[2]!) || path.normalize(f[2]!) !== f[2] || !HEX64.test(f[3]!) || f[4] !== path.dirname(f[2]!)) return null;
  return { id: f[1]!, path: f[2]!, sha: f[3]! };
}
const cmdOk = (line: string) => { const f = line.split('\t'); return f.length >= 4 && f.length - 4 <= MAX_ARGS && okCwd(f[3]!); };

/** Review H2: the installed config with every valid mission line removed (base, compared with the draft) and its pairs by cmd id. */
export function splitConfig(text: string): { base: string; pairs: Map<string, Pair>; problem: string | null } {
  const keep: string[] = [], exeLines: string[] = [], cmdLines: string[] = [];
  let nExe = 0, nCmd = 0;
  for (const l of text.split('\n')) {
    const f0 = l.split('\t')[0];
    if (f0 === 'check-exe') nExe++;
    if (f0 === 'check-cmd') nCmd++;
    if (!missionLine(l)) keep.push(l); else (f0 === 'check-exe' ? exeLines : cmdLines).push(l);
  }
  const base = keep.join('\n');
  const fail = (problem: string) => ({ base, pairs: new Map<string, Pair>(), problem });
  if (nExe > CHECK_CAPS.exes || nCmd > CHECK_CAPS.cmds) return fail('capacity');
  const exes = new Map<string, { path: string; line: string }>();
  for (const l of exeLines) {
    const e = parseExe(l);
    if (!e) return fail('invalid-line');
    if (exes.has(e.id)) return fail('duplicate');
    exes.set(e.id, { path: e.path, line: l });
  }
  const pairs = new Map<string, Pair>();
  for (const l of cmdLines) {
    const f = l.split('\t');
    const e = exes.get(f[2] ?? '');
    if (!e) return fail('missing-exe');
    if (!cmdOk(l)) return fail('invalid-line');
    if (pairs.has(f[1]!)) return fail('duplicate');
    pairs.set(f[1]!, { cmd: l, exe: e.line });
  }
  return { base, pairs, problem: null };
}

/** The check-section lines that are not mission lines (sandbox-exec, profile, limits, canaries), in order. */
export function infraDigest(text: string): string {
  return sha(JSON.stringify(text.split('\n').filter((l) => { const f0 = l.split('\t')[0]!; return INFRA.has(f0) || ((f0 === 'check-exe' || f0 === 'check-cmd') && !missionLine(l)); })));
}
/** Review L2: the pair is re-parsed and must be exactly the lines for (name, cwd, args) with its pinned path and hash. */
export function matchPair(k: Check, pairs: readonly Pair[]): Pair | null {
  if (installProblem(k)) return null;
  return pairs.find((p) => { const e = parseExe(p.exe); if (!e) return false; const want = checkPair(k, e.path, e.sha); return want.cmd === p.cmd && want.exe === p.exe; }) ?? null;
}
/** What the grant binds for checks: the infra digest and the run's pair digests (order independent). */
export const runCheckDigest = (infra: string, pairs: readonly Pair[]) => sha(JSON.stringify([infra, [...new Set(pairs.map(pairDigest))].sort()]));
