// XAIBO-PROD-701 (V1A-T06; design .handoff/v1a-t06-design.md with its adopted review fixes; plan v1-A setup record B24; PRD S-30,
// FR-21, §5.5, EC-88, CRED14): the hand-written Agent protocol (ACP v1) client over the stdio of an agent Xaibo spawned. Pure: no
// Electron, no child process, no file access; main supplies the transport (spawn.ts hold(), whose line bound drops an oversized
// frame before it is parsed). Every line must be one exact JSON-RPC 2.0 message kind with bounded ids before anything reads it; a
// malformed frame closes the channel (fail closed: a dropped frame could be a lost response). The client advertises no fs or
// terminal capability, never sends authenticate, always sends mcpServers [], answers every agent request (only
// session/request_permission waits, for the owner; anything else gets -32601 at once), counts what it drops under fixed names and
// never reads an error message. Updates become report-v1 events: native ids join (toolCallId), id-less items get
// live:<generation>:<n> or replay:<n> keys that never merge (with the coverage warning), and load replay is history (content
// only). Owner answers: labels from the validated option kind (review M1), bounded request detail stripped of controls and bidi
// overrides, Allow disabled when it is missing or cut (review M2). The service intake is the only way this evidence reaches the
// owned tier: main's type:'acp' command under the binding the control registry holds (review H1), never a colliding observed
// session (review M4).
import { MAX_FRAME, type Envelope } from '../../../shared/hook-protocol.ts';
import { isObj, type ServiceCommand } from '../../../shared/ipc.ts';
import type { ReportEvent } from '../../../shared/report/schema.ts';
import { matches, type Control } from '../../status/control.ts';
import type { Ev, OwnedObservation } from '../../status/engine.ts';
import { key as rpcKey } from '../codex/appserver/rpc.ts';
import { reportEvidence } from './report.ts';

export const ACP_LIMITS = { inFlight: 8, pendingRequests: 16, replayUpdates: 50_000, replayBytes: 64 << 20 };
export type AcpLimits = typeof ACP_LIMITS;
type Id = string | number;
export type AcpFrame = { kind: 'request'; id: Id; method: string; params: Record<string, unknown> }
  | { kind: 'notification'; method: string; params: Record<string, unknown> }
  | { kind: 'response'; id: Id; result: unknown } | { kind: 'error'; id: Id; code: number };

const idOk = (x: unknown): x is Id => (typeof x === 'string' && x.length > 0 && x.length <= 128) || Number.isSafeInteger(x);
const only = (o: object, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));

/** One frame as an exact message kind, or null (the caller closes the channel). An error keeps only its numeric code. */
export function parseAcpFrame(line: string): AcpFrame | null {
  if (line.length > MAX_FRAME) return null;
  let x: unknown;
  try { x = JSON.parse(line); } catch { return null; }
  if (!isObj(x) || x.jsonrpc !== '2.0') return null;
  const has = (k: string) => Object.hasOwn(x, k);
  if (has('method')) {
    if (typeof x.method !== 'string' || x.method.length > 256 || !isObj(x.params) || !only(x, ['jsonrpc', 'id', 'method', 'params'])) return null;
    if (!has('id')) return { kind: 'notification', method: x.method, params: x.params };
    return idOk(x.id) ? { kind: 'request', id: x.id, method: x.method, params: x.params } : null;
  }
  if (!idOk(x.id) || has('result') === has('error') || !only(x, ['jsonrpc', 'id', 'result', 'error'])) return null;
  if (has('result')) return { kind: 'response', id: x.id, result: x.result };
  const e = x.error;
  return isObj(e) && Number.isSafeInteger(e.code) ? { kind: 'error', id: x.id, code: e.code as number } : null;
}

// C0/C1 controls, line and paragraph separators, bidi marks, embeddings, overrides and isolates
const UNSAFE = /[\p{Cc}\p{Zl}\p{Zp}\u{061c}\u{200e}\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}]/gu;
// GA-2 c3 (§6.15.4): shown as visible escapes (as main's control.ts esc()), never deleted, so the owner sees what the agent sent
const esc = (c: string) => { const n = c.codePointAt(0)!; return n < 0x100 ? `\\x${n.toString(16).toUpperCase().padStart(2, '0')}` : `\\u${n.toString(16).toUpperCase().padStart(4, '0')}`; };
const clip = (s: string, max: number) => { const t = s.toWellFormed().replace(UNSAFE, esc); return t.length > max ? { text: t.slice(0, max).toWellFormed(), cut: true } : { text: t, cut: false }; };
const plainId = (x: unknown, max: number): x is string => typeof x === 'string' && x.length > 0 && x.length <= max && x.isWellFormed() && !/\p{Cc}/u.test(x);
const LABELS: Record<string, string> = { allow_once: 'Allow once', allow_always: 'Allow always', reject_once: 'Deny', reject_always: 'Deny always' };
const TOOL_KINDS = new Set(['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other']);
const STOPS = new Set(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled']);
const ERRORS: Record<number, string> = { [-32600]: 'Invalid request', [-32601]: 'Method not found', [-32602]: 'Invalid params', [-32000]: 'Request refused' };
const MAX_CONTENT = 256 << 10; // characters per content event (one main -> service command stays within its bound)
const DONE_KEPT = 16; // XAIBO-PROD-710 (review M2): answered requests kept with their outcome (as control.ts)
const REPEAT = 'Conversation may repeat: agent history could not be matched';
const INCOMPLETE = 'history incomplete';

export interface AcpTransport { write(s: string): boolean; end(): void }
export type AcpOption = { id: string; kind: string; label: string; name: string; enabled: boolean };
/** XAIBO-PROD-710 (T06b review M2): card is stable for the request's life (kept across retoken/rebind); an answered request is kept
 *  (bounded) with its outcome and no token, so the renderer reads the outcome only from this list. */
export type AcpOutcome = 'sent' | 'expired' | 'disconnected';
export type AcpPending = { card: string; token: string | null; outcome: AcpOutcome | null; kind: 'permission'; title: string; toolKind: string; locations: string[]; input: string; incomplete: boolean; options: AcpOption[] };
export type AcpBatch = { history: boolean; events: ReportEvent[] };
export type AcpFail = { ok: false; reason: string; code?: number };
export interface AcpClientDeps {
  transport: AcpTransport;
  /** Main's opaque generation for this channel's binding; request ids and live keys carry it. */
  generation: string;
  now(): number;
  /** Fresh UUIDs: delivery ids and owner tokens. */
  ids(): string;
  limits?: Partial<AcpLimits>;
  onEvents(b: AcpBatch): void;
  onChange(): void;
  /** Once, with a fixed reason code (exit, end, protocol-error, version, deadline, stdin). */
  onClose(reason: string): void;
}
type Reply = { ok: true; result: unknown } | AcpFail;
/** rpcId: the agent's own JSON-RPC id, kept in memory to answer it (never projected: review L-2); ord: this client's ordinal. */
interface Req { rpcId: Id; ord: number; requestId: string; view: AcpPending }

/** The permission card for a validated request, or null when the request itself is invalid (answered with an error). */
function permissionView(params: Record<string, unknown>, token: string, card: string): AcpPending | null {
  const opts = params.options;
  if (!Array.isArray(opts) || opts.length < 1 || opts.length > 8) return null;
  const options: AcpOption[] = [];
  for (const o of opts as unknown[]) {
    if (!isObj(o) || !plainId(o.optionId, 128) || typeof o.name !== 'string' || o.name.length > 256 || options.some((x) => x.id === o.optionId)) return null;
    const known = typeof o.kind === 'string' && Object.hasOwn(LABELS, o.kind);
    options.push({ id: o.optionId, kind: known ? o.kind as string : 'unknown', label: known ? LABELS[o.kind as string]! : 'Unsupported option', name: clip(o.name, 256).text, enabled: known });
  }
  const tc = isObj(params.toolCall) ? params.toolCall : {};
  const title = typeof tc.title === 'string' ? clip(tc.title, 256) : { text: '', cut: true };
  const locs = Array.isArray(tc.locations) ? tc.locations as unknown[] : [];
  const paths = locs.slice(0, 16).map((l) => (isObj(l) && typeof l.path === 'string' ? clip(l.path, 1024) : { text: '', cut: true }));
  const input = tc.rawInput == null ? { text: '', cut: false } : clip(JSON.stringify(tc.rawInput), 16 * 1024);
  // GA-6 R-S6, GA-7, GA-8: toolCall.content (text or a diff) is never shown, so any of it makes the request incomplete, whatever rawInput says
  // ponytail: an edit sent with its diff can only be rejected here; show bounded, escaped content to let Allow back
  // XAIBO-PROD-718 L2: a present non-array value (object, string, null) is schema-breaking and never shown either: fail closed
  const unshown = tc.content !== undefined && !(Array.isArray(tc.content) && tc.content.length === 0);
  const incomplete = !title.text || title.cut || locs.length > 16 || paths.some((p) => p.cut) || input.cut || unshown;
  for (const o of options) if (incomplete && o.kind.startsWith('allow')) o.enabled = false; // review M2: Allow needs the whole detail
  return { card, token, outcome: null, kind: 'permission', title: title.text, toolKind: typeof tc.kind === 'string' && TOOL_KINDS.has(tc.kind) ? tc.kind : 'other',
    locations: paths.map((p) => p.text), input: input.text, incomplete, options };
}

/** XAIBO-PROD-701 review M-1: the kv key marking a session an Agent protocol channel of this Xaibo bound (boot.ts writes it,
 *  XAIBO-PROD-708 code review L4: purge.ts deletes it with the session). */
export const acpMarkKey = (agent: string, profile: string, sid: string) => `acp-session:${JSON.stringify([agent, profile, sid])}`;

export function createAcpClient(d: AcpClientDeps) {
  const L = { ...ACP_LIMITS, ...d.limits };
  let gen = d.generation, closed = false, session: string | null = null;
  let rpc = 0, seq = 0, liveN = 0, replayN = 0, prompts = 0, turnOpen = false, reqN = 0;
  let replaying = false, replayCount = 0, replayChars = 0;
  // V1C-T08b (record F r4 section 4): the in-flight session/prompt's rpc id and the last settled one (an MCP interrupt binds to it)
  let promptId: number | null = null, lastPrompt: { id: number; stop: string } | null = null;
  // ponytail: replay content is buffered up to the replay caps (L.replayUpdates / L.replayBytes) and forwarded as a history
  // batch although the service intake does not store ACP content (DL-A15); kept because the EC-88 replay tests rely on it
  // (toolCallId joins, idempotent replay keys, no lifecycle from replay). Count instead of buffer once those move to the intake.
  const replayBuf: ReportEvent[] = [];
  const waits = new Map<number, (r: Reply) => void>();
  const pend = new Map<string, Req>(); // token -> request
  const byRpc = new Map<string, string>(); // rpc id -> token
  const gone = new Set<string>(); // tokens of an earlier generation: 'disconnected'
  const done: AcpPending[] = []; // XAIBO-PROD-710 (review M2): answered requests with their outcome, the newest DONE_KEPT
  const settle = (view: AcpPending, outcome: AcpOutcome) => { done.push({ ...view, token: null, outcome }); if (done.length > DONE_KEPT) done.shift(); };
  const revisions = new Map<string, number>();
  const cover = new Set<string>();
  const counters: Record<string, number> = {};
  const bump = (k: string) => { counters[k] = (counters[k] ?? 0) + 1; };

  const send = (x: object) => {
    if (closed) return false;
    if (d.transport.write(`${JSON.stringify({ jsonrpc: '2.0', ...x })}\n`)) return true;
    close('stdin'); // review M5: the child is gone or not reading; never queue without bound
    return false;
  };
  const close = (reason: string) => {
    if (closed) return;
    closed = true;
    d.transport.end();
    const ws = [...waits.values()];
    waits.clear();
    for (const q of pend.values()) settle(q.view, 'disconnected'); // review M2: recorded before the requests are dropped
    pend.clear();
    byRpc.clear();
    for (const w of ws) w({ ok: false, reason });
    d.onClose(reason);
    d.onChange();
  };
  const event = (name: string, extra: Partial<ReportEvent> = {}, payload: Record<string, unknown> = {}): ReportEvent => ({
    v: 1, delivery_id: d.ids(), session_id: session!, producer_id: 'acp', producer_seq: ++seq, event: name, source_ts: new Date(d.now()).toISOString(), payload, ...extra,
  });
  const emit = (events: ReportEvent[]) => { if (!closed && events.length) d.onEvents({ history: false, events }); };
  /** The first update, request or response after a prompt starts the turn (sending a prompt proves nothing). */
  const touch = () => { if (prompts > 0 && !turnOpen) { turnOpen = true; emit([event('turn.start')]); } };
  /** One client request; `handle` runs synchronously with the reply (or the failure), before any later frame. */
  function request<T>(method: string, params: object, handle: (r: Reply) => T): Promise<T> {
    if (closed) return Promise.resolve(handle({ ok: false, reason: 'closed' }));
    if (waits.size >= L.inFlight) return Promise.resolve(handle({ ok: false, reason: 'busy' }));
    const id = ++rpc;
    return new Promise<T>((resolve) => {
      waits.set(id, (r) => resolve(handle(r)));
      send({ id, method, params });
    });
  }
  const errorReply = (id: Id, code: number) => send({ id, error: { code, message: ERRORS[code] } });
  /** False when nothing was written (the channel closed): the request is then recorded disconnected (710 code review L2). */
  const answer = (token: string, q: Req, outcome: object, decision: string) => {
    if (!pend.delete(token)) return false; // already settled by close()
    byRpc.delete(rpcKey(q.rpcId));
    const ok = send({ id: q.rpcId, result: { outcome } });
    settle(q.view, !ok ? 'disconnected' : decision === 'cancel' ? 'expired' : 'sent'); // review M2: an Interrupt sent no owner choice
    emit([event('permission.resolve', { request_id: q.requestId }, { decision })]);
    d.onChange();
    return ok;
  };

  const content = (itemId: string, role: string, kind: string, text: string, revision = 1) => {
    if (text.length > MAX_CONTENT) bump('content_truncated');
    return event('content.upsert', { item_id: itemId }, { revision, role, kind, content: text.slice(0, MAX_CONTENT).toWellFormed(), chunk_index: 0, final: true });
  };
  const textOf = (c: unknown) => (isObj(c) && c.type === 'text' && typeof c.text === 'string' ? c.text : null);
  const CHUNKS: Record<string, [string, string]> = { agent_message_chunk: ['assistant', 'message'], agent_thought_chunk: ['assistant', 'thought'], user_message_chunk: ['user', 'message'] };

  function live(u: Record<string, unknown>) {
    const kind = u.sessionUpdate as string;
    touch();
    if (Object.hasOwn(CHUNKS, kind)) {
      const t = textOf(u.content);
      if (t === null) { bump('non_text_content'); return; }
      const [role, k] = CHUNKS[kind]!;
      emit([content(`live:${gen}:${++liveN}`, role, k, t)]);
      return;
    }
    if (kind !== 'tool_call' && kind !== 'tool_call_update') return; // plans, commands, modes: not status evidence
    if (!plainId(u.toolCallId, 256)) { bump('invalid_update'); return; }
    const id = u.toolCallId, out: ReportEvent[] = [];
    if (kind === 'tool_call') out.push(event('tool.start', { item_id: id }, { tool: typeof u.kind === 'string' && TOOL_KINDS.has(u.kind) ? u.kind : 'other' }));
    if (u.status === 'completed' || u.status === 'failed') out.push(event('tool.end', { item_id: id }, { ok: u.status === 'completed' }));
    emit(out);
  }
  function replay(u: Record<string, unknown>) {
    if (cover.has(INCOMPLETE)) return;
    const kind = u.sessionUpdate as string;
    let ev: ReportEvent | null = null;
    if (Object.hasOwn(CHUNKS, kind)) {
      const t = textOf(u.content);
      if (t === null) { bump('non_text_content'); return; }
      const [role, k] = CHUNKS[kind]!;
      ev = content(`replay:${++replayN}`, role, k, t);
      cover.add(REPEAT); // an id-less item can never be matched to its live copy
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      if (!plainId(u.toolCallId, 256)) { bump('invalid_update'); return; }
      const rev = (revisions.get(u.toolCallId) ?? 0) + 1; // per-item update ordinal: the same updates give the same keys
      revisions.set(u.toolCallId, rev);
      ev = content(u.toolCallId, 'tool', 'tool', typeof u.title === 'string' ? clip(u.title, 256).text : '', rev);
    } else return;
    replayChars += (ev.payload['content'] as string).length;
    if (++replayCount > L.replayUpdates || replayChars > L.replayBytes) { cover.add(INCOMPLETE); bump('replay_dropped'); return; }
    replayBuf.push(ev);
  }
  function update(params: Record<string, unknown>) {
    if (session === null || params.sessionId !== session) { bump('foreign_session'); return; }
    const u = params.update;
    if (!isObj(u) || typeof u.sessionUpdate !== 'string') { bump('invalid_update'); return; }
    if (replaying) replay(u); else live(u);
  }
  /** session/load or session/resume: updates before the response are history; a failure leaves no session. */
  function attach(method: 'session/load' | 'session/resume', sessionId: string, cwd: string) {
    if (session !== null) return Promise.resolve<AcpFail>({ ok: false, reason: 'busy' });
    session = sessionId;
    replaying = true;
    return request(method, { sessionId, cwd, mcpServers: [] }, (r): { ok: true; sessionId: string } | AcpFail => {
      replaying = false;
      const history = replayBuf.splice(0);
      if (!r.ok) { session = null; return r; }
      emit([event('session.start')]);
      if (history.length && !closed) d.onEvents({ history: true, events: history });
      return { ok: true, sessionId };
    });
  }
  function agentRequest(id: Id, method: string, params: Record<string, unknown>) {
    if (method !== 'session/request_permission') {
      bump(method.startsWith('fs/') ? 'fs_request' : method.startsWith('terminal/') ? 'terminal_request' : 'unknown_request');
      errorReply(id, -32601);
      return;
    }
    if (session === null || params.sessionId !== session) { bump('foreign_session'); errorReply(id, -32000); return; }
    if (replaying) { bump('replay_request'); errorReply(id, -32000); return; } // review L2: answered, never listed
    if (byRpc.has(rpcKey(id))) { bump('duplicate_request'); errorReply(id, -32600); return; }
    if (pend.size >= L.pendingRequests) { bump('request_cap'); errorReply(id, -32000); return; } // never an approval
    const token = d.ids(), view = permissionView(params, token, d.ids());
    if (!view) { bump('invalid_request'); errorReply(id, -32602); return; }
    touch();
    const ord = ++reqN, requestId = `acp:${gen}:${ord}`; // review L-2: never the agent's id (unbounded text, possibly not well-formed)
    pend.set(token, { rpcId: id, ord, requestId, view });
    byRpc.set(rpcKey(id), token);
    emit([event('permission.request', { request_id: requestId })]);
    d.onChange();
  }
  const retired = (tokens: string[]) => { for (const t of tokens) { gone.add(t); if (gone.size > 64) gone.delete(gone.values().next().value!); } };
  const reissue = () => {
    const old = [...pend.values()];
    pend.clear();
    for (const q of old) {
      const token = d.ids();
      q.view = { ...q.view, token }; // the card stays (review M2)
      pend.set(token, q);
      byRpc.set(rpcKey(q.rpcId), token);
    }
  };

  return {
    onLine(line: string) {
      if (closed) return;
      const f = parseAcpFrame(line);
      if (!f) { close('protocol-error'); return; }
      if (f.kind === 'response' || f.kind === 'error') {
        const w = typeof f.id === 'number' ? waits.get(f.id) : undefined;
        if (!w) { bump('stray_response'); return; } // unknown or already answered: ignored
        waits.delete(f.id as number);
        w(f.kind === 'response' ? { ok: true, result: f.result } : { ok: false, reason: 'error', code: f.code });
        return;
      }
      if (f.kind === 'notification') { if (f.method === 'session/update') update(f.params); else bump('unknown_notification'); return; }
      agentRequest(f.id, f.method, f.params);
    },
    onOverflow: () => close('protocol-error'),
    onExit: (_code: number | null, _signal: string | null) => close('exit'),
    close,
    closed: () => closed,
    busy: () => waits.size >= L.inFlight,
    /** XAIBO-PROD-710 (T06b review M1): a prompt is in flight (a turn runs until its answer). */
    active: () => prompts > 0,
    initialize: () => request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } },
      (r): { ok: true; load: boolean; resume: boolean } | AcpFail => {
        if (!r.ok) return r;
        const x = r.result;
        if (!isObj(x) || x.protocolVersion !== 1) {
          const reason = isObj(x) && Number.isSafeInteger(x.protocolVersion) ? 'version' : 'protocol-error';
          close(reason);
          return { ok: false, reason };
        }
        // XAIBO-PROD-708 (D-A-15 Part B, ACP 2.4): camelCase fields only; agy's snake_case duplicates and any _meta are ignored
        const caps = isObj(x.agentCapabilities) ? x.agentCapabilities : {};
        return { ok: true, load: caps.loadSession === true, resume: isObj(caps.sessionCapabilities) && isObj(caps.sessionCapabilities.resume) };
      }),
    newSession: (cwd: string) => request('session/new', { cwd, mcpServers: [] }, (r): { ok: true; sessionId: string } | AcpFail => {
      if (!r.ok) return r;
      const sid = isObj(r.result) ? r.result.sessionId : undefined;
      if (!plainId(sid, 256)) { close('protocol-error'); return { ok: false, reason: 'protocol-error' }; }
      session = sid;
      emit([event('session.start')]);
      return { ok: true, sessionId: sid };
    }),
    loadSession: (sessionId: string, cwd: string) => attach('session/load', sessionId, cwd),
    /** XAIBO-PROD-708 (D-A-15 Part B): session/resume under the load path's replay rules (agy replays nothing, ACP 2.4b). */
    resumeSession: (sessionId: string, cwd: string) => attach('session/resume', sessionId, cwd),
    prompt(text: string): Promise<{ ok: true; stopReason: string } | AcpFail> {
      if (session === null || replaying) return Promise.resolve({ ok: false, reason: 'unavailable' });
      if (closed || waits.size >= L.inFlight) return Promise.resolve({ ok: false, reason: closed ? 'closed' : 'busy' });
      prompts++;
      const pid = rpc + 1; // the id request() gives this prompt (synchronously, below)
      promptId = pid;
      d.onChange(); // XAIBO-PROD-710 (review M1): active
      return request('session/prompt', { sessionId: session, prompt: [{ type: 'text', text }] }, (r): { ok: true; stopReason: string } | AcpFail => {
        prompts--;
        if (promptId === pid) promptId = null;
        const s0 = r.ok && isObj(r.result) ? r.result.stopReason : undefined;
        lastPrompt = { id: pid, stop: closed ? 'closed' : !r.ok ? 'error' : typeof s0 === 'string' && STOPS.has(s0) ? s0 : 'unknown' }; // before onChange: watchers see the end
        d.onChange();
        if (closed) return r.ok ? { ok: false, reason: 'closed' } : r;
        if (!turnOpen) emit([event('turn.start')]); // a response alone also starts the turn
        turnOpen = false;
        if (!r.ok) { emit([event('turn.error')]); return r; }
        const s = isObj(r.result) ? r.result.stopReason : undefined;
        const stopReason = typeof s === 'string' && STOPS.has(s) ? s : 'unknown';
        // GA-2 c2: a missing or unknown stop reason is not a completed turn
        emit([stopReason === 'unknown' ? event('turn.error') : event('turn.end', {}, { outcome: stopReason === 'cancelled' ? 'interrupted' : 'completed' })]);
        return { ok: true, stopReason };
      });
    },
    /** V1C-T08b: the in-flight session/prompt's rpc id (null: none), and the last settled prompt with its stop reason. */
    turn: (): number | null => promptId,
    settled: (): { id: number; stop: string } | null => (lastPrompt ? { ...lastPrompt } : null),
    /** Owner only: one answer per request, an offered and enabled option of the current token. */
    respond(token: string, optionId: string): 'sent' | 'rejected' | 'disconnected' {
      if (gone.has(token)) return 'disconnected';
      const q = pend.get(token), o = q?.view.options.find((x) => x.id === optionId);
      if (closed || !q || !o || !o.enabled) return 'rejected';
      return answer(token, q, { outcome: 'selected', optionId }, o.kind.startsWith('reject') ? 'deny' : 'allow') ? 'sent' : 'disconnected';
    },
    /** Explicit Interrupt: every pending request is answered cancelled (never selected), then session/cancel. */
    interrupt(): boolean {
      if (closed || session === null) return false;
      for (const [token, q] of [...pend]) answer(token, q, { outcome: 'cancelled' }, 'cancel');
      return send({ method: 'session/cancel', params: { sessionId: session } });
    },
    /** A window change: new tokens for the same requests; the old ones are unknown (rejected). */
    retoken() { reissue(); d.onChange(); },
    /** Review M3: the service acknowledged nothing yet for a new generation; old tokens answer 'disconnected', the requests
     *  stay pending at the agent and are announced again under the new generation with the session start that binds it. */
    rebind(generation: string) {
      retired([...pend.keys()]);
      gen = generation;
      reissue();
      for (const q of pend.values()) q.requestId = `acp:${gen}:${q.ord}`;
      if (session !== null && !replaying) emit([event('session.start'), ...[...pend.values()].map((q) => event('permission.request', { request_id: q.requestId }))]);
      d.onChange();
    },
    pending: (): AcpPending[] => [...done, ...[...pend.values()].map((q) => q.view)].map((v) => ({ ...v, locations: [...v.locations], options: v.options.map((o) => ({ ...o })) })),
    coverage: () => [...cover],
    counters: () => ({ ...counters }),
  };
}
export type AcpClient = ReturnType<typeof createAcpClient>;

export type AcpCommand = Extract<ServiceCommand, { type: 'acp' }>;
export interface AcpIntakeDeps {
  control: Pick<Control, 'bind' | 'holder' | 'release' | 'lost'>;
  ingest(o: OwnedObservation): void;
  /** Whether this session is already stored: recorded by an ACP channel ('acp') or observed some other way. */
  stored(agent: string, profile: string, session: string): 'acp' | 'observed' | null;
  now(): number;
  log(code: string): void;
}
const MAX_EVS = 256; // the engine's bound per observation

/** Review H1: main's type:'acp' command (the parent channel only) is the only source of acp evidence. A generation binds with
 *  its session start, as channel 'acp', and never over a session already observed some other way (review M4); later commands
 *  must name exactly that binding. Load replay (history) carries no lifecycle, request or notify evidence. */
export function createAcpIntake(d: AcpIntakeDeps) {
  const seqs = new Map<string, number>();
  const observe = (agent: string, profile: string, sessionId: string, gen: string, evs: Ev[]) => {
    for (let i = 0; i < evs.length; i += MAX_EVS) {
      const seq = (seqs.get(gen) ?? 0) + 1;
      seqs.set(gen, seq);
      d.ingest({ source: 'owned', agent, profile, sessionId, gen, seq, evs: evs.slice(i, i + MAX_EVS), receivedTs: d.now() });
    }
  };
  return {
    command(c: AcpCommand): 'bound' | 'accepted' | 'refused' {
      const no = (code: string) => { d.log(code); return 'refused' as const; };
      if (c.events.some((e) => e.session_id !== c.session)) return no('acp_foreign_session');
      const h = d.control.holder(c.generation);
      let bound = false;
      if (h) {
        if (h.channel !== 'acp' || !matches(h, c.agent, c.profile, c.session)) return no('acp_binding_mismatch');
      } else {
        if (c.history || !c.events.some((e) => e.event === 'session.start')) return no('acp_unbound');
        if (d.stored(c.agent, c.profile, c.session) === 'observed') return no('acp_session_collision');
        if (!d.control.bind({ agent: c.agent, profile: c.profile, sessionId: c.session, channel: 'acp', gen: c.generation })) return no('acp_bind_refused');
        bound = true;
      }
      const evs: Ev[] = bound ? [{ k: 'channel.open', gen: c.generation }] : [];
      // ponytail: history and content text are not stored yet (the report content path needs an internal registration row);
      // content counts as activity only. Add it with the first qualified agent (ACP-T1).
      if (!c.history) {
        for (const e of c.events) {
          const env: Envelope = { v: 1, delivery_id: e.delivery_id, agent: c.agent, profile_key: c.profile, event: e.event, session_id: c.session, cwd: null, received_ts: d.now(), payload: e as unknown as Record<string, unknown> };
          evs.push(...(reportEvidence(env) ?? []));
        }
      }
      if (evs.length) observe(c.agent, c.profile, c.session, c.generation, evs);
      return bound ? 'bound' : 'accepted';
    },
    /** The channel ended (End: release) or was lost (exit, protocol error): control and the owned tier end together. */
    end(gen: string, lost: boolean) {
      const h = d.control.holder(gen);
      if (!h || h.channel !== 'acp') return;
      if (lost) d.control.lost(gen); else d.control.release(gen);
      observe(h.key.agent, h.key.profile, h.key.sessionId, gen, [{ k: 'channel.lost', gen }]);
      seqs.delete(gen);
    },
  };
}
