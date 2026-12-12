// XAIBO-PROD-791 (V1D-T04b, decision C of the Linux setup record; design .handoff/v1d-t04b-design.md, review r1 decision 7188): the
// Linux external-terminal spawner. launchInTerminal (terminal.ts) writes the private self-removing script as on macOS; this opens it
// with x-terminal-emulator -e <script> (Debian policy: -e passes the rest as the command's argv; one token, so a wrapper that reads
// -e as a single command string runs it too). The terminal is the alternatives link's realpath, root-only (regular file, root-owned,
// not group/world-writable, root-owned parents, no link), resolved at every check, never cached. It gets a NEW environment: BASE_ENV
// keys with PATH fixed to /usr/bin:/bin (gnome-terminal.wrapper, uxterm and friends look up the real terminal by name), the desktop
// session keys and the granted names, each through ptyEnv's refusal filter: never credentials, loaders, Electron, Node or Xaibo
// keys, and never a spread of main's environment. A profile key is the root main resolved (implementation review M1, as embedded
// launches), never main's own value; without a root nothing opens. The agent's PATH (the login PATH main resolved for the agent,
// else main's; absolute entries only, none inside the AppImage mount) is written into the script by terminal.ts. The descriptor-
// closing wrapper needs a root-only /bin/bash (detach), part of available(). Without a usable terminal, or with a data folder path a wrapper could re-split,
// external launches are Unavailable ('no-terminal', flow.ts) before any dialog.
// ponytail: only Debian-style x-terminal-emulator (Fedora/Arch: Unavailable); a configured-terminal setting is deferred (decision C).
// ponytail: same-user code can rewrite the 0700 script before sh reads it, or own the D-Bus name a client/server terminal hands the
// command to (the Linux twin of bundle-id spoofing on macOS); stated in the threat model. A noexec data folder fails the open.
// ponytail: the agent runs under env -i with BASE_ENV and granted names only, so DISPLAY/DBUS never reach it: a browser sign-in
// (xdg-open) from an external Linux launch may fail (implementation review 7); embedded launches have the same set.
import { accessSync, constants, realpathSync } from 'node:fs';
import path from 'node:path';
import { BASE_ENV, ENV_KEY } from '../../shared/ipc.ts';
import { rootOnly } from '../../service/fs-private.ts';
import { detach } from '../../service/spawn.ts';
import { PROFILE_KEYS, REFUSED } from '../pty/env.ts';
import type { Spawner } from './terminal.ts';

export const TERMINAL = '/usr/bin/x-terminal-emulator';
const SESSION = ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'LC_ALL', 'LC_CTYPE'];
/** A path every x-terminal-emulator wrapper keeps as one word, split or not (review L7: @ + , : are plain in a shell word). */
const PLAIN = /^\/[A-Za-z0-9._/@+,:-]+$/;
const MAX_VALUE = 32 * 1024;
type Env = Record<string, string | undefined>;
const usable = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_VALUE && !v.includes('\0');

/** The terminal's realpath when root-only and executable; null otherwise (Unavailable). */
export function resolveTerminal(link = TERMINAL): string | null {
  try {
    const real = realpathSync.native(link);
    if (!rootOnly(real)) return null;
    accessSync(real, constants.X_OK);
    return real;
  } catch { return null; }
}

/** The terminal's environment: a new object, never main's spread (review M2, M3); null when a granted profile key has no resolved
 *  absolute root (never the default home by omission, review M1). */
export function terminalEnv(trusted: Env, envKeys: readonly string[], profileRoot: string | null): Record<string, string> | null {
  const env: Record<string, string> = {};
  for (const k of [...BASE_ENV, ...SESSION, ...envKeys]) {
    if (!ENV_KEY.test(k) || REFUSED.test(k)) continue;
    if (PROFILE_KEYS.has(k)) {
      if (!envKeys.includes(k)) continue;
      if (!usable(profileRoot) || !profileRoot.startsWith('/')) return null;
      env[k] = profileRoot;
      continue;
    }
    const v = trusted[k];
    if (usable(v)) env[k] = v;
  }
  env.PATH = '/usr/bin:/bin';
  return env;
}

/** The agent's PATH: the login PATH main resolved for the agent (review L2), else main's; absolute entries only, none inside the
 *  AppImage mount (review L8); null when none is left. */
export function agentPath(trusted: Env, loginPath: string | null): string | null {
  const src = usable(loginPath) && loginPath ? loginPath : trusted.PATH;
  if (!usable(src)) return null;
  const app = usable(trusted.APPDIR) && path.isAbsolute(trusted.APPDIR) ? path.resolve(trusted.APPDIR) : null;
  const keep = src.split(':').filter((p) => path.isAbsolute(p) && !(app && (p === app || p.startsWith(app + '/'))));
  return keep.length ? keep.join(':') : null;
}

export function linuxTerminalSpawner(o: { trusted: Env; dataDir: string; resolve?: () => string | null; settleMs?: number }): Spawner & { available(): boolean } {
  const resolve = o.resolve ?? (() => resolveTerminal());
  const plainRun = PLAIN.test(path.join(o.dataDir, 'launch', 'run'));
  return {
    agentPath: (loginPath) => agentPath(o.trusted, loginPath),
    available: () => plainRun && resolveTerminal('/bin/bash') !== null && resolve() !== null, // review L4: detach's wrapper is bash
    open: async (file, l) => {
      if (!PLAIN.test(file)) return false;
      const env = terminalEnv(o.trusted, l.envKeys, l.profileRoot), term = env && resolve();
      return !!env && !!term && detach(term, ['-e', file], { env, settleMs: o.settleMs ?? 1500 });
    },
  };
}
