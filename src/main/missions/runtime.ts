// XAIBO-PROD-647 (V1M-T15b; design .handoff/v1m-t15b-design.md v2 D, review H2/L7/L8): main's mission lifecycle over the remote port.
// Boot waits for any service-exit stop, reconciles, then watches every running run. Quit closes every gate and starts every stop from
// local leases before any port call, journals best effort, and returns only when the stops finished (bounded by the supervisor's
// budget). A service exit resets the remote port and stops everything. Without a mission supervisor (users not provisioned) nothing
// launches; Stop still journals through the service when it can, and a mark is kept when it cannot.
import type { MissionPort } from '../../service/missions/port.ts';
import { onServiceExit, quitMissions, reconcileMissions, resumeMissionRun, stopMissionRun, type AuthoritySupervisor, type LiveSpend, type PendingEnds, type RunWatches, type StopMarks } from './authority.ts';

export function createMissionRuntime(o: { port: MissionPort; reset: (why: string) => void; supervisor: AuthoritySupervisor | null; pending: PendingEnds; stops: StopMarks;
  live: LiveSpend; watches: RunWatches; now: () => number;
  /** XAIBO-PROD-652 (V1M-T15g): the run loop; boot drives approved and running runs (review M10), a resume drives its run. */
  drive?: (runId: string) => void;
  /** Code review L5: revokes a crashed lease's leftover ACEs at boot, before any drive. */
  recover?: () => Promise<unknown> }) {
  // XAIBO-PROD-650 (V1M-T15e review 8): set once by provisioning (never replaced or cleared); every method reads it when called
  let sup = o.supervisor;
  let exiting: Promise<unknown> = Promise.resolve();
  let gen = 0; // code review 2: bumped by every service exit; a boot from an older generation never clears the gates
  let booting: Promise<unknown> = Promise.resolve();
  const stopping = new Set<string>(); // re-review: an owner Stop in flight always wins over a resume fallback
  return {
    get provisioned() { return sup !== null; },
    setSupervisor(s: AuthoritySupervisor) { if (sup) throw new Error('mission supervisor already set'); sup = s; },
    live: o.live,
    boot() {
      const s = sup;
      if (!s) return Promise.resolve(null);
      const run = booting.then(async () => { // code review 2: boots run one at a time
        const g = gen;
        await exiting.catch(() => undefined); // review L8: never reconcile while an exit stop is still sweeping
        const guarded = { ...s, clearAll: () => { if (g === gen) s.clearAll(); } };
        const r = await reconcileMissions({ port: o.port, supervisor: guarded, pending: o.pending, stops: o.stops, now: o.now });
        if (g === gen) for (const id of (await o.port.runningRuns().catch(() => null)) ?? []) o.watches.watch(id);
        if (g === gen && r?.ok) await o.recover?.().catch(() => null);
        if (g === gen && r?.ok) for (const id of (await o.port.openRuns().catch(() => null)) ?? []) {
          const st = await o.port.runState(id).catch(() => null);
          if (st === 'approved' || st === 'running') o.drive?.(id);
        }
        return r;
      });
      booting = run.catch(() => null);
      return run;
    },
    async quit() {
      if (!sup) return [];
      sup.blockAll();
      const stops = sup.stopAll('quit'); // review H2: from local leases, before any port call
      stops.catch(() => undefined); // code review 3: observed while the journal waits; the caller still gets the rejection
      await quitMissions({ port: o.port, supervisor: sup, now: o.now }).catch(() => null); // best-effort journal; its stopAll joins the running stops
      return stops;
    },
    serviceExit() {
      o.reset('exit'); // review L8: waiting calls settle at once
      if (!sup) return Promise.resolve([]);
      gen++;
      exiting = onServiceExit({ supervisor: sup }).catch(() => []); // code review 3: never an unhandled rejection
      return exiting;
    },
    async stop(runId: string) {
      stopping.add(runId); // before the gate closes, so a resume fallback that re-reads later never reopens it
      if (sup) return stopMissionRun({ port: o.port, supervisor: sup, stops: o.stops, runId });
      const r = await o.port.requestStop(runId).catch(() => null);
      const journaled = r?.journaled === true;
      return { journaled, durable: journaled || o.stops.add(runId), results: [] }; // XAIBO-PROD-665 (review MEDIUM)
    },
    async resume(runId: string, approval: { approvalId: string; grantDigest: string }) {
      if (!sup) return { ok: false as const, code: 'unprovisioned' };
      // GM-3 re-review: a Stop in flight or a stop mark the journal never took wins before the service is even asked
      if (stopping.has(runId) || o.stops.all().includes(runId)) return { ok: false as const, code: 'stopped' };
      const before = await o.port.runState(runId).catch(() => null);
      try { const r = await resumeMissionRun({ port: o.port, supervisor: sup, runId, approval, watches: o.watches, stopped: () => stopping.has(runId) }); if (r.ok && !stopping.has(runId)) o.drive?.(runId); return r; }
      catch (e) { // review L7 / code review 1: only a timed-out resume of a paused run with no stop mark, now running, opens the gate
        const code = e instanceof Error ? e.message : 'failed';
        if (code !== 'timeout' || before !== 'paused' || o.stops.all().includes(runId)) return { ok: false as const, code };
        if ((await o.port.runState(runId).catch(() => null)) !== 'running' || stopping.has(runId)) return { ok: false as const, code: 'timeout' };
        o.watches.watch(runId);
        sup.unblockRun(runId);
        o.drive?.(runId); // XAIBO-PROD-682 (GM-3 h2): as an answered resume does; the previous drive of a paused run has ended
        return { ok: true as const, value: [] as string[] };
      }
    },
  };
}
