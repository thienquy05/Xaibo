// XAIBO-PROD-651 (V1M-T15f; design .handoff/v1m-t15f-design.md v2 and its security review H1/M1/M2/M3/L1/L5): main's production check
// runner and the facts it needs. A check runs only as the check principal, through the root-owned launcher's check contract (the
// launcher builds the argv from owner-installed lines, never from Xaibo), and only while the lines bound into the grant are still the
// installed ones. Order per check: acquire -> check -> clean inside the same lease -> lease stop (whole-uid sweep) -> the lease scratch
// must be gone. Every wait is bounded. A launcher refusal is never a sandbox denial; a negative canary counts only with the EPERM text.
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { CheckResult, CheckRunner, CheckSpec } from '../../service/missions/verification.ts';
import { infraDigest, pairDigest, runCheckDigest, splitConfig } from '../../service/missions/checks.ts';
import { CONTROLS, containmentValid, type ContainmentRecord } from '../../service/missions/containment.ts';
import { createHash } from 'node:crypto';
import { CHECK_PROFILE, LAUNCHER_PATH, SANDBOX_EXEC } from './setup.ts';
import { CEILINGS } from '../../service/missions/ceilings.ts';

/** Owner-installed canaries (setup.ts draft): canary-run must run; canary-write and canary-read must be denied by the sandbox. */
export const CANARIES: CheckSpec[] = [{ id: 'canary-run', timeoutSec: 10, expect: 'run' }, { id: 'canary-write', timeoutSec: 10 }, { id: 'canary-read', timeoutSec: 10 }];
const CANARY_IDS = new Set(CANARIES.map((c) => c.id));
const MISSION_CMD = /^m[0-9a-f]{16}$/;
const SNAP = /^[0-9a-f]{32}$/; // snapshot.ts freeze names
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_OUT = CEILINGS.checkOutputChars.max;
/** XAIBO-PROD-666 (design review HIGH; code and security review M): one stale-scratch map per main process (a runner lives for one verification
 *  or integration step), lease -> check user: the launcher cleans only its own user's scratch, so each user's folders are cleaned and counted
 *  by that user's leases alone. ponytail: in memory, so a main restart forgets the folders (the owner removes them); bounded per user
 *  (concurrent runners can pass the check together and overshoot by their number). Upgrade: rebuild from the scratch folder at start. */
const STALE = new Map<string, string>();

type St = { uid: number; mode: number; isSymbolicLink(): boolean; isFile(): boolean; isDirectory(): boolean };
/** Review L1: what the launcher's pinned() and EXECDIR checks require, so the owner sees the reason before a run: a root-owned regular
 *  file (not setuid/setgid) on a chain of root-owned folders with no links and nothing group/world writable; its folder is not "/",
 *  not the mission root or below it, and not above it. */
export function secureChain(p: string, lstat: (p: string) => St | null, missionRoot: string, acl?: (p: string) => boolean): boolean {
  if (!path.isAbsolute(p) || path.normalize(p) !== p) return false;
  const dir = path.dirname(p);
  if (dir === '/' || p.startsWith(missionRoot + '/') || missionRoot.startsWith(dir + '/')) return false;
  const f = lstat(p);
  if (!f || f.isSymbolicLink() || !f.isFile() || f.uid !== 0 || (f.mode & 0o6022) || acl?.(p)) return false; // XAIBO-PROD-654: the launcher refuses allow ACLs
  for (let d = dir; ; d = path.dirname(d)) {
    const s = lstat(d);
    if (!s || s.isSymbolicLink() || !s.isDirectory() || s.uid !== 0 || (s.mode & 0o022) || acl?.(d)) return false;
    if (d === '/') return true;
  }
}

/** Folders a check's bare name is resolved in, once, when main drafts the lines the owner installs (never PATH, never at run time).
 *  ponytail: the first existing entry wins and is shown to the owner with its hash; xcrun shims in /usr/bin are not detected (a shim
 *  that tries to exec a developer tool outside its folder fails under the profile, closed). */
export const TOOL_DIRS = ['/usr/local/bin', '/opt/local/bin', '/usr/bin', '/bin'] as const;
/** code review L8: the first secure copy wins; with none secure, the first found is returned so the owner sees 'not-secure'. */
export function resolveTool(name: string, exists: (p: string) => boolean, realpath: (p: string) => string, secure: (p: string) => boolean): string | null {
  if (!/^[A-Za-z0-9._+-]{1,128}$/.test(name) || !/[^.]/.test(name)) return null;
  let first: string | null = null;
  for (const d of TOOL_DIRS) {
    const p = d + '/' + name;
    if (!exists(p)) continue;
    let real: string;
    try { real = realpath(p); } catch { continue; }
    if (secure(real)) return real;
    first ??= real;
  }
  return first;
}

/** The containment record of the evidence run (written by the T15g production evidence run), exact shape or null. */
export function readContainment(dataDir: string): ContainmentRecord | null {
  try {
    const r = JSON.parse(readFileSync(path.join(dataDir, 'missions', 'containment.json'), 'utf8')) as Record<string, unknown>;
    const keys = ['profileSha', 'sandboxExecSha', 'launcherSha', 'macosBuild', 'at', 'positive', 'controls'];
    if (!r || typeof r !== 'object' || Array.isArray(r) || Object.keys(r).length !== keys.length || !keys.every((k) => Object.hasOwn(r, k))) return null;
    if (![r.profileSha, r.sandboxExecSha, r.launcherSha].every((h) => typeof h === 'string' && HEX64.test(h)) || typeof r.macosBuild !== 'string' || !/^[0-9A-Za-z]{1,16}$/.test(r.macosBuild)
      || typeof r.at !== 'number' || !Number.isFinite(r.at) || typeof r.positive !== 'boolean' || !Array.isArray(r.controls) || r.controls.length > CONTROLS.length) return null;
    if (!r.controls.every((c: unknown) => { const x = c as Record<string, unknown>; return !!x && typeof x === 'object' && Object.keys(x).length === 3 && typeof x.name === 'string' && typeof x.denied === 'boolean' && typeof x.inverseAllowed === 'boolean'; })) return null;
    return r as unknown as ContainmentRecord;
  } catch { return null; }
}

type Current = { profileSha: string; sandboxExecSha: string; launcherSha: string; macosBuild: string };
/** XAIBO-PROD-658 (V1M-T16c): the setup page's containment line: names and a time only (never hashes or paths). */
export const containmentSummary = (record: ContainmentRecord | null, current: Current | null): { containment: 'none' | 'current' | 'stale'; containmentAt: number | null } =>
  !record ? { containment: 'none', containmentAt: null } : { containment: current && containmentValid(record, current) ? 'current' : 'stale', containmentAt: record.at };
/** XAIBO-PROD-652 (V1M-T15g; design D): what the checks would run under now: the installed profile, sandbox-exec and launcher hashes and
 *  the macOS build (sw_vers, bounded by the runner); null when any is unreadable, which never matches a record. */
export async function containmentState(o: { read: (p: string) => Buffer | null; run: (file: string, args: readonly string[]) => Promise<{ code: number | null; stdout: Buffer } | null> }): Promise<Current | null> {
  const h = (p: string) => { const b = o.read(p); return b ? createHash('sha256').update(b).digest('hex') : null; };
  const profileSha = h(CHECK_PROFILE), sandboxExecSha = h(SANDBOX_EXEC), launcherSha = h(LAUNCHER_PATH);
  const r = await o.run('/usr/bin/sw_vers', ['-buildVersion']).catch(() => null);
  const macosBuild = r && r.code === 0 ? r.stdout.toString('utf8').trim() : '';
  return profileSha && sandboxExecSha && launcherSha && /^[0-9A-Za-z]{1,16}$/.test(macosBuild) ? { profileSha, sandboxExecSha, launcherSha, macosBuild } : null;
}

/** V1M-T15g review M7: the verifier can run at all: a containment record matching the current state, the three canary lines installed, and
 *  the run's bound check digest (every run-wide id paired) equal to the grant's. Checked before a run starts and before each author lease,
 *  so no author is paid for a task the verifier must refuse. */
export function verifierReady(o: { record: ContainmentRecord | null; current: Current | null; config: string | null; plan: { ids: string[]; checkDigest: string } }): string | null {
  if (!o.current || !containmentValid(o.record, o.current)) return 'containment';
  if (typeof o.config !== 'string') return 'config';
  const s = splitConfig(o.config);
  if (s.problem) return 'config';
  const lines = o.config.split('\n');
  // V1M-T15i review M3: the launcher runs what these lines name; they must be the pinned paths with the record's hashes
  // T15i security review L3: exactly one line per key (the launcher takes the last one it reads)
  const only = (key: string, want: string) => { const l = lines.filter((x) => x.split('\t')[0] === key); return l.length === 1 && l[0] === want; };
  if (!only('sandbox-exec', 'sandbox-exec\t' + SANDBOX_EXEC + '\t' + o.record!.sandboxExecSha) || !only('check-profile', 'check-profile\t' + CHECK_PROFILE + '\t' + o.record!.profileSha)) return 'containment';
  if (!CANARIES.every((c) => lines.some((l) => l.startsWith('check-cmd\t' + c.id + '\t')))) return 'canaries';
  const pairs = o.plan.ids.map((id) => s.pairs.get(id));
  if (pairs.some((p) => !p) || runCheckDigest(infraDigest(o.config), pairs as NonNullable<typeof pairs[number]>[]) !== o.plan.checkDigest) return 'contract-changed';
  return null;
}

type Exit = { code: number | null; signal: string | null };
type R<T> = { ok: true; value: T } | { ok: false; code: string };
export interface CheckSupervisor {
  acquire(c: { runId: string; slot: number; role: 'check' }): Promise<{ ok: true; lease: { id: string; user?: string } } | { ok: false; code: string }>;
  launchCheck(id: string, c: ({ op: 'check'; cmd: string; snapshot: string } | { op: 'clean'; target?: string }) & { onLine: (l: string) => void; onOverflow?: () => void; onExit: (code: number | null, signal: NodeJS.Signals | null) => void }): R<unknown>;
  stop(id: string, reason: string): Promise<R<{ stopped: boolean; survivors: string[] }>>;
}
const within = <T>(p: Promise<T>, ms: number): Promise<T | null> => {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p.catch(() => null), new Promise<null>((r) => { t = setTimeout(() => r(null), ms); })]).finally(() => clearTimeout(t));
};

export function createCheckRunner(o: { supervisor: CheckSupervisor; root: string; runId: string; bound: { infra: string; pairs: Record<string, string> }; readConfig: () => string | null;
  /** V1M-T15g review L12: the check lease's user must be one the grant names; onLease reports it (the evidence principal). */
  allowed?: string[]; onLease?: (user: string) => void;
  exists?: (p: string) => boolean; stale?: Map<string, string>; graceMs?: number; cleanMs?: number; acquireMs?: number; stopMs?: number }): CheckRunner {
  const exists = o.exists ?? ((p: string) => { try { lstatSync(p); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ENOENT'; } });
  const stale = o.stale ?? STALE; // security review M1: scratch folders of timed-out leases, cleaned by the next check lease
  /** code review M2: a launch that throws (spawn EAGAIN/EMFILE) is a failed launch, never a leaked lease. */
  const launch = (lease: string, c: Parameters<CheckSupervisor['launchCheck']>[1]) => { try { return o.supervisor.launchCheck(lease, c); } catch { return { ok: false as const, code: 'spawn' }; } };
  const runClean = async (lease: string, target?: string): Promise<Exit | null> => {
    let cdone!: (e: Exit) => void;
    const end = new Promise<Exit>((r) => { cdone = r; });
    const cl = launch(lease, { op: 'clean', ...(target ? { target } : {}), onLine: () => {}, onExit: (code, signal) => cdone({ code, signal }) });
    return cl.ok ? within(end, o.cleanMs ?? 30_000) : null;
  };
  const refused = (stopped = true): CheckResult => ({ exit: null, signal: null, timedOut: false, output: '', cut: false, cleaned: true, stopped, refused: true, denied: false });
  /** Review M3: the installed lines are still the ones the grant bound (infra for canaries, the pair digest for a mission check). */
  const bound = (id: string) => {
    const text = o.readConfig();
    if (typeof text !== 'string') return false;
    const s = splitConfig(text);
    if (s.problem || infraDigest(text) !== o.bound.infra) return false;
    if (CANARY_IDS.has(id)) return true;
    const p = s.pairs.get(id);
    return !!p && Object.hasOwn(o.bound.pairs, id) && pairDigest(p) === o.bound.pairs[id];
  };
  return async (c) => {
    if (typeof c?.id !== 'string' || !(CANARY_IDS.has(c.id) || MISSION_CMD.test(c.id)) || typeof c.snapshotDir !== 'string' || path.dirname(c.snapshotDir) !== path.join(o.root, 'snapshots')
      || !SNAP.test(path.basename(c.snapshotDir)) || !Number.isSafeInteger(c.timeoutMs) || c.timeoutMs < 1 || c.timeoutMs > 3_600_000) return refused();
    if (!bound(c.id)) return refused();
    const acquiring = o.supervisor.acquire({ runId: o.runId, slot: 0, role: 'check' });
    const a = await within(acquiring, o.acquireMs ?? 10_000);
    if (!a) { // code review M3: a lease that arrives after the timeout is stopped, never left active
      void acquiring.then((late) => (late?.ok ? o.supervisor.stop(late.lease.id, 'check') : null), () => null);
      return refused();
    }
    if (!a.ok) return refused();
    const lease = a.lease.id;
    const stopLease = async () => { const r = await within(o.supervisor.stop(lease, 'check'), o.stopMs ?? 10_000); return !!r?.ok && r.value.stopped && r.value.survivors.length === 0; };
    if (o.allowed && !o.allowed.includes(a.lease.user ?? '')) return refused(await stopLease());
    if (a.lease.user) o.onLease?.(a.lease.user);
    const user = a.lease.user ?? '';
    for (const [old, owner] of [...stale]) { // security review M1: as the check user, before this check runs; gone only when lstat says so
      if (owner !== user) continue;
      const e = await runClean(lease, old);
      if (e?.code !== 0 || e.signal) break; // XAIBO-PROD-666 re-review L1: a failed or hung clean ends the sweep (at most one clean wait)
      if (!exists(path.join(o.root, 'scratch', old))) stale.delete(old);
    }
    // XAIBO-PROD-666: this user's backlog full: refuse rather than forget a folder
    if ([...stale.values()].filter((u) => u === user).length >= CEILINGS.staleScratch.max) return refused(await stopLease());
    const lines: string[] = [];
    let size = 0, cut = false;
    const onLine = (l: string) => { if (cut) return; if (size + l.length + 1 > MAX_OUT) { cut = true; return; } lines.push(l); size += l.length + 1; };
    let done!: (e: Exit) => void;
    const exited = new Promise<Exit>((r) => { done = r; });
    const l = launch(lease, { op: 'check', cmd: c.id, snapshot: path.basename(c.snapshotDir), onLine, onOverflow: () => { cut = true; }, onExit: (code, signal) => done({ code, signal }) });
    if (!l.ok) return refused(await stopLease());
    const first = await within(exited, c.timeoutMs);
    const output = () => lines.join('\n');
    if (!first) { // review M2: stop, a bounded grace, and never wait for an exit that may not come
      const stopped = await stopLease();
      const e = await within(exited, o.graceMs ?? 5_000);
      stale.set(lease, user);
      return { exit: e?.code ?? null, signal: e?.signal ?? null, timedOut: true, output: output(), cut, cleaned: false, stopped: stopped && e !== null, refused: false, denied: false };
    }
    // review M1: the clean runs inside the lease, before the sweep; the sweep then catches a hung clean and any survivor
    const ce = await runClean(lease);
    const stopped = await stopLease();
    const absent = !exists(path.join(o.root, 'scratch', lease));
    // review L5: every launcher refusal before the exec stays on stderr (not read), so a refusal is exit 2 with no output
    const isRefused = first.code === 2 && (lines.length === 0 || (lines.length === 1 && lines[0] === 'refused exec'));
    const text = output();
    return { exit: first.code, signal: first.signal, timedOut: false, output: text, cut, cleaned: ce?.code === 0 && !ce.signal && absent, stopped, refused: isRefused,
      // review L1 (both): sandbox-exec's own EPERM (sandbox_apply, execvp) means the tool never ran, so it is never a denial
      denied: first.code !== null && first.code !== 0 && !first.signal && !isRefused && text.includes('Operation not permitted') && !lines.some((x) => x.startsWith('sandbox-exec:')) };
  };
}
