// XAIBO V1A-T05 (PRD §6.3 app-server rows, §5.5; design .handoff/v1a-t05-design.md "Status mapping"): Codex app-server notifications
// and allowlisted server requests to normalized evidence for the one thread bound to a channel generation. Ids and states only,
// never content (no command, reason, question, path or error text): a request is keyed by a hash of its JSON-RPC id. A message for
// any other thread, or of a shape the pinned 0.160.0 schema does not give, maps to nothing.
import { createHash } from 'node:crypto';
import { uuid } from '../../../../shared/ipc.ts';
import type { Ev } from '../../../status/engine.ts';
import type { RequestId } from './generated/RequestId.ts';
import type { ThreadActiveFlag } from './generated/v2/ThreadActiveFlag.ts';
import type { TurnStatus } from './generated/v2/TurnStatus.ts';

export interface AppServerMessage { method: string; params: unknown; id?: RequestId }
type Obj = Record<string, unknown>;
const obj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const FLAGS: Record<ThreadActiveFlag, { kind: 'permission' | 'input'; id: string }> = {
  waitingOnApproval: { kind: 'permission', id: 'flag:approval' }, waitingOnUserInput: { kind: 'input', id: 'flag:input' },
};
const KIND: Record<string, 'permission' | 'input'> = {
  'item/commandExecution/requestApproval': 'permission', 'item/fileChange/requestApproval': 'permission', 'item/permissions/requestApproval': 'permission',
  'item/tool/requestUserInput': 'input',
};
const TURN_END: Partial<Record<TurnStatus, Ev>> = { completed: { k: 'turn.end' }, interrupted: { k: 'interrupt' }, failed: { k: 'turn.error' } };
/** A JSON-RPC id as an evidence id: a hash, so an agent-chosen id string is never stored. */
export const requestKey = (id: RequestId) => `r:${createHash('sha256').update(`${typeof id}:${id}`).digest('hex').slice(0, 16)}`;
const rpcId = (x: unknown): x is RequestId => Number.isSafeInteger(x) || (typeof x === 'string' && x.length > 0 && x.length <= 256);
const clearFlags = (): Ev[] => Object.values(FLAGS).map((f) => ({ k: 'resolve', id: f.id, outcome: null }));

/** detached: the thread is no longer loaded in our process (notLoaded): main revokes control; the last lifecycle stays. */
export function toEvs(m: AppServerMessage, threadId: string): { evs: Ev[]; detached: boolean } | null {
  const p = m.params;
  if (!obj(p) || p.threadId !== threadId) return null;
  const out = (evs: Ev[], detached = false) => ({ evs, detached });
  if (m.id !== undefined) {
    const kind = Object.hasOwn(KIND, m.method) ? KIND[m.method] : undefined;
    return kind && rpcId(m.id) ? out([{ k: 'request', kind, id: requestKey(m.id) }]) : null;
  }
  switch (m.method) {
    case 'thread/status/changed': {
      const s = obj(p.status) ? p.status : null;
      if (s?.type === 'idle') return out([...clearFlags(), { k: 'turn.idle' }]);
      if (s?.type === 'systemError') return out([...clearFlags(), { k: 'turn.error' }]);
      if (s?.type === 'notLoaded') return out([], true);
      if (s?.type !== 'active' || !Array.isArray(s.activeFlags) || !s.activeFlags.every((f) => Object.hasOwn(FLAGS, f as string))) return null;
      const on = new Set(s.activeFlags as ThreadActiveFlag[]);
      return out([{ k: 'activity', reopen: true }, ...(Object.keys(FLAGS) as ThreadActiveFlag[])
        .map((f): Ev => (on.has(f) ? { k: 'request', ...FLAGS[f] } : { k: 'resolve', id: FLAGS[f].id, outcome: null }))]);
    }
    case 'turn/started': {
      const id = obj(p.turn) ? p.turn.id : undefined;
      return out([uuid(id) ? { k: 'turn.start', typed: true, turn: id } : { k: 'turn.start', typed: true }]);
    }
    case 'turn/completed': {
      const st = obj(p.turn) ? p.turn.status : undefined;
      const ev = typeof st === 'string' && Object.hasOwn(TURN_END, st) ? TURN_END[st as TurnStatus] : undefined;
      return ev ? out([ev]) : null;
    }
    case 'serverRequest/resolved':
      return rpcId(p.requestId) ? out([{ k: 'resolve', id: requestKey(p.requestId), outcome: null }]) : null;
    default: return null; // error, item/started, thread/started: no lifecycle evidence of their own
  }
}
