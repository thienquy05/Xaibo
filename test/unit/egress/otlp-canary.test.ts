// XAIBO-PROD-729 (V1B-T10; M9, EC-35, plan v1-B "Shared security boundaries"): canaries sent to the loopback OTLP
// receiver, in the path, Origin, Host, token, content-type and body, in a malformed HTTP request line and in an onPayload
// failure, never come back in a response (fixed status and headers, empty body; 200 answers {}), never reach the service
// log (otlp_* codes only) and never reach the diagnostics bundle built from that log. Each code-shaped canary is also sent
// alone (a joined string with spaces would be dropped as an invalid event name and hide a leak through a log event code).
// 503 (busy, queue) and 408 (deadline) answer through the same reject() and are not repeated here. The receiver stores
// nothing until T05; metrics egress stays covered by the local-metrics canary (T12a). Canaries are generated in memory;
// synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildBundle, readLogTail } from '../../../src/main/diagnostics.ts';
import { EGRESS } from '../../../src/shared/egress.ts';
import { createLogger } from '../../../src/shared/log.ts';
import { addRegistration, openRegistry } from '../../../src/service/receivers/registrations.ts';
import { startOtlpReceiver } from '../../../src/service/receivers/otlp.ts';
import { canaries } from '../../helpers/canary.ts';

// TCP bind on 127.0.0.1 is denied inside the Claude sandbox; the receiver cases skip there and run under the host npm test.
const probe = await new Promise<string>((resolve) => {
  const s = createServer().once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error')).listen(0, '127.0.0.1', () => s.close(() => resolve('ok')));
});
if (probe !== 'ok' && probe !== 'EPERM') throw new Error('unexpected bind probe failure: ' + probe);
const skip = probe === 'EPERM' ? 'loopback bind is denied here (Claude sandbox); runs under the host npm test' : false;
const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });

const forms = (c: Record<string, string>) => Object.values(c).flatMap((v) => [v, JSON.stringify(v).slice(1, -1), encodeURIComponent(v)]);
const hits = (text: string, c: Record<string, string>) => forms(c).filter((f) => text.includes(f));
/** One raw request; resolves what the receiver sent back (status line, headers, body) as soon as the response is complete
 *  (review r1 #2: a 413 is followed by a reset that could discard unread response bytes), else at close. */
const exchange = (port: number, request: string) => new Promise<string>((resolve) => {
  let buf = '';
  const done = () => { c.destroy(); resolve(buf); };
  const c = net.connect(port, '127.0.0.1', () => c.write(request));
  c.on('data', (d) => {
    buf += d;
    const sep = buf.indexOf('\r\n\r\n'), len = /\r\ncontent-length: (\d+)\r\n/i.exec(buf.slice(0, sep + 2));
    if (sep >= 0 && len && Buffer.byteLength(buf.slice(sep + 4)) >= Number(len[1])) done();
  });
  c.on('close', () => resolve(buf));
  c.on('error', () => resolve(buf));
});
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((res) => setTimeout(res, 10)); };
const status = (response: string) => Number(/^HTTP\/1\.1 (\d{3})/.exec(response)?.[1] ?? 0);

test('canary: otlp', { skip, timeout: 20_000 }, async () => {
  assert.ok(EGRESS.some((e) => e.id === 'otlp' && e.test === 'test/unit/egress/otlp-canary.test.ts'), 'registered egress path');
  const c = canaries(), all = Object.values(c).join(' ');
  const headerSafe = Object.values(c).map((v) => v.replace(/[^\x21-\x7e ]/g, '')).join(' ');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'xoc-')));
  const { token } = addRegistration(dir, { agent: 'claude', profileKey: 'p1', channel: 'otlp' });
  const logs = join(dir, 'logs');
  const failure = Object.assign(new Error(all), { code: c['secret-github'], stack: all });
  let clock = 0; // each read steps past the 1 s per-event log budget, so every rejection writes its line
  const r = await startOtlpReceiver({ registry: openRegistry(dir), candidates: [await freePort(), await freePort(), await freePort()], now: () => (clock += 1_001),
    log: createLogger({ dir: join(logs, 'service'), secret: Buffer.alloc(32, 7) }), onPayload: () => { throw failure; } });
  try {
    const p = r.port, host = '127.0.0.1:' + p;
    const body = JSON.stringify({ resourceLogs: [{ resource: { attributes: [{ key: 'user.email', value: { stringValue: c.email } }] }, scopeLogs: [{ logRecords: [{ body: { stringValue: all } }] }] }] });
    const req = (o: { method?: string; path?: string; head?: Record<string, string>; body?: string }) => {
      const head: Record<string, string> = { host, 'content-type': 'application/json', 'x-xaibo-token': token, ...o.head };
      const b = o.body ?? body;
      return `${o.method ?? 'POST'} ${o.path ?? '/v1/logs'} HTTP/1.1\r\n` + Object.entries(head).map(([k, v]) => `${k}: ${v}\r\n`).join('') + `content-length: ${Buffer.byteLength(b)}\r\n\r\n` + b;
    };
    const cases: [string, number, string][] = [
      ['method', 405, req({ method: 'PUT', path: '/v1/logs?q=' + encodeURIComponent(all) })],
      ['path', 404, req({ path: '/v1/' + encodeURIComponent(all) })],
      ['origin', 403, req({ head: { origin: headerSafe } })],
      ['host', 403, req({ head: { host: headerSafe } })],
      ['token', 401, req({ head: { 'x-xaibo-token': headerSafe } })],
      ['media', 415, req({ head: { 'content-type': 'text/plain; ' + headerSafe } })],
      ['malformed', 400, req({ body: '{"' + all })],
      ['envelope', 400, req({ body: JSON.stringify({ resourceLogs: [{ scopeLogs: all }] }) })],
      ['too-large', 413, req({ body: JSON.stringify({ resourceLogs: [], pad: all + 'x'.repeat(1_000_001) }) })],
      ['clientError', 400, `POST /v1/logs ${headerSafe}\r\nhost: ${host}\r\n\r\n`],
      ['valid', 200, req({})],
      ...(['secret-aws', 'secret-github', 'secret-generic'] as const).flatMap((k): [string, number, string][] => [
        [k + ' path', 404, req({ path: '/v1/' + c[k] })],
        [k + ' origin', 403, req({ head: { origin: c[k] } })],
        [k + ' token', 401, req({ head: { 'x-xaibo-token': c[k] } })],
        [k + ' media', 415, req({ head: { 'content-type': 'text/' + c[k] } })],
      ]),
    ];
    for (const [name, code, request] of cases) {
      const res = await exchange(p, request);
      assert.equal(status(res), code, name);
      assert.deepEqual(hits(res, c), [], name + ': a canary came back in the response');
      const respBody = res.slice(res.indexOf('\r\n\r\n') + 4);
      assert.equal(respBody, code === 200 ? '{}' : '', name + ': fixed body only');
    }
    await until(() => r.stats().gaps >= 1); // the queued onPayload runs and fails
    assert.equal(r.stats().gaps, 1, 'the failing onPayload is a counted gap');
    const tail = readLogTail(logs, { lines: 200, bytes: 256 * 1024 });
    const text = tail.join('\n');
    assert.ok(text.includes('otlp_rejected_') && text.includes('otlp_payload_failed'), 'the receiver logged its codes');
    assert.deepEqual(hits(text, c), [], 'a canary reached the service log');
    const bundle = buildBundle({ app: { version: '0.0.0' }, os: { platform: 'darwin' }, health: { v: 1, type: 'health', state: 'running', attempt: 0, readOnly: null },
      counters: { otlpGaps: r.stats().gaps, ...Object.fromEntries(Object.entries(r.stats().rejected).map(([k, v]) => ['otlpRejected_' + k, v])) }, logTail: tail });
    assert.deepEqual(hits(bundle, c), [], 'a canary reached the diagnostics bundle');
  } finally { await r.close(); }
});
