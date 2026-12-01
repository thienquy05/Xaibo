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
import type { Flight, Lease, LeaseStop, StopResult } from './supervisor.ts';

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
 *  XAIBO-PROD-668 (owner D-M-35): the first failed or timed-out check fails closed ('unavailable', which also covers a refusal with
 *  no pause reason and no stopped/not-running code); each check is bounded at one tick, so a hang is detected within two ticks
 *  and a hung service is stopped within M20's 5 s (a merely slow service pauses the run; the owner resumes it); a blocked run is left to whoever blocked it. */
export function createWatchdog(o: { port: Pick<MissionPort, 'cheapCheck'>; supervisor: Pick<AuthoritySupervisor, 'blocked'>; runId: string; tickMs?: number; live: () => { usd: number; tokens: number }; onLose: (reason: string) => void }) {
  const tickMs = o.tickMs ?? 1_000;
  let busy = false, done = false;
  const lose = (why: string) => { if (done) return; done = true; clearInterval(timer); o.onLose(why); };
  const timer = setInterval(() => {
    if (done || busy || o.supervisor.blocked(o.runId)) return;
    busy = true;
    let timeout: NodeJS.Timeout | undefined;
    const bounded = Promise.race([o.port.cheapCheck({ runId: o.runId, live: o.live() }), new Promise<never>((_, rej) => { timeout = setTimeout(() => rej(new Error('timeout')), tickMs); })]);
    void bounded.then((r) => {
      // code review H1: ANY refusal ends authority (a halted store, a clock jump, a run paused or stopped elsewhere)
      if (!r.ok) lose(r.pause ?? (r.code === 'stopped' || r.code === 'not-running' ? r.code : 'unavailable'));
    }, () => { lose('unavailable'); }).finally(() => { clearTimeout(timeout); busy = false; });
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

/** Code review M1: resume is the store's one transaction behind the real authority check; only then main opens the run gate.
 *  V1M-T15a R6 / review L8: the run's watch is created before the gate opens, so no launch ever runs unwatched. */
export async function resumeMissionRun(o: { port: Pick<MissionPort, 'resume'>; supervisor: Pick<AuthoritySupervisor, 'unblockRun'>; runId: string; approval: { approvalId: string; grantDigest: string }; watches: Pick<RunWatches, 'watch'>;
  /** XAIBO-PROD-682 (GM-3 h1): an owner Stop pressed while the resume was in flight wins over its reply. */
  stopped?: () => boolean }) {
  const r = await o.port.resume({ runId: o.runId, approval: o.approval });
  if (r.ok && o.stopped?.()) return { ok: false as const, code: 'stopped' }; // GM-3 review: never report a resume the Stop overrode
  if (r.ok) { o.watches.watch(o.runId); o.supervisor.unblockRun(o.runId); }
  return r;
}

/** V1M-T15a (D-M-07 stop-marks caller, review M7): an owner Stop closes the gate and starts every stop before the journal; a journal that
 *  is hung, halted or down leaves a stop mark that the next reconcile applies first. */
export async function stopMissionRun(o: { port: Pick<MissionPort, 'requestStop'>; supervisor: Pick<AuthoritySupervisor, 'blockRun' | 'stopRun'>; stops: StopMarks; runId: string; timeoutMs?: number }) {
  o.supervisor.blockRun(o.runId);
  const stops = o.supervisor.stopRun(o.runId, 'owner');
  const r = await within(o.port.requestStop(o.runId), o.timeoutMs ?? 2_000);
  const journaled = r?.journaled === true;
  // XAIBO-PROD-665 (review MEDIUM): durable = the Stop survives a main restart (journaled, or a saved stop mark); false only when both failed
  const durable = journaled || o.stops.add(o.runId);
  return { journaled, durable, results: await stops };
}

/** XAIBO-PROD-679 (V1M-T18a, GM-EC127, owner D-M-47): an owner takeover of one worker lease ends the run's authority. The gate closes,
 *  that lease is stopped as a takeover (its user stays out of the pool while the owner works as it) and the run's other leases as ends,
 *  then loseAuthority pauses the run (queued intents dropped, in-flight kept) and the run waits for the owner to resume. The taken-over
 *  lease answers from its own takeover: the run-wide end stop of it is refused as not-active while the takeover runs.
 *  ponytail: no renderer entry yet; opening a mission worker session interactively is v1-A (GM-EC111 split), which calls this. */
export async function takeoverMission(o: { port: Pick<MissionPort, 'loseAuthority' | 'recordAuthorityLost'>; supervisor: Pick<AuthoritySupervisor, 'blockRun' | 'inflight' | 'stopRun' | 'leases'> & { takeover(id: string): Promise<{ ok: true; value: StopResult } | { ok: false; code: string }> }; runId: string; leaseId: string; now: () => number; timeoutMs?: number }) {
  const sup = o.supervisor;
  if (!sup.leases().some((l) => l.id === o.leaseId && l.runId === o.runId && l.state === 'active')) return { ok: false as const, code: 'not-found' };
  sup.blockRun(o.runId);
  const detectedAt = o.now();
  const base = { leaseId: o.leaseId, runId: o.runId };
  let takenOver = false; // code review L2: only a confirmed takeover; the caller opens nothing as that user otherwise
  const mine = sup.takeover(o.leaseId).then((r): LeaseStop => { takenOver = r.ok && r.value.stopped; return r.ok ? { ...base, stopped: r.value.stopped, survivors: r.value.survivors, elapsedMs: r.value.elapsedMs } : { ...base, stopped: false, survivors: [], code: r.code }; },
    (): LeaseStop => ({ ...base, stopped: false, survivors: [], code: 'error' }));
  const supervisor = { blockRun: () => { /* closed above, before the takeover started */ }, inflight: (id: string) => sup.inflight(id),
    stopRun: async (id: string, why: string) => {
      const [t, rest] = await Promise.all([mine, sup.stopRun(id, why)]);
      // code review M1: a takeover refused because an end stop of that lease was already running reports that real stop
      const theirs = rest.find((x) => x.leaseId === o.leaseId);
      return [t.code !== undefined && theirs && theirs.code === undefined ? theirs : t, ...rest.filter((x) => x.leaseId !== o.leaseId)];
    } };
  const value = await loseAuthority({ port: o.port, supervisor, runId: o.runId, reason: 'takeover', detectedAt, now: o.now, ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}) });
  return { ok: true as const, value: { ...value, takenOver } };
}

/** V1M-T15a (D-M-07 live spend registry, review L9): the live spend of running launches per run. Each counts at least its launch cap
 *  (a failing or empty peek counts the cap), so spendCheck's "beyond the cap" reads the excess per launch; entries leave only when the
 *  launch's end is recorded. */
export interface LiveSpend { add(runId: string, launchId: string, peek: () => { usd: number; tokens: number } | null, capUsd: number): void; remove(runId: string, launchId: string): void; sum(runId: string): { usd: number; tokens: number } }
export function createLiveSpend(): LiveSpend {
  const runs = new Map<string, Map<string, { peek: () => { usd: number; tokens: number } | null; cap: number }>>();
  return {
    add(runId, launchId, peek, capUsd) { let m = runs.get(runId); if (!m) { m = new Map(); runs.set(runId, m); } m.set(launchId, { peek, cap: capUsd }); },
    remove(runId, launchId) { const m = runs.get(runId); m?.delete(launchId); if (m && !m.size) runs.delete(runId); },
    sum(runId) {
      let usd = 0, tokens = 0;
      for (const { peek, cap } of runs.get(runId)?.values() ?? []) {
        let v: { usd: number; tokens: number } | null = null;
        try { v = peek(); } catch { v = null; }
        usd += Math.max(cap, v && Number.isFinite(v.usd) && v.usd >= 0 ? v.usd : 0);
        if (v && Number.isFinite(v.tokens) && v.tokens >= 0) tokens += v.tokens;
      }
      return { usd, tokens };
    },
  };
}

/** V1M-T15a R6 (D-M-07, review L8): one watchdog per running run, fed by the live spend registry. A refusal on a terminal run ends the
 *  watch quietly only when no lease or flight of the run remains (otherwise the run is stopped); any other refusal loses authority. */
export interface RunWatches { watch(runId: string): void; unwatch(runId: string): void; watching(): string[] }
const TERMINAL = new Set(['stopped', 'completed', 'failed']);
export function createRunWatches(o: { port: Pick<MissionPort, 'cheapCheck' | 'runState'>; supervisor: Pick<AuthoritySupervisor, 'blocked' | 'leases' | 'inflight' | 'stopRun'>; live: LiveSpend; tickMs?: number; onLose: (runId: string, reason: string) => void }): RunWatches {
  const dogs = new Map<string, { stop(): void }>();
  const unwatch = (runId: string) => { dogs.get(runId)?.stop(); dogs.delete(runId); };
  return {
    watch(runId) {
      if (dogs.has(runId)) return;
      dogs.set(runId, createWatchdog({ port: o.port, supervisor: o.supervisor, runId, ...(o.tickMs !== undefined ? { tickMs: o.tickMs } : {}), live: () => o.live.sum(runId), onLose: (why) => {
        dogs.delete(runId);
        // D-M-35 / XAIBO-PROD-682 (GM-3 e1): every refusal with a reason was computed on a running run, so it loses authority at once; only
        // stopped and not-running ask the service whether the run ended (then its leases stop quietly)
        if (why !== 'stopped' && why !== 'not-running') { o.onLose(runId, why); return; }
        void (async () => {
          const state = await o.port.runState(runId).catch(() => null);
          if (state !== null && TERMINAL.has(state)) {
            if (o.supervisor.leases().some((l) => l.runId === runId) || o.supervisor.inflight(runId).length) await o.supervisor.stopRun(runId, 'terminal');
            return;
          }
          o.onLose(runId, why);
        })();
      } }));
    },
    unwatch,
    watching: () => [...dogs.keys()],
  };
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
  const refused: PendingEnd[] = [];
  for (const e of o.pending.all()) {
    const res = await settle(e.kind === 'attempt'
      ? o.port.endAttempt({ commandId: e.key, attemptId: e.id, exit: e.exit, usage: e.usage, ...(e.stopReason ? { stopReason: e.stopReason } : {}), ...(e.questions?.length ? { questions: e.questions } : {}), ...(e.limits ? { limits: e.limits } : {}) })
      : o.port.endReview({ commandId: e.key, reviewId: e.id, exit: e.exit, usage: e.usage }));
    if (res?.ok) { o.pending.remove(e.key); continue; } // a duplicate is done too
    // code review H2: the store never recorded that launch; its spawn may have spent, so its intent becomes unknown spend
    if (res && !res.ok && res.code === 'invalid') spawned.push(e.id); // V1M-T15a code review 2: reviews too
    if (res && !res.ok && ['invalid', 'not-found', 'conflict'].includes(res.code)) refused.push(e);
  }
  await settle(o.port.reconcileWorktrees());
  const left = o.supervisor.leases();
  const confirmedRuns = ((await settle(o.port.openRuns())) ?? []).filter((id) => !left.some((l) => l.runId === id));
  const activePrincipals = r.ok ? r.value.flatMap((x) => (x.user ? [x.user] : [])) : [];
  const done = await settle(o.port.reconcileLaunches({ commandId: 'reconcile:' + o.now() + '-' + (++seq), confirmedRuns, leasesUnavailable: unavailable, activePrincipals, spawned }));
  if (done?.ok) { // code review R4: only once reconciled
    // V1M-T15a (D-M-07 triple fault): a refused spawned end stays until the store reports its restart fact (its run may be unconfirmed)
    const facts = new Set(done.value.facts);
    for (const e of refused) if (!spawned.includes(e.id) || facts.has(e.id)) o.pending.remove(e.key);
    o.supervisor.clearAll();
  }
  return done;
}

export interface PendingEnd { key: string; kind: 'attempt' | 'review'; id: string; exit: Exit; usage: LaunchUsage; stopReason?: string; questions?: { category: string; length: number }[]; limits?: { turns: number; overshoot: number; observationDelayMs: number | null } }
/** XAIBO-PROD-665 (V1M-T17b2): add/remove return whether the file was saved; a failed save (disk full) never throws and keeps the state in memory. */
export interface PendingEnds { add(e: PendingEnd): boolean; remove(key: string): boolean; all(): PendingEnd[]; corrupt(): boolean }
const KEY = /^end:(attempt|review):[\x21-\x7e]{1,128}$/;
const validEnd = (e: unknown): e is PendingEnd => {
  const x = e as PendingEnd;
  return !!x && typeof x === 'object' && typeof x.key === 'string' && KEY.test(x.key) && (x.kind === 'attempt' || x.kind === 'review') && typeof x.id === 'string'
    && x.key === 'end:' + x.kind + ':' + x.id && !!x.exit && typeof x.exit === 'object' && !!x.usage && typeof x.usage === 'object' && (x.stopReason === undefined || typeof x.stopReason === 'string')
    && (x.questions === undefined || (Array.isArray(x.questions) && x.questions.length <= 5)) // the store validates each entry
    && (x.limits === undefined || (!!x.limits && typeof x.limits === 'object' && !Array.isArray(x.limits))); // XAIBO-PROD-664: the store validates the fields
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
  const save = (): boolean => { try { privateDir(dir); atomicWrite(file, JSON.stringify({ schema: 1, ends }), 0o600); fsyncDir(dir); return true; } catch { return false; } };
  return {
    add(e) { ends = [...ends.filter((x) => x.key !== e.key), e]; return save(); },
    remove(key) { ends = ends.filter((x) => x.key !== key); return save(); },
    all: () => ends.map((e) => ({ ...e })),
    corrupt: () => bad,
  };
}

/** XAIBO-PROD-665: as PendingEnds. A stop mark that could not be saved stays in memory only: when the store could not journal the Stop
 *  either, a main restart loses it (the run is driven again), so callers report durable: false to the owner. */
export interface StopMarks { add(runId: string): boolean; remove(runId: string): boolean; all(): string[]; corrupt(): boolean }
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
  const save = (): boolean => { try { privateDir(dir); atomicWrite(file, JSON.stringify({ schema: 1, runs }), 0o600); fsyncDir(dir); return true; } catch { return false; } };
  return {
    add(runId) { if (!RUN.test(runId)) return true; if (!runs.includes(runId)) runs = [...runs, runId]; return save(); }, // GM-3 e2: a repeat retries the save
    remove(runId) { runs = runs.filter((x) => x !== runId); return save(); },
    all: () => [...runs],
    corrupt: () => bad,
  };
}
