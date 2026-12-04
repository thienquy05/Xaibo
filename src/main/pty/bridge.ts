// XAIBO-PROD-689 (V1A-T03b; plan v1-A shared security boundaries; design §6.15.2; T03b design review M6, L7, L11): the renderer-facing
// side of the PTY host. No Electron import (node:test). The renderer reaches only terminals main registered, by opaque handle, with bounded
// typed ops; nothing about the process (pid, tty, cwd, env, argv) leaves main. Input follows the registered authority: until T04 binds a
// terminal to its session nothing in product registers 'controlled', so product input stays denied (T03a review M4).
import type { PtyHost } from './host.ts';

/** lost (T07 review M1): control was held, then the service was lost; input stays off until a new terminal binds (no automatic rebind). */
export type Authority = 'unbound' | 'controlled' | 'lost';
/** launch: the provisional row key of an embedded launch (XAIBO-PROD-699); its binding makes the terminal Controlled here. */
export interface PtyMeta { title: string; /** GA-6 R-m6: the End sheet's text (agent, profile, cwd); the title when absent */ detail?: string; session: number | null; authority: Authority; cols: number; rows: number; launch?: string | null;
  /** T07 review H1: a resumed session, locked by this running terminal from spawn whatever its binding. */
  lock?: number | null }
type Exit = { code: number; signal: number | null };
export type PtyReply =
  | { ok: false; code: 'invalid' | 'unknown' }
  | { ok: true; terminals: (PtyMeta & { handle: string; running: boolean; exit: Exit | null; launch: string | null })[] }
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
  const metas = new Map<string, PtyMeta & { exit: Exit | null; outstanding: number; launch: string | null; lock: number | null }>();
  const early = new Map<string, number>(); // review H1: a binding that arrived before its terminal registered (bounded, oldest first)
  const runningNow = (h: string) => d.host.live().some((l) => l.handle === h && l.running);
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
    /** GA-1 a3: a registered terminal's title (the Quit failure sheet names it). */
    title: (h: string): string | undefined => metas.get(h)?.title,
    register(handle: string, meta: PtyMeta) {
      const m = { ...meta, launch: meta.launch ?? null, lock: meta.lock ?? null, exit: null, outstanding: 0 };
      const s = m.launch === null ? undefined : early.get(m.launch);
      if (s !== undefined) { early.delete(m.launch!); if (m.authority === 'unbound' && runningNow(handle) && (m.lock === null || m.lock === s)) { m.session = s; m.authority = 'controlled'; } } // re-review N1
      metas.set(handle, m);
      d.send({ changed: true });
    },
    /** XAIBO-PROD-699 (V1A-T07; design §6.15.2): the service bound this provisional row to a stored session (reliable session evidence);
     *  a still-running embedded terminal of that launch becomes Controlled here. An exited one or an unknown key changes nothing. */
    bind(key: string, session: number) {
      let changed = false, known = false;
      for (const [h, m] of metas) {
        if (m.launch !== key) continue;
        known = true;
        if (m.authority === 'unbound' && runningNow(h) && (m.lock === null || m.lock === session)) { m.session = session; m.authority = 'controlled'; changed = true; }
      }
      if (!known) { early.set(key, session); while (early.size > 32) early.delete(early.keys().next().value!); }
      if (changed) d.send({ changed: true });
    },
    /** T07 review M1 (design §6.15.2): the service was lost: every held control becomes lost (input off, the lock kept), never rebound. */
    lost() {
      let changed = false;
      for (const m of metas.values()) if (m.authority === 'controlled') { m.authority = 'lost'; changed = true; }
      early.clear();
      if (changed) d.send({ changed: true });
    },
    /** XAIBO-PROD-699 (EC-20): a running terminal holds live local control of this session (the resume lock). */
    controlled: (session: number) => [...metas.entries()].some(([h, m]) => runningNow(h) && (m.lock === session || (m.session === session && m.authority !== 'unbound'))),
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
        return { ok: true, terminals: [...metas.entries()].map(([handle, m]) => ({ handle, title: m.title, session: m.session, authority: m.authority, running: live.get(handle)!, exit: m.exit, cols: m.cols, rows: m.rows, launch: m.launch })) };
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
            const yes = await Promise.race([d.confirmEnd(meta.detail ?? meta.title, ac.signal), new Promise<false>((r) => ac.signal.addEventListener('abort', () => r(false)))]);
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
