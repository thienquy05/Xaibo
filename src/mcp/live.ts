// V1C-T06 (XAIBO-PROD-756, run 395; PRD FR-40, FR-42, EC-65; plan setup record E, V1C-T06 record D r3 section 3): xaibo-mcp's only
// network module. It asks the running Xaibo service for the live state of the sessions a page shows, over the service's private
// Unix socket: <dataDir>/run/xaibo.sock, reached only when run/ is a directory of our uid with no group/other bits and the socket
// is ours; `connect({ path })` only (never host/port, never a configurable endpoint). One connection per request: the MCP hello
// (registration id + its MCP credential, from the grant record the call re-read) and one live op; one reply. A missing run dir or
// socket and a refused connection mean the app is not running (EC-65); every other fault (owner/mode, timeout, a reject, any
// reply that is not exactly the ok shape, ids not asked, duplicates, oversize) is "Live state unavailable". One budget from
// connect to reply; an abort from the protocol server destroys the socket. Nothing here is logged; the credential never leaves.
import { lstatSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import { encodeFrame, MAX_MCP_FRAME, type LiveKey } from '../shared/hook-protocol.ts';
import { HEALTHS, isObj, LIFECYCLES } from '../shared/ipc.ts';
import type { ToolResult } from './envelope.ts';
import type { Grant } from './grants.ts';

export const NOT_RUNNING = 'Xaibo app not running', UNAVAILABLE = 'Live state unavailable', NOT_INCLUDED = 'Live state not included';
export const BUDGET_MS = 1000;
export type { LiveKey };
export interface LiveState { lifecycle: (typeof LIFECYCLES)[number]; health: (typeof HEALTHS)[number] }
export type LiveAnswer = { available: true; as_of: number; status: Map<number, LiveState> } | { available: false; reason: string };
/** A read whose page is built once live state is known (the DB read is already over). */
export interface Deferred { live: LiveKey[]; finish(a: LiveAnswer): ToolResult }
/** The live head of a result. */
export const liveHead = (a: LiveAnswer) => (a.available ? { available: true, as_of: a.as_of } : { available: false, reason: a.reason });
export const NOT_INCLUDED_HEAD = { available: false, reason: NOT_INCLUDED } as const;
/** V1C-T08a (record F r4 section 1): what the service finally says about an interrupt request (the store's outcomes). */
export const CONTROL_OUTCOMES = ['requested', 'cancelled', 'expired', 'not-controlled', 'no-turn', 'busy', 'failed', 'denied', 'unavailable'] as const;
export type ControlAnswer = { kind: 'done'; outcome: (typeof CONTROL_OUTCOMES)[number] } | { kind: 'down' } | { kind: 'fail' };
export interface LiveSource {
  /** Never rejects. */
  ask(g: Grant, sessions: LiveKey[], signal?: AbortSignal): Promise<LiveAnswer>;
  /** V1C-T08a: one interrupt request; waits (no deadline once the service says pending) until its outcome. Never rejects. */
  control(g: Grant, session: LiveKey, signal?: AbortSignal): Promise<ControlAnswer>;
  /** false only when the app is not running (no socket, or refused); a connection-only probe: no frame is sent. Never rejects. */
  running(signal?: AbortSignal): Promise<boolean>;
}

type Outcome = { kind: 'down' } | { kind: 'fail' } | { kind: 'ok'; reply: unknown };
const DOWN: LiveAnswer = { available: false, reason: NOT_RUNNING }, BAD: LiveAnswer = { available: false, reason: UNAVAILABLE };

/** Our own socket under a private run/ dir; 'absent' when either is missing; null for anything else (never connected through). */
function socketPath(dataDir: string): string | 'absent' | null {
  const run = path.join(dataDir, 'run'), sock = path.join(run, 'xaibo.sock');
  const uid = process.getuid?.();
  const own = (st: { uid: number }) => uid === undefined || st.uid === uid;
  try {
    const d = lstatSync(run);
    if (!d.isDirectory() || !own(d) || (d.mode & 0o077) !== 0) return null;
    const s = lstatSync(sock);
    return s.isSocket() && own(s) ? sock : null;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : null;
  }
}

/** One connection within the budget: sends `out` (or nothing: a probe resolves ok on connect) and takes the first reply frame. */
function exchange(sock: string, out: Buffer | null, budgetMs: number, signal: AbortSignal | undefined): Promise<Outcome> {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve({ kind: 'fail' }); return; }
    const c = connect({ path: sock });
    let buf = Buffer.alloc(0);
    let settled = false;
    const end = (r: Outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      c.destroy();
      resolve(r);
    };
    const onAbort = () => end({ kind: 'fail' });
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => end({ kind: 'fail' }), budgetMs);
    c.on('error', (e: NodeJS.ErrnoException) => end(e.code === 'ECONNREFUSED' || e.code === 'ENOENT' ? { kind: 'down' } : { kind: 'fail' }));
    c.on('close', () => end({ kind: 'fail' }));
    c.on('connect', () => { if (out) c.write(out); else end({ kind: 'ok', reply: null }); });
    c.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 4) return;
      const n = buf.readUInt32BE(0);
      if (n === 0 || n > MAX_MCP_FRAME) { end({ kind: 'fail' }); return; } // never buffer a hostile length
      if (buf.length < 4 + n) return;
      try { end({ kind: 'ok', reply: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(4, 4 + n))) }); } catch { end({ kind: 'fail' }); }
    });
  });
}

/** V1C-T08a (record F r4 section 1): one control connection. The first frame within the budget: {v, status: 'pending'} (then no
 *  deadline) or {v, status: 'done', outcome}; anything else, or none, fails. After pending the done frame ends it; a close or any
 *  other frame then is unavailable (never "nothing happened"). An abort destroys the socket (the service expires the request). */
function controlExchange(sock: string, out: Buffer, budgetMs: number, signal: AbortSignal | undefined): Promise<ControlAnswer> {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve({ kind: 'fail' }); return; }
    const c = connect({ path: sock });
    let buf = Buffer.alloc(0);
    let settled = false;
    let pending = false, written = false;
    const end = (r: ControlAnswer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      c.destroy();
      resolve(r);
    };
    // gate C r1 a1: a close or error before the first reply is "nothing interrupted": the service registers the request and answers
    // pending in one step, expires it when this requester closes, and a commit needs this open requester and the owner's confirmation
    const after = (): ControlAnswer => (pending ? { kind: 'done', outcome: 'unavailable' } : { kind: 'fail' });
    const onAbort = () => end({ kind: 'fail' });
    signal?.addEventListener('abort', onAbort, { once: true });
    // security review L7: once the request is written, a missing first reply cannot prove nothing happened
    const timer = setTimeout(() => end(written ? { kind: 'done', outcome: 'unavailable' } : { kind: 'fail' }), budgetMs);
    c.on('error', (e: NodeJS.ErrnoException) => end(!pending && (e.code === 'ECONNREFUSED' || e.code === 'ENOENT') ? { kind: 'down' } : after()));
    c.on('close', () => end(after()));
    c.on('connect', () => { written = true; c.write(out); });
    c.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (!settled && buf.length >= 4) {
        const n = buf.readUInt32BE(0);
        if (n === 0 || n > MAX_MCP_FRAME) { end(after()); return; }
        if (buf.length < 4 + n) return;
        let x: unknown;
        try { x = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(4, 4 + n))); } catch { end(after()); return; }
        buf = buf.subarray(4 + n);
        if (!pending && isObj(x) && exact(x, ['v', 'status']) && x.v === 1 && x.status === 'pending') { pending = true; clearTimeout(timer); continue; }
        if (isObj(x) && exact(x, ['v', 'status', 'outcome']) && x.v === 1 && x.status === 'done' && (CONTROL_OUTCOMES as readonly unknown[]).includes(x.outcome)) {
          end({ kind: 'done', outcome: x.outcome as (typeof CONTROL_OUTCOMES)[number] });
          return;
        }
        end(after());
        return;
      }
    });
  });
}

const exact = (x: Record<string, unknown>, keys: string[]) => Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
/** Exactly {v: 1, status: 'ok', as_of, live: [{id, lifecycle, health}]}, ids among those asked, no duplicates; else null. */
export function parseLiveReply(x: unknown, asked: ReadonlySet<number>): Extract<LiveAnswer, { available: true }> | null {
  if (!isObj(x) || !exact(x, ['v', 'status', 'as_of', 'live']) || x.v !== 1 || x.status !== 'ok' || !Number.isSafeInteger(x.as_of) || (x.as_of as number) < 0
    || !Array.isArray(x.live) || x.live.length > asked.size) return null;
  const status = new Map<number, LiveState>();
  for (const e of x.live as unknown[]) {
    if (!isObj(e) || !exact(e, ['id', 'lifecycle', 'health']) || typeof e.id !== 'number' || !asked.has(e.id) || status.has(e.id)
      || !(LIFECYCLES as readonly unknown[]).includes(e.lifecycle) || !(HEALTHS as readonly unknown[]).includes(e.health)) return null;
    status.set(e.id, { lifecycle: e.lifecycle as LiveState['lifecycle'], health: e.health as LiveState['health'] });
  }
  return { available: true, as_of: x.as_of as number, status };
}

export function liveClient(dataDir: string, budgetMs = BUDGET_MS): LiveSource {
  return {
    async ask(g, sessions, signal) {
      try {
        const sock = socketPath(dataDir);
        if (sock === 'absent') return DOWN;
        if (sock === null) return BAD;
        const out = Buffer.concat([encodeFrame({ v: 1, mcp: g.id, credential: g.credential }), encodeFrame({ v: 1, op: 'live', sessions })]);
        const r = await exchange(sock, out, budgetMs, signal);
        if (r.kind === 'down') return DOWN;
        return (r.kind === 'ok' && parseLiveReply(r.reply, new Set(sessions.map((s) => s.id)))) || BAD;
      } catch {
        return BAD;
      }
    },
    async control(g, session, signal) {
      try {
        const sock = socketPath(dataDir);
        if (sock === 'absent') return { kind: 'down' };
        if (sock === null) return { kind: 'fail' };
        const out = Buffer.concat([encodeFrame({ v: 1, mcp: g.id, credential: g.credential }), encodeFrame({ v: 1, op: 'control', version: 1, action: 'interrupt', session })]);
        return await controlExchange(sock, out, budgetMs, signal);
      } catch {
        return { kind: 'fail' };
      }
    },
    async running(signal) {
      try {
        const sock = socketPath(dataDir);
        if (sock === 'absent') return false;
        if (sock === null) return true; // not ours to judge: never "not running"
        return (await exchange(sock, null, budgetMs, signal)).kind !== 'down';
      } catch {
        return true;
      }
    },
  };
}
