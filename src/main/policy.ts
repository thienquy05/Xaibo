// Pure parts of the P2/SEC1 policy (P1-T04); src/main/security.ts wires them into Electron. No Electron import here,
// so node:test covers them directly.
import path from 'node:path';
import type { Session, WebContents } from 'electron';

// XAIBO-PROD-689 (D-A-02; T03b design review L8): xterm 6's DOM renderer injects <style> elements; inline style attributes stay blocked.
export const CSP = "default-src 'self'; connect-src 'self'; style-src 'self'; style-src-elem 'self' 'unsafe-inline'";
export const APP_ORIGIN = 'app://xaibo';
const LOOPBACK = new Set(['127.0.0.1', '[::1]']);

/** The Vite dev origin, only for an unpackaged app and only on a loopback IP. */
export function devOrigin(env: Record<string, string | undefined>, packaged: boolean): string | undefined {
  if (packaged || !env.XAIBO_DEV_SERVER_URL) return undefined;
  try {
    const u = new URL(env.XAIBO_DEV_SERVER_URL);
    return u.protocol === 'http:' && LOOPBACK.has(u.hostname) ? u.origin : undefined;
  } catch { return undefined; }
}

/** Deny by default: app: and devtools:, plus the dev origin over http and its HMR socket over ws. */
export function isAllowedRequest(url: string, dev?: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol === 'app:' || u.protocol === 'devtools:') return true;
  if (!dev) return false;
  return (u.protocol === 'http:' || u.protocol === 'ws:') && u.host === new URL(dev).host;
}

/** Maps app://xaibo/<path> to a file under root, or null for any other host or a path that leaves root. */
export function resolveAppFile(root: string, url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (`${u.protocol}//${u.host}` !== APP_ORIGIN) return null;
  let rel: string;
  try { rel = decodeURIComponent(u.pathname); } catch { return null; }
  if (rel.includes('\0')) return null;
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.join(root, rel);
  return file.startsWith(root + path.sep) ? file : null;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};
export const contentType = (file: string) => TYPES[path.extname(file)] ?? 'application/octet-stream';

/** XAIBO-PROD-793 (PRD P2 "spellcheck dictionary download disabled"): on Linux and Windows Chromium fetches a Hunspell dictionary for
 *  the app locale even with the spellchecker off (measured on Linux: redirector.gvt1.com, DNS and an IPv6 probe); an empty language list
 *  stops it. On macOS (native spellchecker) the list call is a no-op. */
export function quietSpellcheck(ses: Pick<Session, 'setSpellCheckerEnabled' | 'setSpellCheckerLanguages'>): void {
  ses.setSpellCheckerEnabled(false);
  ses.setSpellCheckerLanguages([]);
}

/** XAIBO-PROD-794 (V1D-T05d, L05b-F1 owner option a): WebRTC is outside onBeforeRequest and CSP. Measured on Linux with a dummy interface:
 *  this policy stops STUN/TURN-UDP data, but TURN-TCP still connects directly unless the session has a proxy (proxyConfig). Enforced in the
 *  renderer: a renderer running native code is not covered (residual). */
export function quietRtc(wc: Pick<WebContents, 'setWebRTCIPHandlingPolicy'>): void {
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
}

/** XAIBO-PROD-797 (V1D, L05d-F1 option 1): the network service resolves remote ICE candidates and STUN/TURN hostnames (system DNS, and an mDNS
 *  query carrying a .local label). Every name maps to NOTFOUND. Measured: MAP * maps IP literals too, so the loopback ones stay (the dead end, the
 *  dev origin: devOrigin accepts IP literals only), and resolveHost sees ::1 bare (both forms listed). Any future Chromium-side networking
 *  (Electron net, session.fetch) cannot resolve names. Residual measured in V1D-T05d with MAP *: a constant 27-byte mDNS query for ~NOTFOUND
 *  (no label; its sender not identified). */
export const RESOLVER_RULES = 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE ::1, EXCLUDE [::1]';

/** Everything but 127.0.0.1 and [::1] (the only dev origins devOrigin accepts) goes to the dead end. '<-loopback>' drops Chromium's implicit
 *  bypass, which also covers link-local (measured: TURN-TCP to 169.254.169.254 went direct; review H1). One server, no DIRECT fallback. */
export const proxyConfig = (port: number) => ({ mode: 'fixed_servers' as const, proxyRules: `http://127.0.0.1:${port}`, proxyBypassRules: '<-loopback>,127.0.0.1,[::1]' });

/** Probe URLs for proxyInEffect, only ever passed to resolveProxy (never fetched): a TEST-NET-1 and a link-local address (FR-44 scan
 *  allows exactly these two here). */
export const PROXY_PROBES = ['https://192.0.2.16/', 'https://169.254.0.1/'] as const;

/** setProxy resolves before the network service applies it (measured: resolveProxy still said DIRECT; review M3): true once every probe URL
 *  resolves to exactly the dead end, false after `tries`. */
export async function proxyInEffect(resolveProxy: (url: string) => Promise<string>, port: number, tries = 100, ms = 20): Promise<boolean> {
  const want = `PROXY 127.0.0.1:${port}`;
  for (let i = 0; i < tries; i++) {
    const got = await Promise.all([...PROXY_PROBES].map((u) => resolveProxy(u))).catch(() => []);
    if (got.length === 2 && got.every((g) => g === want)) return true;
    await new Promise((r) => setTimeout(r, ms));
  }
  return false;
}
