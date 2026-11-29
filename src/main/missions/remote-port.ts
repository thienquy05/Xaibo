// XAIBO-PROD-647 (V1M-T15b; design .handoff/v1m-t15b-design.md v2 B, review L7/L8): main's end of the mission port. Every
// MissionPort operation becomes one correlated command on the parent channel; arguments are checked before sending (bad shape or
// size rejects 'invalid' locally); at most 256 calls wait; each has a timeout (resume and reconcileLaunches longer); reset() on a
// service exit or respawn rejects every waiting call at once; ids keep increasing across resets. Callers bound or settle every call.
import { MISSION_ARGS_MAX, MISSION_OPS, missionJson, type MissionOp, type ServiceCommand, type ServiceEvent } from '../../shared/ipc.ts';
import type { MissionPort } from '../../service/missions/port.ts';

const SLOW = new Set<MissionOp>(['resume', 'reconcileLaunches', 'approvalOffer', 'approveRun', 'nextAttempt', 'verifyInputs', 'reviewInputs', 'readBase', 'candidateReviewInputs', 'candidateReadBase', 'integrationPrepare', 'candidateReviewed']);
// XAIBO-PROD-655 (V1M-T15j): git materialization, repeated cat-file and the report write can take longer than the slow bound
const LONG = new Set<MissionOp>(['integrate', 'candidatePrepare', 'candidateRecord', 'finishRun']); // XAIBO-PROD-648 review 3: git, re-hash and fsynced writes
export function createRemotePort(o: { send: (c: ServiceCommand) => void; timeoutMs?: number; slowMs?: number; maxPending?: number }) {
  const waits = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  let id = 0;
  const call = (op: MissionOp, args: unknown[]): Promise<unknown> => new Promise((resolve, reject) => {
    if (args.some((a) => a === undefined) || !missionJson(args, MISSION_ARGS_MAX)) { reject(new Error('invalid')); return; }
    if (waits.size >= (o.maxPending ?? 256)) { reject(new Error('busy')); return; }
    const n = ++id;
    const timer = setTimeout(() => { waits.delete(n); reject(new Error('timeout')); }, LONG.has(op) ? 600_000 : SLOW.has(op) ? (o.slowMs ?? 10_000) : (o.timeoutMs ?? 2_000)); // T15j code review M5: large trees
    waits.set(n, { resolve, reject, timer });
    try { o.send({ v: 1, type: 'mission', id: n, op, args }); } catch { clearTimeout(timer); waits.delete(n); reject(new Error('unavailable')); }
  });
  const port = Object.fromEntries(MISSION_OPS.map((op) => [op, (...args: unknown[]) => call(op, args)])) as unknown as MissionPort;
  return {
    port,
    receive(ev: Extract<ServiceEvent, { type: 'mission' }>) {
      const w = waits.get(ev.id);
      if (!w) return; // unknown, late or duplicate: settled once only
      waits.delete(ev.id);
      clearTimeout(w.timer);
      if (ev.ok) w.resolve(ev.value); else w.reject(new Error(ev.code));
    },
    reset(reason: string) { for (const [n, w] of [...waits]) { waits.delete(n); clearTimeout(w.timer); w.reject(new Error(reason)); } },
  };
}
