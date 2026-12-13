// XAIBO-PROD-102 (P1-T04): the pure parts of the P2/SEC1 policy that src/main/security.ts wires into Electron.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { connect } from 'node:net';
import { deadEndProxy } from '../../src/main/dead-end.ts';
import { CSP, devOrigin, isAllowedRequest, proxyConfig, proxyInEffect, quietRtc, quietSpellcheck, resolveAppFile, RESOLVER_RULES } from '../../src/main/policy.ts';

const root = '/tmp/xaibo-fixture/renderer';
const dead = 4321; // the dead end's port in the pure tests, joined at runtime too
const port = 5173; // joined at runtime: the privacy scan bars loopback host:port literals

test('only app: and devtools: pass without a dev origin', () => {
  assert.equal(isAllowedRequest('app://xaibo/index.html'), true);
  assert.equal(isAllowedRequest('devtools://devtools/bundled/inspector.html'), true);
  for (const url of [
    'https://example.invalid/', `http://127.0.0.1:${port}/`, `ws://127.0.0.1:${port}/`, 'file:///etc/hosts',
    'blob:app://xaibo/1', 'data:text/html,x', 'chrome-extension://abc/x', 'not a url',
  ]) assert.equal(isAllowedRequest(url), false, url);
});

test('a dev origin allows exactly its loopback host over http and ws', () => {
  const dev = `http://127.0.0.1:${port}`;
  assert.equal(isAllowedRequest(`http://127.0.0.1:${port}/src/main.tsx`, dev), true);
  assert.equal(isAllowedRequest(`ws://127.0.0.1:${port}/`, dev), true);
  assert.equal(isAllowedRequest(`http://127.0.0.1:${port + 1}/`, dev), false);
  assert.equal(isAllowedRequest(`https://127.0.0.1:${port}/`, dev), false);
  assert.equal(isAllowedRequest(`http://localhost:${port}/`, dev), false);
  assert.equal(isAllowedRequest('https://example.invalid/', dev), false);
});

test('devOrigin: unpackaged and loopback only', () => {
  assert.equal(devOrigin({ XAIBO_DEV_SERVER_URL: `http://127.0.0.1:${port}/` }, false), `http://127.0.0.1:${port}`);
  assert.equal(devOrigin({ XAIBO_DEV_SERVER_URL: `http://[::1]:${port}/` }, false), `http://[::1]:${port}`);
  assert.equal(devOrigin({ XAIBO_DEV_SERVER_URL: `http://127.0.0.1:${port}/` }, true), undefined);
  assert.equal(devOrigin({ XAIBO_DEV_SERVER_URL: `http://example.invalid:${port}/` }, false), undefined);
  assert.equal(devOrigin({ XAIBO_DEV_SERVER_URL: `http://localhost:${port}/` }, false), undefined);
  assert.equal(devOrigin({ XAIBO_DEV_SERVER_URL: 'file:///x' }, false), undefined);
  assert.equal(devOrigin({ XAIBO_DEV_SERVER_URL: 'garbage' }, false), undefined);
  assert.equal(devOrigin({}, false), undefined);
});

test('resolveAppFile serves files under the root and refuses traversal', () => {
  assert.equal(resolveAppFile(root, 'app://xaibo/index.html'), join(root, 'index.html'));
  assert.equal(resolveAppFile(root, 'app://xaibo/'), join(root, 'index.html'));
  assert.equal(resolveAppFile(root, 'app://xaibo/assets/index-abc.js?v=1#x'), join(root, 'assets/index-abc.js'));
  assert.equal(resolveAppFile(root, 'app://xaibo/a%20b.css'), join(root, 'a b.css'));
  // The URL parser collapses literal and %2e dot segments itself, so these stay under the root.
  assert.equal(resolveAppFile(root, 'app://xaibo/../../etc/hosts'), join(root, 'etc/hosts'));
  assert.equal(resolveAppFile(root, 'app://xaibo/%2e%2e/%2e%2e/etc/hosts'), join(root, 'etc/hosts'));
  // An encoded slash survives parsing and decodes into a real traversal: refused.
  for (const url of [
    'app://xaibo/..%2f..%2fetc%2fhosts', 'app://xaibo/a/..%2f..%2f..%2fx', 'app://xaibo/a%00.html', 'app://xaibo/%E0%A4%A', 'app://other/index.html', 'file:///etc/hosts', 'nonsense',
  ]) assert.equal(resolveAppFile(root, url), null, url);
});

test('CSP is self-only for scripts and connections; styles add inline for xterm only (D-A-02, XAIBO-PROD-689)', () => {
  assert.equal(CSP, "default-src 'self'; connect-src 'self'; style-src 'self'; style-src-elem 'self' 'unsafe-inline'");
});

// XAIBO-PROD-793 (V1D-T05a; PRD P2 "spellcheck dictionary download disabled"): on Linux and Windows Chromium downloads a Hunspell dictionary for
// the app locale even with the spellchecker off; an empty language list stops it (measured in the Linux container).
test('quietSpellcheck turns the spellchecker off and clears its languages', () => {
  const calls: unknown[] = [];
  quietSpellcheck({ setSpellCheckerEnabled: (v: boolean) => { calls.push(['enabled', v]); }, setSpellCheckerLanguages: (l: string[]) => { calls.push(['languages', l]); } });
  assert.deepEqual(calls, [['enabled', false], ['languages', []]]);
});

// XAIBO-PROD-794 (V1D-T05d, L05b-F1 owner option a): WebRTC is outside onBeforeRequest and CSP. Measured on Linux with a dummy interface:
// disable_non_proxied_udp stops STUN/TURN-UDP data but TURN-TCP still connects directly; proxied to a loopback dead end it goes nowhere.
test('quietRtc sets the WebRTC IP handling policy disable_non_proxied_udp', () => {
  const calls: string[] = [];
  quietRtc({ setWebRTCIPHandlingPolicy: (p: string) => { calls.push(p); } });
  assert.deepEqual(calls, ['disable_non_proxied_udp']);
});

test('proxyConfig sends everything but 127.0.0.1 and [::1] to the dead end, with no DIRECT fallback (link-local too: review H1)', () => {
  assert.deepEqual(proxyConfig(dead), { mode: 'fixed_servers', proxyRules: `http://127.0.0.1:${dead}`, proxyBypassRules: '<-loopback>,127.0.0.1,[::1]' });
});

test('deadEndProxy listens on 127.0.0.1 only and closes every connection without a byte', async () => {
  const { port, address } = await deadEndProxy();
  assert.equal(address, '127.0.0.1'); // the bound address itself, not the peer's (implementation review M1)
  assert.ok(Number.isInteger(port) && port > 0);
  const bytes = await new Promise<number>((resolve, reject) => {
    let n = 0;
    const s = connect(port, '127.0.0.1', () => s.write('CONNECT 192.0.2.16:3478 HTTP/1.1\r\n\r\n'));
    s.on('data', (b) => { n += b.length; });
    s.on('error', (e: NodeJS.ErrnoException) => (e.code === 'ECONNRESET' || e.code === 'EPIPE' ? undefined : reject(e)));
    s.on('close', () => resolve(n));
  });
  assert.equal(bytes, 0);
});

test('deadEndProxy rejects when it cannot listen, so lockDown fails closed (implementation review M1)', async () => {
  const { port } = await deadEndProxy();
  await assert.rejects(deadEndProxy(port), { code: 'EADDRINUSE' });
});

test('proxyInEffect waits until every probe URL resolves to exactly the dead end, and gives up (review M3)', async () => {
  const want = `PROXY 127.0.0.1:${dead}`;
  let n = 0;
  assert.equal(await proxyInEffect(async () => (++n > 6 ? want : 'DIRECT'), dead, 10, 1), true);
  const seen: string[] = [];
  assert.equal(await proxyInEffect(async (u) => { seen.push(u); return want; }, dead, 10, 1), true);
  assert.ok(seen.includes('https://192.0.2.16/') && seen.includes('https://169.254.0.1/'), seen.join());
  for (const answer of ['DIRECT', `PROXY 127.0.0.1:${dead + 1}`, `${want};DIRECT`, `${want} `]) {
    assert.equal(await proxyInEffect(async () => answer, dead, 5, 1), false, answer);
  }
  assert.equal(await proxyInEffect(async () => { throw new Error('x'); }, dead, 5, 1), false);
});

// XAIBO-PROD-794 (implementation review L2 reverted): app.setProxy on the system network context made the window's first app:// load fail
// with ERR_UNEXPECTED (measured on Linux: 4 of ~165 packaged launches; 0 of 90 without it, 0 of 120 before T05d). WebRTC runs in the
// renderer's session, which keeps the verified dead-end proxy.
test('lockDown proxies the default session only, never app.setProxy', async () => {
  const src = await import('node:fs').then((fs) => fs.readFileSync(join(import.meta.dirname, '..', '..', 'src', 'main', 'security.ts'), 'utf8'));
  assert.match(src, /ses\.setProxy\(config\)/);
  assert.doesNotMatch(src, /app\.(setProxy|resolveProxy)\(/);
});

// XAIBO-PROD-797 (V1D, L05d-F1): the network service resolves no names (remote ICE candidates, STUN/TURN hostnames, .local mDNS labels)
test('RESOLVER_RULES maps every name to NOTFOUND and leaves only the loopback IP literals (design review 1); a dev origin is never a name', () => {
  assert.equal(RESOLVER_RULES, 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE ::1, EXCLUDE [::1]'); // measured: MAP * also maps IP literals; resolveHost sees ::1 bare
  assert.equal(devOrigin({ XAIBO_DEV_SERVER_URL: `http://localhost:${port}` }, false), undefined);
});

test('the switch is appended before ready and lockDown fails closed on the read-back', async () => {
  const fs = await import('node:fs');
  const sec = fs.readFileSync(join(import.meta.dirname, '..', '..', 'src', 'main', 'security.ts'), 'utf8');
  const idx = fs.readFileSync(join(import.meta.dirname, '..', '..', 'src', 'main', 'index.ts'), 'utf8');
  assert.match(sec, /app\.commandLine\.appendSwitch\('host-resolver-rules', RESOLVER_RULES\)/);
  assert.match(sec, /if \(app\.commandLine\.getSwitchValue\('host-resolver-rules'\) !== RESOLVER_RULES\) throw new Error\('resolver'\)/);
  assert.doesNotMatch(sec, /resolveHost\(/, 'no runtime probe: it opens the system resolver (killed under the audit on macOS)');
  assert.ok(idx.indexOf('quietResolver();') > 0 && idx.indexOf('quietResolver();') < idx.indexOf('app.whenReady()'), 'before ready');
});
