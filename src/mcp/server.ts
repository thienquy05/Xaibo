// V1C-T03 (XAIBO-PROD-751; plan V1C-T03 record A, D-C-03; PRD FR-42): the xaibo-mcp stdio protocol. Hand-written newline-delimited
// JSON-RPC 2.0 (OQ-V1C-1), legacy (initialize-era) MCP only: 2025-11-25 and 2025-06-18; any other well-formed requested version is
// answered with 2025-11-25 (the spec's counter-offer) and the client decides. Lifecycle new -> awaiting-initialized -> ready; tools
// only in ready. server/discover (2026-07-28) gets -32601, a non-modern error, so a dual-era client falls back to initialize.
// Fail closed, as acp.ts: a line over 64 KiB, invalid UTF-8 or JSON, anything but exactly one JSON-RPC message, a bad id, a request
// id still outstanding (queued, or answered but not yet drained), or more than 32 queued frames writes one fixed error frame and closes (exit 1). Frames run one at a time in
// order; while stdout needs a drain no frame runs and input is paused; no drain in 30 s closes. EOF answers every accepted frame,
// drops an unterminated tail and exits 0; a write error (EPIPE) exits 0. Error frames carry fixed messages and never data.
// V1C-T06 (XAIBO-PROD-756; record D r3 section 4): a tool call may return a promise (the live request, bounded by its own budget).
// One call at a time: while it is pending no other frame runs (input is still read into the bounded queue); its id stays
// outstanding until its reply is written; a close while it is pending aborts it and drops its late result (no write, no second
// exit); EOF waits for it. A rejected call is -32603.
import type { Readable, Writable } from 'node:stream';
import { isObj } from '../shared/ipc.ts';
import type { Tools } from './tools.ts';
import { CONTROL_TEXT } from './tools/control.ts';

export const VERSIONS = ['2025-11-25', '2025-06-18'] as const;
export const LIMITS = { line: 64 << 10, queue: 32, drainMs: 30_000 };
const SERVER_INFO = { name: 'xaibo', title: 'Xaibo', version: '1.0.0' };
const MESSAGES: Record<number, string> = { [-32700]: 'Parse error', [-32600]: 'Invalid request', [-32601]: 'Method not found', [-32602]: 'Invalid params', [-32603]: 'Internal error' };

type Id = string | number;
type Obj = Record<string, unknown>;
type Frame = { kind: 'request'; id: Id; method: string; params: Obj | undefined } | { kind: 'notification'; method: string; params: Obj | undefined } | { kind: 'response' };

const idOk = (x: unknown): x is Id => Number.isSafeInteger(x) || (typeof x === 'string' && x.length > 0 && x.length <= 256);
const only = (o: Obj, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));
const idKey = (id: Id) => `${typeof id === 'number' ? 'n' : 's'}:${id}`;
const decoder = new TextDecoder('utf-8', { fatal: true });

/** One line as exactly one JSON-RPC 2.0 message, or the error to close with (and the id to answer, when one is usable). */
function parse(bytes: Uint8Array): Frame | { error: number; id: Id | null } {
  let x: unknown;
  try { x = JSON.parse(decoder.decode(bytes)); } catch { return { error: -32700, id: null }; }
  const bad = { error: -32600, id: isObj(x) && idOk(x.id) ? x.id : null };
  if (!isObj(x) || x.jsonrpc !== '2.0') return bad;
  const has = (k: string) => Object.hasOwn(x, k);
  if (has('method')) {
    if (typeof x.method !== 'string' || x.method.length > 256 || (has('params') && !isObj(x.params)) || !only(x, ['jsonrpc', 'id', 'method', 'params'])) return bad;
    if (!has('id')) return { kind: 'notification', method: x.method, params: x.params as Obj | undefined };
    return idOk(x.id) ? { kind: 'request', id: x.id, method: x.method, params: x.params as Obj | undefined } : bad;
  }
  if (!idOk(x.id) || has('result') === has('error') || !only(x, ['jsonrpc', 'id', 'result', 'error'])) return bad;
  if (has('error') && !(isObj(x.error) && Number.isSafeInteger(x.error.code) && typeof x.error.message === 'string')) return bad;
  return { kind: 'response' };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const str = (x: unknown) => typeof x === 'string' && x.length <= 256;
const objOpt = (x: unknown) => x === undefined || isObj(x);
/** 2025-11-25 InitializeRequestParams: recognized fields and nested fields of their schema type; unknown fields are tolerated. */
function initOk(p: Obj | undefined): p is Obj & { protocolVersion: string } {
  if (!p || typeof p.protocolVersion !== 'string' || !DATE.test(p.protocolVersion)) return false;
  const c = p.capabilities;
  if (!isObj(c) || !['roots', 'sampling', 'elicitation', 'experimental', 'tasks'].every((k) => objOpt(c[k]))) return false;
  const roots = c.roots as Obj | undefined, sampling = c.sampling as Obj | undefined, elicitation = c.elicitation as Obj | undefined;
  if (roots && roots.listChanged !== undefined && typeof roots.listChanged !== 'boolean') return false;
  if (sampling && !(objOpt(sampling.context) && objOpt(sampling.tools))) return false;
  if (elicitation && !(objOpt(elicitation.form) && objOpt(elicitation.url))) return false;
  const i = p.clientInfo;
  return isObj(i) && str(i.name) && str(i.version);
}

export interface ServeOptions {
  input: Readable;
  output: Writable;
  tools: Tools;
  /** Called exactly once: 0 after EOF or EPIPE, 1 after a channel-closing error or a stalled stdout. */
  exit(code: number): void;
}

export function serve(o: ServeOptions): void {
  let state: 'new' | 'awaiting-initialized' | 'ready' = 'new';
  let closed = false;
  let ended = false;
  let blocked = false;
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  let held: string | null = null; // the id whose answer is still waiting for a drain: it stays outstanding until then
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let inflight: AbortController | null = null; // the pending asynchronous call
  let inflightId: Id | null = null, inflightTool: string | null = null; // V1C-T08a: its id and tool name
  const queue: Frame[] = [];
  const queued = new Set<string>();

  const write = (m: Obj) => o.output.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  const fail = (code: number, id: Id | null) => ({ id, error: { code, message: MESSAGES[code] } });
  const stop = (code: number) => {
    if (closed) return;
    closed = true;
    clearTimeout(drainTimer);
    inflight?.abort();
    inflight = null;
    queue.length = 0;
    o.input.off('data', onData);
    o.input.off('end', onEnd);
    o.input.pause();
    o.exit(code);
  };
  // never a second reply under an id that is still outstanding
  const close = (code: number, id: Id | null) => { if (!closed) { write(fail(code, id !== null && queued.has(idKey(id)) ? null : id)); stop(1); } };

  function respond(f: Extract<Frame, { kind: 'request' }>, signal: AbortSignal): Obj | Promise<Obj> {
    const p = f.params;
    switch (f.method) {
      case 'ping': return { result: {} };
      case 'initialize':
        if (state !== 'new') return fail(-32600, f.id);
        if (!initOk(p)) return fail(-32602, f.id);
        state = 'awaiting-initialized';
        return { result: {
          protocolVersion: (VERSIONS as readonly string[]).includes(p.protocolVersion) ? p.protocolVersion : VERSIONS[0],
          capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO } };
      case 'tools/list':
        return state === 'ready' ? { result: { tools: o.tools.list() } } : fail(-32600, f.id);
      case 'tools/call': {
        if (state !== 'ready') return fail(-32600, f.id);
        const args = p?.arguments;
        if (!p || typeof p.name !== 'string' || (args !== undefined && !isObj(args))) return fail(-32602, f.id);
        const r = o.tools.call(p.name, args ?? {}, signal);
        const wrap = (x: unknown): Obj => (x ? { result: x } : fail(-32602, f.id));
        return r instanceof Promise ? r.then(wrap, () => fail(-32603, f.id)) : wrap(r);
      }
      default: return fail(-32601, f.id);
    }
  }

  /** V1C-T08a (record F r4 section 1): the pending call ends now: aborted, its reply never written, its id released, the queue resumes. */
  function cancelInflight() {
    if (!inflight || inflightId === null) return;
    inflight.abort();
    queued.delete(idKey(inflightId));
    inflight = null;
    inflightId = null;
    inflightTool = null;
    pump();
  }

  function answer(id: Id, reply: Obj) {
    if (write({ id, ...reply })) queued.delete(idKey(id));
    else {
      held = idKey(id);
      blocked = true;
      o.input.pause();
      drainTimer = setTimeout(() => stop(1), LIMITS.drainMs);
      drainTimer.unref?.();
    }
  }

  function pump() {
    while (!closed && !blocked && !inflight && queue.length > 0) {
      const f = queue.shift()!;
      if (f.kind === 'notification') { if (f.method === 'notifications/initialized' && state === 'awaiting-initialized') state = 'ready'; continue; }
      if (f.kind === 'response') continue; // we never send requests
      // V1C-T08a (code review 1): after EOF a queued control call never starts (its requester is gone): answered expired, id released
      if (ended && f.method === 'tools/call' && f.params?.name === 'control') { answer(f.id, { result: { content: [{ type: 'text', text: CONTROL_TEXT.expired }], isError: true } }); continue; }
      const ac = new AbortController();
      let reply: Obj | Promise<Obj>;
      try { reply = respond(f, ac.signal); } catch { reply = fail(-32603, f.id); }
      if (reply instanceof Promise) {
        inflight = ac;
        inflightId = f.id;
        inflightTool = f.method === 'tools/call' && typeof f.params?.name === 'string' ? f.params.name : null;
        void reply.catch(() => fail(-32603, f.id)).then((r) => {
          if (inflight !== ac) return; // closed or cancelled meanwhile: dropped, never written
          inflight = null;
          inflightId = null;
          inflightTool = null;
          answer(f.id, r);
          pump();
        });
        return;
      }
      answer(f.id, reply);
    }
    if (!closed && !blocked && !inflight && ended && queue.length === 0) stop(0);
  }

  function accept(line: Buffer): boolean {
    const bytes = line.at(-1) === 0x0d ? line.subarray(0, -1) : line;
    if (bytes.length === 0) return true;
    const f = parse(bytes);
    if ('error' in f) { close(f.error, f.id); return false; }
    // V1C-T08a: a cancel for the in-flight id (same JSON type and value) runs at read time, ahead of the queue; any other is queued and ignored
    if (f.kind === 'notification' && f.method === 'notifications/cancelled' && inflightId !== null) {
      const id = f.params?.requestId;
      if (typeof id === typeof inflightId && id === inflightId) { cancelInflight(); return !closed; }
    }
    if (f.kind === 'request') {
      const k = idKey(f.id);
      if (queued.has(k)) { close(-32600, null); return false; } // null: the first one may already be answered
      queued.add(k);
    }
    queue.push(f);
    if (queue.length > LIMITS.queue) { close(-32600, null); return false; }
    pump(); // frames run as they arrive; the queue only grows while stdout needs a drain
    return !closed;
  }

  function onData(chunk: Buffer) {
    let start = 0;
    for (let nl = chunk.indexOf(0x0a); nl !== -1; nl = chunk.indexOf(0x0a, start)) {
      if (pendingBytes + nl - start > LIMITS.line) { close(-32700, null); return; }
      const line = pending.length ? Buffer.concat([...pending, chunk.subarray(start, nl)]) : chunk.subarray(start, nl);
      pending = [];
      pendingBytes = 0;
      start = nl + 1;
      if (!accept(line)) return;
    }
    if (pendingBytes + chunk.length - start > LIMITS.line) { close(-32700, null); return; }
    if (start < chunk.length) { pending.push(chunk.subarray(start)); pendingBytes += chunk.length - start; }
    pump();
  }
  // V1C-T08a: EOF aborts a pending control call (the requester is gone); a pending read call is still answered
  function onEnd() { ended = true; pending = []; if (inflightTool === 'control') cancelInflight(); pump(); }

  o.output.on('drain', () => {
    if (closed || !blocked) return;
    blocked = false;
    clearTimeout(drainTimer);
    if (held !== null) queued.delete(held);
    held = null;
    if (!ended) o.input.resume();
    pump();
  });
  o.output.on('error', () => stop(0)); // EPIPE: the client is gone
  o.input.on('data', onData);
  o.input.on('end', onEnd);
}
