// XAIBO-PROD-642 (V1M-T11; design .handoff/v1m-t11-design.md v3 and its security reviews): the main side of authority. Main owns
// the supervisor, so it closes the run gate synchronously, starts every stop before it journals anything (the journal may be down), and
// reports the M20 facts afterwards. The watchdog checks cheap authority every second and fails closed; Quit pauses (it never ends a
// run); a service exit blocks and stops everything; restart reconciles leases, replays pending ends, then the store's launches, and only
// then opens the gate. Pending ends and halted-store stops are kept in atomic 0600 files and validated on read.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { atomicWrite, fsyncDir, privateDir } from '../../service/fs-private.ts';
import type { LaunchUsage } from '../../service/missions/ingestion.ts';
import type { MissionPort } from '../../service/missions/port.ts';
import type { Flight, Lease, LeaseStop } from './supervisor.ts';

type Exit = { code: number | null; signal: string | null };
export interface AuthoritySupervisor {
  blockRun(runId: string): void; unblockRun(runId: string): void; blockAll(): void; clearAll(): void; blocked(runId: string): boolean;
  inflight(runId: string): Flight[]; stopRun(runId: string, reason: string): Promise<LeaseStop[]>; stopAll(reason: string): Promise<LeaseStop[]>;
  reconcile(): Promise<{ ok: true; value: { id: string; stopped: boolean; user?: string; runId?: string }[] } | { ok: false; code: string }>;
  leases(): Lease[];
}
const settle = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);
let seq = 0; // code review L10: two decisions in one millisecond never share a command id
const within = <T>(p: Promise<T>, ms: number): Promise<T | null> => Promise.race([settle(p), new Promise<null>((r) => { setTimeout(() => r(null), ms).unref?.(); })]);

/** Review M1/M2/H5: gate -> stops started -> journal (best effort, any run state) -> await stops -> M20 facts. */
export async function loseAuthority(o: { port: Pick<MissionPort, 'loseAuthority' | 'recordAuthorityLost'>; supervisor: Pick<AuthoritySupervisor, 'blockRun' | 'inflight' | 'stopRun'>; runId: string; reason: string; detectedAt: number; now: () => number; timeoutMs?: number }) {
  const t = o.timeoutMs ?? 2_000; // code review R3: a hung service never holds up the stop or Quit
  o.supervisor.blockRun(o.runId);
  const decidedAt = o.now();
  const n = decidedAt + '-' + (++seq);
  const stops = o.supervisor.stopRun(o.runId, o.reason);
  const inflight = o.supervisor.inflight(o.runId).map((f) => f.id);
  const j = await within(o.port.loseAuthority({ commandId: 'lost:' + o.runId + ':' + n, runId: o.runId, reason: o.reason, inflight }), t);
  const results = await stops;
  await within(o.port.recordAuthorityLost({ commandId: 'lost-facts:' + o.runId + ':' + n, runId: o.runId, reason: o.reason, decidedAt, detectedAt: o.detectedAt, results }), t);
  return { dropped: j?.ok ? j.value.dropped : null, results, survivors: results.flatMap((r) => r.survivors), latencyMs: o.now() - decidedAt };
}

/** Review H3/N3: every tick a cheap authority check with the live spend of running launches; a refusal that pauses is reported once;
 *  two failed or timed-out checks in a row fail closed ('unavailable'); a blocked run is left to whoever blocked it. */
export function createWatchdog(o: { port: Pick<MissionPort, 'cheapCheck'>; supervisor: Pick<AuthoritySupervisor, 'blocked'>; runId: string; tickMs?: number; live: () => { usd: number; tokens: number }; onLose: (reason: string) => void }) {
  const tickMs = o.tickMs ?? 1_000;
  let fails = 0, busy = false, done = false;
  const lose = (why: string) => { if (done) return; done = true; clearInterval(timer); o.onLose(why); };
  const timer = setInterval(() => {
    if (done || busy || o.supervisor.blocked(o.runId)) return;
    busy = true;
    let timeout: NodeJS.Timeout | undefined;
    const bounded = Promise.race([o.port.cheapCheck({ runId: o.runId, live: o.live() }), new Promise<never>((_, rej) => { timeout = setTimeout(() => rej(new Error('timeout')), tickMs * 2); })]);
    void bounded.then((r) => {
      fails = 0;
      // code review H1: ANY refusal ends authority (a halted store, a clock jump, a run paused or stopped elsewhere)
      if (!r.ok) lose(r.pause ?? (r.code === 'stopped' || r.code === 'not-running' ? r.code : 'unavailable'));
    }, () => { if (++fails >= 2) lose('unavailable'); }).finally(() => { clearTimeout(timeout); busy = false; });
  }, tickMs);
  return { stop: () => { done = true; clearInterval(timer); } };
}

/** Quit pauses every running run (it never ends one) and stops everything left. */
export async function quitMissions(o: { port: Pick<MissionPort, 'runningRuns' | 'loseAuthority' | 'recordAuthorityLost'>; supervisor: Pick<AuthoritySupervisor, 'blockAll' | 'blockRun' | 'inflight' | 'stopRun' | 'stopAll'>; now: () => number; timeoutMs?: number }) {
  o.supervisor.blockAll(); // code review M4: nothing launches anywhere from here on
  const runs = (await within(o.port.runningRuns(), o.timeoutMs ?? 2_000)) ?? [];
  await Promise.all(runs.map((runId) => loseAuthority({ port: o.port, supervisor: o.supervisor, runId, reason: 'quit', detectedAt: o.now(), now: o.now, timeoutMs: o.timeoutMs ?? 2_000 })));
  return o.supervisor.stopAll('quit');
}

/** Code review M1: resume is the store's one transaction behind the real authority check; only then main opens the run gate. */
export async function resumeMissionRun(o: { port: Pick<MissionPort, 'resume'>; supervisor: Pick<AuthoritySupervisor, 'unblockRun'>; runId: string; approval: { approvalId: string; grantDigest: string } }) {
  const r = await o.port.resume({ runId: o.runId, approval: o.approval });
  if (r.ok) o.supervisor.unblockRun(o.runId);
  return r;
}

/** Review H1: the service exited while main lives: nothing launches anywhere, and every lease is stopped before the service restarts. */
export async function onServiceExit(o: { supervisor: Pick<AuthoritySupervisor, 'blockAll' | 'stopAll'> }) {
  o.supervisor.blockAll();
  return o.supervisor.stopAll('service-failure');
}

/** Review H1/L9/N1/N5: supervisor.reconcile -> pending-end replay -> worktree reconcile -> reconcileLaunches -> gate open. A run is
 *  confirmed only when no lease of it remains in any state; an unreadable lease or pending file makes every run unknown. */
export async function reconcileMissions(o: { port: Pick<MissionPort, 'endAttempt' | 'endReview' | 'openRuns' | 'reconcileLaunches' | 'reconcileWorktrees' | 'requestStop'>; supervisor: Pick<AuthoritySupervisor, 'blockAll' | 'reconcile' | 'leases' | 'clearAll'>; pending: PendingEnds; stops?: StopMarks; now: () => number }) {
  o.supervisor.blockAll(); // code review L4: closed from the first step
  const r = await o.supervisor.reconcile();
  // review L7: an owner Stop taken while the store was halted is applied before anything else
  for (const runId of o.stops?.all() ?? []) { const s = await settle(o.port.requestStop(runId)); if (s?.journaled) o.stops!.remove(runId); }
  const unavailable = !r.ok || o.pending.corrupt() || (o.stops?.corrupt() ?? false); // code review L3
  const spawned: string[] = [];
  const refused: string[] = [];
  for (const e of o.pending.all()) {
    const res = await settle(e.kind === 'attempt'
      ? o.port.endAttempt({ commandId: e.key, attemptId: e.id, exit: e.exit, usage: e.usage, ...(e.stopReason ? { stopReason: e.stopReason } : {}) })
      : o.port.endReview({ commandId: e.key, reviewId: e.id, exit: e.exit, usage: e.usage }));
    if (res?.ok) { o.pending.remove(e.key); continue; } // a duplicate is done too
    // code review H2: the store never recorded that launch; its spawn may have spent, so its intent becomes unknown spend
    if (res && !res.ok && res.code === 'invalid' && e.kind === 'attempt') spawned.push(e.id);
    if (res && !res.ok && ['invalid', 'not-found', 'conflict'].includes(res.code)) refused.push(e.key);
  }
  await settle(o.port.reconcileWorktrees());
  const left = o.supervisor.leases();
  const confirmedRuns = ((await settle(o.port.openRuns())) ?? []).filter((id) => !left.some((l) => l.runId === id));
  const activePrincipals = r.ok ? r.value.flatMap((x) => (x.user ? [x.user] : [])) : [];
  const done = await settle(o.port.reconcileLaunches({ commandId: 'reconcile:' + o.now() + '-' + (++seq), confirmedRuns, leasesUnavailable: unavailable, activePrincipals, spawned }));
  if (done?.ok) { for (const k of refused) o.pending.remove(k); o.supervisor.clearAll(); } // code review R4: only once reconciled
  return done;
}

export interface PendingEnd { key: string; kind: 'attempt' | 'review'; id: string; exit: Exit; usage: LaunchUsage; stopReason?: string }
export interface PendingEnds { add(e: PendingEnd): void; remove(key: string): void; all(): PendingEnd[]; corrupt(): boolean }
const KEY = /^end:(attempt|review):[\x21-\x7e]{1,128}$/;
const validEnd = (e: unknown): e is PendingEnd => {
  const x = e as PendingEnd;
  return !!x && typeof x === 'object' && typeof x.key === 'string' && KEY.test(x.key) && (x.kind === 'attempt' || x.kind === 'review') && typeof x.id === 'string'
    && x.key === 'end:' + x.kind + ':' + x.id && !!x.exit && typeof x.exit === 'object' && !!x.usage && typeof x.usage === 'object' && (x.stopReason === undefined || typeof x.stopReason === 'string');
};
/** Review N5: ends main could not deliver are kept here and replayed (deterministic command ids make the replay idempotent). */
export function createPendingEnds(dir: string): PendingEnds {
  const file = path.join(dir, 'pending-ends.json');
  let ends: PendingEnd[] = [];
  let bad = false;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { schema?: unknown; ends?: unknown };
    if (raw?.schema === 1 && Array.isArray(raw.ends) && raw.ends.every(validEnd)) ends = raw.ends; else bad = true;
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') bad = true; }
  const save = () => { privateDir(dir); atomicWrite(file, JSON.stringify({ schema: 1, ends }), 0o600); fsyncDir(dir); };
  return {
    add(e) { ends = [...ends.filter((x) => x.key !== e.key), e]; save(); },
    remove(key) { ends = ends.filter((x) => x.key !== key); save(); },
    all: () => ends.map((e) => ({ ...e })),
    corrupt: () => bad,
  };
}

export interface StopMarks { add(runId: string): void; remove(runId: string): void; all(): string[]; corrupt(): boolean }
const RUN = /^[\x21-\x7e]{1,128}$/;
/** Review L7: Stops main took while the store was halted (requestStop answered from memory only), kept until journaled. */
export function createStopMarks(dir: string): StopMarks {
  const file = path.join(dir, 'stops.json');
  let runs: string[] = [];
  let bad = false;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { schema?: unknown; runs?: unknown };
    if (raw?.schema === 1 && Array.isArray(raw.runs) && raw.runs.every((x) => typeof x === 'string' && RUN.test(x))) runs = raw.runs; else bad = true;
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') bad = true; } // code review L3: corrupt = every run unknown
  const save = () => { privateDir(dir); atomicWrite(file, JSON.stringify({ schema: 1, runs }), 0o600); fsyncDir(dir); };
  return {
    add(runId) { if (RUN.test(runId) && !runs.includes(runId)) { runs = [...runs, runId]; save(); } },
    remove(runId) { runs = runs.filter((x) => x !== runId); save(); },
    all: () => [...runs],
    corrupt: () => bad,
  };
}
