// XAIBO-PROD-642 (V1M-T11; design .handoff/v1m-t11-design.md v3): the service side of the main <-> service mission port. Main owns
// the supervisor and every spawn; the store and authority live here. T11 wires this in-process (tests and the future service
// handler); the authenticated IPC transport and its exposure only on the main <-> service channel (never the renderer) are T15.
import { authorize, type Action, type Authorized } from './grant.ts';
import type { LaunchUsage } from './ingestion.ts';
import type { MissionStore } from './journal.ts';
import { PRESETS, type Admission, type Policy } from './policy.ts';
import type { ApprovalFacts, Approvals } from './approval.ts';
import type { Intakes } from './intakes.ts';
import { createViews } from './views.ts';
import { createDispatch } from './dispatch.ts';
import { createFinish } from './finish.ts';
import type { createWorktreeEngine } from '../worktrees/engine.ts';

type Exit = { code: number | null; signal: string | null };
type LeaseStop = { leaseId: string; runId: string; stopped: boolean; survivors: string[]; elapsedMs?: number; code?: string };

type Q = { category: string; length: number };
type S = MissionStore;
/** V1M-T15a (D-M-07): verify (the inputs re-hash gate) is required; review and round calls pass through to the store, which takes
 *  identity, grant limits and family from its own rows. */
export function createInProcessPort(o: { store: MissionStore; admission: Admission | (() => Admission); global: () => Policy | null; denied?: string[] | null; verify: (runId: string) => { ok: true } | { ok: false; code: string }; now: () => number; reconcileWorktrees?: () => Promise<number>;
  /** XAIBO-PROD-648 (V1M-T15c): run approval (absent: refused) and Settings -> Autonomy (absent: unavailable). */
  approvals?: Approvals; intakes?: Intakes; settings?: { get: () => Policy | null; set: (x: unknown) => { ok: true } | { ok: false; problems: { code: string; at?: string }[] } };
  /** XAIBO-PROD-652 (V1M-T15g): the run loop's service side (absent: unavailable); the engine is built per call, deniedNow gives the current
   *  denied roots for the stored template. */
  engine?: () => ReturnType<typeof createWorktreeEngine>; deniedNow?: () => string[] | null;
  /** XAIBO-PROD-655 (V1M-T15j): the run finish (absent: unavailable). */
  finish?: { git: () => string | null; dataDir: string; uid: number } }) {
  const views = createViews({ store: o.store });
  const none = { ok: false as const, code: 'unavailable' };
  // V1M-T15b review M3: admission is read at every check (main may send a new one at any time)
  const admission = () => (typeof o.admission === 'function' ? o.admission() : o.admission);
  const dispatch = o.engine ? createDispatch({ store: o.store, engine: o.engine, global: o.global, admission, now: o.now, verify: o.verify,
    // XAIBO-PROD-680 (Gate M GM-1 b1): service-internal only; the port's integrate op keeps one argument, so main never asks for forBase
    integrateBase: (runId: string) => (finish ? finish.integrate(runId, { forBase: true }) : Promise.resolve({ ok: false, code: 'unavailable' })),
    denied: () => (o.deniedNow ? o.deniedNow() : o.denied ?? null), authorize: (runId, action) => authorize({ ...base(runId), action }) }) : null;
  const finish = o.engine && o.finish ? createFinish({ store: o.store, git: o.finish.git, engine: o.engine, dataDir: o.finish.dataDir, uid: o.finish.uid, now: o.now,
    denied: () => (o.deniedNow ? o.deniedNow() : o.denied ?? null), authorize: (runId, action) => authorize({ ...base(runId), action }) }) : null;
  const base = (runId: string) => ({ store: o.store, runId, now: o.now(), admission: admission(), global: o.global(), ...(o.denied !== undefined ? { denied: o.denied } : {}), verify: () => o.verify(runId) });
  return {
    authorize: async (c: { runId: string; action: Action; attemptId?: string; live?: { usd: number; tokens: number } }): Promise<Authorized> =>
      authorize({ ...base(c.runId), action: c.action, ...(c.attemptId !== undefined ? { attemptId: c.attemptId } : {}), ...(c.live ? { live: c.live } : {}) }),
    cheapCheck: async (c: { runId: string; live: { usd: number; tokens: number } }): Promise<Authorized> => authorize({ ...base(c.runId), action: 'check', cheap: true, live: c.live }),
    attempt: async (id: string) => o.store.attempt(id),
    bindAttempt: async (c: { attemptId: string; bindingDigest: string }) => o.store.bindAttempt({ commandId: 'bind:attempt:' + c.attemptId, attemptId: c.attemptId, bindingDigest: c.bindingDigest }),
    launched: async (c: { attemptId: string; pid: number; pidStart: number; session: string }) =>
      o.store.transitionAttempt({ commandId: 'launched:attempt:' + c.attemptId, attemptId: c.attemptId, to: 'launched', actor: 'supervisor', pid: c.pid, pidStart: c.pidStart, session: c.session }),
    unrecordedSpawn: async (id: string) => o.store.unrecordedSpawn({ commandId: 'unrecorded:attempt:' + id, attemptId: id }),
    unrecordedReviewSpawn: async (id: string) => o.store.unrecordedReviewSpawn({ commandId: 'unrecorded:review:' + id, reviewId: id }),
    abandonAttempt: async (id: string) => o.store.transitionAttempt({ commandId: 'abandon:attempt:' + id, attemptId: id, to: 'abandoned', actor: 'service' }),
    endAttempt: async (c: { commandId: string; attemptId: string; exit: Exit; usage: LaunchUsage; stopReason?: string; questions?: Q[]; limits?: { turns: number; overshoot: number; observationDelayMs: number | null } }) => o.store.endAttempt(c),
    // XAIBO-PROD-663 (V1M-T17a3): an R1-R5 finding from main's author monitor; main-only (never a renderer ask)
    recordFinding: async (c: { commandId: string; runId: string; taskId: string; rule: 'R1' | 'R2' | 'R3' | 'R4' | 'R5'; session: string }) => o.store.recordFinding(c),
    recordReviewIntent: async (c: Parameters<S['recordReviewIntent']>[0]) => o.store.recordReviewIntent(c),
    transitionReview: async (c: Parameters<S['transitionReview']>[0]) => o.store.transitionReview(c),
    completeReview: async (c: Parameters<S['completeReview']>[0]) => o.store.completeReview(c),
    decideRound: async (c: Parameters<S['decideRound']>[0]) => o.store.decideRound(c),
    reviewFamily: async (id: string) => o.store.reviewFamily(id),
    recordCandidateReviewIntent: async (c: Parameters<S['recordCandidateReviewIntent']>[0]) => o.store.recordCandidateReviewIntent(c),
    transitionCandidateReview: async (c: Parameters<S['transitionCandidateReview']>[0]) => o.store.transitionCandidateReview(c),
    recordCandidateReview: async (c: Parameters<S['recordCandidateReview']>[0]) => o.store.recordCandidateReview(c),
    runState: async (runId: string) => { const r = o.store.run(runId); return r && r !== 'unavailable' ? r.state : null; },
    endReview: async (c: { commandId: string; reviewId: string; exit: Exit; usage: LaunchUsage }) => o.store.endReview(c),
    loseAuthority: async (c: { commandId: string; runId: string; reason: string; inflight: string[] }) => o.store.loseAuthorityJournal(c),
    recordAuthorityLost: async (c: { commandId: string; runId: string; reason: string; decidedAt: number; detectedAt: number; results: LeaseStop[] }) => o.store.recordAuthorityLost(c),
    reconcileLaunches: async (c: { commandId: string; confirmedRuns: string[]; leasesUnavailable: boolean; activePrincipals: string[]; spawned?: string[] }) => o.store.reconcileLaunches(c),
    requestStop: async (runId: string) => o.store.requestStop(runId, 'owner'),
    /** Code review M1: resume = authorize in resume mode + paused -> running + gap acknowledgment, one transaction. */
    resume: async (c: { runId: string; approval: { approvalId: string; grantDigest: string } }) =>
      o.store.resumeRun({ commandId: 'resume:' + c.approval.approvalId, runId: c.runId, approval: c.approval, check: () => authorize({ ...base(c.runId), action: 'check', resume: true }) }),
    runningRuns: async () => o.store.runIds(['running']),
    openRuns: async () => o.store.runIds(['approved', 'running', 'paused', 'stopping']),
    reconcileWorktrees: async () => (o.reconcileWorktrees ? o.reconcileWorktrees() : 0),
    // XAIBO-PROD-648 (V1M-T15c): main calls these only with values it built from parsed renderer ids and its own facts
    approvalOffer: async (c: { runId: string; facts: ApprovalFacts }) => (o.approvals ? o.approvals.offer(c) : none),
    approveRun: async (c: { runId: string; digest: string; issuedAt: number; facts: ApprovalFacts }) => (o.approvals ? o.approvals.approve(c) : none),
    resumeOffer: async (runId: string) => (o.approvals ? o.approvals.resumeOffer(runId) : none),
    missionChecks: async (runId: string) => (o.approvals ? o.approvals.runChecks(runId) : none), // XAIBO-PROD-651: main shows the lines to install
    missionList: async (c: { cursor: number | null; limit: number }) => views.list(c),
    missionView: async (runId: string) => views.view(runId),
    missionTasks: async (c: { runId: string; cursor: number; limit: number }) => views.tasks(c),
    missionAudit: async (c: { runId: string; after: number | null; limit: number }) => views.audit(c),
    missionArtifact: async (c: { runId: string; name: 'prd' | 'plan' | 'tasks'; offset: number }) => views.artifact(c),
    autonomy: async () => ({ ok: true as const, policy: o.settings?.get() ?? null, presets: PRESETS }),
    setAutonomy: async (x: unknown) => (o.settings ? o.settings.set(x) : none),
    // XAIBO-PROD-649 (V1M-T15d): intake/draft operations; the worktree comes from main's native picker only
    intakeOpen: async (c: { worktree: string; slug: string }) => (o.intakes ? o.intakes.open(c) : none),
    intakeReview: async (id: string) => (o.intakes ? o.intakes.review(id) : none),
    intakeQuestions: async (c: { intakeId: string; cursor: number }) => (o.intakes ? o.intakes.questions(c) : none),
    intakeText: async (c: { intakeId: string; name: 'prd' | 'plan' | 'tasks'; offset: number }) => (o.intakes ? o.intakes.text(c) : none),
    intakeAnswer: async (c: { intakeId: string; questionId: string; text: string }) => (o.intakes ? o.intakes.answer(c) : none),
    intakeDefault: async (c: { intakeId: string; questionId: string }) => (o.intakes ? o.intakes.acceptDefault(c) : none),
    intakeApprove: async (id: string) => (o.intakes ? o.intakes.approve(id) : none),
    intakeClose: async (id: string) => (o.intakes ? o.intakes.close(id) : none),
    // XAIBO-PROD-652 (V1M-T15g): main's run loop (parent channel only); each op validates its own arguments
    startRun: async (runId: string) => (dispatch ? dispatch.startRun(runId) : none),
    checkPlan: async (runId: string) => (dispatch ? dispatch.checkPlan(runId) : none),
    nextAttempt: async (c: { runId: string; principal: string }) => (dispatch ? dispatch.nextAttempt(c) : none),
    taskLaunched: async (attemptId: string) => (dispatch ? dispatch.taskLaunched(attemptId) : none),
    verifyInputs: async (c: { attemptId: string; cursor: number }) => (dispatch ? dispatch.verifyInputs(c) : none),
    recordCheckEvidence: async (c: { attemptId: string; digest: string; body: string }) => (dispatch ? dispatch.recordCheckEvidence(c) : none),
    checked: async (attemptId: string) => (dispatch ? dispatch.checked(attemptId) : none),
    verifyFailed: async (c: { attemptId: string; reason: string }) => (dispatch ? dispatch.verifyFailed(c) : none),
    // XAIBO-PROD-653 (V1M-T15h): the review leg
    reviewInputs: async (attemptId: string) => (dispatch ? dispatch.reviewInputs(attemptId) : none),
    readBase: async (c: { attemptId: string; oid: string }) => (dispatch ? dispatch.readBase(c) : none),
    reviewed: async (attemptId: string) => (dispatch ? dispatch.reviewed(attemptId) : none),
    // XAIBO-PROD-655 (V1M-T15j): the run finish
    integrate: async (runId: string) => (finish ? finish.integrate(runId) : none),
    candidatePrepare: async (c: Parameters<NonNullable<typeof finish>['candidatePrepare']>[0]) => (finish ? finish.candidatePrepare(c) : none),
    candidateRecord: async (c: Parameters<NonNullable<typeof finish>['candidateRecord']>[0]) => (finish ? finish.candidateRecord(c) : none),
    candidateReviewInputs: async (c: { runId: string; integrationId: string; cursor: number }) => (finish ? finish.candidateReviewInputs(c) : none),
    candidateReadBase: async (c: { runId: string; integrationId: string; oid: string }) => (finish ? finish.candidateReadBase(c) : none),
    candidateReviewed: async (c: { runId: string; integrationId: string }) => (finish ? finish.candidateReviewed(c) : none),
    integrationPrepare: async (c: { runId: string; integrationId: string }) => (finish ? finish.integrationPrepare(c) : none),
    finishRun: async (runId: string) => (finish ? finish.finishRun(runId) : none),
  };
}
export type MissionPort = ReturnType<typeof createInProcessPort>;
