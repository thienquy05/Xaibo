// XAIBO-PROD-728 (V1B-T03; EC-77, EC-31, S-19, SEC2, D-B-08; design .handoff/v1b-t03-design.md with security review r1):
// the loopback OTLP/HTTP JSON receiver. node:http's server API only (the P2 lint override); no client, no outbound
// connection. It listens on 127.0.0.1 only, on the first free of eight fixed candidates (EADDRINUSE skips a candidate; a
// holder is never probed or signalled; all busy is an error code), and only while an OTLP-channel registration exists
// (createOtlp().sync()). Per request, in order: POST (405); exactly /v1/logs | /v1/metrics | /v1/traces (404); no Origin
// header, even empty (403); exactly one Host equal to 127.0.0.1:<port> (403, DNS rebinding); exactly one x-xaibo-token
// that resolves to an OTLP-channel registration, compared in constant time (401); exactly one application/json
// content-type (optional charset=utf-8) and no content-encoding but identity (415); at most 16 bodies read at once (503);
// a streamed body of at most 1,000,000 bytes whatever Content-Length says (413 at once, then the stream is destroyed);
// JSON (400); the signal's nested envelope (400). Headers and the whole request have an absolute 5 s deadline, checked
// every 500 ms; at most 64 connections; keep-alive 5 s, and every request on a kept connection is checked again. A valid
// payload is queued per registration in the report fair scheduler and answered 200 at once, whatever later happens to it
// (D-B-08: producers never re-send); a full queue is 503. Both, and a failing onPayload, count as coverage gaps. Identity
// comes only from the token's registration, never from service.name or any payload field (EC-89). Every rejection has an
// empty body; logs carry fixed codes only, at most one line per second.
// ponytail (review r1 #8): on macOS a 127.0.0.1 bind succeeds over another program's wildcard (0.0.0.0 / ::) listener on
// the same port, so that program's loopback clients would reach Xaibo (it is never killed). Detecting it needs a client
// probe, which P2 forbids here; the fixed range makes it unlikely. Add a probe if a collision is ever reported.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { errorCode } from '../../shared/crash.ts';
import { isObj } from '../../shared/ipc.ts';
import type { Logger } from '../../shared/log.ts';
import { openRegistry, type Registration, type Registry } from './registrations.ts';
import { createScheduler, type Scheduler } from './socket.ts';

/** Eight contiguous loopback candidates (OQ-V1B-1; public docs show <port> only). */
export const OTLP_PORTS: readonly number[] = Object.freeze(Array.from({ length: 8 }, (_, i) => 39318 + i));
const OTLP_SIGNALS = ['logs', 'metrics', 'traces'] as const;
export type OtlpSignal = (typeof OTLP_SIGNALS)[number];
const OTLP_CHECKS = ['method', 'path', 'origin', 'host', 'token', 'media', 'busy', 'too-large', 'malformed', 'envelope', 'deadline', 'queue'] as const;
type OtlpCheck = (typeof OTLP_CHECKS)[number];
const BODY_MAX = 1_000_000, DEADLINE_MS = 5_000, CHECK_MS = 500, KEEPALIVE_MS = 5_000, MAX_CONNECTIONS = 64, MAX_BODIES = 16;
const RETRY_MS = 30_000, LOG_INTERVAL_MS = 1_000;
/** Review L4: a parsed body costs far more heap than its JSON bytes, so the OTLP queue is tighter than the report one. */
const OTLP_QUEUE = { frames: 64, bytes: 4 << 20, total: 16 << 20 };
const PATHS = new Map<string, OtlpSignal>([['/v1/logs', 'logs'], ['/v1/metrics', 'metrics'], ['/v1/traces', 'traces']]);
/** The signal's nested envelope keys (resource, scope, record); also the OTel ingest's walk (adapters/generic/otel.ts). */
export const ENVELOPE: Readonly<Record<OtlpSignal, readonly [string, string, string]>> = Object.freeze({ logs: ['resourceLogs', 'scopeLogs', 'logRecords'], metrics: ['resourceMetrics', 'scopeMetrics', 'metrics'], traces: ['resourceSpans', 'scopeSpans', 'spans'] });
const JSON_TYPE = /^application\/json\s*(;\s*charset=utf-8\s*)?$/i;

export class OtlpError extends Error {
  readonly code: 'all-busy' | 'listen';
  constructor(code: OtlpError['code']) { super('otlp receiver unavailable: ' + code); this.code = code; }
}
interface OtlpStats { accepted: Record<OtlpSignal, number>; rejected: Record<OtlpCheck, number>; gaps: number }
interface OtlpReceiver { port: number; index: number; address(): { address: string; port: number }; stats(): OtlpStats; close(): Promise<void> }
type OnPayload = (registration: Registration, signal: OtlpSignal, body: unknown, receivedTs: number) => void | Promise<void>;
/** XAIBO-PROD-742 (GB-2 2): a payload lost after admission (queue full, or onPayload failed after the 200); the caller records it. */
type OnLoss = (registration: Registration, signal: OtlpSignal, body: unknown, receivedTs: number) => void;

type Obj = Record<string, unknown>;
const objects = (v: unknown) => Array.isArray(v) && v.every(isObj);
/** The signal's nested envelope: arrays of objects where present (an empty collection is legal OTLP). */
function envelopeOk(body: unknown, signal: OtlpSignal): boolean {
  const [r, s, rec] = ENVELOPE[signal];
  if (!isObj(body) || !objects(body[r])) return false;
  return (body[r] as Obj[]).every((x) => x[s] === undefined || (objects(x[s]) && (x[s] as Obj[]).every((y) => y[rec] === undefined || objects(y[rec]))));
}

const listen = (server: Server, port: number) => new Promise<void>((resolve, reject) => {
  const fail = (e: Error) => { server.off('listening', ok); reject(e); };
  const ok = () => { server.off('error', fail); resolve(); };
  server.once('error', fail).once('listening', ok).listen(port, '127.0.0.1');
});
/** The values of a header as sent (node folds duplicates of some headers and drops others). */
const sent = (req: IncomingMessage, name: string) => req.rawHeaders.filter((_, i) => i % 2 === 1 && req.rawHeaders[i - 1]!.toLowerCase() === name);

export async function startOtlpReceiver(o: {
  registry: Pick<Registry, 'verifyToken' | 'current'>; onPayload: OnPayload; onLoss?: OnLoss; candidates?: readonly number[]; log?: Logger;
  limits?: { connections?: number; bodies?: number }; scheduler?: Scheduler; now?: () => number;
}): Promise<OtlpReceiver> {
  const now = o.now ?? Date.now, scheduler = o.scheduler ?? createScheduler(OTLP_QUEUE), maxBodies = o.limits?.bodies ?? MAX_BODIES;
  let server: Server | null = null, port = 0, index = -1;
  for (const [i, p] of (o.candidates ?? OTLP_PORTS).entries()) {
    const s = createServer({ requestTimeout: DEADLINE_MS, headersTimeout: DEADLINE_MS, keepAliveTimeout: KEEPALIVE_MS, connectionsCheckingInterval: CHECK_MS });
    try { await listen(s, p); server = s; port = p; index = i; break; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw new OtlpError('listen');
    }
  }
  if (!server) throw new OtlpError('all-busy');
  server.maxConnections = o.limits?.connections ?? MAX_CONNECTIONS;
  const stats: OtlpStats = { accepted: { logs: 0, metrics: 0, traces: 0 }, rejected: Object.fromEntries(OTLP_CHECKS.map((c) => [c, 0])) as Record<OtlpCheck, number>, gaps: 0 };
  let bodies = 0;
  const lastLog = new Map<string, number>(); // review L2: one budget per event, so a rejection flood never hides payload failures
  const log = (event: string, fields?: Record<string, string>) => { const t = now(); if (t - (lastLog.get(event) ?? -Infinity) < LOG_INTERVAL_MS) return; lastLog.set(event, t); o.log?.log(event, fields); };
  // XAIBO-PROD-742 (GB-2 2): best effort; a failing onLoss never changes the reply or the receiver
  const lose = (reg: Registration, signal: OtlpSignal, body: unknown, ts: number) => { try { o.onLoss?.(reg, signal, body, ts); } catch { /* best effort */ } };
  const reject = (res: ServerResponse, status: number, check: OtlpCheck) => {
    stats.rejected[check]++;
    if (check === 'busy' || check === 'queue') stats.gaps++;
    log('otlp_rejected_' + check); // review L1: the logger keeps no free string field, so the check is in the event code
    if (!res.headersSent) res.writeHead(status, { connection: 'close', 'content-length': '0' }).end();
  };
  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
    const receivedTs = now();
    const early = (status: number, check: OtlpCheck) => { req.resume(); reject(res, status, check); };
    if (req.method !== 'POST') return early(405, 'method');
    const signal = PATHS.get(req.url ?? '');
    if (!signal) return early(404, 'path');
    if (sent(req, 'origin').length) return early(403, 'origin');
    const hosts = sent(req, 'host');
    if (hosts.length !== 1 || hosts[0] !== '127.0.0.1:' + port) return early(403, 'host');
    const tokens = sent(req, 'x-xaibo-token');
    const reg = tokens.length === 1 ? o.registry.verifyToken(tokens[0]!) : null;
    if (!reg) return early(401, 'token');
    const types = sent(req, 'content-type'), enc = sent(req, 'content-encoding');
    if (types.length !== 1 || !JSON_TYPE.test(types[0]!) || enc.some((e) => e.trim().toLowerCase() !== 'identity')) return early(415, 'media');
    if (bodies >= maxBodies) return early(503, 'busy');
    bodies++;
    const chunks: Buffer[] = [];
    let size = 0, done = false;
    const end = (fn: () => void) => { if (done) return; done = true; bodies--; clearTimeout(timer); fn(); };
    const timer = setTimeout(() => end(() => { reject(res, 408, 'deadline'); req.destroy(); }), DEADLINE_MS);
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= BODY_MAX) { chunks.push(c); return; }
      end(() => { chunks.length = 0; reject(res, 413, 'too-large'); res.once('finish', () => req.destroy()); });
    });
    req.on('error', () => end(() => reject(res, 400, 'malformed')));
    req.on('end', () => end(() => {
      let body: unknown;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reject(res, 400, 'malformed'); }
      if (!envelopeOk(body, signal)) return reject(res, 400, 'envelope');
      const job = scheduler.submit(reg.id, size, async () => {
        // XAIBO-PROD-741 (GB-1 a1): revoked or re-tokened after the 200 reply but before the job ran: drop it (the report socket's check)
        if (o.registry.current(reg.id)?.token_sha256 !== reg.token_sha256) return { status: 'accepted', code: 'ok' };
        try { await o.onPayload(reg, signal, body, receivedTs); } catch (e) { stats.gaps++; log('otlp_payload_failed', { error: errorCode(e) }); lose(reg, signal, body, receivedTs); }
        return { status: 'accepted', code: 'ok' };
      });
      if (!job) { lose(reg, signal, body, receivedTs); return reject(res, 503, 'queue'); }
      stats.accepted[signal]++;
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '2' }).end('{}');
    }));
  });
  const s = server;
  return {
    port, index,
    address: () => s.address() as { address: string; port: number },
    stats: () => ({ accepted: { ...stats.accepted }, rejected: { ...stats.rejected }, gaps: stats.gaps }),
    close: () => new Promise<void>((resolve) => { s.closeAllConnections(); s.close(() => resolve()); }),
  };
}

/** XAIBO-PROD-730 (V1B-T04a, design r1 #4; code review H1): \`sweep\` (boot: sweepOtlp under the service lock) runs before every
 *  listen decision. 'blocked' (a stale lock after a crash, an unreadable manifest) keeps the receiver closed (fail closed); XAIBO-PROD-731
 *  (T04b review r1 #1): 'busy' (a live holder) keeps it as it is: it may block opening, never closes a listening one; both retry. */
export type SweepResult = 'ran' | 'busy' | 'blocked';
/** The receiver's lifetime (design review r1 #5): listening only while an OTLP-channel registration exists. sync() is
 *  called at boot and after a registration change (T04's commit); a failed start is logged by code and retried. */
export function createOtlp(o: { dataDir: string; onPayload: OnPayload; onLoss?: OnLoss; candidates?: readonly number[]; log?: Logger; retryMs?: number; sweep?: () => SweepResult }) {
  const registry = openRegistry(o.dataDir);
  let current: OtlpReceiver | null = null, pending: Promise<void> | null = null, retry: NodeJS.Timeout | undefined, closed = false, down = false;
  let holds = 0; // XAIBO-PROD-731: open holds (a telemetry preview or apply needs the port)
  const wanted = () => registry.all().some((r) => r.channel === 'otlp');
  const step = async () => {
    if (closed) return;
    let swept: SweepResult = 'ran';
    try { swept = o.sweep ? o.sweep() : 'ran'; } catch (e) { swept = 'blocked'; o.log?.log('otlp_sweep_failed', { error: errorCode(e) }); }
    if (swept !== 'ran') { clearTimeout(retry); retry = setTimeout(() => { void sync(); }, o.retryMs ?? RETRY_MS).unref(); }
    // diff review L2: a hold never overrides a blocked sweep (fail closed); busy keeps the current state
    const want = swept !== 'blocked' && (holds > 0 || (swept === 'ran' ? wanted() : current !== null));
    if (want && !current) {
      try {
        const r = await startOtlpReceiver({ registry, onPayload: o.onPayload, ...(o.onLoss ? { onLoss: o.onLoss } : {}), ...(o.candidates ? { candidates: o.candidates } : {}), ...(o.log ? { log: o.log } : {}) });
        if (closed) { await r.close(); return; }
        current = r;
        o.log?.log('otlp_listening');
        down = false;
      } catch (e) {
        if (!down) o.log?.log('otlp_failed', { error: e instanceof OtlpError ? e.code : errorCode(e) });
        down = true;
        clearTimeout(retry);
        retry = setTimeout(() => { void sync(); }, o.retryMs ?? RETRY_MS).unref();
      }
    } else if (!want && current) {
      const r = current;
      current = null;
      await r.close();
    }
  };
  const sync = (): Promise<void> => { // review L3: one chain; the tail it keeps never rejects and clears itself
    const p = (pending ?? Promise.resolve()).then(step);
    const q: Promise<void> = p.catch(() => undefined).finally(() => { if (pending === q) pending = null; });
    pending = q;
    return p;
  };
  /** XAIBO-PROD-731 (T04b; D-B-10 deviation 2; review r1 #6): listening while any hold is open, even with no applied registration
   *  (every token 401); release is idempotent and syncs (closed after the last one when nothing else needs it); rejects after close. */
  const hold = async (): Promise<{ port: number; release(): void }> => {
    if (closed) throw new OtlpError('listen');
    holds++;
    let done = false;
    const release = () => { if (done) return; done = true; holds = Math.max(0, holds - 1); void sync(); };
    try { await sync(); } catch { /* step logs its failure */ }
    const r = current;
    if (!r || closed) { release(); throw new OtlpError(r ? 'listen' : 'all-busy'); }
    return { port: r.port, release };
  };
  return {
    sync,
    hold,
    receiver: () => current,
    close: async () => { closed = true; clearTimeout(retry); await pending; const r = current; current = null; await r?.close(); },
  };
}
