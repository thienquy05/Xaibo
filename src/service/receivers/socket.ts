// Hook socket server (P3-T02, EC-32, Q3-8, §7.3). A Unix socket at <dataDir>/run/xaibo.sock. The run/ dir (0700, own
// uid, never a symlink, checked at every start) is what keeps other users out; the 0600 chmod after listen is defense in
// depth. The per-install token (<dataDir>/run/token, 0600, new at every start) shuts out processes that cannot read
// run/; a same-uid client can read it, so caps and strict validation bound it and payloads are never trusted downstream.
// Every connection must open with a hello; any bad frame, version, shape, token or a deadline miss (reset only by whole
// frames) is answered with a fixed code and the connection is closed, before intake sees anything. Logs carry codes
// only, at most one line per second. Durable ack and dedup are P3-T04 (onEnvelope).
// Report producers (P3-T13b, SEC2, Q3-9, security review 872) open with their registration's own hello instead; the
// connection is then bound to that registration (at most 8 per registration), frames are at most 256 KiB, run through
// one round-robin scheduler across registrations (1,000 frames / 16 MiB queued per registration, 128 MiB in all), and a
// frame of a revoked registration cuts its connection. A frame intake rejects is acked rejected and the connection stays.
// V1C-T06 (XAIBO-PROD-756; setup record E, record D r3 sections 1-2): an MCP server opens with its own hello {v, mcp, credential},
// checked only by the MCP verifier (never the install, report or OTLP tokens), then sends exactly one live op (raw frame <= 4 KiB),
// re-verified at the op and bound to the hello's revision; the reply is one frame, then the connection ends (destroyed after the
// grace). Global caps before verification (concurrent MCP connections, hellos per second, no per-id state for unverified ids) and a
// per-registration rate after it. The ids only select: the service's own predicate decides what is answered (mcp-grants.ts).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, lstatSync, unlinkSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { Logger } from '../../shared/log.ts';
import { atomicWrite, privateDir } from '../fs-private.ts';
import {
  createDecoder, encodeFrame, FrameError, MAX_FRAME, MAX_MCP_FRAME, MAX_REPORT_FRAME, parseControlOp, parseEnvelope, parseHello, parseLiveOp, parseMcpHello,
  parseRegistrationHello, PROTOCOL_VERSION, type Ack, type Envelope, type LiveKey,
} from '../../shared/hook-protocol.ts';
import type { Grant } from '../../mcp/grants.ts';
import type { ControlStore } from '../mcp-control.ts';
import type { LiveReply } from '../mcp-grants.ts';
import type { Registration, Registry } from './registrations.ts';
import type { ReportIntake } from './report.ts';

export class SocketError extends Error {
  readonly code: 'path-too-long' | 'in-use' | 'run-dir' | 'listen';
  constructor(code: SocketError['code']) {
    super(`hook socket unavailable: ${code}`);
    this.code = code;
  }
}

export interface IntakeResult { status: Ack['status']; code: string }
export interface SocketOptions {
  dataDir: string;
  onEnvelope: (e: Envelope) => Promise<IntakeResult>;
  /** Time allowed for each whole frame (the hello included). */
  deadlineMs?: number;
  maxConnections?: number;
  log?: Logger;
  /** P3-T13b: report producers authenticated by their own registration. */
  reports?: { registry: Registry; intake: Pick<ReportIntake, 'deliver' | 'rejected'> };
  /** V1C-T06: MCP live reads. verify: the MCP credential check (mcpVerifier); live: the service's own answer (liveAnswer). */
  mcp?: { verify(id: string, credential: string): Grant | null; live(g: Grant, sessions: LiveKey[]): LiveReply | null; limits?: McpLimits;
    /** V1C-T08a (record F r4 section 2): the interrupt request store; an admitted request holds its connection until it settles. */
    control?: Pick<ControlStore, 'admit' | 'closed'> };
}
/** Sliding one-second windows: failed MCP verifications (all registrations), requests per verified registration. */
export interface McpLimits { concurrent: number; failuresPerSecond: number; perRegistrationPerSecond: number }
const MCP_LIMITS: McpLimits = { concurrent: 4, failuresPerSecond: 50, perRegistrationPerSecond: 20 };
/** The time an MCP connection gets for its op after the hello (the client sends both at once). */
const MCP_OP_MS = 500;
export interface SocketServer { path: string; tokenFile: string; close(): Promise<void> }

const SUN_PATH_MAX = 103; // macOS sockaddr_un.sun_path is 104 bytes with the NUL; Linux allows 108
const DEADLINE_MS = 2_000;
const MAX_CONNECTIONS = 64;
// Bytes read while intake is busy before the connection is rejected 'busy' (two full frames, so one report chunk can be
// in flight). Reads are never paused: a paused socket never notices EOF, and a client that hangs up must have its
// queued work dropped. A producer that reads its acks never comes near it.
const QUEUE_BYTES = 2 * (1 << 20);
const REJECT_GRACE_MS = 1_000;
const PROBE_MS = 500;
const LOG_INTERVAL_MS = 1_000;
const TOKEN_BYTES = 32;
const PER_REGISTRATION_CONNECTIONS = 8;
const MAX_UNACKED = 1000; // report frames awaiting their ack on one connection (review L6: a client that never reads acks)
// ponytail: bytes are serialized frame sizes; the parsed objects cost a few times that in heap (review L8).
export const REPORT_QUEUE = { frames: 1000, bytes: 16 << 20, total: 128 << 20 };
const CLOSED: IntakeResult = { status: 'rejected', code: 'closed' };

export interface Scheduler {
  /** Queues a job for `key`; null when that key or the whole queue is at its cap. */
  submit(key: string, bytes: number, run: () => Promise<IntakeResult>): Promise<IntakeResult> | null;
}

/** Q3-9 fair scheduling: one job at a time, one per key per round; frames count while queued or running. */
export function createScheduler(limits = REPORT_QUEUE): Scheduler {
  interface Job { bytes: number; run: () => Promise<IntakeResult>; resolve: (r: IntakeResult) => void }
  const keys = new Map<string, { jobs: Job[]; n: number; bytes: number }>();
  let total = 0;
  let running = false;
  const pump = async () => {
    if (running) return;
    running = true;
    for (;;) {
      const ready = [...keys].filter(([, k]) => k.jobs.length);
      if (!ready.length) break;
      for (const [key, k] of ready) {
        const j = k.jobs.shift()!;
        const r = await j.run().catch((): IntakeResult => ({ status: 'rejected', code: 'intake' }));
        k.n--; k.bytes -= j.bytes; total -= j.bytes;
        if (!k.n) keys.delete(key);
        j.resolve(r);
      }
    }
    running = false;
  };
  return {
    submit(key, bytes, run) {
      const k = keys.get(key) ?? { jobs: [], n: 0, bytes: 0 };
      if (k.n >= limits.frames || k.bytes + bytes > limits.bytes || total + bytes > limits.total) return null;
      keys.set(key, k);
      k.n++; k.bytes += bytes; total += bytes;
      const p = new Promise<IntakeResult>((resolve) => k.jobs.push({ bytes, run, resolve }));
      void pump();
      return p;
    },
  };
}

/** The ack id of a report frame: its delivery_id when that is a plain bounded string, else null. */
const reportId = (f: unknown): string | null => {
  const id = typeof f === 'object' && f !== null ? (f as Record<string, unknown>)['delivery_id'] : undefined;
  return typeof id === 'string' && id.length > 0 && id.length <= 128 && id.isWellFormed() ? id : null;
};

const uid = () => process.getuid?.();
const digest = (s: string) => createHash('sha256').update(s).digest();
const ownSocket = (st: { isSocket(): boolean; uid: number }) => st.isSocket() && (uid() === undefined || st.uid === uid());

/** Every failure, a mkdir error included, is the typed run-dir error. */
function privateRunDir(run: string) {
  try { privateDir(run); } catch { throw new SocketError('run-dir'); }
}

/** Resolves true once buffered output drains, false on close or after `ms`. */
function drained(c: net.Socket, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (ok: boolean) => { clearTimeout(t); c.off('drain', onDrain); c.off('close', onClose); resolve(ok); };
    const onDrain = () => finish(true);
    const onClose = () => finish(false);
    const t = setTimeout(() => finish(false), ms);
    c.once('drain', onDrain);
    c.once('close', onClose);
  });
}

/** Existing endpoint: our own socket that refuses connections is stale and removed; anything else is in use. */
async function clearStale(sock: string) {
  let st;
  try { st = lstatSync(sock); } catch { return; }
  if (!ownSocket(st)) throw new SocketError('in-use');
  const probe = await new Promise<string>((resolve) => {
    const c = net.connect(sock);
    const done = (r: string) => { c.destroy(); resolve(r); };
    c.once('connect', () => done('live'));
    c.once('error', (e: NodeJS.ErrnoException) => done(e.code ?? 'error'));
    c.setTimeout(PROBE_MS, () => done('timeout'));
  });
  if (probe === 'ENOENT') return;
  if (probe !== 'ECONNREFUSED') throw new SocketError('in-use');
  // ponytail: two services starting at once could both see ECONNREFUSED; the app's single-instance lock and the one
  // supervised service rule that out. A lock file if a second writer ever appears.
  unlinkSync(sock);
}

export async function startSocketServer(o: SocketOptions): Promise<SocketServer> {
  const run = path.join(o.dataDir, 'run');
  const sock = path.join(run, 'xaibo.sock');
  if (Buffer.byteLength(sock) > SUN_PATH_MAX) throw new SocketError('path-too-long');
  privateRunDir(run);
  await clearStale(sock);
  const tokenFile = path.join(run, 'token');
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  atomicWrite(tokenFile, token, 0o600);
  const expected = digest(token);
  const deadlineMs = o.deadlineMs ?? DEADLINE_MS;

  let lastLog = 0;
  let dropped = 0;
  const logReject = (code: string) => {
    const now = Date.now();
    if (now - lastLog < LOG_INTERVAL_MS) { dropped++; return; }
    o.log?.log('socket_reject', { error: code, dropped });
    lastLog = now;
    dropped = 0;
  };

  const open = new Set<net.Socket>();
  const scheduler = createScheduler();
  const perRegistration = new Map<string, number>();
  // V1C-T06: MCP caps over sliding one-second windows (timestamp logs, each at most its limit long). Failed verifications count
  // for everyone, so a flood of junk hellos costs at most that many verifications a second (a same-uid flood can make live state
  // "unavailable" for a second: inside the disclosed same-uid limit); the per-registration logs are keyed by verified ids only.
  const mcpLimits = o.mcp?.limits ?? MCP_LIMITS;
  let mcpOpen = 0;
  const failures: number[] = [];
  const mcpRate = new Map<string, number[]>();
  const expire = (log: number[], now: number) => { while (log.length && now - log[0]! >= 1000) log.shift(); };
  const registrationOk = (id: string) => {
    const now = Date.now();
    for (const [k, log] of mcpRate) { expire(log, now); if (!log.length) mcpRate.delete(k); }
    const log = mcpRate.get(id) ?? [];
    if (log.length >= mcpLimits.perRegistrationPerSecond) return false;
    log.push(now);
    mcpRate.set(id, log);
    return true;
  };
  const handle = (c: net.Socket) => {
    open.add(c);
    let reg: Registration | null = null; // set by a registration hello
    let mcp: { id: string; credential: string; revision: number } | null = null; // set by an MCP hello
    let mcpCounted = false;
    const sizes: number[] = [];
    const push = createDecoder(() => (reg ? MAX_REPORT_FRAME : mcp ? MAX_MCP_FRAME : MAX_FRAME), sizes);
    const pending: { id: string | null; result: () => Promise<IntakeResult> }[] = [];
    let authed = false;
    let done = false;
    let draining = false;
    let queuedBytes = 0;
    let timer: NodeJS.Timeout | undefined;
    let answered = false; // an MCP connection's one reply is out
    let held: string | null = null; // V1C-T08a: the admitted control request this connection waits on
    const arm = (ms = deadlineMs) => {
      clearTimeout(timer);
      timer = setTimeout(() => reject('deadline'), ms);
    };
    const stop = () => {
      done = true;
      pending.length = 0; // queued work never reaches intake once the connection ends
      clearTimeout(timer);
    };
    const reject = (code: string) => {
      if (done) return;
      stop();
      logReject(code);
      c.end(encodeFrame({ v: PROTOCOL_VERSION, delivery_id: null, status: 'rejected', code }));
      setTimeout(() => c.destroy(), REJECT_GRACE_MS).unref(); // a client that never reads cannot hold the slot
    };
    /** One envelope at a time through intake; no new ack until the last one drained. */
    const drain = async () => {
      if (draining) return;
      draining = true;
      clearTimeout(timer); // time spent in our own intake is not the client's deadline
      while (pending.length && !done) {
        const item = pending.shift()!;
        const r = await item.result().catch((): IntakeResult => ({ status: 'rejected', code: 'intake' }));
        if (done) break;
        if (!c.write(encodeFrame({ v: PROTOCOL_VERSION, delivery_id: item.id, status: r.status, code: r.code }))
          && !(await drained(c, deadlineMs))) reject('stalled');
      }
      draining = false;
      queuedBytes = 0;
      if (!done) arm();
    };
    arm();
    c.on('error', () => { /* a client that went away (EPIPE, reset) never takes the service down */ });
    c.on('close', () => {
      stop();
      open.delete(c);
      if (reg) { const n = perRegistration.get(reg.id)! - 1; if (n) perRegistration.set(reg.id, n); else perRegistration.delete(reg.id); }
      if (mcpCounted) mcpOpen--;
      if (held !== null) { const req = held; held = null; o.mcp?.control?.closed(req); } // before the commit: expired (record F r4 section 3)
    });
    /** An MCP connection's one reply, then the end; a client that never closes cannot hold an MCP slot (record D R2-1). */
    const endWith = (frame: Record<string, unknown>) => {
      stop();
      answered = true;
      c.end(encodeFrame(frame));
      setTimeout(() => c.destroy(), REJECT_GRACE_MS).unref();
    };
    /** An op's shape, then its re-verification bound to the hello's revision (live: a session grant too), then the per-registration
     *  rate, counted only after verification and keyed by the verified id; null once rejected. */
    const verified = <T>(op: T | null, needSessions: boolean): { op: T; g: Grant } | null => {
      if (!op) { reject('shape'); return null; }
      const g = o.mcp!.verify(mcp!.id, mcp!.credential);
      if (!g || g.revision !== mcp!.revision || (needSessions && !g.sessions)) { reject('auth'); return null; }
      if (!registrationOk(g.id)) { reject('busy'); return null; }
      return { op, g };
    };
    /** The one live op of an MCP connection: re-verified, bound to the hello's revision, answered once, then ended. */
    const live = (f: unknown) => {
      const v = verified(parseLiveOp(f), true);
      if (!v) return;
      let a: LiveReply | null;
      try { a = o.mcp!.live(v.g, v.op.sessions); } catch { a = null; }
      if (!a) { reject('unavailable'); return; }
      endWith({ v: PROTOCOL_VERSION, status: 'ok', as_of: a.as_of, live: a.live });
    };
    /** The one done frame of a control op, then the end (as a live reply). */
    const finish = (outcome: string) => endWith({ v: PROTOCOL_VERSION, status: 'done', outcome });
    /** V1C-T08a (record F r4 section 2): the control op: re-verified at the op and bound to the hello's revision like live; the store
     *  admits (denied, busy, not-controlled answer at once) or holds it: then the connection leaves the MCP concurrency count (the
     *  store caps held requests), its deadline is off, 'pending' goes out and the store's outcome ends it. */
    const control = (f: unknown) => {
      const v = verified(parseControlOp(f), false);
      if (!v) return;
      const store = o.mcp!.control;
      if (!store) { finish('unavailable'); return; }
      const peer = { done: (outcome: string) => { if (held === null) return; held = null; finish(outcome); } }; // stop() is idempotent
      let r: ReturnType<ControlStore['admit']>;
      try { r = store.admit(v.g, v.op.session, peer); } catch { r = { status: 'done', outcome: 'unavailable' }; }
      if (r.status === 'done') { finish(r.outcome); return; }
      stop();
      held = r.req;
      if (mcpCounted) { mcpCounted = false; mcpOpen--; }
      c.write(encodeFrame({ v: PROTOCOL_VERSION, status: 'pending' }));
    };
    /** A report frame of the bound registration, run by the scheduler; a revoked registration ends the connection. */
    const report = (r: Registration, f: unknown) => async (): Promise<IntakeResult> => {
      if (done) return CLOSED; // queued work of a closed connection never reaches intake
      if (o.reports!.registry.current(r.id)?.token_sha256 !== r.token_sha256) { reject('auth'); return CLOSED; }
      return o.reports!.intake.deliver(r, f);
    };
    c.on('data', (chunk: Buffer) => {
      if (done) { if (answered || held !== null) c.destroy(); return; } // input after the one reply (or while a control request waits): the connection is over
      let frames: unknown[];
      sizes.length = 0;
      try { frames = push(chunk); } catch (e) {
        const code = e instanceof FrameError ? e.code : 'frame';
        if (reg) o.reports!.intake.rejected(reg, code);
        reject(code);
        return;
      }
      if (!reg && draining && (queuedBytes += chunk.length) > QUEUE_BYTES) { reject('busy'); return; }
      for (const [i, f] of frames.entries()) {
        if (done) return;
        if (!draining && !mcp) arm();
        if (!authed) {
          const mh = o.mcp ? parseMcpHello(f) : null;
          if (mh) { // never falls back to any other verifier, nor they to this one
            const now = Date.now();
            expire(failures, now);
            if (failures.length >= mcpLimits.failuresPerSecond || mcpOpen >= mcpLimits.concurrent) { reject('busy'); return; }
            const g = o.mcp!.verify(mh.mcp, mh.credential);
            if (!g) { failures.push(now); reject('auth'); return; }
            mcpOpen++;
            mcpCounted = true;
            mcp = { id: g.id, credential: mh.credential, revision: g.revision };
            authed = true;
            arm(Math.min(deadlineMs, MCP_OP_MS)); // the op comes with the hello: a peer that holds back holds a slot only this long
            if (push.state().need > MAX_MCP_FRAME) { reject('oversize'); return; } // a body already declared under the hook limit
            continue;
          }
          const rh = o.reports ? parseRegistrationHello(f) : null;
          if (rh) { // never falls back to the install token (review 872 #5)
            const r = o.reports!.registry.verify(rh.registration, rh.token);
            if (!r) { reject('auth'); return; }
            const n = perRegistration.get(r.id) ?? 0;
            if (n >= PER_REGISTRATION_CONNECTIONS) { reject('busy'); return; }
            perRegistration.set(r.id, n + 1);
            reg = r;
            authed = true;
            continue;
          }
          const h = parseHello(f);
          const got = h ? digest(h.token) : null;
          if (!got || !timingSafeEqual(got, expected)) { reject('auth'); return; }
          authed = true;
          continue;
        }
        if (mcp) {
          // raw length, so a frame decoded in the hello's own chunk (under the hook limit) is bounded too
          if ((sizes[i] ?? Infinity) > MAX_MCP_FRAME) { reject('oversize'); return; }
          const st = push.state();
          if (i < frames.length - 1 || st.held > 0 || st.need >= 0) { reject('shape'); return; } // exactly one frame after the hello, nothing behind it
          if (typeof f === 'object' && f !== null && (f as Record<string, unknown>)['op'] === 'control') control(f); else live(f);
          return;
        }
        if (reg) {
          // a frame decoded in the hello's own chunk was read under the hook limit: re-checked here
          const size = Buffer.byteLength(JSON.stringify(f));
          if (size > MAX_REPORT_FRAME) { o.reports!.intake.rejected(reg, 'oversize'); reject('oversize'); return; }
          const result = pending.length < MAX_UNACKED ? scheduler.submit(reg.id, size, report(reg, f)) : null;
          if (!result) { reject('busy'); return; }
          pending.push({ id: reportId(f), result: () => result });
          void drain();
          continue;
        }
        const p = parseEnvelope(f);
        if (!p.ok) { reject(parseHello(f) ? 'hello' : p.code); return; }
        const e = p.envelope;
        pending.push({ id: e.delivery_id, result: () => o.onEnvelope(e) });
        void drain();
      }
    });
  };

  const server = net.createServer(handle);
  server.maxConnections = o.maxConnections ?? MAX_CONNECTIONS;
  await new Promise<void>((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) => reject(new SocketError(e.code === 'EADDRINUSE' ? 'in-use' : 'listen')));
    server.listen(sock, () => resolve());
  });
  chmodSync(sock, 0o600);
  if (!ownSocket(lstatSync(sock))) {
    server.close();
    throw new SocketError('run-dir');
  }
  server.on('error', () => o.log?.log('socket_error', {}));

  return {
    path: sock,
    tokenFile,
    close: () => new Promise<void>((resolve) => {
      server.close(() => {
        for (const f of [sock, tokenFile]) { try { unlinkSync(f); } catch { /* already gone */ } }
        resolve();
      });
      for (const c of open) c.destroy();
    }),
  };
}
