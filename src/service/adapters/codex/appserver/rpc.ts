// XAIBO V1A-T05 (EC-68, S-22; design .handoff/v1a-t05-design.md "Files: rpc.ts", review M3, M5, L3): the Codex app-server JSON-RPC
// client (0.160.0, stdio, one JSON object per line, no "jsonrpc" field) over lines the transport already bounded. No Electron, no
// spawn. Only allowlisted client methods are ever written (checked at type and runtime, before writing); only allowlisted
// notifications and server requests reach Xaibo; every other server request gets an immediate -32601 error (an error is never an
// approval). Error replies surface only their code. At most 32 outstanding calls, each with its deadline; a late reply is dropped.
// Counters only (never a method name, message or param) for diagnostics.
import { isObj as obj } from '../../../../shared/ipc.ts';
import type { RequestId } from './generated/RequestId.ts';

export type AllowedMethod = 'initialize' | 'thread/start' | 'thread/resume' | 'thread/fork' | 'thread/loaded/list' | 'turn/start' | 'turn/interrupt';
/** Review M3: thread/read is never called (and no longer vendored, XAIBO-PROD-718 #25); thread/resume and thread/fork since the V1A-T05 live check (D-A-15 Part C). */
export const ALLOWED_METHODS: ReadonlySet<string> = new Set<AllowedMethod>(['initialize', 'thread/start', 'thread/resume', 'thread/fork', 'thread/loaded/list', 'turn/start', 'turn/interrupt']);
/** item/started: main keeps a file change's path list for its approval card (review H1 a); nothing else of items. */
export const NOTIFICATIONS: ReadonlySet<string> = new Set(['thread/started', 'thread/status/changed', 'turn/started', 'turn/completed', 'serverRequest/resolved', 'error', 'item/started']);
export const SERVER_REQUESTS: ReadonlySet<string> = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'item/tool/requestUserInput']);
/** Review M5: every other notification of the pinned 0.160.0 schema, opted out in initialize, so agent content is never sent here. */
export const OPT_OUT: readonly string[] = [
  'thread/archived', 'thread/deleted', 'thread/unarchived', 'thread/closed',
  'thread/reverted', 'skills/changed', 'thread/name/updated', 'thread/attachment/updated',
  'thread/goal/updated', 'thread/goal/cleared', 'thread/queue/changed', 'project/changed',
  'thread/project/updated', 'thread/environment/connected', 'thread/environment/disconnected', 'thread/settings/updated',
  'thread/tokenUsage/updated', 'hook/started', 'hook/completed', 'turn/diff/updated',
  'turn/plan/updated', 'item/autoApprovalReview/started', 'item/autoApprovalReview/completed', 'autoApprovalReview/strictReviewRequired',
  'item/completed', 'rawResponseItem/completed', 'rawResponse/completed', 'item/agentMessage/delta',
  'item/plan/delta', 'command/exec/outputDelta', 'process/outputDelta', 'process/exited',
  'item/commandExecution/outputDelta', 'item/commandExecution/terminalInteraction', 'item/fileChange/outputDelta', 'item/fileChange/patchUpdated',
  'item/mcpToolCall/progress', 'mcpServer/oauthLogin/completed', 'mcpServer/startupStatus/updated', 'mcpServer/event/stream/notification',
  'account/updated', 'account/gatewayOAuth/changed', 'account/rateLimits/updated', 'app/list/updated',
  'remoteControl/status/changed', 'externalAgentConfig/import/progress', 'externalAgentConfig/import/completed', 'fs/changed',
  'item/reasoning/summaryTextDelta', 'item/reasoning/summaryPartAdded', 'item/reasoning/textDelta', 'thread/compacted',
  'model/rerouted', 'model/verification', 'modelProvider/authRecoveryStarted', 'modelProvider/authRecoveryCompleted',
  'turn/moderationMetadata', 'model/safetyBuffering/updated', 'warning', 'guardianWarning',
  'deprecationNotice', 'configWarning', 'fuzzyFileSearch/sessionUpdated', 'fuzzyFileSearch/sessionCompleted',
  'thread/realtime/started', 'thread/realtime/itemAdded', 'thread/realtime/item/started', 'thread/realtime/item/transcript/delta',
  'thread/realtime/item/completed', 'thread/realtime/transcript/delta', 'thread/realtime/transcript/done', 'thread/realtime/outputAudio/delta',
  'thread/realtime/sdp', 'thread/realtime/error', 'thread/realtime/closed', 'windows/worldWritableWarning',
  'windowsSandbox/setupCompleted', 'account/login/completed',
];

const DEADLINE: Record<AllowedMethod, number> = { initialize: 10_000, 'thread/start': 60_000, 'thread/resume': 60_000, 'thread/fork': 60_000, 'thread/loaded/list': 30_000, 'turn/start': 30_000, 'turn/interrupt': 30_000 };
const MAX_CALLS = 32;
// ponytail: at most this many server requests waiting for an answer; more are dropped unanswered (main shows 16 cards). Raise with evidence.
const MAX_SERVER_PENDING = 256;
const ID_MAX = 256;

export type CallResult = { ok: true; result: unknown } | { ok: false; code: number } | { ok: false; reason: 'timeout' | 'capacity' | 'closed' };
export interface RpcDeps {
  /** One serialized message (newline added here); false when it could not be written. */
  write(line: string): boolean;
  now(): number;
  onNotification(method: string, params: unknown): void;
  onRequest(method: string, id: RequestId, params: unknown): void;
}
type Obj = Record<string, unknown>;
export const rpcId = (x: unknown): x is RequestId => Number.isSafeInteger(x) || (typeof x === 'string' && x.length > 0 && x.length <= ID_MAX);
export const key = (id: RequestId) => `${typeof id}:${id}`;

export function createRpc(d: RpcDeps) {
  const calls = new Map<number, { resolve(r: CallResult): void; timer: ReturnType<typeof setTimeout> }>();
  const serverPending = new Set<string>();
  const stats = { dropped: 0, malformed: 0, unsupported: 0 };
  let next = 0, closed = false;
  const send = (m: Obj) => !closed && d.write(`${JSON.stringify(m)}\n`);
  const settle = (id: number, r: CallResult) => { const c = calls.get(id); if (!c) return false; calls.delete(id); clearTimeout(c.timer); c.resolve(r); return true; };
  return {
    call(method: AllowedMethod, params: unknown): Promise<CallResult> {
      if (!ALLOWED_METHODS.has(method)) throw new Error('method not allowed'); // before anything is written (type and runtime)
      if (closed) return Promise.resolve({ ok: false, reason: 'closed' });
      if (calls.size >= MAX_CALLS) return Promise.resolve({ ok: false, reason: 'capacity' });
      const id = ++next;
      return new Promise<CallResult>((resolve) => {
        const timer = setTimeout(() => settle(id, { ok: false, reason: 'timeout' }), DEADLINE[method]);
        calls.set(id, { resolve, timer });
        if (!send({ id, method, params })) settle(id, { ok: false, reason: 'closed' });
      });
    },
    notify(method: 'initialized'): boolean {
      if (method !== 'initialized') throw new Error('notification not allowed');
      return send({ method });
    },
    /** The owner's answer to a pending allowlisted server request; false when it is not pending or could not be written. */
    respond(id: RequestId, result: unknown): boolean {
      if (!serverPending.delete(key(id))) return false;
      return send({ id, result });
    },
    onLine(line: string) {
      let m: unknown;
      try { m = JSON.parse(line); } catch { stats.malformed++; return; }
      if (!obj(m)) { stats.malformed++; return; }
      if ('method' in m) {
        if (typeof m.method !== 'string') { stats.malformed++; return; }
        if ('id' in m) { // a server request
          if (!rpcId(m.id)) { stats.malformed++; return; }
          if (!SERVER_REQUESTS.has(m.method)) { stats.unsupported++; send({ id: m.id, error: { code: -32601, message: 'Method not found' } }); return; }
          const k = key(m.id);
          if (serverPending.has(k) || serverPending.size >= MAX_SERVER_PENDING) { stats.dropped++; return; } // threat 2: a replayed id while pending
          serverPending.add(k);
          d.onRequest(m.method, m.id, m.params);
          return;
        }
        if (!NOTIFICATIONS.has(m.method)) { stats.dropped++; return; }
        if (m.method === 'serverRequest/resolved' && obj(m.params) && rpcId(m.params.requestId)) serverPending.delete(key(m.params.requestId));
        d.onNotification(m.method, m.params);
        return;
      }
      if (!Number.isSafeInteger(m.id)) { stats.malformed++; return; }
      const id = m.id as number;
      if (!calls.has(id)) { stats.dropped++; return; } // unknown, or after its deadline
      if ('error' in m) {
        const code = obj(m.error) && Number.isSafeInteger(m.error.code) ? m.error.code as number : 0; // the code only, never message or data
        settle(id, { ok: false, code });
      } else if ('result' in m) settle(id, { ok: true, result: m.result });
      else stats.malformed++;
    },
    close() {
      closed = true;
      for (const id of [...calls.keys()]) settle(id, { ok: false, reason: 'closed' });
      serverPending.clear();
    },
    stats: () => ({ ...stats }),
  };
}
export type Rpc = ReturnType<typeof createRpc>;
