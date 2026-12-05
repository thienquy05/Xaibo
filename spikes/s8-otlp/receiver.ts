// V1B-S8-T1 loopback OTLP/HTTP JSON receiver (spike only; design .handoff/s8-design.md "Receiver and local capture";
// Codex first review r1 fixes 10/12/15). Binds 127.0.0.1 only, on the first free of the given candidates (a holder is
// skipped, never touched). Checks in order: POST (405), /v1/logs|metrics|traces (404), no Origin header even empty (403),
// exactly one Host 127.0.0.1:<port> (403), the run token header (401), JSON media type without content-encoding (415), at
// most 4 bodies at once (503 busy), streamed body <= 1,000,000 bytes whatever Content-Length says (413 at once), JSON (400),
// the signal's nested envelope (400); then the scripted mode (fail503/fail400 answer 503/400 for failMs; down closes the
// listener for failMs and rebinds the same port, recorded in down.json) or 200 {}. Headers and the whole request have an
// absolute 5 s deadline. Each request is one line in <raw>/<label>/requests.jsonl (dirs 0700, files 0600, 32 MiB per start,
// then truncated and no more lines): time, signal, status, check, header NAMES, and the parsed body only for valid
// envelopes. Never a token or header value; no outbound connection.
//   node spikes/s8-otlp/receiver.ts <raw>   reads <raw>/secret.json {token, candidates}, writes <raw>/endpoint.json
//                                          {port, index} (or {error}), follows <raw>/mode.json, stops on SIGTERM.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { envelopeOk, type Check, type Mode, type Req, type Signal } from './criteria.ts';

export const BODY_MAX = 1_000_000, RAW_MAX = 32 << 20, DEADLINE_MS = 5_000, CONCURRENT_MAX = 4;
export interface ModeState { label: string; mode: Mode; since: number; failMs: number }
const PATHS: Record<string, Signal> = { '/v1/logs': 'logs', '/v1/metrics': 'metrics', '/v1/traces': 'traces' };
const LABEL = /^[a-z0-9-]{1,64}$/;

const listen = (server: Server, port: number) => new Promise<void>((resolve, reject) => {
  const fail = (e: Error) => { server.off('listening', ok); reject(e); };
  const ok = () => { server.off('error', fail); resolve(); };
  server.once('error', fail).once('listening', ok).listen(port, '127.0.0.1');
});

/** First free candidate in order; EADDRINUSE skips it, any other bind error stops; all busy rejects 'all-busy'. */
export async function choosePort(candidates: number[]): Promise<{ server: Server; port: number; index: number }> {
  for (const [index, port] of candidates.entries()) {
    const server = createServer();
    try { await listen(server, port); return { server, port, index }; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
    }
  }
  throw new Error('all-busy');
}

export async function startReceiver(o: { raw: string; token: string; candidates: number[] }) {
  const { server, port, index } = await choosePort(o.candidates);
  server.headersTimeout = DEADLINE_MS;
  server.requestTimeout = DEADLINE_MS;
  let state: ModeState = { label: 'idle', mode: 'quick', since: 0, failMs: 0 };
  let active = 0, rebind: NodeJS.Timeout | undefined, closed = false;
  const used = new Map<string, number>();
  const dirOf = (label: string) => { const d = join(o.raw, label); mkdirSync(d, { recursive: true, mode: 0o700 }); return d; };
  const record = (label: string, r: Req) => {
    const d = dirOf(label), line = JSON.stringify(r) + '\n', total = (used.get(label) ?? 0) + Buffer.byteLength(line);
    if (total > RAW_MAX) { if (!existsSync(join(d, 'truncated'))) writeFileSync(join(d, 'truncated'), '', { mode: 0o600 }); return; }
    used.set(label, total);
    appendFileSync(join(d, 'requests.jsonl'), line, { mode: 0o600 });
  };
  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
    const at = Date.now(), st = state, signal = PATHS[req.url ?? ''] ?? null;
    const headerNames = [...new Set(Object.keys(req.headers))].sort();
    const finish = (status: number, check: Check, body?: unknown) => {
      if (!res.headersSent) res.writeHead(status, { 'content-type': 'application/json', ...(status === 200 ? {} : { connection: 'close' }) }).end(status === 200 ? '{}' : '');
      record(st.label, { at, signal, status, check, headerNames, ...(body !== undefined ? { body } : {}) });
    };
    const early = (status: number, check: Check) => { req.resume(); finish(status, check); };
    if (req.method !== 'POST') return early(405, 'method');
    if (!signal) return early(404, 'path');
    if ('origin' in req.headers) return early(403, 'origin');
    const hosts = req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i]!.toLowerCase() === 'host');
    if (hosts.length !== 1 || req.headers.host !== '127.0.0.1:' + port) return early(403, 'host');
    if (req.headers['x-xaibo-token'] !== o.token) return early(401, 'token');
    const enc = req.headers['content-encoding'];
    if (!/^application\/json\s*(;\s*charset=utf-8\s*)?$/i.test(req.headers['content-type'] ?? '') || (enc !== undefined && enc !== 'identity')) return early(415, 'media');
    if (active >= CONCURRENT_MAX) return early(503, 'busy');
    active++;
    const chunks: Buffer[] = [];
    let size = 0, done = false;
    const end = (fn: () => void, keepDeadline = false) => { if (done) return; done = true; active--; if (!keepDeadline) clearTimeout(deadline); fn(); };
    const deadline = setTimeout(() => end(() => { finish(408, 'deadline'); req.destroy(); }), DEADLINE_MS); // absolute, not inactivity
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= BODY_MAX) { chunks.push(c); return; }
      // r2-D5: answer now, then close the stream once the answer is out; the absolute deadline still bounds it
      end(() => { chunks.length = 0; finish(413, 'too-large'); res.once('finish', () => req.destroy()); }, true);
    });
    req.on('error', () => end(() => finish(400, 'malformed')));
    req.on('end', () => end(() => {
      let body: unknown;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return finish(400, 'malformed'); }
      if (!envelopeOk(body, signal)) return finish(400, 'envelope');
      const failing = Date.now() < st.since + st.failMs;
      if (st.mode === 'fail503' && failing) return finish(503, 'mode-503', body);
      if (st.mode === 'fail400' && failing) return finish(400, 'mode-400', body);
      finish(200, 'ok', body);
    }));
  });
  const setMode = (next: ModeState) => {
    if (!LABEL.test(next.label)) throw new Error('bad label');
    state = next;
    if (next.mode !== 'down') return;
    clearTimeout(rebind);
    const d = dirOf(next.label), mark = (rebound: boolean) => writeFileSync(join(d, 'down.json'), JSON.stringify({ closed: true, rebound }), { mode: 0o600 });
    server.close();
    server.closeAllConnections();
    mark(false);
    rebind = setTimeout(() => { if (!closed) listen(server, port).then(() => mark(true), () => writeFileSync(join(d, 'receiver-failed'), '', { mode: 0o600 })); }, next.failMs);
  };
  const close = () => new Promise<void>((resolve) => { closed = true; clearTimeout(rebind); server.closeAllConnections(); if (server.listening) server.close(() => resolve()); else resolve(); });
  return { port, index, setMode, close };
}

if (import.meta.main) {
  const raw = process.argv[2];
  if (!raw || !existsSync(join(raw, 'secret.json'))) { process.stderr.write('usage: receiver.ts <raw> (with secret.json)\n'); process.exit(2); }
  const secret = JSON.parse(readFileSync(join(raw, 'secret.json'), 'utf8')) as { token: string; candidates: number[] };
  const endpoint = join(raw, 'endpoint.json');
  startReceiver({ raw, token: secret.token, candidates: secret.candidates }).then((r) => {
    writeFileSync(endpoint, JSON.stringify({ port: r.port, index: r.index }), { mode: 0o600 });
    let seen = 0;
    const follow = setInterval(() => {
      const f = join(raw, 'mode.json');
      try { const m = statSync(f).mtimeMs; if (m !== seen) { seen = m; r.setMode(JSON.parse(readFileSync(f, 'utf8')) as ModeState); } } catch { /* no mode yet */ }
    }, 200);
    const stop = () => { clearInterval(follow); void r.close().then(() => process.exit(0)); };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  }, (e: Error) => { writeFileSync(endpoint, JSON.stringify({ error: e.message === 'all-busy' ? 'all-busy' : 'bind-failed' }), { mode: 0o600 }); process.exit(1); });
}
