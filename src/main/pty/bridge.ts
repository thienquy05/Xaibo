// XAIBO-PROD-689 (V1A-T03b; plan v1-A shared security boundaries; design §6.15.2; T03b design review M6, L7, L11): the renderer-facing
// side of the PTY host. No Electron import (node:test). The renderer reaches only terminals main registered, by opaque handle, with bounded
// typed ops; nothing about the process (pid, tty, cwd, env, argv) leaves main. Input follows the registered authority: until T04 binds a
// terminal to its session nothing in product registers 'controlled', so product input stays denied (T03a review M4).
import type { PtyHost } from './host.ts';

export type Authority = 'unbound' | 'controlled';
export interface PtyMeta { title: string; session: number | null; authority: Authority; cols: number; rows: number }
type Exit = { code: number; signal: number | null };
export type PtyReply =
  | { ok: false; code: 'invalid' | 'unknown' }
  | { ok: true; terminals: (PtyMeta & { handle: string; running: boolean; exit: Exit | null })[] }
  | { ok: true; replay: { seq: number; data: string; truncated: boolean; exit: Exit | null; cols: number; rows: number } }
  | { ok: true; result: string }
  | { ok: true };

const MAX_HANDLE = 64;
const MAX_WRITE = 65_536;
const INVALID = { ok: false, code: 'invalid' } as const;
const UNKNOWN = { ok: false, code: 'unknown' } as const;
const int = (v: unknown, min: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min;
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

type Op = { op: 'list' } | { op: 'attach' | 'end'; handle: string } | { op: 'write'; handle: string; data: string }
  | { op: 'resize'; handle: string; cols: number; rows: number } | { op: 'ack'; handle: string; n: number };

/** One typed op from an untrusted request, or null. Own properties of a plain object only. */
function parse(r: unknown): Op | null {
  if (!r || typeof r !== 'object' || Array.isArray(r) || Object.getPrototypeOf(r) !== Object.prototype || !own(r, 'op')) return null;
  const q = r as Record<string, unknown>;
  if (q.op === 'list') return { op: 'list' };
  if (typeof q.handle !== 'string' || !q.handle || q.handle.length > MAX_HANDLE) return null;
  const handle = q.handle;
  switch (q.op) {
    case 'attach': case 'end': return { op: q.op, handle };
    case 'write': return typeof q.data === 'string' && q.data.length <= MAX_WRITE ? { op: 'write', handle, data: q.data } : null;
    case 'resize': return int(q.cols, 1) && int(q.rows, 1) ? { op: 'resize', handle, cols: q.cols, rows: q.rows } : null;
    case 'ack': return int(q.n, 0) ? { op: 'ack', handle, n: q.n } : null;
    default: return null;
  }
}

type HostPart = Pick<PtyHost, 'live' | 'attach' | 'write' | 'resize' | 'end' | 'subscribe'>;
export function createPtyBridge(d: { host: HostPart; send: (m: unknown) => void; confirmEnd: (title: string, signal: AbortSignal) => Promise<boolean> }) {
  const metas = new Map<string, PtyMeta & { exit: Exit | null; outstanding: number }>();
  let ending: AbortController | null = null; // one End sheet per window, held until its teardown ends (review L11, code review 5)
  let closed = false; // Quit took over: no new sheet until admission reopens
  const sub = d.host.subscribe((m) => {
    const meta = metas.get(m.handle);
    if (!meta) return;
    if ('data' in m) meta.outstanding += m.data.length;
    d.send(m);
    if ('exit' in m) { meta.exit = m.exit; d.send({ changed: true }); }
  });
  /** The registered record, while the host still has it (a record the host dropped is forgotten here too). */
  const known = (h: string) => {
    const meta = metas.get(h);
    if (meta && !d.host.live().some((l) => l.handle === h)) { metas.delete(h); return undefined; }
    return meta;
  };
  return {
    register(handle: string, meta: PtyMeta) { metas.set(handle, { ...meta, exit: null, outstanding: 0 }); d.send({ changed: true }); },
    inputAllowed: (h: string) => metas.get(h)?.authority === 'controlled',
    /** Quit took over: an open End sheet closes as Cancel and none opens until reopen(). */
    abort() { closed = true; ending?.abort(); },
    /** Quit was cancelled: End sheets may open again. */
    reopen() { closed = false; },
    close() { sub.close(); },
    async handle(request: unknown): Promise<PtyReply> {
      const q = parse(request);
      if (!q) return INVALID;
      if (q.op === 'list') {
        const live = new Map(d.host.live().map((l) => [l.handle, l.running]));
        for (const h of [...metas.keys()]) if (!live.has(h)) metas.delete(h);
        return { ok: true, terminals: [...metas.entries()].map(([handle, m]) => ({ handle, title: m.title, session: m.session, authority: m.authority, running: live.get(handle)!, exit: m.exit, cols: m.cols, rows: m.rows })) };
      }
      const meta = known(q.handle);
      if (!meta) return UNKNOWN;
      switch (q.op) {
        case 'attach': {
          const r = d.host.attach(q.handle);
          if (!r) return UNKNOWN;
          sub.resume(q.handle); // same tick as the snapshot: no gap, no duplicate
          meta.outstanding = 0;
          return { ok: true, replay: { ...r, cols: meta.cols, rows: meta.rows } };
        }
        case 'write': return { ok: true, result: d.host.write(q.handle, q.data) };
        case 'resize': {
          const result = d.host.resize(q.handle, q.cols, q.rows);
          if (result === 'ok') { meta.cols = q.cols; meta.rows = q.rows; }
          return { ok: true, result };
        }
        case 'ack': { // review M6: never more than main sent and the view has not acked yet
          const n = Math.min(q.n, meta.outstanding);
          meta.outstanding -= n;
          sub.ack(q.handle, n);
          return { ok: true };
        }
        case 'end': {
          if (closed) return { ok: true, result: 'cancelled' };
          if (ending) return { ok: true, result: 'busy' };
          const ac = new AbortController();
          ending = ac;
          try {
            const yes = await Promise.race([d.confirmEnd(meta.title, ac.signal), new Promise<false>((r) => ac.signal.addEventListener('abort', () => r(false)))]);
            if (!yes || ac.signal.aborted) return { ok: true, result: 'cancelled' };
            const res = await d.host.end(q.handle);
            // code review 7: the host forgets an exited terminal only once no recorded process is left
            return { ok: true, result: res === null || !res.failed ? 'ended' : 'failed' };
          } finally { ending = null; }
        }
      }
    },
  };
}
export type PtyBridge = ReturnType<typeof createPtyBridge>;

/** XAIBO_PTY_STUB (E2E only, review L7): a positive integer row id, honoured only with the XAIBO_E2E marker and an explicit data dir. */
export function ptyStubRow(env: Record<string, string | undefined>): number | null {
  if (env.XAIBO_E2E !== '1' || !env.XAIBO_DATA_DIR || !/^[1-9]\d{0,8}$/.test(env.XAIBO_PTY_STUB ?? '')) return null;
  return Number(env.XAIBO_PTY_STUB);
}
