// Data dir (P1-T04): XAIBO_DATA_DIR for tests, else <appData>/Xaibo (packaged) or Xaibo-dev (unpackaged), so dev and
// prod hold separate single-instance locks and data. Private by construction: umask 077, dir 0700. Runs before `ready`.
import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export interface DataDirInput { env: Record<string, string | undefined>; packaged: boolean; appData: string }

export function resolveDataDir({ env, packaged, appData }: DataDirInput): string {
  const override = env.XAIBO_DATA_DIR;
  if (override !== undefined) {
    if (!path.isAbsolute(override)) throw new Error('XAIBO_DATA_DIR must be an absolute path');
    return override;
  }
  return path.join(appData, packaged ? 'Xaibo' : 'Xaibo-dev');
}

export function prepareDataDir(dir: string): void {
  process.umask(0o077);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

/** resolve + prepare without throwing (a top-level throw in Electron main shows an error dialog); null on failure. */
export function initDataDir(input: DataDirInput, writeErr: (s: string) => void): string | null {
  let dir;
  try { dir = resolveDataDir(input); } catch (e) {
    writeErr(`xaibo: ${(e as Error).message}\n`); // our own fixed message
    return null;
  }
  try {
    prepareDataDir(dir);
    return dir;
  } catch (e) { // fs messages carry the absolute path: print the error code only (EC-35)
    const code = (e as NodeJS.ErrnoException).code;
    writeErr(`xaibo: cannot prepare the data directory (${typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code) ? code : 'unknown'})\n`);
    return null;
  }
}

/** XAIBO-PROD-558 (P6-T03 part 1b; design review M3): the service's environment. main always sets XAIBO_BIN itself, last:
 *  the packaged helpers in resources/bin, or '' (the service then uses the repo's helpers), so a value inherited from the
 *  shell or launchctl never decides which helpers agent hooks run. */
export function serviceEnv(env: Record<string, string | undefined>, o: { dataDir: string; packaged: boolean; resourcesPath: string }): Record<string, string | undefined> {
  return { ...env, XAIBO_DATA_DIR: o.dataDir, XAIBO_BIN: o.packaged ? path.join(o.resourcesPath, 'bin') : '' };
}


/** XAIBO-PROD-611 (Gate 6 second review item 5; design security review): main's only view of its environment. A packaged build
 *  without XAIBO_E2E=1 ignores every inherited XAIBO_* variable (data dir, stubs, traces, test roots) and NODE_OPTIONS /
 *  ELECTRON_RUN_AS_NODE, so a stale or leaked test variable in a shell or launchctl profile never steers it or its service.
 *  Hygiene, not a boundary: whoever controls the launch environment can set the marker too. app.isPackaged is the only
 *  packaged signal. NODE_OPTIONS and ELECTRON_RUN_AS_NODE are dropped for the service only: main has already started with them. The packaged build also turns the RunAsNode and NODE_OPTIONS fuses off (P7-T12, electron-builder `electronFuses`). */
export function trustedEnv(env: Record<string, string | undefined>, packaged: boolean, platform: NodeJS.Platform = process.platform): Record<string, string | undefined> {
  if (packaged && platform === 'linux' && env.APPDIR) env = withoutAppImage(env, env.APPDIR);
  if (!packaged || env.XAIBO_E2E === '1') return env;
  return Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('XAIBO_') && k !== 'NODE_OPTIONS' && k !== 'ELECTRON_RUN_AS_NODE'));
}

/** XAIBO-PROD-792 (V1D-T04c, design review R4): the AppImage's AppRun exports its mount (APPDIR) into PATH, LD_LIBRARY_PATH,
 *  XDG_DATA_DIRS and other path lists; none of it may reach the service or an agent. In every path-list variable (a name ending in
 *  PATH, DIR or DIRS) each entry inside the mount is dropped (a variable left empty is dropped too); AppRun's own variables are
 *  dropped. Other values stay as they are (implementation review N4: ELECTRON_DISABLE_SANDBOX still reaches the guard). A relative
 *  or root APPDIR strips nothing (hygiene, as trustedEnv). */
const APPIMAGE_VARS = new Set(['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD']);
function withoutAppImage(env: Record<string, string | undefined>, appDir: string): Record<string, string | undefined> {
  const mount = appDir.replace(/\/+$/, '');
  if (!path.isAbsolute(mount) || mount === '') return env;
  const inMount = (p: string) => p === mount || p.startsWith(mount + '/');
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    if (APPIMAGE_VARS.has(k)) continue;
    if (v === undefined || !/(PATH|DIRS?)$/.test(k) || !v.includes(mount)) { out[k] = v; continue; }
    const kept = v.split(':').filter((p) => p !== '' && !inMount(p)).join(':');
    if (kept) out[k] = kept;
  }
  return out;
}

/** XAIBO-PROD-792 (V1D-T04c; decision F, D-DL-03): on Linux main never runs without Chromium's sandbox. electron-builder's AppRun adds
 *  --no-sandbox when unprivileged user namespaces fail, Playwright adds it unless chromiumSandbox is set, and Electron honours
 *  ELECTRON_DISABLE_SANDBOX (any value). sw is app.commandLine: a switch's value, or null when absent (a value never turns a switch
 *  off in Chromium). The fixed refusal text, or null. Elsewhere null: on macOS the E2E audit wrapper passes --no-sandbox on purpose. */
export const SANDBOX_REFUSAL = 'xaibo: refusing to start without the Chromium sandbox (Linux needs unprivileged user namespaces)\n';
const SANDBOX_OFF = ['no-sandbox', 'disable-gpu-sandbox', 'disable-namespace-sandbox', 'disable-seccomp-filter-sandbox', 'no-zygote-sandbox', 'single-process'];
export function sandboxRefusal(platform: NodeJS.Platform, sw: (name: string) => string | null, env: Record<string, string | undefined>): string | null {
  if (platform !== 'linux') return null;
  const off = SANDBOX_OFF.some((s) => sw(s) !== null) || /sandbox/i.test(sw('disable-features') ?? '') || env.ELECTRON_DISABLE_SANDBOX !== undefined;
  return off ? SANDBOX_REFUSAL : null;
}
