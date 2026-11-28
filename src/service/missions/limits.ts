// XAIBO-PROD-642 (V1M-T11; design .handoff/v1m-t11-design.md v3, review L4): per-launch turn and time limits from the observed
// stream (the pinned CLI has no turn flag). A turn is a distinct top-level assistant message id of the bound session; the turn after
// the bound stops the launch (one message of overshoot, reported). Child work, another session, a missing id or an unreadable line
// make the count ambiguous, which stops the launch and pauses the run. Compaction does not change the count.
import { isObj } from '../../shared/ipc.ts';

export type LimitStop = 'turn-limit' | 'ambiguous' | 'time-limit';

export function createLimitGuard(o: { session: string; turns: number; minutes: number; now: () => number }) {
  const start = o.now();
  const ids = new Set<string>();
  let last: number | null = null, overshoot = 0;
  return {
    line(s: string): Exclude<LimitStop, 'time-limit'> | null {
      last = o.now();
      let e: unknown;
      try { e = JSON.parse(s); } catch { return 'ambiguous'; }
      if (!isObj(e)) return 'ambiguous';
      if (e.type !== 'assistant') return null;
      if (e.session_id !== o.session || (e.parent_tool_use_id !== null && e.parent_tool_use_id !== undefined)) return 'ambiguous';
      const id = isObj(e.message) && typeof e.message.id === 'string' && e.message.id ? e.message.id : null;
      if (!id) return 'ambiguous';
      if (!ids.has(id)) {
        ids.add(id);
        if (ids.size > o.turns) { overshoot = ids.size - o.turns; return 'turn-limit'; }
      }
      return null;
    },
    tick(): 'time-limit' | null { return o.now() - start >= o.minutes * 60_000 ? 'time-limit' : null; },
    report(): { turns: number; overshoot: number; observationDelayMs: number | null } { return { turns: ids.size, overshoot, observationDelayMs: last === null ? null : o.now() - last }; },
  };
}
