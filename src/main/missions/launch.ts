// XAIBO-PROD-642 (V1M-T11; design .handoff/v1m-t11-design.md v3; carried from T08/T10): one author launch end to end. Only a fresh
// intent with current authority launches; the supervisor marks it in flight in the same tick as the spawn; the launch is recorded
// (pid is sudo's, ponytail: pid_start is the launch clock, not the process start time; identity is the lease, and no reconcile path reads
// either); the end and its usage go through the port with a deterministic command id, kept in pending ends until delivered; a stopped
// launch parks its task; a refusal that pauses loses authority.
import type { LaunchUsage } from '../../service/missions/ingestion.ts';
import { createLimitGuard } from '../../service/missions/limits.ts';
import { createFindingDetector, type Rule } from '../../service/missions/findings.ts';
import { createHash } from 'node:crypto';
import { parseQuestions } from '../../service/missions/escalation.ts';
import type { MissionPort } from '../../service/missions/port.ts';
import { loseAuthority, type AuthoritySupervisor, type LiveSpend, type PendingEnds } from './authority.ts';

type Exit = { code: number | null; signal: string | null };
const RESTART_USAGE: LaunchUsage = { tokens: { uncachedInput: null, cacheRead: null, cacheWrite: null, output: null }, tokenCoverage: 'unavailable', amountUsd: null,
  basis: 'token_table', coverage: 'unavailable', gaps: ['restart'], messages: 0 };
type StartResult = { ok: true; value: { held: { pid?: number }; live?: () => { usd: number; tokens: number } | null } } | { ok: false; code: string };
type StartFn = (o: Record<string, unknown> & { supervisor: unknown; onStop: (why: string) => void; onEnd: (e: { exit: Exit; usage: LaunchUsage; result?: Record<string, unknown> | null; hints?: number }) => void }) => StartResult;
type LaunchSupervisor = Pick<AuthoritySupervisor, 'blockRun' | 'inflight' | 'stopRun' | 'blocked' | 'leases'> & {
  launch?: (id: string, c: Record<string, unknown>) => unknown; stop?: (id: string, reason: string) => Promise<unknown>;
};

export async function launchAttempt(o: {
  port: MissionPort; supervisor: LaunchSupervisor; runId: string; leaseId: string; attemptId: string; session: string; pending: PendingEnds; now: () => number;
  start: StartFn; startOptions: Record<string, unknown>;
  /** V1M-T15a (D-M-07): the run's live spend registry; the watchdog reads it. */
  live: LiveSpend;
  /** XAIBO-PROD-652 (V1M-T15g): called once when the end of a recorded launch has been handled (delivered or kept in pending ends). */
  onFinished?: () => void;
}): Promise<{ ok: true } | { ok: false; code: string; pause?: string }> {
  const a = await o.port.attempt(o.attemptId);
  if (!a || a.state !== 'intent' || a.runId !== o.runId) return { ok: false, code: 'not-intent' }; // review M5(d): never twice
  // V1M-T15a R5 (D-M-07): an active author lease of this run held by the attempt's principal, and a binding that names this lease, attempt,
  // session and principal; anything else abandons the intent before any spawn
  const lease = o.supervisor.leases().find((l) => l.id === o.leaseId);
  const b = (o.startOptions as { binding?: { leaseId?: unknown; attemptId?: unknown; session?: unknown; principal?: unknown } }).binding;
  if (!lease || lease.state !== 'active' || lease.role !== 'author' || lease.runId !== o.runId || lease.user !== a.principal
    || !b || b.leaseId !== o.leaseId || b.attemptId !== o.attemptId || b.session !== o.session || b.principal !== a.principal
    // V1M-T15b (D-M-12, review M4/L5): the spawned binding is the one journaled by bindAttempt (64 hex, never undefined = undefined), and
    // the launch scope is the scheduler's persisted scope
    || typeof a.bindingDigest !== 'string' || !/^[0-9a-f]{64}$/.test(a.bindingDigest) || (o.startOptions as { intentDigest?: unknown }).intentDigest !== a.bindingDigest
    || typeof a.contractDigest !== 'string' || !/^[0-9a-f]{64}$/.test(a.contractDigest) // code review 4: never an undefined contract check
    || typeof a.scope !== 'string' || (b as { scopeSha?: unknown }).scopeSha !== createHash('sha256').update(a.scope).digest('hex')) {
    await o.port.abandonAttempt(o.attemptId);
    return { ok: false, code: 'binding' };
  }
  const bound = { ...b }; // code review 4: the binding checked here is the one spawned, whatever the caller does with its options later
  const auth = await o.port.authorize({ runId: o.runId, action: 'dispatch', attemptId: o.attemptId });
  if (!auth.ok) {
    if (auth.pause) await loseAuthority({ port: o.port, supervisor: o.supervisor, runId: o.runId, reason: auth.pause, detectedAt: o.now(), now: o.now });
    return auth;
  }
  if (o.supervisor.blocked(o.runId)) return { ok: false, code: 'blocked' };
  const flight = { kind: 'attempt' as const, id: o.attemptId };
  // review N2: the supervisor marks the spawn in flight; the wrapper only adds what the spawn is for
  const supervisor = { ...o.supervisor, launch: (id: string, c: Record<string, unknown>) => o.supervisor.launch?.(id, { ...c, launch: flight }) };
  let stopReason: string | undefined;
  let ended = false;
  let recorded: Promise<boolean> = Promise.resolve(false);
  const lose = (reason: string) => loseAuthority({ port: o.port, supervisor: o.supervisor, runId: o.runId, reason, detectedAt: o.now(), now: o.now });
  const finish = async (e: { exit: Exit; usage: LaunchUsage; result?: Record<string, unknown> | null; hints?: number }) => {
    try { await finishOnce(e); } finally { o.onFinished?.(); }
  };
  const finishOnce = async (e: { exit: Exit; usage: LaunchUsage; result?: Record<string, unknown> | null; hints?: number }) => {
    ended = true; // code review L3: no finding is sent again after the end
    // XAIBO-PROD-663 (review H1): a finding retry with permission-denied hints is a denial, never a quiet retry (code review N8: hints
    // count over the whole attempt, so one earlier denial-like tool error is enough: conservative)
    if (stopReason === 'finding-retry' && (e.hints ?? 0) > 0) stopReason = 'denied-hint';
    if (!(await recorded)) return; // code review L1/H2: an end only for a launch the store recorded
    const key = 'end:attempt:' + o.attemptId;
    // V1M-T15a review M6: questions in the author's result travel with the end (categories and lengths only) and park in its transaction
    const questions = parseQuestions(e.result ?? null);
    // XAIBO-PROD-664 (V1M-T17b1, review M1): the guard's turn facts are part of the end and of its pending entry, so a replay is a duplicate
    const g = guard.report();
    const limits = { turns: g.turns, overshoot: g.overshoot, observationDelayMs: g.observationDelayMs === null ? null : Math.max(0, Math.round(g.observationDelayMs)) };
    const extra = { ...(stopReason ? { stopReason } : {}), ...(questions.length ? { questions } : {}), limits };
    const saved = o.pending.add({ key, kind: 'attempt', id: o.attemptId, exit: e.exit, usage: e.usage, ...extra });
    const res = await o.port.endAttempt({ commandId: key, attemptId: o.attemptId, exit: e.exit, usage: e.usage, ...extra }).catch(() => null);
    if (res?.ok) { o.pending.remove(key); o.live.remove(o.runId, o.attemptId); } // review L9: only once the end is recorded
    // XAIBO-PROD-665 (V1M-T17b2): an end neither saved (disk full) nor delivered would be lost at restart: the run loses authority visibly
    if (!res?.ok && !saved) { await lose('unavailable'); return; }
    if (stopReason === 'ambiguous') { await lose('coverage'); return; } // review L4: an ambiguous count pauses the run
    const after = await o.port.authorize({ runId: o.runId, action: 'check' }).catch(() => null);
    if (after && !after.ok && after.pause) await lose(after.pause);
  };
  // code review M3: the grant's per-launch limits always apply
  const guard = createLimitGuard({ session: o.session, turns: auth.limits.attempt.turns, minutes: auth.limits.attempt.minutes, now: o.now });
  // XAIBO-PROD-663 (V1M-T17a3, design v2): R1-R5 on this attempt; the store decides (Q38) and every reachable decision stops the launch.
  // A timeout or busy answer resends the same command id (the store replays its decision); otherwise it stops as finding-unavailable (review M2)
  // ponytail (code review N9): the PRD default rule thresholds, not the owner's Settings values the status engine reads; pass them in
  // when the Settings rule screen covers missions
  const findings = createFindingDetector({ session: o.session, now: o.now });
  const STOP = { pause: 'finding-pause', retry: 'finding-retry', escalate: 'finding-escalate' } as const;
  const onFinding = async (rule: string): Promise<string | null> => {
    for (let i = 0; i < 3; i++) {
      if (ended) return null;
      if (i) await new Promise((r) => setTimeout(r, 100 * i)); // security review N6: a short backoff under a busy port
      if (ended) return null;
      const f = await o.port.recordFinding({ commandId: 'finding:' + o.attemptId + ':' + rule, runId: o.runId, taskId: a.taskId, rule: rule as Rule, session: o.session }).catch(() => null);
      if (f?.ok) return STOP[f.value.action];
      if (f && !['busy', 'unavailable'].includes(f.code)) break;
    }
    return 'finding-unavailable';
  };
  // review L6: the granted contract comes from the attempt row and is set after the caller's options
  const r = o.start({ ...o.startOptions, binding: bound, supervisor, guard, findings, onFinding, intentDigest: a.bindingDigest, expectContract: a.contractDigest,
    onStop: (why) => { if (stopReason === undefined || (stopReason === 'finding-retry' && why !== 'finding-retry')) stopReason = why; }, onEnd: (e) => { void finish(e); } }); // review H1: a later stop replaces finding-retry
  const pid = r.ok ? r.value.held.pid : undefined;
  if (!r.ok || !pid) { // review L1: a spawn that never started is abandoned, never launched, and has no usage
    await o.port.abandonAttempt(o.attemptId);
    return r.ok ? { ok: false, code: 'spawn' } : r;
  }
  o.live.add(o.runId, o.attemptId, (r.ok && r.value.live) || (() => null), auth.limits.launchCapUsd);
  const launched = o.port.launched({ attemptId: o.attemptId, pid, pidStart: o.now(), session: o.session }).then((l) => l, () => null);
  recorded = launched.then((l) => l?.ok === true);
  const l = await launched;
  if (l?.ok) return { ok: true };
  // code review H2: a process that runs without a recorded launch is stopped at once (its spend becomes a restart fact if needed)
  await o.supervisor.stop?.(o.leaseId, 'unrecorded');
  o.live.remove(o.runId, o.attemptId); // code review 7: no stale entry (its spend is the unknown-spend fact below)
  // code review R1: its possible spend is recorded as unknown at once, or kept for the restart when the service cannot answer
  const fact = await o.port.unrecordedSpawn(o.attemptId).catch(() => null);
  if (!fact?.ok && !o.pending.add({ key: 'end:attempt:' + o.attemptId, kind: 'attempt', id: o.attemptId, exit: { code: null, signal: null }, usage: RESTART_USAGE })) await lose('unavailable'); // XAIBO-PROD-665
  return { ok: false, code: l ? l.code : 'unrecorded' };
}
