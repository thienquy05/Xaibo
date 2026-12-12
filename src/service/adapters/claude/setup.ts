// Claude hooks-only plugin route (P3-T05; FR-30, S4, D-2, EC-09). The plugin is the S4 marketplace layout (repo
// integrations/claude-plugin/) plus a hooks.json generated per profile: every §5.2 event runs the stable shim as
// `'<shim>' hook claude <profile_key>`, async except Stop (S3), nothing else (no skills, MCP or output). Install copies
// it to <dataDir>/integrations/claude-plugin/<profile_key>/ and runs the S4 sequence through the sanctioned spawn
// module (argv, no shell) with CLAUDE_CONFIG_DIR = the disposable profile; the settings.json hashes before and after go
// to the FR-32 manifest under route claude-plugin (pending first, so a crash still leaves an entry to uninstall).
// The CLI writes under the config dir (settings.json, .claude.json, plugins/), so a symlink there or anything resolving
// outside the bounds is refused before any call (Codex review). Recovery evidence (pending entry, plugin copy) is
// dropped only once no Xaibo trace is left in the profile; an uninstall that leaves residue keeps its entry, so
// exclusivity still holds and it can be retried. Removal (part 2c, below) proves ownership first and gives the pre-install
// bytes back where nothing else changed. Bounds come from the caller (dev CLI: disposable profiles only, real roots denied).
import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync, chmodSync, closeSync, constants, copyFileSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileId, type FileId } from '../../catalog/detect.ts';
import { real } from '../../config/bounds.ts';
import { isObj } from '../../../shared/ipc.ts';
import { isProfileKey, UUID } from '../../../shared/hook-protocol.ts';
import type { Logger } from '../../../shared/log.ts';
import { STATUSLINE_BIN, teeCommand } from '../../../forwarder/statusline-tee.ts';
import {
  apply, assertExclusive, checkEntry, ConfigError, dropEntry, MCP_PLUGIN_FILES, plan, privateDirs, readFile, readManifest, recordEntry, resolveTarget, restoreFile, within,
  type Bounds, type ManifestEntry, type Op, type Plan,
} from '../../config/transaction.ts';
import { run, succeeded } from '../../spawn.ts';
import { inRepository, mcpCommand, mcpServer } from '../../integrations/mcp.ts';
import { CLAUDE_HOOK_EVENTS } from './hooks.ts';

export const MARKETPLACE = 'xaibo';
export const PLUGIN = 'xaibo-hooks';
export const PLUGIN_REF = `${PLUGIN}@${MARKETPLACE}`;
const TEMPLATE = new URL('../../../../integrations/claude-plugin/', import.meta.url); // same depth under src/ and out/
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'PermissionDenied']);
const CLI_MS = 60_000;
const CLI_BYTES = 1 << 20;

export interface PluginOptions {
  dataDir: string; profileKey: string;
  /** The profile's Claude config dir (CLAUDE_CONFIG_DIR), inside `bounds`. */
  configDir: string;
  /** The claude executable. */
  claude: string;
  bounds: Bounds;
  /** The login-shell PATH: the CLI's only inherited value, and where a `#!/usr/bin/env <name>` interpreter is resolved (part 2b). */
  path: string;
  /** The detected executable's identity (detect.ts): a different file is unverified (part 2b review H1). The dev CLI has none. */
  expect?: FileId;
  timeoutMs?: number; log?: Logger;
  /** Test only (V1C-J-E1, claude-mcp-plugin): runs after each named step; a throw there is a crash (nothing compensates it). */
  afterStep?: (step: McpStep) => void;
}

const fail = (code: ConfigError['code']): never => { throw new ConfigError(code); };
const uid = process.getuid?.();
const ownRegular = (p: string) => { try { const st = lstatSync(p); return st.isFile() && (uid === undefined || st.uid === uid); } catch { return false; } };
const hashOf = (f: string) => { try { return createHash('sha256').update(readFileSync(f)).digest('hex'); } catch { return null; } };
const key = (k: string) => (isProfileKey(k) ? k : fail('ops'));
/** V1C-T09a (code review S7): SHA-256 read in 1 MiB chunks (the SEA is ~145 MB), never following a link; null when unreadable. */
function streamHash(f: string): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(f, constants.O_RDONLY | constants.O_NOFOLLOW);
    const h = createHash('sha256'), buf = Buffer.alloc(1 << 20);
    for (let n = readSync(fd, buf, 0, buf.length, null); n > 0; n = readSync(fd, buf, 0, buf.length, null)) h.update(buf.subarray(0, n));
    return h.digest('hex');
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}
/** A deployed helper is kept only when it is our own regular file, mode 0755, with the source's SHA-256 (never by size or time). */
const sameDeployed = (dst: string, src: string) => {
  try { const st = lstatSync(dst); if (!st.isFile() || (uid !== undefined && st.uid !== uid) || (st.mode & 0o777) !== 0o755) return false; } catch { return false; }
  const a = streamHash(dst);
  return a !== null && a === streamHash(src);
};

export function pluginHooks(shim: string, profileKey: string): { hooks: Record<string, unknown[]> } {
  if (shim.includes("'")) throw new Error('plugin hooks: the shim path must not contain a single quote');
  const command = `'${shim}' hook claude ${key(profileKey)}`;
  return {
    hooks: Object.fromEntries(CLAUDE_HOOK_EVENTS.map((ev) => [ev, [{
      ...(TOOL_EVENTS.has(ev) ? { matcher: '*' } : {}),
      hooks: [{ type: 'command', command, ...(ev === 'Stop' ? {} : { async: true }) }], // S3: Stop synchronous
    }]])),
  };
}

function privateDir(d: string) {
  mkdirSync(d, { recursive: true, mode: 0o700 });
  const st = lstatSync(d);
  if (!st.isDirectory() || (uid !== undefined && st.uid !== uid)) fail('private-dir');
  chmodSync(d, 0o700);
}

/** Writes the plugin for one profile (replacing an earlier copy); returns the marketplace dir. */
export function writePlugin(dataDir: string, profileKey: string, shim: string): string {
  privateDirs(dataDir);
  const root = path.join(dataDir, 'integrations', 'claude-plugin');
  privateDir(root);
  const dir = path.join(root, key(profileKey));
  rmSync(dir, { recursive: true, force: true });
  const files: [string, string][] = [
    ['.claude-plugin/marketplace.json', readFileSync(new URL('.claude-plugin/marketplace.json', TEMPLATE), 'utf8')],
    [`${PLUGIN}/.claude-plugin/plugin.json`, readFileSync(new URL(`${PLUGIN}/.claude-plugin/plugin.json`, TEMPLATE), 'utf8')],
    [`${PLUGIN}/hooks/hooks.json`, `${JSON.stringify(pluginHooks(shim, profileKey), null, 2)}\n`],
  ];
  for (const [rel, body] of files) {
    privateDir(path.dirname(path.join(dir, rel)));
    writeFileSync(path.join(dir, rel), body, { mode: 0o600, flag: 'wx' });
  }
  return dir;
}

/** Copies the shim and forwarder (and the statusLine tee when given, P3-T14) into <dataDir>/integrations/bin (0700), each
 *  by temp file and rename, so a running helper is never half-overwritten (upgrade, EC-46); returns the shim path. */
export function deployShim(dataDir: string, from: { hook: string; forwarder: string; statusline?: string; notify?: string; mcp?: string; mcpServer?: string }): string {
  privateDirs(dataDir);
  const bin = path.join(dataDir, 'integrations', 'bin');
  privateDir(bin);
  // the report shim (P3-T13c) ships beside the hook shim
  const report = path.join(path.dirname(from.hook), 'xaibo-report');
  const files: [string, string][] = [['xaibo-forwarder', from.forwarder], ['xaibo-hook', from.hook], ['xaibo-report', report]];
  if (from.statusline) files.push([STATUSLINE_BIN, from.statusline]);
  if (from.notify) files.push(['xaibo-notify', from.notify]); // XAIBO-PROD-737 (V1B-T06b): the Codex notify shim, for a notify setup
  // V1C-T09a (record G r4 X5): the xaibo-mcp shim and its SEA, for an MCP registration; skipped only when the deployed file is our own
  // regular file with the same SHA-256 (never by size or time)
  const mcp: [string, string][] = from.mcp && from.mcpServer ? [['xaibo-mcp', from.mcp], ['xaibo-mcp-server', from.mcpServer]] : [];
  for (const [name, src] of mcp) if (!sameDeployed(path.join(bin, name), src)) files.push([name, src]);
  for (const [name, src] of files) {
    const tmp = path.join(bin, `.${name}.${randomUUID()}.tmp`);
    // P6-T03 part 1b review M4: an APFS clone (instant) where possible, else a copy. ponytail: other volumes copy the SEA
    // binaries (~145 MB each) in full on every Connect; skip a deployed file that already matches if that shows up as slow
    try {
      copyFileSync(src, tmp, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      chmodSync(tmp, 0o755);
      renameSync(tmp, path.join(bin, name));
    } catch (e) { try { unlinkSync(tmp); } catch { /* never created */ } throw e; } // X5: no partial temp left behind
  }
  return path.join(bin, 'xaibo-hook');
}

const MAX_WALK = 50_000;
/** Every path the CLI writes through: the config dir, its files and the whole existing plugins/ tree (cache,
 *  marketplaces, registries), with no symlink anywhere and nothing resolving outside the bounds.
 *  V1C-J-E1 (record M r2.1 [N4]; security review M2): the whole discovered write footprint, shared by both plugin routes: no top-level
 *  entry of the config dir is a link, settings.json, .claude.json and both registries have one link each (no hard link), and the
 *  backups/ tree is walked like plugins/. ponytail: check-then-use; a link created between this check and the CLI's own write is not
 *  seen (the CLI runs as the same user; this is rechecked before every CLI step and after the last). */
function confine(o: PluginOptions) {
  const check = (p: string) => { // true for a directory to descend into
    let st;
    try { st = lstatSync(p); } catch { return false; }
    if (st.isSymbolicLink()) fail('symlink');
    const real = realpathSync(p);
    if (!within(real, o.bounds.root)) fail('outside-root');
    if (o.bounds.denied.some((d) => within(real, d))) fail('denied-root');
    return st.isDirectory();
  };
  check(o.configDir);
  for (const name of readdirSync(o.configDir)) if (lstatSync(path.join(o.configDir, name)).isSymbolicLink()) fail('symlink');
  const stack = [path.join(o.configDir, 'plugins'), path.join(o.configDir, 'backups')];
  let seen = 0;
  while (stack.length) {
    const d = stack.pop()!;
    if (!check(d)) continue;
    for (const name of readdirSync(d)) {
      if (++seen > MAX_WALK) fail('too-large');
      stack.push(path.join(d, name));
    }
  }
  for (const f of ['settings.json', '.claude.json', 'plugins/known_marketplaces.json', 'plugins/installed_plugins.json']) {
    const p = path.join(o.configDir, f);
    check(p);
    try { if (lstatSync(p).nlink > 1) fail('not-regular'); } catch (e) { if (e instanceof ConfigError) throw e; }
  }
}

/** Any decoded key or string value equal to `name`, at any depth (the registry layouts are Claude's, not a contract);
 *  an explicit stack, so deeply nested JSON cannot overflow the call stack. */
function mentions(root: unknown, name: string): boolean { return some(root, (x) => x === name); }
/** Any decoded key or string value matching, at any depth (part 2c generalises `mentions`). */
function some(root: unknown, match: (s: string) => boolean): boolean {
  const stack = [root];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === 'string' && match(v)) return true;
    if (Array.isArray(v)) for (const x of v) stack.push(x); // no spread: a wide array would exceed the argument limit
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) { if (match(k)) return true; stack.push(x); }
  }
  return false;
}
/** The values under every decoded key equal to `name`, at any depth. */
function under(root: unknown, name: string): unknown[] {
  const out: unknown[] = [];
  const stack = [root];
  while (stack.length) {
    const v = stack.pop();
    if (Array.isArray(v)) for (const x of v) stack.push(x);
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) { if (k === name) out.push(x); stack.push(x); }
  }
  return out;
}

/** Xaibo traces the CLI may leave: enabledPlugins keys, the marketplace and plugin registries; unreadable counts. */
function leftovers(configDir: string): string[] {
  const out: string[] = [];
  const text = (f: string) => { try { const c = readFile(path.join(configDir, f)); return c ? c.bytes.toString('utf8') : null; } catch { return undefined; } }; // review R2 (run 197)
  const s = text('settings.json');
  if (s === undefined) out.push('unreadable:settings.json');
  else if (s !== null) {
    try {
      const enabled = (JSON.parse(s) as { enabledPlugins?: Record<string, unknown> }).enabledPlugins ?? {};
      out.push(...Object.keys(enabled).filter((k) => k.endsWith(`@${MARKETPLACE}`)));
    } catch { out.push('unreadable:settings.json'); }
  }
  for (const [f, name, label] of [['plugins/known_marketplaces.json', MARKETPLACE, `marketplace:${MARKETPLACE}`], ['plugins/installed_plugins.json', PLUGIN_REF, `installed:${PLUGIN_REF}`]] as const) {
    const t = text(f);
    if (t === null) continue;
    let v: unknown;
    try { v = t === undefined ? undefined : JSON.parse(t); } catch { v = undefined; }
    if (v === undefined) out.push(`unreadable:${f}`);
    else if (mentions(v, name)) out.push(label);
  }
  return out;
}

// --- P6-T03 part 2b (XAIBO-PROD-560; design .handoff/p6-t03-design.md part 2b slice and review) ------------------------
// The one Connect confirmation binds the plugin step: previewPlugin records settings.json's identity (absent, or hash, device,
// inode and mode), the executable's and its interpreter's stat identity and the exact argv; installPlugin takes that preview
// back and refuses `changed` before writing anything, and rechecks the executable before every spawn (compensation included).
// The CLI gets an explicit environment and a private cwd, nothing inherited. Before the first spawn a private backup of
// settings.json and a pending entry (phase, executable) are recorded; after install the effect is verified.
// ponytail: stat identity, not a content hash, keeps the preview synchronous (same-uid edits change ctime); the interpreter's
// own libraries are not covered. The macOS Keychain lookup ignores HOME: a disposable CLAUDE_CONFIG_DIR keeps it off the real
// item; P6-T12 re-examines it for real roots. The three traffic switches are not S4-verified for the plugin verbs.

interface Bound { path: string; id: FileId }
type SettingsId = { hash: string; dev: number; ino: number; mode: number; birth: number } | null;
export interface PluginPreview {
  target: string; settings: SettingsId; exe: Bound; interp: Bound | null;
  /** marketplace add, install, and the compensation (marketplace remove); the real plugin dir, never on the wire. */
  argv: string[][];
}

const idOf = (f: string) => { try { return fileId(lstatSync(f)); } catch { return null; } };
function bind(file: string): Bound {
  try {
    const real = realpathSync(file);
    const st = lstatSync(real);
    if (!st.isFile()) return fail('unverified');
    accessSync(real, constants.X_OK);
    return { path: real, id: fileId(st) };
  } catch (e) { if (e instanceof ConfigError) throw e; return fail('unverified'); }
}
/** The `#!` interpreter (review M2): an absolute one, or `#!/usr/bin/env <name>` on the login PATH; none for a native binary. */
function interpreter(exe: string, PATH: string): Bound | null {
  const buf = Buffer.alloc(256);
  let n = 0;
  try { const fd = openSync(exe, 'r'); try { n = readSync(fd, buf, 0, buf.length, 0); } finally { closeSync(fd); } } catch { return fail('unverified'); }
  const head = buf.subarray(0, n).toString('utf8');
  if (!head.startsWith('#!')) return null;
  const nl = head.indexOf('\n');
  const [cmd, ...args] = (nl < 0 ? '' : head.slice(2, nl)).trim().split(/\s+/);
  if (!cmd || !path.isAbsolute(cmd)) return fail('unverified');
  if (path.basename(cmd) !== 'env') return bind(cmd);
  const name = args[0];
  if (args.length !== 1 || !name || name.startsWith('-') || name.includes('/')) return fail('unverified');
  for (const d of absPath(PATH).split(':').filter(Boolean)) {
    try { return bind(path.join(d, name)); } catch { /* next PATH entry */ }
  }
  return fail('unverified');
}
export const settingsId = (cur: ReturnType<typeof readFile>): SettingsId =>
  (cur ? { hash: createHash('sha256').update(cur.bytes).digest('hex'), dev: cur.dev, ino: cur.ino, mode: cur.mode, birth: cur.birth } : null);
/** XAIBO-PROD-790 (V1D-T04a, S-23; D-P6-25): ext4/overlayfs reuse the inode for a same-path replace, so the birth time is part of the
 *  identity; an unknown (0) birth time is never the same (fail toward "changed"); the hash still binds the bytes. */
export const sameSettings = (a: SettingsId, b: SettingsId) => isDeepStrictEqual(a, b) && (a === null || a.birth !== 0);
/** The executable unchanged, and its interpreter resolved again as the spawn's `env` will (code review M2: a new one earlier on
 *  the PATH is a change) and unchanged too. */
const sameExe = (p: Pick<PluginPreview, 'exe' | 'interp'>, PATH: string) => {
  if (!isDeepStrictEqual(idOf(p.exe.path), p.exe.id)) return false;
  try { return isDeepStrictEqual(interpreter(p.exe.path, PATH), p.interp); } catch { return false; }
};
/** Absolute entries only: an empty or relative one would resolve against the cwd (code review M2). */
const absPath = (PATH: string) => PATH.split(':').filter((x) => path.isAbsolute(x)).join(':');

/** One plugin entry per profile, never next to the fallback, and no Xaibo marketplace or plugin left in the profile (a
 *  collision is never taken over); an unreadable registry is refused. */
function free(o: PluginOptions, target: string) {
  const mine = readManifest(o.dataDir).filter((e) => e.target === target);
  if (mine.some((e) => e.route === 'claude-plugin')) fail('duplicate');
  assertExclusive(mine, target, 'claude-plugin');
  const left = leftovers(o.configDir);
  if (left.some((l) => l.startsWith('unreadable:'))) fail('unreadable');
  if (left.length) fail('duplicate');
}

/** Nothing runs and nothing is written; refusals are ConfigErrors. */
export function previewPlugin(o: PluginOptions): PluginPreview {
  confine(o);
  const target = resolveTarget(path.join(o.configDir, 'settings.json'), o.bounds);
  free(o, target);
  const exe = bind(o.claude);
  if (o.expect && !isDeepStrictEqual(exe.id, o.expect)) fail('unverified');
  const dir = path.join(o.dataDir, 'integrations', 'claude-plugin', key(o.profileKey));
  return {
    target, settings: settingsId(readFile(target)), exe, interp: interpreter(exe.path, o.path),
    argv: [['plugin', 'marketplace', 'add', dir], ['plugin', 'install', PLUGIN_REF, '-s', 'user'], ['plugin', 'marketplace', 'remove', MARKETPLACE]],
  };
}

/** <dataDir>/integrations/cli-home (0700) with tmp/: the CLI's HOME, TMPDIR and cwd. */
function cliHome(dataDir: string) {
  privateDirs(dataDir);
  const home = path.join(dataDir, 'integrations', 'cli-home');
  privateDir(home);
  privateDir(path.join(home, 'tmp'));
  return home;
}
const cli = (o: PluginOptions, exe: string, args: string[]) => {
  const home = cliHome(o.dataDir);
  const env = {
    PATH: absPath(o.path), HOME: home, TMPDIR: path.join(home, 'tmp'), CLAUDE_CONFIG_DIR: o.configDir,
    DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  // V1C-J-E0: the CLI's process group never outlives the service (record M section 2; P6-T12 item 2 b)
  return run(exe, args, { timeoutMs: o.timeoutMs ?? CLI_MS, maxBytes: CLI_BYTES, env, cwd: home, liveness: true, ...(o.log ? { log: o.log } : {}) });
};

/** The plugin is enabled in settings.json and both registries name it; the tree is re-confined first (review M6). */
function installedEffect(o: PluginOptions): boolean {
  try {
    confine(o);
    const left = leftovers(o.configDir);
    const cur = readFile(path.join(o.configDir, 'settings.json'));
    const doc: unknown = cur ? JSON.parse(cur.bytes.toString('utf8')) : null;
    const enabled = isObj(doc) && isObj(doc['enabledPlugins']) && doc['enabledPlugins'][PLUGIN_REF] === true;
    return enabled && left.includes(`marketplace:${MARKETPLACE}`) && left.includes(`installed:${PLUGIN_REF}`);
  } catch { return false; }
}

export async function installPlugin(o: PluginOptions, confirmed: PluginPreview): Promise<ManifestEntry> {
  confine(o);
  const target = resolveTarget(path.join(o.configDir, 'settings.json'), o.bounds);
  if (target !== confirmed.target) fail('changed');
  free(o, target);
  const shim = path.join(o.dataDir, 'integrations', 'bin', 'xaibo-hook');
  if (!ownRegular(shim)) fail('shim-missing');
  const cur = readFile(target); // review M4a: one read gives the identity, the hash and the backup bytes
  if (!sameSettings(settingsId(cur), confirmed.settings) || !sameExe(confirmed, o.path)) fail('changed');
  const backup = cur ? `${randomUUID()}.bak` : null;
  let dir = '', backupFile: string | null = null;
  const entry: ManifestEntry = {
    id: randomUUID(), target, route: 'claude-plugin', state: 'pending', existed: !!cur, preHash: confirmed.settings?.hash ?? null, postHash: '',
    owned: [], created: [], backup, at: new Date().toISOString(), phase: 'marketplace', exe: { path: confirmed.exe.path, id: confirmed.exe.id },
    profileKey: key(o.profileKey), ...(cur ? { preMode: cur.mode } : {}), // part 2c: removal evidence
  };
  try { // code review M1: until the pending entry is recorded nothing names these files, so a failure removes them
    dir = writePlugin(o.dataDir, o.profileKey, shim);
    if (dir !== confirmed.argv[0]![3]) fail('changed'); // code review L4: the folder the confirmed argv names
    backupFile = backup ? path.join(privateDirs(o.dataDir).backups, backup) : null;
    if (cur && backupFile) writeFileSync(backupFile, cur.bytes, { mode: 0o600, flag: 'wx' });
    recordEntry(o.dataDir, entry);
  } catch (e) {
    if (dir) rmSync(dir, { recursive: true, force: true });
    if (backupFile) rmSync(backupFile, { force: true });
    throw e;
  }
  let changed = false;
  /** Every spawn, the compensation included, first rechecks the executable (review M7); a changed one runs nothing more. */
  const step = async (args: string[]) => {
    if (changed || !sameExe(confirmed, o.path)) { changed = true; return false; }
    return succeeded(await cli(o, confirmed.exe.path, args));
  };
  let ok = await step(confirmed.argv[0]!);
  if (ok) { recordEntry(o.dataDir, { ...entry, phase: 'install' }); ok = await step(confirmed.argv[1]!) && installedEffect(o); }
  if (!ok) {
    await step(confirmed.argv[2]!); // a failed step may still have changed the profile; never a fallback after this
    let clean = false;
    try { confine(o); clean = !leftovers(o.configDir).length; } catch { /* kept: unconfined or unreadable */ }
    if (clean) { // else the pending entry, backup and copy stay (phase is a lower bound for 2c / P6-T04)
      rmSync(dir, { recursive: true, force: true });
      if (backupFile) rmSync(backupFile, { force: true });
      dropEntry(o.dataDir, entry.id);
    }
    fail(changed ? 'changed' : 'cli');
  }
  const applied: ManifestEntry = { ...entry, state: 'applied', phase: 'install', postHash: hashOf(target) ?? 'absent' };
  recordEntry(o.dataDir, applied);
  return applied;
}

// --- P6-T03 part 2c (XAIBO-PROD-561; design .handoff/p6-t03-design.md part 2c slice and review) -------------------------
// Removal only where Xaibo's ownership is proven by the profile (never by the journal's phase): the enabled key still true,
// the `xaibo` marketplace naming Xaibo's plugin dir, no foreign plugin on that marketplace; otherwise a conflict and no CLI
// call. After the CLI (the profile, not its exit codes, decides), residue keeps everything. Then settings.json: when nothing
// but Xaibo's key changed since before install (an applied entry: exactly the post-install bytes, tee and retention reverted
// first; a pending one: the same document but for that key) the pre-install bytes and mode come back, or the file goes when
// it did not exist; otherwise the CLI's removal stands (owner edits are never overwritten) and a foreign value the CLI
// dropped or added is a conflict kept as partial evidence. Entry, backup and copy go last, in that order.

export interface PluginRemoval {
  result: 'restored' | 'removed' | 'structural' | 'unchanged'; preHashRestored: boolean; residue: string[]; conflicts: { pointer: string }[];
}
const ENABLED = `/enabledPlugins/${PLUGIN_REF}`;
const OWNERSHIP = `marketplace:${MARKETPLACE}`;
/** settings without Xaibo's enabled key, and without an enabledPlugins left empty by its removal. */
function strip(doc: Record<string, unknown>): Record<string, unknown> {
  const c = structuredClone(doc);
  const ep = c['enabledPlugins'];
  if (isObj(ep)) { delete ep[PLUGIN_REF]; if (!Object.keys(ep).length) delete c['enabledPlugins']; }
  return c;
}
const parsed = (f: ReturnType<typeof readFile>): Record<string, unknown> | null => {
  if (!f) return {};
  try { const v: unknown = JSON.parse(f.bytes.toString('utf8')); return isObj(v) ? v : null; } catch { return null; }
};
/** Review M7: a registry string naming the plugin dir, compared after realpath (macOS temp dirs resolve through a symlink) or
 *  below it. */
// ponytail (code review L4): any string in the `xaibo` subtree naming the dir proves it; Claude repeats the source path in
// its fields. Require every absolute path there to name it if a registry layout ever mixes sources.
const namesDir = (t: unknown, dir: string) => { const d = real(dir); return some(t, (x) => path.isAbsolute(x) && (real(x) === d || real(x).startsWith(`${d}/`))); };

/** What of the plugin is Xaibo's in this profile, read before any CLI call; conflicts mean nothing may run. */
function ownership(configDir: string, doc: Record<string, unknown>, dir: string) {
  const conflicts = new Set<string>();
  const ep = isObj(doc['enabledPlugins']) ? doc['enabledPlugins'] : null;
  const enabled = !!ep && Object.hasOwn(ep, PLUGIN_REF);
  if (enabled && ep![PLUGIN_REF] !== true) conflicts.add(ENABLED); // FR-34: the owner changed it (incl. false)
  const foreign = (x: string) => x !== PLUGIN_REF && x.endsWith(`@${MARKETPLACE}`);
  if (ep && Object.keys(ep).some(foreign)) conflicts.add(OWNERSHIP);
  const read = (f: string): unknown => { // null absent, undefined unreadable
    const t = (() => { try { const c = readFile(path.join(configDir, f)); return c ? c.bytes.toString('utf8') : null; } catch { return undefined; } })(); // review R2 (run 197)
    if (t === null || t === undefined) return t;
    try { return JSON.parse(t) as unknown; } catch { return undefined; }
  };
  const known = read('plugins/known_marketplaces.json'), installed = read('plugins/installed_plugins.json');
  if (known === undefined || installed === undefined) conflicts.add(OWNERSHIP);
  const ours = known ? under(known, MARKETPLACE) : [];
  if (ours.some((t) => !namesDir(t, dir))) conflicts.add(OWNERSHIP);
  if (installed && some(installed, foreign)) conflicts.add(OWNERSHIP);
  return { enabled, marketplace: ours.length > 0, registered: !!installed && mentions(installed, PLUGIN_REF), conflicts: [...conflicts] };
}

/** XAIBO-PROD-562 (P6-T04 part 1; owner D-P6-08): the plugin's state from the three files, never the CLI: the exact
 *  enabledPlugins value (undefined = no key), whether the plugin registry names it, and whether the `xaibo` marketplace
 *  names `dir` (ours), something else (foreign) or is absent. Unreadable, linked, oversized or invalid JSON throws ConfigError. */
export function pluginEvidence(configDir: string, dir: string): { enabled: unknown; installed: boolean; marketplace: 'ours' | 'foreign' | 'absent' } {
  // code review (run 197) 1: readFile refuses only a linked final component, so a linked plugins/ folder is refused here
  // (configDir itself is a realpath). ponytail: namesDir still stats the paths the marketplace registry names (no content).
  try { if (lstatSync(path.join(configDir, 'plugins')).isSymbolicLink()) fail('symlink'); } catch (e) { if (e instanceof ConfigError) throw e; }
  const json = (f: string): unknown => {
    const c = readFile(path.join(configDir, f));
    if (!c) return undefined; // missing: absent (a JSON null is a value, G6R-1)
    try { return JSON.parse(c.bytes.toString('utf8')) as unknown; } catch { return fail('invalid-json'); }
  };
  // Gate 6 G6A-1 (D-P6-08): supported layouts only, exact keys; any other shape is `layout` (unreadable), never "removed":
  // each file a JSON object; enabledPlugins absent or an object; installed_plugins keyed by plugin ref at the top level or
  // under an object `plugins` (version 2); known_marketplaces keyed by name, ours an object.
  // G6R-1: a missing file is absent; any present document, a JSON null included, must be an object
  const obj = (f: string): Record<string, unknown> | null => { const v = json(f); return v === undefined ? null : isObj(v) ? v : fail('layout'); };
  const doc = obj('settings.json'), known = obj('plugins/known_marketplaces.json'), reg = obj('plugins/installed_plugins.json');
  if (doc && doc['enabledPlugins'] !== undefined && !isObj(doc['enabledPlugins'])) fail('layout');
  const ep = doc && isObj(doc['enabledPlugins']) ? doc['enabledPlugins'] : null;
  const plugins = reg === null ? null : Object.hasOwn(reg, 'plugins') ? reg['plugins'] : reg;
  if (reg !== null && !isObj(plugins)) fail('layout'); // G6R-1: `plugins: null` too
  const m = known && Object.hasOwn(known, MARKETPLACE) ? known[MARKETPLACE] : undefined;
  if (m !== undefined && !isObj(m)) fail('layout');
  return {
    enabled: ep && Object.hasOwn(ep, PLUGIN_REF) ? ep[PLUGIN_REF] : undefined,
    installed: !!plugins && Object.hasOwn(plugins, PLUGIN_REF),
    marketplace: m === undefined ? 'absent' : namesDir(m, dir) ? 'ours' : 'foreign',
  };
}

/** `o.expect` is the current detection (Claude may have updated since install, D-P6-07); the dev CLI passes none. */
export async function uninstallPlugin(o: PluginOptions): Promise<PluginRemoval> {
  confine(o);
  const target = resolveTarget(path.join(o.configDir, 'settings.json'), o.bounds);
  const entry = readManifest(o.dataDir).find((e) => e.target === target && e.route === 'claude-plugin');
  if (!entry) return fail('not-installed');
  if (entry.profileKey !== undefined && entry.profileKey !== key(o.profileKey)) fail('ops'); // review M8
  const exe = bind(o.claude);
  if (o.expect && !isDeepStrictEqual(exe.id, o.expect)) fail('unverified');
  const bound = { exe, interp: interpreter(exe.path, o.path) };
  const dir = path.join(o.dataDir, 'integrations', 'claude-plugin', key(o.profileKey));
  const kept = (conflicts: string[]): PluginRemoval =>
    ({ result: 'unchanged', preHashRestored: false, residue: leftovers(o.configDir), conflicts: conflicts.map((pointer) => ({ pointer })) });

  const s0 = readFile(target), doc0 = parsed(s0);
  if (!doc0) return kept(['/']); // review L10: unreadable settings: nothing proven, nothing run
  const own = ownership(o.configDir, doc0, dir);
  if (own.conflicts.length) return kept(own.conflicts);
  const steps: string[][] = [];
  if (own.enabled || own.registered) steps.push(['plugin', 'uninstall', PLUGIN_REF, '-s', 'user']);
  if (own.marketplace) steps.push(['plugin', 'marketplace', 'remove', MARKETPLACE]);
  const ran = [];
  for (const args of steps) {
    if (!sameExe(bound, o.path)) fail('changed'); // every spawn rechecks the executable and interpreter (2b M7)
    ran.push(await cli(o, exe.path, args));
  }
  confine(o); // the CLI may have written anything under plugins/ (2b M6)
  const residue = leftovers(o.configDir);
  if (residue.length) {
    if (!ran.every(succeeded)) fail('cli');
    return { result: 'unchanged', preHashRestored: false, residue, conflicts: [] }; // entry kept: still ours, still exclusive
  }

  const s1 = readFile(target), doc1 = parsed(s1);
  const backupFile = entry.backup ? path.join(privateDirs(o.dataDir).backups, entry.backup) : null;
  const b = backupFile ? readFile(backupFile) : null;
  const drop = (r: PluginRemoval): PluginRemoval => {
    dropEntry(o.dataDir, entry.id);
    if (backupFile) rmSync(backupFile, { force: true });
    rmSync(dir, { recursive: true, force: true });
    return r;
  };
  const hash = (f: typeof s0) => (f ? createHash('sha256').update(f.bytes).digest('hex') : null);
  const backupDoc = entry.existed ? parsed(b) : {};
  // the CLI kept every foreign value, and nothing else changed the file while it ran (code review M1)
  const foreignKept = !!doc1 && isDeepStrictEqual(strip(doc1), strip(doc0));
  const restore = !entry.partial && foreignKept && (entry.state === 'applied'
    ? (hash(s0) ?? 'absent') === entry.postHash // design review M3: exactly what install left (tee and retention reverted first)
    : !!backupDoc && isDeepStrictEqual(strip(doc0), strip(backupDoc)));
  const usable = !entry.existed || (!!b && hash(b) === entry.preHash); // code review M3: else a conflict, never a lasting error
  if (restore && usable) {
    restoreFile(target, entry.existed ? b!.bytes : null, hash(s1), entry.preMode ?? s1?.mode ?? 0o600);
    return drop({ result: entry.existed ? 'restored' : 'removed', preHashRestored: true, residue: [], conflicts: [] });
  }
  // structural: the CLI's removal stands; a foreign change or an unusable backup is partial evidence (design review M6)
  if (entry.partial || !foreignKept || restore) {
    if (!entry.partial) {
      recordEntry(o.dataDir, { ...entry, partial: true });
      return { result: 'structural', preHashRestored: false, residue: [], conflicts: [{ pointer: '/' }] };
    }
    return drop({ result: 'structural', preHashRestored: false, residue: [], conflicts: [{ pointer: '/' }] }); // reported again, never restored
  }
  return drop({ result: 'structural', preHashRestored: hash(s1) === entry.preHash, residue: [], conflicts: [] });
}

// --- V1C-J-E1 (XAIBO-PROD-772; record M r2.1 section 3; security review J-E1): the Claude MCP plugin route -----------------------------
// A separate marketplace and plugin (xaibo-mcp@xaibo-mcp) whose .mcp.json starts the xaibo-mcp shim with the registration (a grant the
// caller created). Install: a pending 'prepare' entry (owned-file hashes, snapshot id) before anything is written; a private evidence
// snapshot (key names and hashes only, never bytes, M1); the plugin dir (never written over a file it did not record, H2); marketplace
// add; install; a strict effect check (the cached .mcp.json names our command and registration, M3); applied. Before every CLI step
// the config dir is re-confined and the owned files rechecked (M4), before every destructive one Xaibo's ownership too (P2). Removal
// never restores a Claude file (N1, D-C-12): the CLI's removal stands; residue naming the plugin keeps the entry; other residue and
// unknown-cause changes are reported from the snapshot; a durable 'cleanup' phase then deletes only files matching their hashes (P3).
// Grants, Connect wiring and offers are J-E2.

export const MCP_MARKETPLACE = 'xaibo-mcp';
const MCP_PLUGIN = 'xaibo-mcp';
export const MCP_PLUGIN_REF = MCP_PLUGIN + '@' + MCP_MARKETPLACE;
const MCP_ENABLED = '/enabledPlugins/' + MCP_PLUGIN_REF;
export const MCP_OWNERSHIP = 'marketplace:' + MCP_MARKETPLACE;
export type McpStep = 'before-entry' | 'written' | 'marketplace-add' | 'install' | 'uninstall' | 'marketplace-remove' | 'cleanup' | 'cleanup-file' | 'dispose';
export interface McpPluginRemoval {
  result: 'removed' | 'unchanged';
  /** Labels only: residue naming the plugin (entry kept) or, once removed, the D-C-12 set Xaibo never deletes. */
  residue: string[]; conflicts: { pointer: string }[];
  /** Files of Xaibo's plugin dir left in place: changed since recorded, or not Xaibo's. */
  kept: string[];
  /** Pointers (file#/key) that changed since the snapshot for an unknown cause; never values. */
  changes: string[];
  /** Removed results: whether the pre-install snapshot backed the report (review 4: missing evidence is never shown as "nothing"), and
   *  whether the lists were cut at MAX_REPORT (fix-check 2: then omitted counts what was cut). */
  evidence?: 'complete' | 'missing' | 'truncated';
  omitted?: number;
}

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
/** Xaibo's plugin dir: from the data dir and a validated profile key only, never from a stored path (H3). */
const mcpDir = (dataDir: string, profileKey: string) => path.join(dataDir, 'integrations', 'claude-mcp-plugin', key(profileKey));
/** A plugin ref naming the MCP plugin or its marketplace in either part (H1). */
const namesMcp = (ref: string) => { const i = ref.lastIndexOf('@'); return (i < 0 ? ref : ref.slice(0, i)) === MCP_PLUGIN || (i >= 0 && ref.slice(i + 1) === MCP_MARKETPLACE); };

function mcpContents(dataDir: string, registration: string): [string, string][] {
  const text = (v: unknown) => JSON.stringify(v, null, 2) + '\n';
  const description = 'Xaibo MCP server for this profile: read-only session tools over the local Xaibo service';
  return [
    [MCP_PLUGIN_FILES[0], text({ name: MCP_MARKETPLACE, owner: { name: 'Xaibo' }, plugins: [{ name: MCP_PLUGIN, source: './' + MCP_PLUGIN, description }] })],
    [MCP_PLUGIN_FILES[1], text({ name: MCP_PLUGIN, version: '1.0.0', description })],
    [MCP_PLUGIN_FILES[2], text({ mcpServers: { xaibo: mcpServer(dataDir, registration) } })],
  ];
}

/** The plugin dir's components are real directories of ours (no link) inside the data dir; false when the dir is absent (L4). */
function mcpDirOk(dataDir: string, dir: string): boolean {
  const integrations = path.join(dataDir, 'integrations');
  for (const p of [integrations, path.join(integrations, 'claude-mcp-plugin'), dir]) {
    let st;
    try { st = lstatSync(p); } catch { return false; }
    if (st.isSymbolicLink()) fail('symlink');
    if (!st.isDirectory() || (uid !== undefined && st.uid !== uid)) fail('private-dir');
  }
  if (!within(realpathSync(dir), realpathSync(dataDir))) fail('outside-root');
  return true;
}
/** Every non-directory entry under dir (links included, never followed), relative. */
function dirFiles(dir: string): string[] {
  const out: string[] = [];
  const stack = [''];
  let seen = 0;
  while (stack.length) {
    const rel = stack.pop()!;
    for (const name of readdirSync(path.join(dir, rel))) {
      if (++seen > MAX_WALK) fail('too-large');
      const r = rel ? rel + '/' + name : name;
      const st = lstatSync(path.join(dir, r));
      if (st.isDirectory()) stack.push(r); else out.push(r);
    }
  }
  return out.sort();
}
/** The SHA-256 of an owned file that is our own regular file; null when absent; 'other' for anything else. */
function ownedHash(dir: string, rel: string): string | null {
  try { lstatSync(path.join(dir, rel)); } catch { return null; }
  if (!ownRegular(path.join(dir, rel))) return 'other';
  try { const c = readFile(path.join(dir, rel)); return c ? sha(c.bytes) : null; } catch { return 'other'; }
}
/** [N3]: every owned file present and unchanged, no extra file; pointers of the ones that are not. */
function ownedConflicts(dataDir: string, dir: string, files: Record<string, string>): { pointer: string }[] {
  if (!mcpDirOk(dataDir, dir)) return MCP_PLUGIN_FILES.map((r) => ({ pointer: 'file:' + r }));
  const bad = new Set<string>();
  for (const r of MCP_PLUGIN_FILES) if (ownedHash(dir, r) !== files[r]) bad.add(r);
  for (const r of dirFiles(dir)) if (!(MCP_PLUGIN_FILES as readonly string[]).includes(r)) bad.add(r);
  return [...bad].sort().map((r) => ({ pointer: 'file:' + r }));
}
/** Writes the owned files into an empty (or absent) plugin dir, exclusively: nothing is ever written over (H2). */
function writeMcpPlugin(dataDir: string, dir: string, contents: [string, string][]) {
  privateDirs(dataDir);
  privateDir(path.dirname(dir));
  privateDir(dir);
  if (!mcpDirOk(dataDir, dir) || dirFiles(dir).length) fail('duplicate');
  for (const [rel, body] of contents) {
    privateDir(path.dirname(path.join(dir, rel)));
    writeFileSync(path.join(dir, rel), body, { mode: 0o600, flag: 'wx' });
  }
}

type JsonObj = Record<string, unknown>;
/** A config JSON document: null when absent; an object, else layout/invalid-json; unreadable, linked or oversized throws. */
function jsonDoc(configDir: string, f: string): JsonObj | null {
  const c = readFile(path.join(configDir, f));
  if (!c) return null;
  let v: unknown;
  try { v = JSON.parse(c.bytes.toString('utf8')); } catch { return fail('invalid-json'); }
  return isObj(v) ? v : fail('layout');
}
const tryDoc = (configDir: string, f: string): JsonObj | null | undefined => { try { return jsonDoc(configDir, f); } catch { return undefined; } };
const registryPlugins = (reg: JsonObj): unknown => (Object.hasOwn(reg, 'plugins') ? reg['plugins'] : reg);

/** Traces of the MCP plugin in the profile (any ref naming it, the marketplace in either registry); unreadable counts. */
function mcpLeftovers(configDir: string): string[] {
  const out: string[] = [];
  const s = tryDoc(configDir, 'settings.json'), known = tryDoc(configDir, 'plugins/known_marketplaces.json'), inst = tryDoc(configDir, 'plugins/installed_plugins.json');
  if (s === undefined) out.push('unreadable:settings.json');
  else if (s) {
    const ep = s['enabledPlugins'], ekm = s['extraKnownMarketplaces'];
    if (isObj(ep)) out.push(...Object.keys(ep).filter(namesMcp));
    if (isObj(ekm) && Object.hasOwn(ekm, MCP_MARKETPLACE)) out.push('settings-marketplace:' + MCP_MARKETPLACE);
  }
  if (known === undefined) out.push('unreadable:plugins/known_marketplaces.json');
  else if (known && Object.hasOwn(known, MCP_MARKETPLACE)) out.push(MCP_OWNERSHIP);
  if (inst === undefined) out.push('unreadable:plugins/installed_plugins.json');
  else if (inst) {
    const pl = registryPlugins(inst);
    if (!isObj(pl)) out.push('unreadable:plugins/installed_plugins.json');
    else out.push(...Object.keys(pl).filter(namesMcp).map((k) => 'installed:' + k));
  }
  return out;
}

/** Review 1: a marketplace record is ours only when its authoritative fields are: source.source 'directory', source.path and (when present)
 *  installLocation both our plugin dir after realpath. Any other value, or another absolute path there, is foreign. */
function exactlyOurs(m: unknown, dir: string): boolean {
  if (!isObj(m) || !isObj(m['source'])) return false;
  const src = m['source'], d = real(dir);
  const same = (p: unknown) => typeof p === 'string' && path.isAbsolute(p) && real(p) === d;
  if (src['source'] !== 'directory' || !same(src['path'])) return false;
  if (m['installLocation'] !== undefined && !same(m['installLocation'])) return false;
  return !some(m, (x) => path.isAbsolute(x) && real(x) !== d);
}

/** [P2]/H1: Xaibo's MCP plugin in this profile, from the files only: the enabled value true, the xaibo-mcp marketplace (both registries)
 *  naming our dir, no other ref naming the plugin or the marketplace; conflicts mean nothing may run. */
function mcpOwnership(configDir: string, dir: string) {
  const conflicts = new Set<string>();
  const s = tryDoc(configDir, 'settings.json'), known = tryDoc(configDir, 'plugins/known_marketplaces.json'), inst = tryDoc(configDir, 'plugins/installed_plugins.json');
  if (s === undefined || known === undefined || inst === undefined) conflicts.add(s === undefined ? '/' : MCP_OWNERSHIP);
  const ep = s ? s['enabledPlugins'] : undefined;
  if (ep !== undefined && !isObj(ep)) conflicts.add('/');
  const enabled = isObj(ep) && Object.hasOwn(ep, MCP_PLUGIN_REF);
  if (enabled && ep[MCP_PLUGIN_REF] !== true) conflicts.add(MCP_ENABLED); // FR-34: the owner changed it
  if (isObj(ep) && Object.keys(ep).some((k) => k !== MCP_PLUGIN_REF && namesMcp(k))) conflicts.add(MCP_OWNERSHIP);
  const ours = (m: unknown) => m === undefined || exactlyOurs(m, dir);
  const ekm = s ? s['extraKnownMarketplaces'] : undefined;
  const m1 = isObj(ekm) && Object.hasOwn(ekm, MCP_MARKETPLACE) ? ekm[MCP_MARKETPLACE] : undefined;
  const m2 = known && Object.hasOwn(known, MCP_MARKETPLACE) ? known[MCP_MARKETPLACE] : undefined;
  if (!ours(m1) || !ours(m2)) conflicts.add(MCP_OWNERSHIP);
  const pl = inst ? registryPlugins(inst) : {};
  if (!isObj(pl)) conflicts.add(MCP_OWNERSHIP);
  else if (Object.keys(pl).some((k) => k !== MCP_PLUGIN_REF && namesMcp(k))) conflicts.add(MCP_OWNERSHIP);
  return { enabled, marketplace: m1 !== undefined || m2 !== undefined, registered: isObj(pl) && Object.hasOwn(pl, MCP_PLUGIN_REF), conflicts: [...conflicts] };
}

/** M3: enabled true; the plugin registry holds it with every installPath inside plugins/cache whose .mcp.json is exactly ours; the
 *  marketplace registry entry an object naming our dir. Re-confined first; any failure is false. */
function mcpEffect(o: PluginOptions, dir: string, registration: string): boolean {
  try {
    confine(o);
    const s = jsonDoc(o.configDir, 'settings.json'), known = jsonDoc(o.configDir, 'plugins/known_marketplaces.json'), inst = jsonDoc(o.configDir, 'plugins/installed_plugins.json');
    const ep = s?.['enabledPlugins'];
    if (!isObj(ep) || ep[MCP_PLUGIN_REF] !== true) return false;
    if (known?.[MCP_MARKETPLACE] === undefined || !exactlyOurs(known[MCP_MARKETPLACE], dir)) return false;
    const pl = inst ? registryPlugins(inst) : null;
    const recs = isObj(pl) ? pl[MCP_PLUGIN_REF] : undefined;
    if (!Array.isArray(recs) || !recs.length) return false;
    const cache = realpathSync(path.join(o.configDir, 'plugins', 'cache'));
    const want = { mcpServers: { xaibo: mcpServer(o.dataDir, registration) } };
    for (const r of recs) {
      const p = isObj(r) ? r['installPath'] : undefined;
      if (typeof p !== 'string' || !path.isAbsolute(p)) return false;
      const at = realpathSync(p);
      if (!within(at, cache) || at === cache) return false;
      const c = readFile(path.join(at, '.mcp.json'));
      if (!c || !isDeepStrictEqual(JSON.parse(c.bytes.toString('utf8')) as unknown, want)) return false;
    }
    return true;
  } catch { return false; }
}

/** V1C-J-E2 (scope section 5): the read-only reconcile state of Xaibo's MCP plugin in a profile: connected (enabled true, registered, the
 *  marketplace exactly ours, no conflict), disconnected-externally (no trace: removal finishes it), else drifted; an unreadable file or a
 *  link throws. */
export function mcpPluginEvidence(configDir: string, dataDir: string, profileKey: string): 'connected' | 'drifted' | 'disconnected-externally' {
  // V1C-J-E2 (Codex review 1): confined first (no link anywhere in the config dir, plugins/ or backups/; all inside it), failing closed
  confine({ dataDir, profileKey, configDir, claude: '', bounds: { root: configDir, denied: [] }, path: '' });
  const left = mcpLeftovers(configDir);
  if (left.some((l) => l.startsWith('unreadable:'))) fail('unreadable');
  if (!left.length) return 'disconnected-externally';
  const own = mcpOwnership(configDir, mcpDir(dataDir, profileKey));
  return own.enabled && own.registered && own.marketplace && !own.conflicts.length ? 'connected' : 'drifted';
}
/** V1C-J-E2 (security review S7): the registration evidence for registered(): confined first (no link, everything inside the config dir),
 *  then connected and every cached .mcp.json naming exactly our command and this registration (the J-E1 effect reader). Read-only. */
export function mcpPluginRegistered(configDir: string, dataDir: string, profileKey: string, registration: string): 'yes' | 'drift' | 'unknown' {
  const o: PluginOptions = { dataDir, profileKey, configDir, claude: '', bounds: { root: configDir, denied: [] }, path: '' };
  try {
    if (mcpPluginEvidence(configDir, dataDir, profileKey) !== 'connected') return 'drift'; // confines first
  } catch { return 'unknown'; }
  return mcpEffect(o, mcpDir(dataDir, profileKey), registration) ? 'yes' : 'drift';
}

// [N6]/M1: evidence snapshot. For settings.json and both registries a hash per top-level key (and per child of the containers that hold
// plugin and marketplace refs); for .claude.json its hash, top-level key names and (b13) a hash per top-level key; the backups/ file
// names. Never a value or a byte.
const SNAP_FILES = ['settings.json', 'plugins/known_marketplaces.json', 'plugins/installed_plugins.json'] as const;
const EXPAND: Record<string, string[]> = { 'settings.json': ['enabledPlugins', 'extraKnownMarketplaces'], 'plugins/installed_plugins.json': ['plugins'], 'plugins/known_marketplaces.json': [] };
const CONTAINER = 'container';
const MAX_REPORT = 256;
interface Snapshot { v: 1; files: Record<string, Record<string, string> | null>; claude: { hash: string; keys: string[]; prints?: Record<string, string> } | null; backups: string[] }
const seg = (k: string) => '/' + k.replaceAll('~', '~0').replaceAll('/', '~1');
function prints(doc: JsonObj, expand: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (expand.includes(k) && isObj(v)) {
      out[seg(k)] = CONTAINER;
      for (const [c, x] of Object.entries(v)) out[seg(k) + seg(c)] = sha(JSON.stringify(x) ?? 'undefined');
    } else out[seg(k)] = sha(JSON.stringify(v) ?? 'undefined');
  }
  return out;
}
/** L3: every file readable and a supported layout, else a refusal. */
function snapshotOf(configDir: string): Snapshot {
  const files: Snapshot['files'] = {};
  for (const f of SNAP_FILES) { const d = jsonDoc(configDir, f); files[f] = d ? prints(d, EXPAND[f]!) : null; }
  const c = readFile(path.join(configDir, '.claude.json'));
  let claude: Snapshot['claude'] = null;
  if (c) {
    let v: unknown;
    try { v = JSON.parse(c.bytes.toString('utf8')); } catch { return fail('invalid-json'); }
    if (!isObj(v)) fail('layout');
    claude = { hash: sha(c.bytes), keys: Object.keys(v as JsonObj).sort(), prints: prints(v as JsonObj, []) };
  }
  let backups: string[] = [];
  try { backups = readdirSync(path.join(configDir, 'backups')).sort().slice(0, 1000); } catch { /* none */ }
  return { v: 1, files, claude, backups };
}
const readSnapshot = (dataDir: string, id: string): Snapshot | null => {
  try { const c = readFile(path.join(privateDirs(dataDir).backups, id)); return c ? JSON.parse(c.bytes.toString('utf8')) as Snapshot : null; } catch { return null; }
};
/** The pointers the route itself owns (review 6): never residue nor a change; the ownership check decides about them. */
const ROUTE_OWNED: Record<string, string[]> = {
  'settings.json': [seg('enabledPlugins') + seg(MCP_PLUGIN_REF), seg('extraKnownMarketplaces') + seg(MCP_MARKETPLACE)],
  'plugins/known_marketplaces.json': [seg(MCP_MARKETPLACE)],
  'plugins/installed_plugins.json': [seg('plugins') + seg(MCP_PLUGIN_REF), seg(MCP_PLUGIN_REF)],
};
/** D-C-12 structures the CLI creates and leaves: residue when they appear, never a change. */
const STRUCTURAL: Record<string, string[]> = {
  'settings.json': [seg('enabledPlugins'), seg('extraKnownMarketplaces')],
  'plugins/known_marketplaces.json': [],
  'plugins/installed_plugins.json': [seg('version'), seg('plugins')],
};
type Evidence = NonNullable<ManifestEntry['report']>;
/** Fix-check 1: a label never exceeds the entry schema's 512 characters: a longer one keeps a prefix and a SHA-256 suffix. */
const label = (p: string) => (p.length <= 512 ? p : p.slice(0, 480) + '…#' + sha(p).slice(0, 16));
/** Fix-check 2: at most MAX_REPORT labels per list; what is cut is counted and the report says truncated, never complete. */
function capped(ev: Evidence): Evidence {
  const residue = ev.residue.map(label), changes = ev.changes.map(label);
  const omitted = (ev.omitted ?? 0) + Math.max(0, residue.length - MAX_REPORT) + Math.max(0, changes.length - MAX_REPORT); // idempotent
  if (!omitted) return { residue, changes, evidence: ev.evidence };
  return { residue: residue.slice(0, MAX_REPORT), changes: changes.slice(0, MAX_REPORT), evidence: ev.evidence === 'missing' ? 'missing' : 'truncated', omitted };
}
/** Non-naming residue (D-C-12: created files and structures, the .claude.json key the install added, the plugin cache, new backups) and
 *  changes of unknown cause (every other pointer that differs, created files compared key by key); the route-owned pointers are the
 *  ownership check's. claudeKey: the one .claude.json key the install added (others are changes); unknown (a pending entry): all residue. */
function evidence(o: PluginOptions, pre: Snapshot | null, claudeKey?: string): Evidence {
  const residue: string[] = [], changes: string[] = [];
  if (!pre) return { residue, changes, evidence: 'missing' }; // review 4: never reported as "nothing"
  let now: Snapshot;
  try { now = snapshotOf(o.configDir); } catch { return { residue, changes: ['unreadable'], evidence: 'complete' }; }
  for (const f of SNAP_FILES) {
    const a0 = pre.files[f] ?? null, b0 = now.files[f] ?? null;
    if (a0 === null && b0 !== null) residue.push(f);
    if (a0 !== null && b0 === null) { changes.push(f); continue; }
    if (!b0) continue;
    const a = a0 ?? {}, b = b0;
    for (const p of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      if (a[p] === b[p] || ROUTE_OWNED[f]!.includes(p)) continue;
      (a[p] === undefined && STRUCTURAL[f]!.includes(p) ? residue : changes).push(f + '#' + p);
    }
  }
  if (!pre.claude && now.claude) residue.push('.claude.json');
  else if (pre.claude && !now.claude) changes.push('.claude.json');
  else if (pre.claude && now.claude) {
    const added = now.claude.keys.filter((k) => !pre.claude!.keys.includes(k)), gone = pre.claude.keys.filter((k) => !now.claude!.keys.includes(k));
    for (const k of added) (claudeKey === undefined || k === claudeKey ? residue : changes).push('.claude.json#' + seg(k));
    changes.push(...gone.map((k) => '.claude.json#' + seg(k)));
    // b13: an existing key whose value changed, by pointer (a snapshot without per-key hashes reports the file); the added key is residue
    const p0 = pre.claude.prints, p1 = now.claude.prints;
    const changed = p0 && p1 ? pre.claude.keys.filter((k) => now.claude!.keys.includes(k) && p0[seg(k)] !== p1[seg(k)]) : [];
    changes.push(...changed.map((k) => '.claude.json#' + seg(k)));
    // L3: reported, never blocking; GC-1 review 3: a snapshot without per-key hashes cannot attribute a change next to an added key: report the file
    if (!changed.length && pre.claude.hash !== now.claude.hash && (!(p0 && p1) || (!added.length && !gone.length))) changes.push('.claude.json');
  }
  try { lstatSync(path.join(o.configDir, 'plugins', 'cache', MCP_MARKETPLACE)); residue.push('plugins/cache'); } catch { /* none */ }
  if (now.backups.some((n) => !pre.backups.includes(n))) residue.push('backups');
  return { residue, changes, evidence: 'complete' };
}

/** One MCP plugin entry per profile; no trace of it (or a foreign one with its names) in the profile; no file in its plugin dir. */
function freeMcp(o: PluginOptions, target: string, dir: string) {
  if (readManifest(o.dataDir).some((e) => e.target === target && e.route === 'claude-mcp-plugin')) fail('duplicate');
  const left = mcpLeftovers(o.configDir);
  if (left.some((l) => l.startsWith('unreadable:'))) fail('unreadable');
  if (left.length) fail('duplicate');
  if (mcpDirOk(o.dataDir, dir) && dirFiles(dir).length) fail('duplicate'); // H2: never rebuilt over an unrecorded file
}

/** Nothing runs and nothing is written; refusals are ConfigErrors. */
export function previewMcpPlugin(o: PluginOptions): PluginPreview {
  confine(o);
  if (inRepository(o.configDir)) fail('repository'); // [N5]
  const target = resolveTarget(path.join(o.configDir, 'settings.json'), o.bounds);
  const dir = mcpDir(o.dataDir, o.profileKey);
  freeMcp(o, target, dir);
  snapshotOf(o.configDir); // L3
  const exe = bind(o.claude);
  if (o.expect && !isDeepStrictEqual(exe.id, o.expect)) fail('unverified');
  return {
    target, settings: settingsId(readFile(target)), exe, interp: interpreter(exe.path, o.path),
    argv: [['plugin', 'marketplace', 'add', dir], ['plugin', 'install', MCP_PLUGIN_REF, '-s', 'user'], ['plugin', 'marketplace', 'remove', MCP_MARKETPLACE]],
  };
}

/** The caller holds the external writer lock and has created the (empty) grant named by registration (J-E2). */
export async function installMcpPlugin(o: PluginOptions, confirmed: PluginPreview, registration: string): Promise<ManifestEntry> {
  if (typeof registration !== 'string' || !UUID.test(registration)) fail('ops');
  confine(o);
  if (inRepository(o.configDir)) fail('repository');
  const target = resolveTarget(path.join(o.configDir, 'settings.json'), o.bounds);
  if (target !== confirmed.target) fail('changed');
  const dir = mcpDir(o.dataDir, o.profileKey);
  if (dir !== confirmed.argv[0]![3]) fail('changed');
  freeMcp(o, target, dir);
  if (!ownRegular(mcpCommand(o.dataDir))) fail('shim-missing');
  const cur = readFile(target);
  if (!sameSettings(settingsId(cur), confirmed.settings) || !sameExe(confirmed, o.path)) fail('changed');
  const contents = mcpContents(o.dataDir, registration);
  const snap = snapshotOf(o.configDir);
  const snapId = randomUUID() + '.bak';
  const entry: ManifestEntry = {
    id: randomUUID(), target, route: 'claude-mcp-plugin', state: 'pending', existed: !!cur, preHash: confirmed.settings?.hash ?? null, postHash: '',
    owned: [], created: [], backup: null, at: new Date().toISOString(), phase: 'prepare', exe: { path: confirmed.exe.path, id: confirmed.exe.id },
    profileKey: key(o.profileKey), registration, files: Object.fromEntries(contents.map(([r, b]) => [r, sha(b)])), snapshots: [snapId],
  };
  checkEntry(entry);
  o.afterStep?.('before-entry');
  recordEntry(o.dataDir, entry); // [N8]: pending before anything is written
  writeFileSync(path.join(privateDirs(o.dataDir).backups, snapId), JSON.stringify(snap) + '\n', { mode: 0o600, flag: 'wx' });
  writeMcpPlugin(o.dataDir, dir, contents);
  o.afterStep?.('written');
  /** M4/[N4]: before every CLI step the tree is re-confined, the owned files rechecked and the executable unchanged. */
  // review 2: and Xaibo's registry ownership (marketplace exactly ours, no foreign name) before every step and the effect check
  const guard = () => {
    confine(o);
    if (ownedConflicts(o.dataDir, dir, entry.files!).length || mcpOwnership(o.configDir, dir).conflicts.length || !sameExe(confirmed, o.path)) fail('changed');
  };
  const run1 = async (args: string[]) => succeeded(await cli(o, confirmed.exe.path, args));
  guard();
  recordEntry(o.dataDir, { ...entry, phase: 'marketplace' });
  let ok = await run1(confirmed.argv[0]!);
  o.afterStep?.('marketplace-add');
  if (ok) {
    guard();
    recordEntry(o.dataDir, { ...entry, phase: 'install' });
    ok = await run1(confirmed.argv[1]!);
    o.afterStep?.('install');
    guard();
    ok = ok && mcpEffect(o, dir, registration);
  }
  if (!ok) {
    guard(); // [P2]: the compensation is destructive too
    await run1(confirmed.argv[2]!); // a failed step may still have changed the profile
    let clean = false;
    try { confine(o); clean = !mcpLeftovers(o.configDir).length; } catch { /* kept: unconfined or unreadable */ }
    if (clean) mcpCleanup(o, { ...entry, phase: 'install' }, dir, evidence(o, snap));
    fail('cli');
  }
  // review 5: the unrelated changes seen during the install are kept (pointers only); the one .claude.json key it added is recorded
  let claudeKey: string | undefined, seen: string[];
  try {
    const now = snapshotOf(o.configDir);
    const added = now.claude ? now.claude.keys.filter((k) => !(snap.claude?.keys ?? []).includes(k)) : [];
    if (snap.claude && added.length === 1) claudeKey = added[0];
    seen = evidence(o, snap, claudeKey ?? '').changes.map(label);
  } catch { seen = ['unreadable']; }
  const cut = Math.max(0, seen.length - MAX_REPORT);
  const applied: ManifestEntry = {
    ...entry, state: 'applied', phase: 'install', postHash: hashOf(target) ?? 'absent', changes: seen.slice(0, MAX_REPORT),
    ...(cut ? { changesOmitted: cut } : {}), ...(claudeKey !== undefined && claudeKey.length <= 256 ? { claudeKey } : {}),
  };
  checkEntry(applied); // fix-check 1: never persist an entry its own removal would refuse
  recordEntry(o.dataDir, applied);
  return applied;
}

/** [P3]: durable 'cleanup' phase, then each owned file deleted only while it matches its recorded hash (absent allowed), empty dirs
 *  removed (never recursively, H2), changed or extra files kept; then the snapshots and the record. No CLI call. */
function mcpCleanup(o: PluginOptions, entry: ManifestEntry, dir: string, report: Evidence): string[] {
  // review 4: the final report is persisted with the phase, before any snapshot is deleted
  if (entry.phase !== 'cleanup') {
    entry = { ...entry, phase: 'cleanup', report: capped(report) };
    checkEntry(entry); // fix-check 1: the persisted report fits the schema
    recordEntry(o.dataDir, entry);
  }
  o.afterStep?.('cleanup');
  const kept: string[] = [];
  if (mcpDirOk(o.dataDir, dir)) {
    for (const r of MCP_PLUGIN_FILES) {
      for (let p = path.dirname(r); p !== '.'; p = path.dirname(p)) { try { if (lstatSync(path.join(dir, p)).isSymbolicLink()) fail('symlink'); } catch (e) { if (e instanceof ConfigError) throw e; } }
      const h = ownedHash(dir, r);
      if (h === null) continue;
      if (h !== entry.files![r]) { kept.push(r); continue; }
      unlinkSync(path.join(dir, r));
      o.afterStep?.('cleanup-file');
    }
    for (const r of dirFiles(dir)) if (!kept.includes(r)) kept.push(r);
    for (const d of ['xaibo-mcp/.claude-plugin', 'xaibo-mcp', '.claude-plugin', '']) {
      try { rmdirSync(path.join(dir, d)); } catch { /* not empty, or absent */ }
    }
  }
  const backups = privateDirs(o.dataDir).backups;
  for (const id of entry.snapshots ?? []) { try { unlinkSync(path.join(backups, id)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; } }
  o.afterStep?.('dispose');
  dropEntry(o.dataDir, entry.id);
  return kept.sort();
}

/** o.expect is the current detection; the grant is revoked by the caller first (J-E2). */
export async function uninstallMcpPlugin(o: PluginOptions): Promise<McpPluginRemoval> {
  confine(o);
  const target = resolveTarget(path.join(o.configDir, 'settings.json'), o.bounds);
  const entry = readManifest(o.dataDir).find((e) => e.target === target && e.route === 'claude-mcp-plugin');
  if (!entry) return fail('not-installed');
  checkEntry(entry); // H3: a tampered entry touches nothing
  if (entry.profileKey !== key(o.profileKey)) fail('ops');
  const dir = mcpDir(o.dataDir, o.profileKey); // equal to the entry's, checked above
  const snap = readSnapshot(o.dataDir, entry.snapshots![0] ?? '');
  if (entry.phase === 'cleanup') { // resumed without any CLI call, with the report persisted when the phase began
    const ev: Evidence = entry.report ?? { residue: [], changes: [], evidence: 'missing' };
    return { result: 'removed', ...ev, conflicts: [], kept: mcpCleanup(o, entry, dir, ev) };
  }
  const left = mcpLeftovers(o.configDir); // once, after the opening confine (no await since)
  // review 3: a prepare entry never runs a CLI step (no CLI step had started); any trace of the plugin beside it is kept for review
  if (entry.phase === 'prepare' && left.length) return { result: 'unchanged', residue: left, conflicts: [{ pointer: MCP_OWNERSHIP }], kept: [], changes: [] };
  // R-b1-1: no Claude trace left (removed through Claude itself): no CLI step can run, so cleanup goes ahead without one, before the
  // owned-file check (which guards CLI steps only); a missing plugin dir is fine and a changed or extra owned file is kept and reported.
  // A prepare entry without traces is cleaned up the same way.
  if (entry.phase === 'prepare' || !left.length) {
    const ev = capped(evidence(o, snap, entry.claudeKey));
    return { result: 'removed', ...ev, conflicts: [], kept: mcpCleanup(o, entry, dir, ev) };
  }
  const unchanged = (conflicts: { pointer: string }[]): McpPluginRemoval => ({ result: 'unchanged', residue: mcpLeftovers(o.configDir), conflicts, kept: [], changes: [] });
  /** [N3]/[P2]: owned files and ownership, before every destructive step. */
  const check = () => {
    confine(o);
    const bad = ownedConflicts(o.dataDir, dir, entry.files!);
    return bad.length ? bad : mcpOwnership(o.configDir, dir).conflicts.map((pointer) => ({ pointer }));
  };
  let bad = check();
  if (bad.length) return unchanged(bad);
  const own = mcpOwnership(o.configDir, dir);
  const steps: [string[], McpStep][] = [];
  if (own.enabled || own.registered) steps.push([['plugin', 'uninstall', MCP_PLUGIN_REF, '-s', 'user'], 'uninstall']);
  if (own.marketplace) steps.push([['plugin', 'marketplace', 'remove', MCP_MARKETPLACE], 'marketplace-remove']);
  // V1C-J-E2 (security review S4): the executable is bound only when a CLI step will run (nothing left: no Claude needed)
  let bound: { exe: Bound; interp: Bound | null } | null = null;
  if (steps.length) {
    if (!o.claude || !o.path) fail('unverified');
    const exe = bind(o.claude);
    if (o.expect && !isDeepStrictEqual(exe.id, o.expect)) fail('unverified');
    bound = { exe, interp: interpreter(exe.path, o.path) };
  }
  const ran = [];
  for (const [i, [args, name]] of steps.entries()) {
    if (i > 0) { bad = check(); if (bad.length) return unchanged(bad); }
    if (!sameExe(bound!, o.path)) fail('changed');
    ran.push(await cli(o, bound!.exe.path, args));
    o.afterStep?.(name);
  }
  confine(o); // after the last step
  const residue = mcpLeftovers(o.configDir);
  if (residue.length) {
    if (!ran.every(succeeded)) fail('cli');
    return { result: 'unchanged', residue, conflicts: [], kept: [], changes: [] }; // entry kept: still ours, still exclusive
  }
  const ev = capped(evidence(o, snap, entry.claudeKey));
  return { result: 'removed', ...ev, conflicts: [], kept: mcpCleanup(o, entry, dir, ev) };
}

// --- statusLine tee (P3-T14; S-31, FR-45, EC-28, Q3-7) -------------------------------------------------------------

export interface TeeOptions {
  dataDir: string; profileKey: string;
  /** The profile's Claude config dir, inside `bounds`. */
  configDir: string;
  bounds: Bounds;
}
// Any Xaibo statusLine tee, whatever its data dir or quoting.
const TEE = /xaibo-statusline['"]?(\s|$)/;

/** The FR-32 plan for the claude-tee route: an existing command statusLine keeps every key but its command (padding,
 *  refreshInterval; the replaced command is the original the tee runs, kept in the manifest), an absent one is added.
 *  A second install, a statusLine already running a tee or one that is not a command statusLine is refused. */
export function teePlan(o: TeeOptions): Plan {
  const target = resolveTarget(path.join(o.configDir, 'settings.json'), o.bounds);
  if (readManifest(o.dataDir).some((e) => e.target === target && e.route === 'claude-tee')) fail('duplicate');
  let command = '';
  try { command = teeCommand(o.dataDir, key(o.profileKey)); } catch (e) { if (e instanceof ConfigError) throw e; fail('ops'); } // review L6
  const cur = readFile(target);
  let doc: unknown = {};
  if (cur) { try { doc = JSON.parse(cur.bytes.toString('utf8')); } catch { fail('invalid-json'); } }
  const s = isObj(doc) && Object.hasOwn(doc, 'statusLine') ? doc['statusLine'] : undefined;
  let ops: Op[];
  if (s === undefined) ops = [{ op: 'set', pointer: '/statusLine', value: { type: 'command', command } }];
  else if (isObj(s) && s['type'] === 'command' && typeof s['command'] === 'string') {
    if (TEE.test(s['command'])) fail('duplicate');
    ops = [{ op: 'set', pointer: '/statusLine/command', value: command }];
  } else return fail('statusline');
  return plan(target, 'claude-tee', ops, o.bounds);
}

/** Installs the tee (deployed first with deployShim); revert is the engine's (byte-identical, or conflicts kept).
 *  `preview`: the exact teePlan the owner confirmed, so an edit since then aborts with `changed` (G3a-2, EC-48). */
export function installTee(o: TeeOptions, preview?: Plan): ManifestEntry {
  if (!ownRegular(path.join(o.dataDir, 'integrations', 'bin', STATUSLINE_BIN))) fail('shim-missing');
  return apply(preview ?? teePlan(o), { dataDir: o.dataDir, bounds: o.bounds });
}
