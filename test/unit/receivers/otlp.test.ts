// XAIBO-PROD-728 (V1B-T03; EC-77, SEC2, S-19, D-B-08; design .handoff/v1b-t03-design.md with review r1): the OTLP
// receiver's request checks over real loopback requests: method, path, Origin (even empty), exactly one exact Host, exactly
// one otlp-channel token (a report token never authenticates), one JSON content-type without encoding, body cap streamed
// (chunked, lying Content-Length), JSON, nested envelope; keep-alive requests re-checked; header and body trickles cut at
// the deadline; connection, body and queue caps; 200 for every valid request even when onPayload fails (a counted gap);
// identity only from the token; logs carry codes only. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { Agent, createServer, request } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '../../../src/shared/log.ts';
import { addRegistration, openRegistry, type Registration } from '../../../src/service/receivers/registrations.ts';
import { createScheduler } from '../../../src/service/receivers/socket.ts';
import { createOtlp, startOtlpReceiver } from '../../../src/service/receivers/otlp.ts';

// TCP bind on 127.0.0.1 is denied inside the Claude sandbox; these cases skip there and run under the host npm test.
const probe = await new Promise<string>((resolve) => {
  const s = createServer().once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error')).listen(0, '127.0.0.1', () => s.close(() => resolve('ok')));
});
if (probe !== 'ok' && probe !== 'EPERM') throw new Error('unexpected bind probe failure: ' + probe);
const skip = probe === 'EPERM' ? 'loopback bind is denied here (Claude sandbox); runs under the host npm test' : false;
const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });

const LOGS = JSON.stringify({ resourceLogs: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'claude-code' } }] }, scopeLogs: [{ logRecords: [{ body: { stringValue: 'claude_code.api_request' } }] }] }] });
const CANARY = 'body-canary-5e1a';

async function setup(o: { onPayload?: (r: Registration, s: string, b: unknown) => void | Promise<void>; limits?: { connections?: number; bodies?: number }; scheduler?: ReturnType<typeof createScheduler> } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'xo-')));
  const otlp = addRegistration(dir, { agent: 'claude', profileKey: 'p1', channel: 'otlp' });
  const report = addRegistration(dir, { agent: 'codex', profileKey: 'p2' });
  const got: { reg: Registration; signal: string; body: unknown }[] = [];
  const logDir = join(dir, 'logs');
  const r = await startOtlpReceiver({ registry: openRegistry(dir), candidates: [await freePort()], log: createLogger({ dir: logDir, secret: Buffer.alloc(32, 7) }),
    onPayload: async (reg, signal, body) => { got.push({ reg, signal, body }); await o.onPayload?.(reg, signal, body); }, ...(o.limits ? { limits: o.limits } : {}), ...(o.scheduler ? { scheduler: o.scheduler } : {}) });
  const logs = () => { try { return readdirSync(logDir).map((f) => readFileSync(join(logDir, f), 'utf8')).join(''); } catch { return ''; } };
  return { r, got, logs, otlp: otlp.token, report: report.token, otlpReg: otlp.registration };
}

const send = (port: number, o: { method?: string; path?: string; headers?: Record<string, string>; body?: string; chunks?: string[]; agent?: Agent }) => new Promise<number>((resolve, reject) => {
  const q = request({ host: '127.0.0.1', port, method: o.method ?? 'POST', path: o.path ?? '/v1/logs', setHost: false, agent: o.agent ?? false,
    headers: { host: '127.0.0.1:' + port, 'content-type': 'application/json', ...o.headers } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); });
  q.on('error', reject);
  for (const c of o.chunks ?? [o.body ?? LOGS]) q.write(c);
  q.end();
});
/** A raw request (duplicate headers the http client will not send); resolves the status, or 0 when closed without one. */
const raw = (port: number, head: string, body = LOGS) => new Promise<number>((resolve) => {
  const c = net.connect(port, '127.0.0.1', () => c.end(head + 'content-length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body));
  let buf = '';
  c.on('data', (d) => { buf += d; });
  c.on('close', () => resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(buf)?.[1] ?? 0)));
  c.on('error', () => resolve(0));
});

test('EC-77: each check answers its fixed status; a valid request is 200 and reaches onPayload with the token\'s registration', { skip }, async () => {
  const { r, got, otlp, report, otlpReg } = await setup();
  try {
    const p = r.port, auth = { 'x-xaibo-token': otlp };
    assert.equal(r.address().address, '127.0.0.1');
    assert.equal(await send(p, { headers: auth }), 200);
    assert.equal(await send(p, { headers: auth, path: '/v1/metrics', body: JSON.stringify({ resourceMetrics: [] }) }), 200);
    assert.equal(await send(p, { headers: auth, path: '/v1/traces', body: JSON.stringify({ resourceSpans: [] }) }), 200);
    assert.equal(await send(p, { headers: auth, method: 'GET' }), 405);
    assert.equal(await send(p, { headers: auth, path: '/v1/logs/' }), 404);
    assert.equal(await send(p, { headers: auth, path: '/v1/logs?x=1' }), 404);
    assert.equal(await send(p, { headers: { ...auth, origin: 'http://evil.example' } }), 403);
    assert.equal(await send(p, { headers: { ...auth, origin: '' } }), 403);
    assert.equal(await send(p, { headers: { ...auth, host: 'localhost:' + p } }), 403);
    assert.equal(await send(p, { headers: { ...auth, host: '127.0.0.1' } }), 403);
    assert.equal(await send(p, { headers: { 'x-xaibo-token': 'wrong' } }), 401);
    assert.equal(await send(p, {}), 401);
    assert.equal(await send(p, { headers: { 'x-xaibo-token': report } }), 401, 'a report-channel token never authenticates OTLP');
    assert.equal(await send(p, { headers: { ...auth, 'content-type': 'text/plain' } }), 415);
    assert.equal(await send(p, { headers: { ...auth, 'content-encoding': 'gzip' } }), 415);
    assert.equal(await send(p, { headers: { ...auth, 'content-type': 'application/json; charset=utf-8' } }), 200);
    assert.equal(await send(p, { headers: auth, body: '{"resourceLogs":' }), 400);
    assert.equal(await send(p, { headers: auth, path: '/v1/metrics' }), 400, 'another signal\'s envelope');
    assert.equal(await send(p, { headers: auth, body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: 'x' }] }] }) }), 400);
    assert.equal(await send(p, { headers: auth, chunks: ['{"resourceLogs":[],"pad":"', 'x'.repeat(1_000_001), '"}'] }).catch(() => 413), 413);
    const base = 'POST /v1/logs HTTP/1.1\r\nhost: 127.0.0.1:' + p + '\r\ncontent-type: application/json\r\nx-xaibo-token: ' + otlp + '\r\n';
    assert.equal(await raw(p, base), 200);
    assert.equal(await raw(p, base + 'host: 127.0.0.1:' + p + '\r\n'), 403, 'two Host headers');
    assert.equal(await raw(p, base + 'x-xaibo-token: ' + otlp + '\r\n'), 401, 'two token headers');
    assert.equal(await raw(p, base + 'content-type: application/json\r\n'), 415, 'two content-types');
    assert.ok(got.length >= 4 && got.every((g) => g.reg.id === otlpReg.id && g.reg.channel === 'otlp'), 'identity from the token only, never service.name');
    assert.deepEqual([...new Set(got.map((g) => g.signal))].sort(), ['logs', 'metrics', 'traces']);
    const s = r.stats();
    assert.ok(s.accepted.logs >= 3 && s.rejected.origin === 2 && s.rejected.token >= 4 && s.rejected.host >= 3);
  } finally { await r.close(); }
});

// XAIBO-PROD-730 (V1B-T04a, design r1 #4): the boot sweep (revoking otlp registrations without an applied otel entry) runs
// before every listen decision, so a registration an interrupted apply left is never admitted. No bind: no otlp registration.
test('createOtlp runs its sweep before each listen decision', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'xo-')));
  let n = 0;
  const o = createOtlp({ dataDir: dir, onPayload: () => undefined, sweep: () => { n++; return 'ran'; } });
  try {
    await o.sync();
    await o.sync();
    assert.equal(n, 2);
    assert.equal(o.receiver(), null, 'nothing to listen for');
  } finally { await o.close(); }
});

// Code review H1: a sweep that could not run (lock held, a stale lock after a crash, an unreadable manifest) keeps the receiver
// closed even with an otlp registration (fail closed); no bind is attempted.
test('createOtlp stays closed while its sweep cannot run', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'xo-')));
  addRegistration(dir, { agent: 'claude', profileKey: 'p1', channel: 'otlp' });
  const o = createOtlp({ dataDir: dir, onPayload: () => undefined, candidates: [1], retryMs: 60_000, sweep: () => 'blocked' });
  try {
    await o.sync();
    assert.equal(o.receiver(), null);
  } finally { await o.close(); }
});

// XAIBO-PROD-731 (V1B-T04b, design review r1 #1, #6): a hold listens with no otlp registration (every token 401) and the receiver
// closes after the last release; a sweep blocked by a live holder (busy) never closes a listening receiver; a blocked one does.
test('hold: listens while held, idempotent release, closed after the last; busy keeps a listening receiver, blocked closes it', { skip }, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'xo-')));
  let mode: 'ran' | 'busy' | 'blocked' = 'ran';
  const o = createOtlp({ dataDir: dir, onPayload: () => undefined, candidates: [await freePort()], retryMs: 60_000, sweep: () => mode });
  try {
    const a = await o.hold(), b = await o.hold();
    assert.equal(a.port, b.port);
    assert.equal(o.receiver()?.port, a.port);
    a.release(); a.release();
    await o.sync();
    assert.ok(o.receiver(), 'one hold still open');
    b.release();
    await o.sync();
    assert.equal(o.receiver(), null, 'closed after the last release');
    addRegistration(dir, { agent: 'claude', profileKey: 'p1', channel: 'otlp' });
    await o.sync();
    assert.ok(o.receiver(), 'listening for a registration');
    mode = 'busy';
    await o.sync();
    assert.ok(o.receiver(), 'busy never closes');
    mode = 'blocked';
    await o.sync();
    assert.equal(o.receiver(), null, 'blocked closes (fail closed)');
  } finally { await o.close(); }
  await assert.rejects(o.hold(), 'no hold after close');
});

test('a kept-alive connection has every request checked again', { skip }, async () => {
  const { r, otlp } = await setup();
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  try {
    assert.equal(await send(r.port, { headers: { 'x-xaibo-token': otlp }, agent }), 200);
    assert.equal(await send(r.port, { headers: { 'x-xaibo-token': 'wrong' }, agent }), 401);
    assert.equal(await send(r.port, { headers: { 'x-xaibo-token': otlp, origin: 'x' }, agent }).catch(() => 403), 403);
  } finally { agent.destroy(); await r.close(); }
});

test('D-B-08: 200 for every valid request even when onPayload throws; the failure is a counted gap', { skip }, async () => {
  const { r, otlp } = await setup({ onPayload: () => { throw new Error('store down'); } });
  try {
    assert.equal(await send(r.port, { headers: { 'x-xaibo-token': otlp } }), 200);
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(r.stats().gaps, 1);
  } finally { await r.close(); }
});

test('caps: a full per-registration queue is 503 and a gap; bodies beyond the read cap are 503; connections beyond the cap are closed', { skip }, async () => {
  let release!: () => void;
  const hold = new Promise<void>((res) => { release = res; });
  const tiny = createScheduler({ frames: 1, bytes: 1 << 20, total: 1 << 20 });
  const a = await setup({ scheduler: tiny, onPayload: () => hold });
  try {
    const auth = { 'x-xaibo-token': a.otlp };
    assert.equal(await send(a.r.port, { headers: auth }), 200, 'queued');
    assert.equal(await send(a.r.port, { headers: auth }), 503, 'queue full for this registration');
    assert.equal(a.r.stats().gaps, 1);
    release();
  } finally { await a.r.close(); }
  const b = await setup({ limits: { bodies: 1, connections: 2 } });
  try {
    const slow = net.connect(b.r.port, '127.0.0.1');
    await new Promise((res) => slow.once('connect', res));
    slow.write('POST /v1/logs HTTP/1.1\r\nhost: 127.0.0.1:' + b.r.port + '\r\ncontent-type: application/json\r\nx-xaibo-token: ' + b.otlp + '\r\ncontent-length: 100\r\n\r\n{');
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(await send(b.r.port, { headers: { 'x-xaibo-token': b.otlp } }), 503, 'the one body slot is taken');
    const extra = [net.connect(b.r.port, '127.0.0.1'), net.connect(b.r.port, '127.0.0.1')];
    const closed = await Promise.all(extra.map((c) => new Promise<boolean>((res) => { c.on('close', () => res(true)); c.on('error', () => res(true)); setTimeout(() => res(false), 1500); })));
    assert.ok(closed.some(Boolean), 'a connection past the cap is closed');
    for (const c of [slow, ...extra]) c.destroy();
  } finally { await b.r.close(); }
});

test('header and body trickles are cut near the 5 s deadline', { skip, timeout: 30_000 }, async () => {
  const { r, otlp } = await setup();
  try {
    const cut = (writeHead: boolean) => new Promise<number>((resolve) => {
      const t0 = Date.now(), c = net.connect(r.port, '127.0.0.1');
      c.on('connect', () => {
        if (writeHead) c.write('POST /v1/logs HTTP/1.1\r\nhost: 127.0.0.1:' + r.port + '\r\ncontent-type: application/json\r\nx-xaibo-token: ' + otlp + '\r\ntransfer-encoding: chunked\r\n\r\n');
        const drip = setInterval(() => { if (!c.destroyed) c.write(writeHead ? '1\r\n \r\n' : 'x'); }, 300);
        c.on('close', () => { clearInterval(drip); resolve(Date.now() - t0); });
      });
      c.on('error', () => undefined);
      setTimeout(() => c.destroy(), 20_000);
    });
    assert.ok(await cut(false) < 8_000, 'a header trickle is cut');
    assert.ok(await cut(true) < 8_000, 'a body trickle is cut');
  } finally { await r.close(); }
});

test('logs carry fixed codes only: no token, header or body text', { skip }, async () => {
  const { r, logs, otlp } = await setup();
  try {
    await send(r.port, { headers: { 'x-xaibo-token': otlp + 'x', origin: CANARY } });
    await send(r.port, { headers: { 'x-xaibo-token': otlp }, body: '{"' + CANARY });
    await new Promise((res) => setTimeout(res, 1100));
    await send(r.port, { headers: { 'x-xaibo-token': 'nope-' + CANARY } });
    const text = logs();
    assert.ok(text.includes('otlp_rejected'));
    for (const v of [CANARY, otlp]) assert.ok(!text.includes(v), 'no secret or body text in logs');
  } finally { await r.close(); }
});

// Gate B r1 a1 (XAIBO-PROD-741): the registration is checked again when the queued job runs; one revoked after the 200 reply but
// before its job runs never reaches onPayload (the report socket's execution-time check).
test('a registration revoked before its queued job runs never reaches onPayload', { skip }, async () => {
  const reg: Registration = { id: 'reg-a1', agent: 'claude', profile_key: 'p1', token_sha256: '0'.repeat(64), created_at: 0, channel: 'otlp' };
  let revoked = false;
  const held: (() => Promise<unknown>)[] = [], got: Registration[] = [];
  const r = await startOtlpReceiver({
    registry: { verifyToken: (t: string) => (t === 'tok-a1' ? reg : null), current: (id: string) => (!revoked && id === reg.id ? reg : null) },
    candidates: [await freePort()], onPayload: (x) => { got.push(x); },
    scheduler: { submit: (_k, _b, run) => { held.push(run); return new Promise(() => {}); } }, // holds the job until the test runs it
  });
  try {
    assert.equal(await send(r.port, { headers: { 'x-xaibo-token': 'tok-a1' } }), 200);
    revoked = true;
    assert.equal(held.length, 1);
    for (const run of held) await run();
    assert.deepEqual(got, [], 'revoked before its job ran: nothing reaches onPayload');
  } finally { await r.close(); }
});

// Gate B r2 (GB-2, XAIBO-PROD-742): losses after admission are that registration's drops. A queue-full 503 (the request passed every
// check) and an onPayload failure after the 200 each call onLoss with the registration and signal, so boot counts them in its receipt.
test('a queue-full 503 and an onPayload failure after the 200 are reported through onLoss for that registration', { skip }, async () => {
  const reg: Registration = { id: 'reg-gb2', agent: 'claude', profile_key: 'p1', token_sha256: '0'.repeat(64), created_at: 0, channel: 'otlp' };
  let release!: () => void, calls = 0;
  const hold = new Promise<void>((res) => { release = res; });
  const lost: string[] = [];
  const loss = { onLoss: (x: Registration, signal: string) => { lost.push(x.id + ':' + signal); } }; // spread: the option is new
  const r = await startOtlpReceiver({
    registry: { verifyToken: (t: string) => (t === 'tok-gb2' ? reg : null), current: (id: string) => (id === reg.id ? reg : null) },
    candidates: [await freePort()], scheduler: createScheduler({ frames: 1, bytes: 1 << 20, total: 1 << 20 }),
    onPayload: () => (++calls === 1 ? hold : Promise.reject(new Error('store down'))), ...loss,
  });
  try {
    const auth = { 'x-xaibo-token': 'tok-gb2' };
    assert.equal(await send(r.port, { headers: auth }), 200, 'queued (held)');
    assert.equal(await send(r.port, { headers: auth }), 503, 'queue full for this registration');
    assert.deepEqual(lost, ['reg-gb2:logs'], 'the 503 after admission is a loss of that registration');
    release();
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(await send(r.port, { headers: auth, path: '/v1/metrics', body: JSON.stringify({ resourceMetrics: [] }) }), 200, 'accepted; then onPayload fails');
    await new Promise((res) => setTimeout(res, 50));
    assert.deepEqual(lost, ['reg-gb2:logs', 'reg-gb2:metrics'], 'the failure after the 200 is a loss too');
  } finally { await r.close(); }
});

// Gate B r2 (GB-2, XAIBO-PROD-742): createOtlp (what boot uses) passes onLoss through to the receiver it starts.
test('createOtlp passes onLoss to its receiver: an onPayload failure after the 200 reaches it', { skip }, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'xo-')));
  const a = addRegistration(dir, { agent: 'claude', profileKey: 'p1', channel: 'otlp' });
  const lost: string[] = [];
  const loss = { onLoss: (x: Registration) => { lost.push(x.id); } };
  const o = createOtlp({ dataDir: dir, candidates: [await freePort()], onPayload: () => { throw new Error('store down'); }, ...loss });
  try {
    await o.sync();
    const port = o.receiver()?.port;
    assert.ok(port, 'listening for the otlp registration');
    assert.equal(await send(port, { headers: { 'x-xaibo-token': a.token } }), 200);
    await new Promise((res) => setTimeout(res, 50));
    assert.deepEqual(lost, [a.registration.id]);
  } finally { await o.close(); }
});
