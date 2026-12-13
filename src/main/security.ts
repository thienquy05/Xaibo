// P2/SEC1 policy wired into Electron (P1-T04): the app: scheme serves dist/renderer with the CSP header, every other
// request is cancelled and counted, permissions always denied, navigation, window.open and webviews blocked, spellcheck
// off. No crash reporter, auto-updater or shell.openExternal anywhere; the only shell call is shell.showItemInFolder for
// Reveal override file (P6-T11, reveal.ts: select only, fixed path). S10: one Chromium switch, host-resolver-rules (XAIBO-PROD-797). XAIBO-PROD-794: WebRTC gets
// disable_non_proxied_udp on every webContents and the default session proxies all but loopback to main's dead-end listener.
import { app, protocol, session } from 'electron';
import type { WebPreferences } from 'electron';
import { readFile } from 'node:fs/promises';
import { deadEndProxy } from './dead-end.ts';
import { contentType, CSP, isAllowedRequest, proxyConfig, proxyInEffect, quietRtc, quietSpellcheck, resolveAppFile, RESOLVER_RULES } from './policy.ts';

/** Must run before `ready`. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);
}

/** Before `ready` (XAIBO-PROD-793): every session, the default one included, gets the spellchecker off with no languages as it is
 *  created, before its dictionary download can start. */
export function quietSessions(): void {
  app.on('session-created', (ses) => quietSpellcheck(ses));
}

/** Before `ready` (XAIBO-PROD-797): the network service resolves no names (policy.ts RESOLVER_RULES); lockDown checks it took effect. */
export function quietResolver(): void {
  app.commandLine.appendSwitch('host-resolver-rules', RESOLVER_RULES);
}

export const webPreferences = (preload: string): WebPreferences => ({
  preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false,
});

/** After `ready`, before any window. `onBlocked` gets the running count of cancelled requests. Rejects (the caller exits) when the WebRTC
 *  dead-end proxy cannot be set up or is not in effect (XAIBO-PROD-794). */
export async function lockDown(rendererRoot: string, dev: string | undefined, onBlocked: (count: number) => void): Promise<void> {
  protocol.handle('app', async (req) => {
    const file = resolveAppFile(rendererRoot, req.url);
    if (!file) return new Response(null, { status: 404 });
    try {
      const body = new Uint8Array(await readFile(file));
      return new Response(body, { headers: { 'content-type': contentType(file), 'content-security-policy': CSP } });
    } catch { return new Response(null, { status: 404 }); }
  });

  const ses = session.defaultSession;
  quietSpellcheck(ses); // also set by quietSessions() at creation; again here so it does not rest on session-created alone (review L7)
  let blocked = 0;
  ses.webRequest.onBeforeRequest((d, cb) => {
    const ok = isAllowedRequest(d.url, dev);
    if (!ok) onBlocked(++blocked);
    cb({ cancel: !ok });
  });
  ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);

  app.on('web-contents-created', (_e, wc) => {
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.on('will-attach-webview', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    quietRtc(wc);
  });

  // the error message is the code main logs as lockdown_failed's error (implementation review N)
  const { port } = await deadEndProxy().catch(() => { throw new Error('listen'); });
  const config = proxyConfig(port);
  // the default session only: app.setProxy (system network context) made the first app:// load fail with ERR_UNEXPECTED in ~1 of 40
  // Linux launches (measured); WebRTC runs in the renderer's session
  await ses.setProxy(config).catch(() => { throw new Error('set_proxy'); });
  if (!await proxyInEffect((u) => ses.resolveProxy(u), port)) throw new Error('not_in_effect');
  // XAIBO-PROD-797: fail closed when the switch is not set. ponytail: a read-back, not a network-service probe: any resolveHost call makes the
  // macOS network service open the system resolver (killed under the S10/E2E audit, measured), so delivery is proven by E2E on each OS instead
  if (app.commandLine.getSwitchValue('host-resolver-rules') !== RESOLVER_RULES) throw new Error('resolver');
}
