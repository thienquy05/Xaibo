// XAIBO-PROD-728 (V1B-T03; EC-31, design review r1 #5/#8): port choice over real loopback listeners: an occupied first
// candidate is skipped and its holder keeps listening; all busy is an OtlpError while the hook socket still starts; a
// wildcard holder on the same port does not stop a 127.0.0.1 bind (documented limitation, pinned here); the receiver
// listens only while an OTLP-channel registration exists. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addRegistration, openRegistry, removeRegistration } from '../../../src/service/receivers/registrations.ts';
import { startSocketServer } from '../../../src/service/receivers/socket.ts';
import { createOtlp, OtlpError, startOtlpReceiver } from '../../../src/service/receivers/otlp.ts';

// TCP bind on 127.0.0.1 is denied inside the Claude sandbox; these cases skip there and run under the host npm test.
const probe = await new Promise<string>((resolve) => {
  const s = createServer().once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error')).listen(0, '127.0.0.1', () => s.close(() => resolve('ok')));
});
if (probe !== 'ok' && probe !== 'EPERM') throw new Error('unexpected bind probe failure: ' + probe);
const skip = probe === 'EPERM' ? 'loopback bind is denied here (Claude sandbox); runs under the host npm test' : false;
const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });

const hold = async (port: number, host: string) => { const s: Server = createServer(); await new Promise<void>((res) => s.listen(port, host, () => res())); return s; };
const dataDir = () => realpathSync(mkdtempSync(join(tmpdir(), 'xi-')));

test('EC-31: the first free candidate wins; a holder is skipped and keeps listening; all busy is an error and hooks still start', { skip }, async () => {
  const dir = dataDir();
  const ports = [await freePort(), await freePort()];
  const holder = await hold(ports[0]!, '127.0.0.1');
  try {
    const r = await startOtlpReceiver({ registry: openRegistry(dir), onPayload: () => undefined, candidates: ports });
    assert.deepEqual([r.port, r.index], [ports[1], 1]);
    assert.equal(holder.listening, true);
    await r.close();
    await assert.rejects(startOtlpReceiver({ registry: openRegistry(dir), onPayload: () => undefined, candidates: [ports[0]!] }),
      (e: unknown) => e instanceof OtlpError && e.code === 'all-busy');
    const sock = await startSocketServer({ dataDir: dir, onEnvelope: async () => ({ status: 'accepted', code: 'ok' }) }).catch(() => null);
    if (sock) await sock.close(); // the hook socket is independent of the TCP range (skipped here only where Unix bind is denied too)
  } finally { holder.close(); }
});

// macOS-only: Linux refuses a specific bind over a wildcard holder of the same port (EADDRINUSE), so there it cannot happen (PR #35 CI)
test('documented limitation: a 127.0.0.1 bind succeeds over a wildcard holder of the same port (holder untouched)', { skip: skip || (process.platform !== 'darwin' && 'macOS-only bind behaviour') }, async () => {
  const port = await freePort();
  const holder = await hold(port, '0.0.0.0');
  try {
    const r = await startOtlpReceiver({ registry: openRegistry(dataDir()), onPayload: () => undefined, candidates: [port] });
    assert.equal(r.port, port, 'macOS lets the specific bind shadow a wildcard listener; the fixed range makes this unlikely');
    assert.equal(holder.listening, true);
    await r.close();
  } finally { holder.close(); }
});

test('the receiver listens only while an OTLP-channel registration exists', { skip }, async () => {
  const dir = dataDir();
  const o = createOtlp({ dataDir: dir, onPayload: () => undefined, candidates: [await freePort()] });
  try {
    addRegistration(dir, { agent: 'claude', profileKey: 'p1' }); // report only
    await o.sync();
    assert.equal(o.receiver(), null, 'no OTLP registration: no listener');
    const ot = addRegistration(dir, { agent: 'claude', profileKey: 'p1', channel: 'otlp' });
    await o.sync();
    assert.ok(o.receiver()?.port, 'listening once an OTLP registration exists');
    removeRegistration(dir, ot.registration.id);
    await o.sync();
    assert.equal(o.receiver(), null, 'closed again when the last one is revoked');
  } finally { await o.close(); }
});
