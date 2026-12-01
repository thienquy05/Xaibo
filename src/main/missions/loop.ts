// XAIBO-PROD-652 (V1M-T15g; design .handoff/v1m-t15g-design.md v2 B/D and its security review): main's run loop, author and verifier leg.
// One serial drive per run (a second drive joins the first; worker cap 1, D-M-04). Per task: preflight (the verifier can run at all, so no
// author is paid for a task the verifier must refuse) -> start (approved runs) -> watch -> author lease -> the service's next intent ->
// per-lease ACEs -> bindLaunch -> bindAttempt -> launchAttempt (never a spawn before the binding is journaled: D-M-13) -> the end (bounded)
// -> author stop (memoized per lease) -> ACE revoke (the read-back is the authority) -> the verifier in main -> checked / verify-<reason>.
// Anything that fails abandons the intent or parks the task through the service; the service's sweep finishes what a crash left.
import path from 'node:path';
import { readdirSync, rmSync } from 'node:fs';
import { launchReview } from './review.ts';
import { CONTRACT_IDS } from './claude.ts';
import { changes, gitBlobId, load, rehash, type Snapshot } from '../../service/missions/snapshot.ts';
import { createHash } from 'node:crypto';
import { isProtected } from '../../service/missions/scheduler.ts';
import { claimKey } from '../../service/missions/tasks.ts';
import { MAX_DIFF } from '../../service/missions/review.ts';
import { launchAttempt } from './launch.ts';
import type { AuthoritySupervisor, LiveSpend, PendingEnds, RunWatches } from './authority.ts';
import { CANARIES, createCheckRunner, readContainment, type CheckSupervisor } from './checks.ts';
import type { Aces } from './aces.ts';
import type { MissionPort } from '../../service/missions/port.ts';
import { infraDigest, pairDigest, runCheckDigest, splitConfig } from '../../service/missions/checks.ts';
import { CHECK_INPUT, canaryHeld, verify } from '../../service/missions/verification.ts';
import type { Lease } from './supervisor.ts';

type Code = { code: string };
/** Failures of one task (its intent is abandoned or its task parked by the next sweep); anything else ends the drive. */
// re-review L: environment-wide refusals (models, contract/exe/launcher/managed changes) are not here; they end the drive at once
const LOCAL = new Set(['binding', 'head', 'spawn', 'not-intent', 'paths', 'worktree-link', 'worktree-read', 'worktree-write', 'worktree-symlink', 'too-large', 'invalid']);
type Next = { ok: true; attemptId: string; taskId: string; worktreeId: string; cwd: string; root: string; base: string; head: string; writePaths: string[]; scopeSha: string; prompt: string; managed: string };
type StopR = { ok: true; value: { stopped: boolean; elapsedMs?: number; survivors: string[] } } | { ok: false; code: string };
export type LoopSupervisor = Pick<AuthoritySupervisor, 'blocked' | 'blockRun' | 'inflight' | 'stopRun' | 'leases'> & {
  acquire(c: { runId: string; slot: number; role: 'author' }): Promise<{ ok: true; lease: Lease } | { ok: false; code: string }>;
  stop(id: string, reason: string): Promise<StopR>; launch?: (id: string, c: Record<string, unknown>) => unknown;
};
type Tree = { mode: string; oid: string; path: string }[];
/** XAIBO-PROD-653 (V1M-T15h review L7): a passed verification hands its frozen snapshot, the base tree it used and its findings to the review. */
export type Verified = { snapshot: Snapshot; baseTree: Tree; checkInputsTouched: string[]; oidFormat: 'sha1' | 'sha256' };
type Verifier = (c: { runId: string; attemptId: string; author: string; authorStop: { stopped: boolean; survivors: string[] } }) => Promise<({ ok: true; evidenceId: string } & Partial<Verified>) | { ok: false; reason: string }>;
type Reviewer = (c: { runId: string; attemptId?: string; kind?: 'task' | 'candidate'; integrationId?: string; verified: Verified }) => Promise<Code>;
const REVIEW_NEXT = new Set(['verified', 'ready', 'parked']);
const within = <T>(p: Promise<T>, ms: number): Promise<T | null> => {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p.catch(() => null), new Promise<null>((r) => { t = setTimeout(() => r(null), ms); })]).finally(() => clearTimeout(t));
};
const settle = async <T>(p: Promise<T>): Promise<T | null> => { try { return await p; } catch { return null; } };

export function createRunLoop(o: {
  port: MissionPort; supervisor: () => LoopSupervisor | null; aces: Pick<Aces, 'pending' | 'grant' | 'revoke'>; watches: Pick<RunWatches, 'watch'>;
  preflight: (plan: { ids: string[]; checkDigest: string; contracts?: { author: string; reviewer: string } }) => Promise<string | null>;
  bind: (c: { cwd: string; paths: string[]; prompt: string; managed: string; binding: Record<string, string> }) => { ok: true; digest: string } | { ok: false; code: string };
  start: Parameters<typeof launchAttempt>[0]['start']; startOptions: () => Record<string, unknown>;
  verifier: Verifier; reviewer: Reviewer; pending: PendingEnds;
  /** XAIBO-PROD-655 (V1M-T15j): an idle author leg finishes the run (integration, candidate check and review, PR text, report, completion). */
  finisher?: (runId: string) => Promise<Code>;
  /** T15h review M3: at boot, frozen snapshots left by a crash are removed (inside the leg lock). */
  cleanSnapshots?: () => void; live: LiveSpend; now: () => number; newSession: () => string;
  /** Review M6: how long to wait for an author's end (default: the attempt minutes, the stop budget and 30 s). */
  endWaitMs?: (limits: { minutes: number }) => number;
}) {
  const drives = new Map<string, Promise<Code>>();
  // code review H2 / security review H1: one author leg at a time across every run (the ACE record is global and worker cap 1 is global).
  // ponytail: a global lock; per-lease records when concurrent leases are admitted.
  let leg: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => { const p = leg.then(fn); leg = p.catch(() => undefined); return p; };
  async function readyFor(runId: string): Promise<string | null> {
    const plan = await settle(o.port.checkPlan(runId)) as { ok: boolean; ids?: string[]; checkDigest?: string; contracts?: { author: string; reviewer: string } } | null;
    if (!plan?.ok || !Array.isArray(plan.ids) || typeof plan.checkDigest !== 'string') return 'unavailable';
    const r = await o.preflight({ ids: plan.ids, checkDigest: plan.checkDigest, ...(plan.contracts ? { contracts: plan.contracts } : {}) }).catch(() => 'failed'); // security review M2: a throw is not ready
    return r === null ? null : 'verifier-unavailable';
  }
  /** One task, from the author lease to the verifier's outcome; 'next' means the drive may continue. */
  async function task(runId: string, sup: LoopSupervisor): Promise<string> {
    const acq = await sup.acquire({ runId, slot: 0, role: 'author' });
    if (!acq.ok) return acq.code;
    const lease = acq.lease;
    const stops = new Map<string, Promise<StopR>>(); // review L17: the monitor's stop and ours are one
    const stopOnce = (id: string, why: string) => { let p = stops.get(id); if (!p) { p = sup.stop(id, why); stops.set(id, p); } return p; };
    const wrapped: LoopSupervisor = { ...sup, stop: stopOnce };
    const next = await settle(o.port.nextAttempt({ runId, principal: lease.user })) as Next | { ok: false; code: string } | null;
    if (!next?.ok) {
      await settle(stopOnce(lease.id, 'idle'));
      if (next?.code === 'idle' && o.finisher) return (await o.finisher(runId).catch(() => ({ code: 'failed' }))).code; // inside the leg lock
      return next ? next.code : 'failed';
    }
    let code = 'next';
    let authorStop: { stopped: boolean; survivors: string[] } = { stopped: false, survivors: [] };
    let launched = false;
    try {
      const g = await o.aces.grant({ worktree: next.cwd, root: next.root, user: lease.user, writePaths: next.writePaths });
      if (!g.ok) { await settle(o.port.abandonAttempt(next.attemptId)); return g.code; }
      const binding = { worktreeId: next.worktreeId, base: next.base, head: next.head, principal: lease.user, leaseId: lease.id, attemptId: next.attemptId, session: o.newSession(), scopeSha: next.scopeSha };
      const b = o.bind({ cwd: next.cwd, paths: next.writePaths, prompt: next.prompt, managed: next.managed, binding });
      if (!b.ok) { await settle(o.port.abandonAttempt(next.attemptId)); return 'binding'; }
      // D-M-13: the binding is journaled before anything spawns; a refusal launches nothing
      const ba = await settle(o.port.bindAttempt({ attemptId: next.attemptId, bindingDigest: b.digest }));
      if (!ba?.ok) { await settle(o.port.abandonAttempt(next.attemptId)); return 'binding'; }
      let finished!: () => void;
      const done = new Promise<void>((r) => { finished = r; });
      const l = await launchAttempt({ port: o.port, supervisor: wrapped, runId, leaseId: lease.id, attemptId: next.attemptId, session: binding.session, pending: o.pending, now: o.now, live: o.live,
        start: o.start, onFinished: () => finished(),
        startOptions: { ...o.startOptions(), contract: CONTRACT_IDS.author, cwd: next.cwd, paths: next.writePaths, prompt: next.prompt, binding, approvedManaged: next.managed, intentDigest: b.digest } });
      if (!l.ok) return l.code; // launchAttempt abandoned the intent itself; the sweep parks the task
      launched = true;
      await settle(o.port.taskLaunched(next.attemptId));
      const limits = await settle(o.port.authorize({ runId, action: 'check' }));
      const minutes = limits?.ok ? limits.limits.attempt.minutes : 30;
      const ended = await within(done, o.endWaitMs ? o.endWaitMs({ minutes }) : minutes * 60_000 + 30_000 + 5_000);
      const st = await settle(stopOnce(lease.id, 'ended'));
      authorStop = st?.ok ? { stopped: st.value.stopped, survivors: st.value.survivors } : { stopped: false, survivors: [] };
      if (ended === null) code = 'author-hung';
    } finally {
      await settle(stopOnce(lease.id, 'ended'));
      if (!(await settle(o.aces.revoke()))) code = 'acl-unrevoked';
    }
    if (!launched) return code;
    if (code === 'acl-unrevoked') { await settle(o.port.verifyFailed({ attemptId: next.attemptId, reason: 'acl' })); return code; }
    if (code === 'author-hung') { await settle(o.port.verifyFailed({ attemptId: next.attemptId, reason: 'author-hung' })); return code; }
    const v = await settle(o.verifier({ runId, attemptId: next.attemptId, author: lease.user, authorStop })) ?? { ok: false as const, reason: 'failed' };
    if (v.ok) {
      // T15h: the review runs right after a passed verify, on the snapshot the verifier froze; every exit removes that snapshot (review M3)
      try {
        const c = await settle(o.port.checked(next.attemptId));
        if (!c?.ok || !v.snapshot || !v.baseTree || !v.oidFormat) return 'review-unavailable';
        const rv = await o.reviewer({ runId, attemptId: next.attemptId, verified: { snapshot: v.snapshot, baseTree: v.baseTree, checkInputsTouched: v.checkInputsTouched ?? [], oidFormat: v.oidFormat } })
          .catch(() => ({ code: 'failed' }));
        return REVIEW_NEXT.has(rv.code) ? 'next' : rv.code;
      } finally { try { if (v.snapshot) rmSync(v.snapshot.dir, { recursive: true, force: true }); } catch { /* the boot recover removes it */ } }
    }
    else if (v.reason !== 'not-running') await settle(o.port.verifyFailed({ attemptId: next.attemptId, reason: /^[a-z-]{1,24}$/.test(v.reason) ? v.reason : 'failed' }));
    return 'next';
  }
  async function run(runId: string): Promise<Code> {
    const sup = o.supervisor();
    if (!sup) return { code: 'unprovisioned' };
    if (!(await exclusive(async () => !o.aces.pending() || (await settle(o.aces.revoke())) === true))) return { code: 'acl-unrevoked' }; // review H1: never a lease over leftover entries
    const pre = await readyFor(runId);
    if (pre) return { code: pre };
    const state = await settle(o.port.runState(runId));
    if (state === 'approved') { const s = await settle(o.port.startRun(runId)); if (!s?.ok) return { code: (s as { code?: string } | null)?.code ?? 'failed' }; }
    else if (state !== 'running') return { code: 'not-running' };
    o.watches.watch(runId); // review M9: the watchdog exists before the first lease
    // code review M4: a task-local failure moves on (the next dispatch's sweep parks that task), at most three in a row
    for (let local = 0; ;) {
      if (sup.blocked(runId)) return { code: 'blocked' };
      const again = await readyFor(runId);
      if (again) return { code: again };
      const r = await exclusive(() => task(runId, sup)).catch(() => 'failed');
      if (r === 'next') { local = 0; continue; }
      if (!LOCAL.has(r) || ++local >= 3) return { code: r };
    }
  }
  return {
    /** Code review L5: at boot, leftover entries of a crashed lease are revoked before anything else (inside the author-leg lock). */
    recover: () => exclusive(async () => { try { o.cleanSnapshots?.(); } catch { /* fail closed: the next freeze uses a fresh name */ } return !o.aces.pending() || (await settle(o.aces.revoke())) === true; }),
    drive(runId: string): Promise<Code> {
      const cur = drives.get(runId);
      if (cur) return cur;
      const p = run(runId).catch(() => ({ code: 'failed' })).finally(() => drives.delete(runId));
      drives.set(runId, p);
      return p;
    },
  };
}

type Inputs = { ok: true; worktree: string; base: string; head: string; oidFormat: 'sha1' | 'sha256'; writePaths: string[]; checks: { id: string; timeoutSec: number }[]; checkDigest: string;
  checkPrincipals: string[]; entries: { mode: string; oid: string; path: string }[]; next: number | null };
/** Design v2 D: verify in main. Inputs from the service in pages (bounded), the run's bound check digest rebuilt from the installed config
 *  and compared with the grant's before any lease (review H4), the three canaries always, the full authority check before each check
 *  (review M8), the evidence principal the check lease's own user within the grant (review L12). */
export function createMainVerifier(o: {
  port: Pick<MissionPort, 'verifyInputs' | 'checkPlan' | 'attempt' | 'authorize' | 'recordCheckEvidence'>; supervisor: CheckSupervisor & { blocked(runId: string): boolean };
  dataDir: string; root: string; readConfig: () => string | null; containment: () => Promise<{ profileSha: string; sandboxExecSha: string; launcherSha: string; macosBuild: string } | null>;
  ownerUid: number; uidOf: (user: string) => Promise<number | null>;
}): Verifier {
  return async (c) => {
    const pages: Inputs[] = [];
    let total = 0;
    for (let cursor: number | null = 0; cursor !== null;) {
      const p = await settle(o.port.verifyInputs({ attemptId: c.attemptId, cursor })) as Inputs | { ok: false; code: string } | null;
      if (!p?.ok) return { ok: false, reason: p?.code === 'not-running' ? 'not-running' : 'inputs' };
      total += p.entries.length;
      // code review M3/N8: bounded by entries (snapshot.ts maxEntries), always progressing, every page about the same attempt state
      const f = pages[0] ?? p;
      if (total > 50_000 || (p.next !== null && p.next <= cursor) || p.worktree !== f.worktree || p.base !== f.base || p.head !== f.head || p.checkDigest !== f.checkDigest
        || JSON.stringify(p.checks) !== JSON.stringify(f.checks) || JSON.stringify(p.writePaths) !== JSON.stringify(f.writePaths)) return { ok: false, reason: 'inputs' };
      pages.push(p);
      cursor = p.next;
    }
    const first = pages[0]!;
    const plan = await settle(o.port.checkPlan(c.runId)) as { ok: boolean; ids?: string[] } | null;
    const text = o.readConfig();
    if (!plan?.ok || !Array.isArray(plan.ids) || typeof text !== 'string') return { ok: false, reason: 'contract-changed' };
    const split = splitConfig(text);
    const runPairs = plan.ids.map((id) => split.pairs.get(id));
    if (split.problem || runPairs.some((p) => !p) || runCheckDigest(infraDigest(text), runPairs as NonNullable<typeof runPairs[number]>[]) !== first.checkDigest
      || first.checks.some((k) => !split.pairs.has(k.id))) return { ok: false, reason: 'contract-changed' };
    const bound = { infra: infraDigest(text), pairs: Object.fromEntries(first.checks.map((k) => [k.id, pairDigest(split.pairs.get(k.id)!)])) };
    const current = await settle(o.containment());
    const authorUid = await settle(o.uidOf(c.author));
    if (!current || authorUid === null) return { ok: false, reason: 'containment' };
    let user: string | null = null;
    const runner = createCheckRunner({ supervisor: o.supervisor, root: o.root, runId: c.runId, bound, readConfig: o.readConfig, allowed: first.checkPrincipals, onLease: (u) => { user = u; } });
    const r = await verify({
      store: { attempt: (id) => o.port.attempt(id) as never, recordEvidence: (e) => o.port.recordCheckEvidence({ attemptId: e.attemptId, digest: e.digest, body: e.body ?? '' }) as never },
      attemptId: c.attemptId, authorStop: c.authorStop, worktree: first.worktree, head: first.head, base: first.base, oidFormat: first.oidFormat,
      baseTree: pages.flatMap((p) => p.entries), scope: { writePaths: first.writePaths }, checks: first.checks, snapshotRoot: path.join(o.root, 'snapshots'),
      allowedUids: [o.ownerUid, authorUid], identity: { ...current, get principal() { return user ?? 'unavailable'; } }, run: runner, canaries: CANARIES,
      gate: async () => (await settle(o.port.authorize({ runId: c.runId, action: 'check' })))?.ok === true && !o.supervisor.blocked(c.runId),
      containment: { record: readContainment(o.dataDir), current },
    });
    if (!r.ok || !r.evidenceId || !r.snapshot) { if (r.snapshot) rmSync(r.snapshot.dir, { recursive: true, force: true }); return { ok: false, reason: r.ok ? 'journal' : r.reason }; }
    const touched = (r.body as { checkInputsTouched?: unknown }).checkInputsTouched;
    return { ok: true, evidenceId: r.evidenceId, snapshot: r.snapshot, baseTree: pages.flatMap((p) => p.entries), oidFormat: first.oidFormat,
      checkInputsTouched: Array.isArray(touched) ? touched.filter((x): x is string => typeof x === 'string') : [] };
  };
}

/** Removes every frozen snapshot folder (32 lowercase hex) under <missionRoot>/snapshots; used at boot (T15h review M3). */
export function cleanSnapshots(missionRoot: string): void {
  const dir = path.join(missionRoot, 'snapshots');
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) if (/^[0-9a-f]{32}$/.test(n)) rmSync(path.join(dir, n), { recursive: true, force: true });
}

type ReviewInputs = { ok: true; taskId: string; checkEvidenceId: string; snapshotDigest: string; base: string; head: string; worktreeId: string; scopeSha: string;
  acceptance: { id: string; text: string }[]; checks: { id: string; exit: number | null }[]; contractDigest: string; reviewerPrincipals: string[]; managed: string };
/** XAIBO-PROD-653 (V1M-T15h; design v2 B and its security review): one fresh review of a verified candidate. Order: inputs (the snapshot
 *  digest the check evidence bound) -> no protected change (L5) -> a reviewer lease of a granted reviewer -> read ACEs on the frozen
 *  snapshot -> the claimed paths' base blobs -> launchReview (reviewer contract, cwd = the snapshot, no write paths) -> bounded wait for
 *  the fully settled end (H1) -> stop -> snapshot removed -> revoke -> reviewed. Every exit stops the lease and removes the snapshot.
 *  ponytail: a 'busy' candidate review refusal is the grant's retry ceiling; no automatic retry (D-M-53 accepted 5b). */
export function createMainReviewer(o: {
  port: MissionPort; supervisor: () => LoopSupervisor | null; aces: Pick<Aces, 'grantRead' | 'revoke'>; launch?: typeof launchReview;
  start: Parameters<typeof launchReview>[0]['start']; startOptions: () => Record<string, unknown>;
  bind: (c: { cwd: string; prompt: string; managed: string; binding: Record<string, string> }) => { ok: true; digest: string } | { ok: false; code: string };
  pending: PendingEnds; live: LiveSpend; now: () => number; newSession: () => string; endWaitMs?: (limits: { minutes: number }) => number; settleMs?: number;
}): Reviewer {
  return async (c) => {
    const snap = c.verified.snapshot;
    const sup = o.supervisor();
    let leaseId: string | null = null, granted = false;
    const stops = new Map<string, Promise<StopR>>();
    const stopOnce = (id: string, why: string) => { let p = stops.get(id); if (!p) { p = sup!.stop(id, why); stops.set(id, p); } return p; };
    /** The review itself; cleanup and the outcome are decided after it, whatever it returned (code review M1). */
    const cand = c.kind === 'candidate';
    const unit = cand ? c.integrationId! : c.attemptId!;
    const run = async (): Promise<{ code: string; settled?: true; task?: true }> => {
      if (!sup) return { code: 'unprovisioned' };
      // XAIBO-PROD-655 (V1M-T15j): a candidate review takes its inputs from the integration (review L13 binding fields below)
      const ri = (cand ? candidateInputs(await settle(o.port.candidateReviewInputs({ runId: c.runId, integrationId: unit, cursor: 0 }))) : await settle(o.port.reviewInputs(unit))) as ReviewInputs | { ok: false; code: string } | null;
      if (!ri?.ok) return { code: ri?.code ?? 'failed', ...(ri && ['not-awaiting-evidence', 'evidence', 'conflict'].includes(ri.code) ? { task: true as const } : {}) };
      if (ri.snapshotDigest !== snap.digest) return { code: 'changed', task: true };
      const ch = changes(snap, c.verified.baseTree);
      if ('problem' in ch || ch.changed.some((p) => isProtected(claimKey(p)))) return { code: 'invalid', task: true };
      const acq = await sup.acquire({ runId: c.runId, slot: 0, role: 'reviewer' as never });
      if (!acq.ok) return { code: acq.code };
      leaseId = acq.lease.id;
      const user = acq.lease.user;
      if (!ri.reviewerPrincipals.includes(user)) return { code: 'principal' };
      granted = true; // code review L4: a grant that throws or partly records is still revoked (no record: revoke answers true)
      const g = await o.aces.grantRead({ dir: snap.dir, user });
      if (!g.ok) return { code: g.code };
      const blobs = new Map<string, Buffer>();
      let total = 0;
      for (const p of ch.changed) {
        const e = c.verified.baseTree.find((x) => x.path === p);
        if (!e || blobs.has(e.oid)) continue;
        const b = await settle(cand ? o.port.candidateReadBase({ runId: c.runId, integrationId: unit, oid: e.oid }) : o.port.readBase({ attemptId: unit, oid: e.oid })) as { ok: true; base64: string } | { ok: false } | null;
        if (!b?.ok) return { code: 'missing-context', task: true };
        const buf = Buffer.from(b.base64, 'base64');
        if (gitBlobId(buf, c.verified.oidFormat) !== e.oid) return { code: 'missing-context', task: true }; // T15j review L12
        if ((total += buf.length) > 4 * MAX_DIFF) return { code: 'missing-context', task: true }; // review L3/L4: launchReview's prefetch bound
        blobs.set(e.oid, buf);
      }
      const binding = { worktreeId: cand ? unit : ri.worktreeId, base: ri.base, head: ri.head, principal: user, leaseId, attemptId: unit, session: o.newSession(), scopeSha: ri.scopeSha };
      let finished!: () => void;
      const done = new Promise<void>((r) => { finished = r; });
      const l = await (o.launch ?? launchReview)({ port: o.port, pending: o.pending, live: o.live, now: o.now, supervisor: { ...sup, stop: stopOnce },
        target: cand ? { kind: 'candidate', runId: c.runId, integrationId: unit, checkId: ri.checkEvidenceId } : { kind: 'task', runId: c.runId, taskId: ri.taskId, attemptId: unit, checkEvidenceId: ri.checkEvidenceId }, leaseId, session: binding.session, principal: user,
        contractDigest: ri.contractDigest, snapshot: snap, rehash: () => rehash(snap.dir, c.verified.oidFormat), baseTree: c.verified.baseTree, readBase: (oid) => blobs.get(oid) ?? null,
        oidFormat: c.verified.oidFormat, base: ri.base, head: ri.head, acceptance: ri.acceptance, checks: ri.checks, checkInputsTouched: c.verified.checkInputsTouched,
        start: o.start, startOptions: { ...o.startOptions(), contract: CONTRACT_IDS.reviewer, cwd: snap.dir, paths: [], approvedManaged: ri.managed, binding },
        bind: (prompt) => o.bind({ cwd: snap.dir, prompt, managed: ri.managed, binding }), onFinished: () => finished() });
      // T15j code review M4: a candidate's exhausted review retries ('busy') end the integration through candidateReviewed
      if (!l.ok) return { code: l.code, ...(TASK_REVIEW.has(l.code) || (cand && l.code === 'busy') ? { task: true as const } : {}) };
      const lim = await settle(o.port.authorize({ runId: c.runId, action: 'review' }));
      const minutes = lim?.ok ? lim.limits.attempt.minutes : 30;
      const ended = await within(done, o.endWaitMs ? o.endWaitMs({ minutes }) : minutes * 60_000 + 35_000);
      await settle(stopOnce(leaseId, 'ended'));
      if (ended === null) await within(done, o.settleMs ?? 5_000); // review H1: a verdict already emitted settles before reviewed()
      return { code: 'settled', settled: true };
    };
    let out: { code: string; settled?: true; task?: true };
    try { out = await run(); } catch { out = { code: 'failed' }; }
    // cleanup, always: the lease stop (its own verdict on survivors, review L6), the snapshot, then the revoke (review M2)
    const st = leaseId ? await settle(stopOnce(leaseId, 'ended')) : null;
    try { rmSync(snap.dir, { recursive: true, force: true }); } catch { /* security review M2: the revoke still runs */ }
    if (granted && !(await settle(o.aces.revoke()))) return { code: 'acl-unrevoked' };
    if (leaseId && !(st?.ok && st.value.stopped && st.value.survivors.length === 0)) return { code: 'review-survivors' };
    // code review M2: a settled review or a refusal that is the task's own is decided by reviewed() (verified, ready, or parked review-failed)
    if (!out.settled && !out.task) return { code: out.code };
    const r = await settle(cand ? o.port.candidateReviewed({ runId: c.runId, integrationId: unit }) : o.port.reviewed(unit)) as { ok: true; state: string } | { ok: false; code: string } | null;
    return { code: r?.ok ? r.state : r?.code ?? 'failed' };
  };
}
/** Review refusals that belong to one task (its diff, context, prompt, snapshot or worktree), never the environment's. */
// re-review M-1: spawn and binding are the environment's (no pid, lease or bind refusal): they end the drive and the sweep parks the task later
const TASK_REVIEW = new Set(['missing-context', 'empty', 'prompt', 'changed', 'invalid', 'paths', 'worktree-symlink', 'local-settings', 'memory-ancestor', 'unreadable', 'worktree-too-large']);

/** A candidate's review inputs in the task reviewer's shape (T15j review L13: worktreeId and attemptId name the integration, scopeSha binds
 *  the candidate snapshot). */
function candidateInputs(x: unknown): ReviewInputs | { ok: false; code: string } | null {
  const r = x as { ok?: boolean; code?: string; checkId: string; snapshotDigest: string; candidateHead: string; base: string; acceptance: { id: string; text: string }[];
    checks: { id: string; exit: number | null }[]; contractDigest: string; reviewerPrincipals: string[]; managed: string } | null;
  if (!r || r.ok !== true) return r as { ok: false; code: string } | null;
  return { ok: true, taskId: '', checkEvidenceId: r.checkId, snapshotDigest: r.snapshotDigest, base: r.base, head: r.candidateHead, worktreeId: '', scopeSha: createHash('sha256').update(r.snapshotDigest).digest('hex'),
    acceptance: r.acceptance, checks: r.checks, contractDigest: r.contractDigest, reviewerPrincipals: r.reviewerPrincipals, managed: r.managed };
}

/** XAIBO-PROD-655 (V1M-T15j; design v2 B and its security review): the run finish in main, by the open integration's state (review M2):
 *  building -> the candidate frozen by the service, canaries then checks through the runner (re-hashed after each, stop at the first
 *  unclean), recorded by the service; checked -> one fresh candidate review on the frozen candidate; reviewed -> local PR text; then the
 *  report and completion. The candidate folder is removed only when it is <root>/snapshots/<32 hex> (review L9). */
export function createMainFinisher(o: {
  port: MissionPort; root: string;
  readyRunner: (c: { runId: string; checks: { id: string; timeoutSec: number }[]; checkDigest: string }) => Promise<string | null>;
  makeRunner: (c: { runId: string; checks: { id: string; timeoutSec: number }[]; checkPrincipals: string[] }) => import('../../service/missions/verification.ts').CheckRunner;
  containment: () => Promise<{ record: import('../../service/missions/containment.ts').ContainmentRecord | null; current: { profileSha: string; sandboxExecSha: string; launcherSha: string; macosBuild: string } | null }>;
  reviewer: Reviewer;
  /** T15j code review H2 / security M2: full authority and not blocked, before every canary and check. */
  gate: (runId: string) => Promise<boolean>;
}): (runId: string) => Promise<Code> {
  const okDir = (d: unknown): d is string => typeof d === 'string' && path.dirname(d) === path.join(o.root, 'snapshots') && /^[0-9a-f]{32}$/.test(path.basename(d));
  return async (runId) => {
    const it = await settle(o.port.integrate(runId)) as { ok: true; integrationId: string; state: string } | { ok: false; code: string } | null;
    if (!it?.ok) return { code: it?.code ?? 'failed' };
    const id = it.integrationId;
    let dir: string | null = null;
    const step = async (): Promise<string | null> => { // a failure code, or null when the integration is prepared
      let state = it.state;
      if (state === 'building' || state === 'checked') {
        const cont = await o.containment();
        const prep = await settle(o.port.candidatePrepare({ runId, integrationId: id, containment: cont as never })) as { ok: true; dir: string; snapshotDigest: string; oidFormat: 'sha1' | 'sha256';
          checks: { id: string; timeoutSec: number }[]; checkDigest: string; checkPrincipals: string[] } | { ok: false; code: string } | null;
        if (!prep?.ok) return prep?.code ?? 'failed';
        if (!okDir(prep.dir)) return 'invalid';
        dir = prep.dir;
        if (state === 'building') {
          const pre = await o.readyRunner({ runId, checks: prep.checks, checkDigest: prep.checkDigest });
          if (pre) return pre;
          const run = o.makeRunner({ runId, checks: prep.checks, checkPrincipals: prep.checkPrincipals });
          const canaries = [];
          for (const k of CANARIES) {
            if (!(await o.gate(runId))) return 'interrupted';
            const r = await run({ id: k.id, snapshotDir: dir, timeoutMs: k.timeoutSec * 1000 });
            if (!canaryHeld(k, r)) return 'canary'; // code review H2: containment broken: no check runs
            canaries.push({ ...k, result: { ...r, output: '', cut: false } }); // security review L5: the service needs no output
          }
          const results: { id: string; exit: number | null; signal: string | null; timedOut: boolean; cleaned: boolean; stopped: boolean; refused: boolean }[] = [];
          for (const k of prep.checks) {
            if (!(await o.gate(runId))) return 'interrupted';
            const r = await run({ id: k.id, snapshotDir: dir, timeoutMs: k.timeoutSec * 1000 });
            if (rehash(dir, prep.oidFormat) !== prep.snapshotDigest) return 'snapshot-modified'; // review L8
            results.push({ id: k.id, exit: r.exit, signal: r.signal, timedOut: r.timedOut, cleaned: r.cleaned, stopped: r.stopped, refused: !!r.refused });
            if (r.refused || !r.cleaned || !r.stopped || r.timedOut || r.signal || r.exit !== 0) break;
          }
          const rec = await settle(o.port.candidateRecord({ runId, integrationId: id, dir, snapshotDigest: prep.snapshotDigest, canaries: canaries as never, results })) as { ok: boolean; code?: string } | null;
          if (!rec?.ok) return rec?.code ?? 'failed';
          state = 'checked';
        }
        const snap = load(dir, prep.oidFormat); // review M5: entries recomputed from the bytes and bound to the digest
        if (!snap || snap.digest !== prep.snapshotDigest) return 'changed';
        const tree: { mode: string; oid: string; path: string }[] = [];
        for (let cursor: number | null = 0; cursor !== null;) {
          const p = await settle(o.port.candidateReviewInputs({ runId, integrationId: id, cursor })) as { ok: true; entries: typeof tree; next: number | null } | { ok: false; code: string } | null;
          if (!p?.ok || tree.length + p.entries.length > 50_000 || (p.next !== null && p.next <= cursor)) return p && !p.ok ? p.code : 'inputs';
          tree.push(...p.entries);
          cursor = p.next;
        }
        const tc = changes(snap, tree); // XAIBO-PROD-687 (DL-14): the check inputs the candidate changed
        if ('problem' in tc) return 'inputs'; // review L5: an unreadable base tree refuses the review (fail closed)
        const rv = await o.reviewer({ runId, kind: 'candidate', integrationId: id, verified: { snapshot: snap, baseTree: tree, checkInputsTouched: tc.changed.filter((p) => CHECK_INPUT.test(p)), oidFormat: prep.oidFormat } }).catch(() => ({ code: 'failed' }));
        if (rv.code !== 'reviewed') return rv.code;
        state = 'reviewed';
      }
      if (state === 'reviewed') {
        const p = await settle(o.port.integrationPrepare({ runId, integrationId: id })) as { ok: boolean; code?: string } | null;
        if (!p?.ok) return p?.code ?? 'failed';
      }
      return null;
    };
    let failure: string | null;
    try { failure = await step(); } catch { failure = 'failed'; } finally { if (okDir(dir)) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* recover removes it */ } } }
    const f = await settle(o.port.finishRun(runId)) as { ok: true; state: string } | { ok: false; code: string } | null;
    return { code: failure ?? (f?.ok ? f.state : f?.code ?? 'failed') };
  };
}
