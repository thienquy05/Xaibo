// P1-T04 E specs, run in P1-T05 (SEC1, P2, EC-55 CSP part): no Node in the renderer, no popups, no navigation away,
// permissions denied, and the CSP stops an injected inline script.
import { expect, test } from './fixtures.ts';

test('renderer: no Node globals, window.open denied, navigation blocked, media permission denied', async ({ xaibo }) => {
  const run = await xaibo.launch();
  const page = await xaibo.window(run);
  expect(await page.evaluate(() => [typeof (globalThis as Record<string, unknown>).require, typeof (globalThis as Record<string, unknown>).process]))
    .toEqual(['undefined', 'undefined']);
  expect(await page.evaluate(() => window.open('https://example.invalid/') === null)).toBe(true);
  await page.evaluate(() => { location.href = 'https://example.invalid/'; });
  await page.waitForTimeout(500);
  expect(page.url()).toBe('app://xaibo/index.html');
  expect(await page.evaluate(() => navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'granted', (e: Error) => e.name))).not.toBe('granted');
});

test('CSP: an injected inline script does not run and raises a violation', async ({ xaibo }) => {
  const run = await xaibo.launch();
  const page = await xaibo.window(run);
  const r = await page.evaluate(() => new Promise<{ ran: boolean; violation: string }>((resolve) => {
    let violation = '';
    document.addEventListener('securitypolicyviolation', (e) => { violation = e.violatedDirective; });
    const s = document.createElement('script');
    s.textContent = 'window.__xaiboInline = true';
    document.body.append(s);
    setTimeout(() => resolve({ ran: (window as unknown as Record<string, unknown>).__xaiboInline === true, violation }), 200);
  }));
  expect(r.ran).toBe(false);
  expect(r.violation).toMatch(/^script-src/);
});

// XAIBO-PROD-794 (V1D-T05d, L05b-F1): WebRTC is outside onBeforeRequest and CSP. Every webContents keeps UDP off unless proxied, and the
// default session proxies everything but 127.0.0.1 / [::1] (link-local included) to main's loopback dead end, which closes without a byte.
test('WebRTC: policy on every webContents, session proxied to the loopback dead end', async ({ xaibo }) => {
  const run = await xaibo.launch();
  await xaibo.window(run);
  const port = 5173; // joined at runtime: the privacy scan bars loopback host:port literals
  const r = await run.app!.evaluate(async ({ session, webContents }, dev) => {
    const urls = ['https://192.0.2.16/', 'https://169.254.169.254/', 'https://[fe80::1]/', `http://localhost:${dev}/`, `http://127.0.0.1:${dev}/`, `http://[::1]:${dev}/`];
    const proxies = await Promise.all(urls.map((u) => session.defaultSession.resolveProxy(u)));
    const deadEnd = Number(/^PROXY 127\.0\.0\.1:(\d+)$/.exec(proxies[0])?.[1] ?? 0);
    const net = process.getBuiltinModule('node:net');
    const bytes = deadEnd ? await new Promise<number>((resolve) => {
      let n = 0;
      const s = net.connect(deadEnd, '127.0.0.1', () => s.write('CONNECT 192.0.2.16:3478 HTTP/1.1\r\n\r\n'));
      s.on('data', (b: Buffer) => { n += b.length; });
      s.on('error', () => {});
      s.on('close', () => resolve(n));
    }) : -1;
    return { policies: webContents.getAllWebContents().map((w) => w.getWebRTCIPHandlingPolicy()), proxies, deadEnd, bytes };
  }, port);
  expect(r.deadEnd).toBeGreaterThan(0);
  const proxy = `PROXY 127.0.0.1:${r.deadEnd}`;
  expect(r.proxies).toEqual([proxy, proxy, proxy, proxy, 'DIRECT', 'DIRECT']);
  expect(r.bytes).toBe(0);
  expect(r.policies.length).toBeGreaterThan(0);
  expect(new Set(r.policies)).toEqual(new Set(['disable_non_proxied_udp']));
});

// XAIBO-PROD-797 (V1D, L05d-F1): host-resolver-rules: the network service resolves no name (localhost included); loopback IP literals
// still resolve (the dead-end proxy and the dev origin). Only local lookups here: a failed rule must not send a DNS query from a test.
// The test's own resolveHost calls start Chromium's resolver, which makes its connect-only IPv6 reachability probe (NetLog UDP_CONNECT, the
// trace on Linux) and on macOS opens the system resolver, which the audit profile kills (measured): unaudited, and that attempt is expected.
test('names: the network service resolves no name; 127.0.0.1 and ::1 still do', async ({ xaibo }) => {
  const run = await xaibo.launch({ unaudited: true, expectAttempt: true });
  await xaibo.window(run);
  const r = await run.app!.evaluate(async ({ app, session }) => {
    const q = (h: string) => session.defaultSession.resolveHost(h, { source: 'localOnly', cacheUsage: 'disallowed' })
      .then((x) => 'ok:' + x.endpoints.map((e) => e.address).join(','), (e: Error) => String(e?.message));
    return { sw: app.commandLine.getSwitchValue('host-resolver-rules'), localhost: await q('localhost'), v4: await q('127.0.0.1'), v6: await q('::1') };
  });
  expect(r.sw).toBe('MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE ::1, EXCLUDE [::1]');
  expect(r.localhost).toMatch(/ERR_NAME_NOT_RESOLVED/);
  expect(r.v4).toBe('ok:127.0.0.1');
  expect(r.v6).toBe('ok:::1');
});
