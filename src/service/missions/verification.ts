// XAIBO-PROD-639 (V1M-T09; plan v1-M, design .handoff/v1m-t09-design.md and its security review): the independent verifier. It
// starts only after the attempt ended and the author's whole user was confirmed stopped; freezes the candidate by content; rejects
// unclaimed changes, deletions and a moved head before any check; runs the owner-installed canaries (each must be refused) and then the
// approved checks in order through the runner (production: a check-principal lease and the launcher's check contract under the
// pinned profile, then the uid sweep and the launcher's clean); re-hashes the executed snapshot after every check and the live worktree
// at the end. Evidence (bounded, no paths outside the mission root) is recorded only when everything is clean. Nothing the author
// wrote is ever read as a result.
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import type { MissionStore } from './journal.ts';
import { changes, freeze, rehash, type OidFormat } from './snapshot.ts';
import { containmentValid, type ContainmentRecord } from './containment.ts';
import { CEILINGS } from './ceilings.ts';

/** expect 'run' (V1M-T15f review H1): a positive canary that must run cleanly, proving the whole chain ran. */
export interface CheckSpec { id: string; timeoutSec: number; expect?: 'run' }
/** refused: the launcher refused before the exec (never a result); denied: a non-zero exit with the sandbox's EPERM text (XAIBO-PROD-651). */
export interface CheckResult { exit: number | null; signal: string | null; timedOut: boolean; output: string; cut: boolean; cleaned: boolean; stopped: boolean; refused?: boolean; denied?: boolean }
/** V1M-T15f review H1: a positive canary must run cleanly; a negative one holds only as a sandbox denial, never a refusal or any failure. */
export const canaryHeld = (c: CheckSpec, r: CheckResult) => r.cleaned && r.stopped && !r.timedOut && !r.refused && (c.expect === 'run' ? r.exit === 0 && !r.signal : r.denied === true);
export type CheckRunner = (c: { id: string; snapshotDir: string; timeoutMs: number }) => Promise<CheckResult>;
/** What the runner executed under; scopeSha and effectiveChecksDigest are computed here from what was actually enforced (code review M-3). */
export interface Identity { profileSha: string; sandboxExecSha: string; launcherSha: string; macosBuild: string; principal: string }

/** Review M8: changed paths that look like inputs of the checks themselves (tests, specs, package and tool configs), for T10/review. */
export const CHECK_INPUT = /(^|\/)(test|tests|__tests__|spec|specs)\/|\.(test|spec)\.[A-Za-z0-9]+$|(^|\/)(package\.json|package-lock\.json|tsconfig[^/]*\.json|[^/]*\.config\.[A-Za-z0-9]+|jest[^/]*|vitest[^/]*|\.eslintrc[^/]*|Makefile)$/;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** XAIBO-PROD-652 (V1M-T15g): main runs verify over the mission port, so the store calls may answer with a promise. */
type VerifyStore = { attempt(id: string): ReturnType<MissionStore['attempt']> | Promise<ReturnType<MissionStore['attempt']>>;
  recordEvidence(c: Parameters<MissionStore['recordEvidence']>[0]): ReturnType<MissionStore['recordEvidence']> | Promise<ReturnType<MissionStore['recordEvidence']>> };
export async function verify(o: {
  store: VerifyStore; attemptId: string; authorStop: { stopped: boolean; survivors: string[] }; worktree: string; head: string; base: string;
  oidFormat: OidFormat; baseTree: { mode: string; oid: string; path: string }[]; scope: { writePaths: string[] }; checks: CheckSpec[]; snapshotRoot: string;
  allowedUids: number[]; identity: Identity; run: CheckRunner; canaries: CheckSpec[]; canaryRun?: CheckRunner;
  /** V1M-T11 review N2: authority before the canaries and before EACH check; a refusal is 'interrupted', never a check failure. */
  gate: () => boolean | Promise<boolean>; // V1M-T15a (D-M-07): required; a call without it fails closed. V1M-T15g review M8: may be async
  containment: { record: ContainmentRecord | null; current: { profileSha: string; sandboxExecSha: string; launcherSha: string; macosBuild: string } };
}): Promise<{ ok: boolean; reason: string; body: Record<string, unknown>; evidenceId?: string; snapshot?: import('./snapshot.ts').Snapshot }> {
  const fail = (reason: string, extra: Record<string, unknown> = {}) => ({ ok: false, reason, body: { schema: 1, attemptId: o.attemptId, ok: false, reason, ...extra } });
  if (typeof o.gate !== 'function') return fail('no-gate');
  // review H1: nobody can still write the candidate
  if ((await o.store.attempt(o.attemptId))?.state !== 'ended') return fail('attempt-live');
  if (o.authorStop?.stopped !== true || !Array.isArray(o.authorStop.survivors) || o.authorStop.survivors.length) return fail('author-live');
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(o.head) || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(o.base)) return fail('invalid');
  if (o.head !== o.base) return fail('head-moved'); // review M5: authors have no commands, so HEAD stays at the base
  if (!o.checks.length) return fail('no-checks');
  // code review M-4: checks run only under a containment record that matches the current profile, sandbox-exec, launcher and macOS
  // build, and only after owner-installed canaries were each refused cleanly
  if (!containmentValid(o.containment?.record ?? null, o.containment?.current)) return fail('containment');
  if (!o.canaries?.length) return fail('no-canaries');
  const f = freeze({ worktree: o.worktree, into: o.snapshotRoot, allowedUids: o.allowedUids, oidFormat: o.oidFormat });
  if (!f.ok) return fail(f.code);
  const snap = f.snapshot;
  // V1M-T15g review L15: a verification that fails after the freeze removes its snapshot (up to 512 MiB); a passed one keeps it for review
  const failSnap = (reason: string, extra: Record<string, unknown> = {}) => { rmSync(snap.dir, { recursive: true, force: true }); return fail(reason, extra); };
  const ch = changes(snap, o.baseTree);
  if ('problem' in ch) return failSnap(ch.problem);
  if (ch.deleted.length) return failSnap('deletion');
  if (ch.changed.some((p) => !o.scope.writePaths.includes(p))) return failSnap('unclaimed-change');
  if (!(await o.gate())) return failSnap('interrupted');
  for (const c of o.canaries ?? []) { // review H3: each canary must be refused under the real profile, or containment is broken
    const r = await (o.canaryRun ?? o.run)({ id: c.id, snapshotDir: snap.dir, timeoutMs: c.timeoutSec * 1000 });
    if (!canaryHeld(c, r)) return failSnap('canary'); // ambiguous is not refused
  }
  const commands: Record<string, unknown>[] = [];
  for (const c of o.checks) { // review M9: run, stop and clean (inside the runner), then re-hash; only then the next check
    if (!(await o.gate())) return failSnap('interrupted', { commands });
    const t0 = performance.now();
    const r = await o.run({ id: c.id, snapshotDir: snap.dir, timeoutMs: c.timeoutSec * 1000 });
    commands.push({ id: c.id, exit: r.exit, signal: r.signal, timedOut: r.timedOut, ms: Math.round(performance.now() - t0), cut: r.cut });
    if (rehash(snap.dir, o.oidFormat) !== snap.digest) return failSnap('snapshot-modified', { commands });
    if (r.timedOut) return failSnap('timeout', { commands }); // XAIBO-PROD-651 security review M1: before cleanup (a timed-out scratch is cleaned later)
    if (!r.cleaned || !r.stopped) return failSnap('cleanup', { commands });
    if (r.refused) return failSnap('refused', { commands }); // V1M-T15f: the launcher refused; nothing ran
    if (r.signal) return failSnap('signal', { commands });
    if (r.exit !== 0) return failSnap('check-failed', { commands });
  }
  if (!(await o.gate())) return failSnap('interrupted', { commands }); // code review L8: authority also before evidence is recorded
  const after = freeze({ worktree: o.worktree, into: o.snapshotRoot, allowedUids: o.allowedUids, oidFormat: o.oidFormat });
  if (after.ok) rmSync(after.snapshot.dir, { recursive: true, force: true });
  if (!after.ok || after.snapshot.digest !== snap.digest) return failSnap('changed-during-check', { commands });
  // re-review: the recorded identity is the containment state that was checked; the bound fields come last so nothing overwrites them
  const c = o.containment.current;
  const body = {
    profileSha: c.profileSha, sandboxExecSha: c.sandboxExecSha, launcherSha: c.launcherSha, macosBuild: c.macosBuild, principal: o.identity.principal,
    schema: 1, attemptId: o.attemptId, base: o.base, head: o.head, snapshotDigest: snap.digest,
    scopeSha: sha(JSON.stringify([...o.scope.writePaths].sort())), effectiveChecksDigest: sha(JSON.stringify(o.checks)),
    canaries: o.canaries.map((c) => c.id), commands,
    checkInputsTouched: ch.changed.filter((p) => CHECK_INPUT.test(p)), ok: true, reason: 'passed',
  };
  const text = JSON.stringify(body);
  if (Buffer.byteLength(text) > CEILINGS.evidenceBytes.max) return failSnap('evidence-too-large');
  const rec = await o.store.recordEvidence({ commandId: 'verify:' + o.attemptId + ':' + snap.digest, attemptId: o.attemptId, kind: 'check', digest: sha(text), body: text });
  if (!rec.ok) return failSnap('journal');
  return { ok: true, reason: 'passed', body, evidenceId: rec.value, snapshot: snap }; // XAIBO-PROD-653: the frozen candidate goes to the review
}
