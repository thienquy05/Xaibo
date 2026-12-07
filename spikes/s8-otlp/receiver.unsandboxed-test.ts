// V1B-S8-T1 S-tests for the loopback receiver (written with criteria.test.ts, before receiver.ts): every request check
// answers its code and only valid envelopes are stored in private files; first-free port choice that never touches a
// holder; down closes then rebinds the same port. Binds 127.0.0.1, so it runs under npm run spike:test:unsandboxed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { request, createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Req } from './criteria.ts';
import { choosePort, startReceiver } from './receiver.ts';

const TOKEN = 'synthetic-run-token';
const send = (port: number, o: { method?: string; path?: string; headers?: Record<string, string>; body?: string; chunks?: string[] }) => new Promise<number>((resolve, reject) => {
  const r = request({ host: '127.0.0.1', port, method: o.method ?? 'POST', path: o.path ?? '/v1/logs', setHost: false, agent: false,
    headers: { host: '127.0.0.1:' + port, 'content-type': 'application/json', 'x-xaibo-token': TOKEN, ...o.headers } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
  r.on('error', reject);
  for (const c of o.chunks ?? [o.body ?? JSON.stringify({ resourceLogs: [] })]) r.write(c);
  r.end();
});
const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });

test('receiver: every request check answers its code; only valid requests are stored, in private files', async () => {
  const raw = mkdtempSync(join(tmpdir(), 's8-'));
  const r = await startReceiver({ raw, token: TOKEN, candidates: [await freePort()] });
  try {
    r.setMode({ label: 'synthetic', mode: 'quick', since: Date.now(), failMs: 0 });
    const p = r.port;
    assert.equal(await send(p, {}), 200);
    assert.equal(await send(p, { method: 'GET' }), 405);
    assert.equal(await send(p, { path: '/v1/other' }), 404);
    assert.equal(await send(p, { headers: { origin: 'http://evil.example' } }), 403);
    assert.equal(await send(p, { headers: { origin: '' } }), 403);
    assert.equal(await send(p, { headers: { host: 'localhost:' + p } }), 403);
    assert.equal(await send(p, { headers: { 'x-xaibo-token': 'wrong' } }), 401);
    assert.equal(await send(p, { headers: { 'content-type': 'text/plain' } }), 415);
    assert.equal(await send(p, { headers: { 'content-encoding': 'gzip' } }), 415);
    assert.equal(await send(p, { body: '{"resourceLogs":' }), 400);
    assert.equal(await send(p, { path: '/v1/metrics', body: JSON.stringify({ resourceLogs: [] }) }), 400); // envelope of another signal
    assert.equal(await send(p, { body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: 'x' }] }] }) }), 400); // nested envelope
    assert.equal(await send(p, { chunks: ['{"resourceLogs":[],"pad":"', 'x'.repeat(1_000_001), '"}'] }), 413);
    assert.equal(await send(p, { headers: { 'content-type': 'application/json; charset=utf-8' } }), 200);
    r.setMode({ label: 'synthetic', mode: 'fail503', since: Date.now(), failMs: 60_000 });
    assert.equal(await send(p, {}), 503);
    r.setMode({ label: 'synthetic', mode: 'fail400', since: Date.now(), failMs: 60_000 });
    assert.equal(await send(p, {}), 400);
    r.setMode({ label: 'synthetic', mode: 'fail400', since: Date.now() - 61_000, failMs: 60_000 });
    assert.equal(await send(p, {}), 200);
  } finally { await r.close(); }
  const file = join(raw, 'synthetic', 'requests.jsonl');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(join(raw, 'synthetic')).mode & 0o777, 0o700);
  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Req);
  assert.deepEqual(lines.map((l) => l.check), ['ok', 'method', 'path', 'origin', 'origin', 'host', 'token', 'media', 'media', 'malformed', 'envelope', 'envelope', 'too-large', 'ok', 'mode-503', 'mode-400', 'ok']);
  assert.ok(lines.every((l) => !JSON.stringify(l).includes(TOKEN)), 'the token never reaches a capture');
  assert.ok(lines.filter((l) => l.check !== 'ok' && !l.check.startsWith('mode-')).every((l) => l.body === undefined), 'rejected bodies are not kept');
});

test('port choice over eight candidates: an occupied prefix is skipped and never touched, all busy fails; down closes, records and rebinds the same port', async () => {
  const ports: number[] = [];
  for (let i = 0; i < 8; i++) ports.push(await freePort());
  const held: Server[] = [];
  for (const p of ports.slice(0, 3)) { const s = createServer(); await new Promise<void>((res) => s.listen(p, '127.0.0.1', () => res())); held.push(s); }
  try {
    const got = await choosePort(ports);
    assert.deepEqual([got.port, got.index], [ports[3], 3]);
    got.server.close();
    await assert.rejects(choosePort(ports.slice(0, 3)), /all-busy/);
    assert.ok(held.every((s) => s.listening), 'holders untouched');
  } finally { for (const s of held) s.close(); }
  const raw = mkdtempSync(join(tmpdir(), 's8-'));
  const r = await startReceiver({ raw, token: TOKEN, candidates: [await freePort()] });
  try {
    r.setMode({ label: 'down', mode: 'down', since: Date.now(), failMs: 300 });
    await new Promise((res) => setTimeout(res, 100));
    await assert.rejects(send(r.port, {}));
    assert.deepEqual(JSON.parse(readFileSync(join(raw, 'down', 'down.json'), 'utf8')), { closed: true, rebound: false });
    await new Promise((res) => setTimeout(res, 500));
    assert.equal(await send(r.port, {}), 200);
    assert.deepEqual(JSON.parse(readFileSync(join(raw, 'down', 'down.json'), 'utf8')), { closed: true, rebound: true });
  } finally { await r.close(); }
});

test('a trickling body is cut at the absolute deadline, not kept alive by activity', { timeout: 20_000 }, async () => {
  const raw = mkdtempSync(join(tmpdir(), 's8-'));
  const r = await startReceiver({ raw, token: TOKEN, candidates: [await freePort()] });
  try {
    r.setMode({ label: 'slow', mode: 'quick', since: Date.now(), failMs: 0 });
    const t0 = Date.now();
    const status = await new Promise<number | 'closed'>((resolve) => {
      const q = request({ host: '127.0.0.1', port: r.port, method: 'POST', path: '/v1/logs', setHost: false, agent: false,
        headers: { host: '127.0.0.1:' + r.port, 'content-type': 'application/json', 'x-xaibo-token': TOKEN } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      q.on('error', () => resolve('closed'));
      q.write('{"resourceLogs":[');
      const drip = setInterval(() => { if (!q.destroyed) q.write(' '); }, 500);
      q.on('close', () => clearInterval(drip));
      setTimeout(() => { clearInterval(drip); q.destroy(); }, 12_000);
    });
    assert.ok(Date.now() - t0 < 9_000, 'cut near the 5 s deadline');
    assert.ok(status === 408 || status === 'closed');
  } finally { await r.close(); }
});
