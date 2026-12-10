// FR-32 safe config transactions (P3-T01, EC-48; FR-34 engine; PRD §7.6). A change is a list of Xaibo-owned ops on one
// JSON agent config: `set` a pointer, or `append` to an array. plan() reads (no symlinks, regular file, own uid),
// parses (JSON only; BOM refused; object root), refuses `prompt`/`agent` hook types and non-async Claude command
// hooks other than Stop (S3/S4), and returns the new text, a diff that never shows replaced foreign values, and the
// pre-hash. apply() re-confines the target, rechecks file identity and hash, writes a private backup, records a pending
// manifest entry, writes a same-dir temp file (O_EXCL, original mode), fsyncs, renames, self-checks and restores the
// backup on failure. revert(): unchanged post-hash → backup bytes (verified against the pre-hash) or removal of a file
// Xaibo created; otherwise only still-unchanged owned values are removed (foreign values they replaced come back),
// changed ones are conflicts and stay. Confinement to `bounds.root` and the real-root denylist are enforced here, so
// every caller gets them. Errors carry fixed codes, never file content.
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, unlinkSync,
} from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isObj } from '../../shared/ipc.ts';
import { atomicWrite, fsyncDir, privateDir, writeExclusive } from '../fs-private.ts';
import { codexOtelRevert, type CodexOtelEdit } from './toml-otel.ts';
import { codexNotifyRevert, isArgv, isWrapperArgv } from './toml-notify.ts';
import { codexMcpRevert, mcpCommandOk, REG_PLACEHOLDER } from './toml-mcp.ts';
import { dropGrant } from '../mcp-grants.ts';
import { isProfileKey, UUID } from '../../shared/hook-protocol.ts';
import { removeRegistration } from '../receivers/registrations.ts';

// XAIBO-PROD-589 (P6-T09a slice B, D-P6-18): report-setup, one fixed route for every report-v1 agent's declared reportSetup
// XAIBO-PROD-730 (V1B-T04a): claude-otel (settings.json env keys) and codex-otel (config.toml text block, toml-otel.ts)
// XAIBO-PROD-736 (V1B-T06a): codex-notify (config.toml root notify, toml-notify.ts): the wrapper argv [shim, profile key]; the original
// notifier argv is the owned old value, read later by the notify runtime (T06b); a revert records it in notify-retired.json
// V1C-T09a (XAIBO-PROD-762, record G): codex-mcp (config.toml [mcp_servers.xaibo] block, toml-mcp.ts): the entry's registration is the MCP grant
// it names; revert() revokes that grant first, for every caller
const ROUTES = ['claude-plugin', 'claude-settings-fallback', 'claude-tee', 'codex-hooks', 'agy-hooks', 'claude-retention', 'report-setup', 'claude-otel', 'codex-otel', 'codex-notify', 'codex-mcp', 'agy-mcp', 'claude-mcp-plugin'] as const;
export type Route = (typeof ROUTES)[number];
/** The OTel routes: each entry names the otlp registration it provisioned, and its file holds a token (written owner-only). */
export const OTEL_ROUTES: ReadonlySet<Route> = new Set<Route>(['claude-otel', 'codex-otel']);
/** Routes whose entry names an MCP grant (revoked first by revert). */
// V1C-J-E2: claude-mcp-plugin too (revoke-first removal and cleanup, sweepMcp keeps its registration); apply()/revert() still refuse it
export const MCP_ROUTES: ReadonlySet<string> = new Set<Route>(['codex-mcp', 'agy-mcp', 'claude-mcp-plugin']);
/** P6-T02 (EC-73, FR-33): the retention offer's target value. */
export const RETENTION_DAYS = 45;
export type Op = { op: 'set' | 'append'; pointer: string; value: unknown };
/** Realpaths: every target must resolve inside `root` and outside every `denied` root. */
export interface Bounds { root: string; denied: string[] }
export type Code =
  | 'invalid-json' | 'bom' | 'not-object' | 'symlink' | 'not-regular' | 'too-large' | 'unreadable' | 'not-owner'
  | 'parent-missing' | 'outside-root' | 'denied-root' | 'pointer' | 'ops' | 'forbidden-hook-type' | 'async-required'
  | 'changed' | 'self-check' | 'private-dir' | 'manifest' | 'backup'
  // P3-T05 (claude-plugin route, EC-09): one install per profile; plugin and settings fallback exclude each other.
  | 'duplicate' | 'exclusive' | 'not-installed' | 'cli' | 'shim-missing' | 'route'
  // P3-T14 (claude-tee): an existing statusLine that is not a command statusLine cannot be teed.
  | 'statusline'
  // Gate 6 G6A-1 (D-P6-08): a Claude plugin registry or settings file in a layout Xaibo does not support (never "removed").
  | 'layout'
  // P6-T02 (EC-73): the claude-retention route only raises cleanupPeriodDays to 45 over an absent or lower readable value.
  | 'retention'
  // P6-T03 part 2a (config/lock.ts): another writer holds the operation lock; its holder is gone (never taken over).
  // XAIBO-PROD-612: lock-unknown, Xaibo can't verify the holder (never taken over, never clearable).
  | 'busy' | 'stale-lock' | 'lock-unknown'
  // P6-T03 part 2b: the claude executable or its interpreter is not the detected one, or cannot be resolved.
  | 'unverified'
  // XAIBO-PROD-730 (V1B-T04a): a config.toml smol-toml cannot parse (message never echoed); an existing exporter the owner did not
  // explicitly choose to replace (EC-30)
  | 'invalid-toml' | 'existing'
  // V1C-T09a (record G r4 sections 1, 7): a profile folder inside a repository (EC-37); an MCP grant whose revocation did not persist
  | 'repository' | 'grant';
export class ConfigError extends Error {
  readonly code: Code;
  constructor(code: Code) {
    super(`config transaction refused: ${code}`);
    this.code = code;
  }
}

export interface Owned { pointer: string; value: unknown; old?: unknown }
/** codex-otel: Xaibo's marker block, the owner's lines it commented out, and what it added before the block. */
interface TextOwned { block: string; kept: string[]; prefix: string }
export interface DiffLine { pointer: string; new: unknown; replaced?: { type: string; sha256: string } }
export interface Plan {
  target: string; route: Route; existed: boolean; preHash: string | null; dev: number | null; ino: number | null;
  mode: number; base: object; after: string; diff: DiffLine[]; owned: Owned[]; created: string[];
  /** XAIBO-PROD-730: codex-otel's text edit; the mode written when it differs from `mode` (otel routes: owner-only). */
  text?: TextOwned; writeMode?: number;
}
export interface ManifestEntry {
  id: string; target: string; route: Route; state: 'pending' | 'applied'; existed: boolean; preHash: string | null;
  postHash: string; owned: Owned[]; created: string[]; backup: string | null; at: string;
  /** Set by a structural revert that left conflicts: the backup no longer matches what may be restored. */
  partial?: true;
  /** codex-hooks (P3-T06): the last observed fingerprint of Xaibo's declarations and the time it was first seen. */
  seen?: { hash: string; since: number };
  /** claude-plugin (P6-T03 part 2b): the last CLI step started (a lower bound: a crash may follow a step that succeeded) and
   *  the executable the CLI ran as. Never logged, never on the wire. */
  phase?: 'marketplace' | 'install' | 'prepare' | 'cleanup';
  exe?: { path: string; id: { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number } };
  /** claude-plugin (part 2c): the profile key the plugin copy was written for, and settings.json's mode before install. */
  profileKey?: string;
  preMode?: number;
  /** XAIBO-PROD-730 (otel routes): the otlp registration this entry provisioned; codex-otel's text edit. */
  registration?: string;
  text?: TextOwned;
  /** V1C-J-E1 (claude-mcp-plugin, record M r2.1 [N3]/[N6]): the SHA-256 of each owned file of Xaibo's plugin dir, and the ids of the private
   *  evidence snapshots (BACKUP_NAME, in the backups dir; key names and hashes only, never bytes). */
  files?: Record<string, string>;
  snapshots?: string[];
  /** Review 5: the pointers of unrelated changes seen during the install (never values); review 6: the one .claude.json key it added. */
  changes?: string[];
  /** Fix-check 2: how many change pointers did not fit in changes. */
  changesOmitted?: number;
  claudeKey?: string;
  /** Review 4: the removal report, persisted when the cleanup phase begins (labels and pointers only). */
  report?: { residue: string[]; changes: string[]; evidence: 'complete' | 'missing' | 'truncated'; omitted?: number };
}
export interface RevertResult { result: 'restored' | 'removed' | 'structural' | 'unchanged'; conflicts: Array<{ pointer: string }> }

const MAX_BYTES = 4 << 20;
const NEW_FILE_MODE = 0o600;
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_HOOK_TYPES = new Set(['prompt', 'agent']);
const SYNC_CLAUDE_EVENTS = new Set(['Stop']); // S3 decision: Stop synchronous, every other event async
export const BACKUP_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.bak$/;
const INDEX = /^(0|[1-9]\d*)$/;
/** Design r1 (file mode): a file holding a token is written without group/other bits; the owner bits stay. */
const tight = (mode: number) => mode & ~0o077;
/** Review L4: an otel route's replaced value may be the owner's exporter credential, so its tag is keyed per process (stable across
 *  previews, never checkable offline); other routes keep the plain hash. */
const DIFF_KEY = randomBytes(32);
const replacedOf = (old: unknown, keyed = false) => {
  const s = JSON.stringify(old) ?? 'undefined';
  return { type: Array.isArray(old) ? 'array' : old === null ? 'null' : typeof old, sha256: (keyed ? createHmac('sha256', DIFF_KEY).update(s).digest('hex') : sha256(s)).slice(0, 12) };
};

const fail = (code: Code): never => { throw new ConfigError(code); };
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const uid = () => process.getuid?.();

export function within(p: string, root: string): boolean {
  const rel = path.relative(root, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

// --- files ---------------------------------------------------------------------------------------------------

/**
 * The target's realpath (real parent + basename), confined to bounds. The denylist is checked first; a missing parent
 * is refused (agent config dirs are never created here). The file itself may still be a symlink: reads refuse it.
 */
export function resolveTarget(target: string, bounds: Bounds): string {
  if (!path.isAbsolute(target)) fail('outside-root');
  const dir = path.dirname(target);
  let anc = dir;
  while (!exists(anc)) anc = path.dirname(anc);
  const resolved = path.join(realpathSync.native(anc), path.relative(anc, dir), path.basename(target));
  if (bounds.denied.some((d) => within(resolved, d))) fail('denied-root');
  if (!within(resolved, bounds.root)) fail('outside-root');
  if (anc !== dir) fail('parent-missing');
  return resolved;
}

function exists(p: string): boolean {
  try { lstatSync(p); return true; } catch { return false; }
}

interface FileState { bytes: Buffer; dev: number; ino: number; mode: number }

/** null = absent. Never follows a symlink, never blocks on a FIFO, bounded, own uid only. */
export function readFile(file: string): FileState | null {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    return fail(code === 'ELOOP' ? 'symlink' : 'unreadable');
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) fail('not-regular');
    if (uid() !== undefined && st.uid !== uid()) fail('not-owner');
    if (st.size > MAX_BYTES) fail('too-large');
    const buf = Buffer.alloc(MAX_BYTES + 1); // bounded even if the file grows after fstat
    let n = 0;
    for (let r = 1; r > 0 && n < buf.length; n += r) r = readSync(fd, buf, n, buf.length - n, null);
    if (n > MAX_BYTES) fail('too-large');
    return { bytes: buf.subarray(0, n), dev: st.dev, ino: st.ino, mode: st.mode & 0o7777 };
  } finally {
    closeSync(fd);
  }
}

function removeFile(file: string) {
  unlinkSync(file);
  fsyncDir(path.dirname(file));
}

/** <dataDir>/integrations and its backups/: 0700, own uid, never a symlink. */
export function privateDirs(dataDir: string) {
  const integrations = path.join(dataDir, 'integrations');
  const backups = path.join(integrations, 'backups');
  for (const d of [integrations, backups]) privateDir(d, () => fail('private-dir'));
  return { manifest: path.join(integrations, 'manifest.json'), backups };
}

// --- JSON documents ------------------------------------------------------------------------------------------

interface Style { indent: string; eol: string; trailing: boolean }
const DEFAULT_STYLE: Style = { indent: '  ', eol: '\n', trailing: true };

/** `empty` (V1C-J-C1, record L: agy-mcp only): a 0-byte file is the empty document, as agy keeps it before its first add. */
function decode(bytes: Buffer, empty = false): { doc: Record<string, unknown>; style: Style } {
  if (empty && bytes.length === 0) return { doc: {}, style: DEFAULT_STYLE };
  const text = bytes.toString('utf8');
  if (text.startsWith('﻿')) fail('bom');
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { return fail('invalid-json'); } // V8's message can quote content
  if (!isObj(doc)) fail('not-object');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  // ponytail: re-serialization keeps indent/EOL/trailing newline (Q3-3), not inline layout; numbers beyond float64
  // precision would be rounded. Text-splice edits if Gate 6 round-trip tests need them.
  return { doc: doc as Record<string, unknown>, style: { indent: /^([ \t]+)\S/m.exec(text)?.[1] ?? '', eol, trailing: /\n$/.test(text) } };
}

function encode(doc: unknown, s: Style): string {
  const text = JSON.stringify(doc, null, s.indent);
  return (s.eol === '\n' ? text : text.replaceAll('\n', s.eol)) + (s.trailing ? s.eol : '');
}

export function segments(pointer: string): string[] {
  if (typeof pointer !== 'string' || !pointer.startsWith('/')) fail('pointer');
  const segs = pointer.slice(1).split('/').map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'));
  if (segs.some((s) => s === '' || s === '-' || FORBIDDEN_SEGMENTS.has(s))) fail('pointer');
  return segs;
}
const join = (segs: string[]) => segs.map((s) => `/${s.replaceAll('~', '~0').replaceAll('/', '~1')}`).join('');

function child(node: unknown, key: string): unknown {
  if (Array.isArray(node)) return INDEX.test(key) ? node[Number(key)] : undefined;
  return isObj(node) && Object.hasOwn(node, key) ? node[key] : undefined;
}
const get = (doc: unknown, segs: string[]) => segs.reduce<unknown>((n, k) => child(n, k), doc);

/** The parent container of `segs`, creating missing objects (recorded in `created`). */
function parentFor(doc: Record<string, unknown>, segs: string[], created: string[]): Record<string, unknown> {
  let node: Record<string, unknown> = doc;
  segs.slice(0, -1).forEach((k, i) => {
    if (!Object.hasOwn(node, k)) {
      node[k] = {};
      created.push(join(segs.slice(0, i + 1)));
    }
    const next = node[k];
    if (!isObj(next)) fail('pointer');
    node = next as Record<string, unknown>;
  });
  return node;
}

function remove(doc: unknown, segs: string[]) {
  const parent = get(doc, segs.slice(0, -1));
  const key = segs.at(-1)!;
  if (Array.isArray(parent)) parent.splice(Number(key), 1);
  else if (isObj(parent)) delete parent[key];
}

/** Undo owned values on a copy: unchanged ones are removed (or their replaced foreign value restored), changed ones
 * are conflicts; then Xaibo-created containers are dropped if empty. `lastOnly` (codex-hooks, S5-C5): Codex keys hook
 * trust by array position, so an owned element with anything after it is a conflict too, never shifted out. */
function strip(doc: Record<string, unknown>, owned: Owned[], created: string[], lastOnly = false, relocate = false) {
  const out = structuredClone(doc);
  const conflicts: Array<{ pointer: string }> = [];
  for (const o of [...owned].reverse()) {
    let segs = segments(o.pointer);
    const parent = get(out, segs.slice(0, -1));
    // XAIBO-PROD-564 (P6-T06, EC-72; review R1-R3): revert only. An appended element another tool's edits moved within
    // its array is found by content: exactly one deep-equal element (FR-34 is value-based; Xaibo's group names its data-dir
    // shim and profile key). None or several stay a conflict at the recorded pointer; codex-hooks (lastOnly) stay positional.
    if (relocate && !lastOnly && Array.isArray(parent) && !('old' in o) && !isDeepStrictEqual(get(out, segs), o.value)) {
      const hits = parent.flatMap((x, i) => (isDeepStrictEqual(x, o.value) ? [i] : []));
      if (hits.length === 1) segs = [...segs.slice(0, -1), String(hits[0])];
    }
    if (!isDeepStrictEqual(get(out, segs), o.value)
      || (lastOnly && Array.isArray(parent) && Number(segs.at(-1)) !== parent.length - 1)) { conflicts.push({ pointer: o.pointer }); continue; }
    if ('old' in o) (get(out, segs.slice(0, -1)) as Record<string, unknown>)[segs.at(-1)!] = o.old;
    else remove(out, segs);
  }
  for (const c of [...created].reverse()) {
    const v = get(out, segments(c));
    if ((Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length)) remove(out, segments(c));
  }
  return { doc: out, conflicts };
}

// --- policy ----------------------------------------------------------------------------------------------------

function walk(v: unknown, visit: (o: Record<string, unknown>) => void) {
  if (Array.isArray(v)) v.forEach((x) => walk(x, visit));
  else if (isObj(v)) { visit(v); Object.values(v).forEach((x) => walk(x, visit)); }
}

function checkHooks(route: Route, segs: string[], value: unknown) {
  walk(value, (o) => { if (FORBIDDEN_HOOK_TYPES.has(o['type'] as string)) fail('forbidden-hook-type'); });
  if (!route.startsWith('claude-') || segs[0] !== 'hooks') return; // both Claude routes write the same settings.json
  const byEvent: Array<[string, unknown]> = segs.length >= 2 ? [[segs[1]!, value]] : Object.entries(isObj(value) ? value : {});
  for (const [event, v] of byEvent) {
    if (SYNC_CLAUDE_EVENTS.has(event)) continue;
    walk(v, (o) => { if (o['type'] === 'command' && o['async'] !== true) fail('async-required'); });
  }
}

/** Strict op list (untrusted input from the dev CLI). */
export function validateOps(x: unknown): Op[] {
  if (!Array.isArray(x) || !x.length) return fail('ops');
  return x.map((o: unknown) => {
    if (!isObj(o) || (o['op'] !== 'set' && o['op'] !== 'append') || typeof o['pointer'] !== 'string' || !('value' in o)
      || Object.keys(o).length !== 3) fail('ops');
    return o as Op;
  });
}

// --- transactions ------------------------------------------------------------------------------------------------

/** V1C-J-C1 (record L r2.1; security review 1, 3): agy's one file, reached without a linked folder, and exactly Xaibo's entry: one `set`
 *  of /mcpServers/xaibo = {command, args: ["--registration", <uuid or the preview placeholder>]}; an existing entry is never replaced. */
const agyMcpTarget = (f: string) => f.split(path.sep).slice(-3).join('/') === '.gemini/config/mcp_config.json';
function checkAgyMcp(target: string, file: string, ops: Op[], base: Record<string, unknown>) {
  if (file !== path.resolve(target) || !agyMcpTarget(file)) fail('outside-root');
  const o = ops[0], v = o?.value;
  if (ops.length !== 1 || o!.op !== 'set' || o!.pointer !== '/mcpServers/xaibo' || !isObj(v) || Object.keys(v).length !== 2 || !mcpCommandOk(v['command'])
    || !Array.isArray(v['args']) || v['args'].length !== 2 || v['args'][0] !== '--registration'
    || !(v['args'][1] === REG_PLACEHOLDER || (typeof v['args'][1] === 'string' && UUID.test(v['args'][1])))) fail('ops');
  const servers = base['mcpServers'];
  if (isObj(servers) && Object.hasOwn(servers, 'xaibo')) fail('existing');
}

export function plan(target: string, route: Route, ops: Op[], bounds: Bounds): Plan {
  validateOps(ops);
  const file = resolveTarget(target, bounds);
  const cur = readFile(file);
  const { doc: base, style } = cur ? decode(cur.bytes, route === 'agy-mcp') : { doc: {}, style: DEFAULT_STYLE };
  if (route === 'claude-retention') checkRetention(ops, base);
  if (route === 'agy-mcp') checkAgyMcp(target, file, ops, base);
  const doc = structuredClone(base);
  const owned: Owned[] = [];
  const created: string[] = [];
  const diff: DiffLine[] = [];
  for (const { op, pointer, value } of ops) {
    const segs = segments(pointer);
    checkHooks(route, segs, value);
    const parent = parentFor(doc, segs, created);
    const key = segs.at(-1)!;
    if (op === 'set') {
      const had = Object.hasOwn(parent, key);
      const old = parent[key];
      parent[key] = structuredClone(value);
      owned.push({ pointer, value, ...(had ? { old } : {}) });
      diff.push({ pointer, new: value, ...(had ? { replaced: replacedOf(old, OTEL_ROUTES.has(route)) } : {}) });
      continue;
    }
    if (!Object.hasOwn(parent, key)) { parent[key] = []; created.push(pointer); }
    const arr = parent[key];
    if (!Array.isArray(arr)) return fail('pointer');
    const at = `${pointer}/${arr.push(structuredClone(value)) - 1}`;
    owned.push({ pointer: at, value });
    diff.push({ pointer: at, new: value });
  }
  const after = encode(doc, style);
  if (Buffer.byteLength(after) > MAX_BYTES) fail('too-large');
  return {
    target: file, route, existed: !!cur, preHash: cur ? sha256(cur.bytes) : null, dev: cur?.dev ?? null, ino: cur?.ino ?? null,
    mode: cur?.mode ?? NEW_FILE_MODE, base, after, diff, owned, created, ...(OTEL_ROUTES.has(route) ? { writeMode: tight(cur?.mode ?? NEW_FILE_MODE) } : {}),
  };
}

/** XAIBO-PROD-730 (V1B-T04a): the codex-otel text route. \`edit\` gets the current text (null: absent) and returns the new text, the
 *  marker block and the kept lines (toml-otel.ts refuses unsupported layouts); the semantic owned list drives the diff (replaced
 *  values as type and hash only, never the owner's exporter credentials), reconcile and the revert checks. Not UTF-8: \`layout\`. */
export function planText(target: string, route: 'codex-otel' | 'codex-notify' | 'codex-mcp', edit: (text: string | null) => CodexOtelEdit, bounds: Bounds): Plan {
  const file = resolveTarget(target, bounds);
  const cur = readFile(file);
  const text = cur ? cur.bytes.toString('utf8') : null;
  if (cur && !Buffer.from(text!, 'utf8').equals(cur.bytes)) fail('layout');
  const e = edit(text);
  if (Buffer.byteLength(e.after) > MAX_BYTES) fail('too-large');
  const mode = cur?.mode ?? NEW_FILE_MODE;
  return {
    target: file, route, existed: !!cur, preHash: cur ? sha256(cur.bytes) : null, dev: cur?.dev ?? null, ino: cur?.ino ?? null, mode,
    ...(route === 'codex-otel' ? { writeMode: tight(mode) } : {}), // only the otel file holds a token (XAIBO-PROD-736)
    base: {}, after: e.after, diff: e.owned.map((o) => ({ pointer: o.pointer, new: o.value, ...('old' in o ? { replaced: replacedOf(o.old, true) } : {}) })),
    owned: e.owned, created: [], text: { block: e.block, kept: e.kept, prefix: e.prefix },
  };
}

/** P6-T02 design review H1: whatever a caller passes, this route never lowers a value, never replaces one it cannot read
 *  (the file may have changed since the offer) and writes nothing but the 45-day value. */
function checkRetention(ops: Op[], base: object) {
  const [o] = ops;
  if (ops.length !== 1 || o!.op !== 'set' || o!.pointer !== '/cleanupPeriodDays' || o!.value !== RETENTION_DAYS) fail('retention');
  if (!Object.hasOwn(base, 'cleanupPeriodDays')) return;
  const v = (base as Record<string, unknown>)['cleanupPeriodDays'];
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0 || v >= RETENTION_DAYS) fail('retention');
}

const MANIFEST_VERSION = 1;

export function readManifest(dataDir: string): ManifestEntry[] {
  const cur = readFile(path.join(dataDir, 'integrations', 'manifest.json'));
  if (!cur) return [];
  if (cur.mode & 0o077) fail('manifest');
  let m: unknown;
  try { m = JSON.parse(cur.bytes.toString('utf8')); } catch { return fail('manifest'); }
  if (!isObj(m) || m['v'] !== MANIFEST_VERSION || !Array.isArray(m['entries'])) return fail('manifest');
  return m['entries'] as ManifestEntry[];
}

/** Adds or replaces (by id) an entry written outside apply(): the claude-plugin route (P3-T05). */
export function recordEntry(dataDir: string, entry: ManifestEntry): void {
  writeManifest(dataDir, upsert(readManifest(dataDir), entry));
}
/** P6-T03 design review M2: an entry is replaced where it stands, so manifest order stays creation order (newest last). */
const upsert = (entries: ManifestEntry[], entry: ManifestEntry) =>
  (entries.some((e) => e.id === entry.id) ? entries.map((e) => (e.id === entry.id ? entry : e)) : [...entries, entry]);
export function dropEntry(dataDir: string, id: string): void {
  writeManifest(dataDir, readManifest(dataDir).filter((e) => e.id !== id));
}

/** EC-09 (S4-C4): plugin and settings fallback each deliver every event, so one profile has at most one of them. */
export function assertExclusive(entries: ManifestEntry[], target: string, route: Route): void {
  const other = route === 'claude-plugin' ? 'claude-settings-fallback' : route === 'claude-settings-fallback' ? 'claude-plugin' : null;
  if (other && entries.some((e) => e.target === target && e.route === other)) fail('exclusive');
}

function writeManifest(dataDir: string, entries: ManifestEntry[]) {
  const file = privateDirs(dataDir).manifest;
  const text = `${JSON.stringify({ v: MANIFEST_VERSION, entries }, null, 2)}\n`;
  if (Buffer.byteLength(text) > MAX_BYTES) fail('too-large'); // readManifest refuses it, so never write it (G3a-1)
  atomicWrite(file, text, 0o600);
  fsyncDir(path.dirname(file));
}

const sameFile = (p: Plan, cur: FileState | null) =>
  p.existed ? !!cur && sha256(cur.bytes) === p.preHash && cur.dev === p.dev && cur.ino === p.ino && cur.mode === p.mode : cur === null;

/** Any read, parse or size failure counts as a failed check, so it always reaches the rollback. */
function selfCheck(file: string, p: Plan): boolean {
  try {
    const cur = readFile(file);
    if (!cur) return false;
    if (p.text) return cur.bytes.toString('utf8') === p.after; // codex-otel: the inverse was proven at plan time
    const stripped = strip(decode(cur.bytes, p.route === 'agy-mcp').doc, p.owned, p.created, p.route === 'codex-hooks');
    return !stripped.conflicts.length && isDeepStrictEqual(stripped.doc, p.base);
  } catch {
    return false;
  }
}

export interface ApplyOptions {
  dataDir: string; bounds: Bounds; afterRename?: (file: string) => void; /** otel routes: recorded in the pending entry */ registration?: string;
  /** XAIBO-PROD-736: codex-notify, the profile key of the wrapper argv (the runtime's envelope profile) */ profileKey?: string;
}

export function apply(p: Plan, o: ApplyOptions): ManifestEntry {
  if (resolveTarget(p.target, o.bounds) !== p.target) fail('changed');
  const dirs = privateDirs(o.dataDir);
  if (p.route === 'claude-plugin' || p.route === 'claude-mcp-plugin') fail('route'); // installs through `claude plugin` (adapters/claude/setup.ts)
  const others = readManifest(o.dataDir);
  assertExclusive(others, p.target, p.route);
  // P6-T02 design review H2, generalised by P6-T03 review H2: one entry per file and route, so a revert can never remove a
  // value the owner set since and a re-Connect never appends Xaibo's hooks twice
  if (others.some((e) => e.target === p.target && e.route === p.route)) fail('duplicate');
  const before = readFile(p.target);
  if (!sameFile(p, before)) fail('changed');
  const backup = before ? `${randomUUID()}.bak` : null;
  if (before && backup) writeExclusive(path.join(dirs.backups, backup), before.bytes, 0o600);
  const entry: ManifestEntry = {
    id: randomUUID(), target: p.target, route: p.route, state: 'pending', existed: p.existed, preHash: p.preHash,
    postHash: sha256(p.after), owned: p.owned, created: p.created, backup, at: new Date().toISOString(),
    ...(o.registration ? { registration: o.registration } : {}), ...(o.profileKey ? { profileKey: o.profileKey } : {}), ...(p.text ? { text: p.text } : {}),
    ...(p.existed && p.writeMode !== undefined && p.writeMode !== p.mode ? { preMode: p.mode } : {}),
  };
  if (MCP_ROUTES.has(entry.route)) { // security review 2: never a pending entry revert would refuse for ever
    try { checkEntry(entry); } catch (e) { if (backup) unlinkSync(path.join(dirs.backups, backup)); throw e; }
  }
  try {
    writeManifest(o.dataDir, [...others, entry]); // pending first: a crash after the rename still leaves a revertable entry
  } catch (e) {
    if (backup) unlinkSync(path.join(dirs.backups, backup)); // target untouched
    throw e;
  }
  const drop = () => {
    writeManifest(o.dataDir, others);
    if (backup) unlinkSync(path.join(dirs.backups, backup));
  };
  try {
    // ponytail: an agent write between this recheck and the rename is lost; one rename cannot close that window.
    // A lock file serializes Xaibo's own writers once the service owns writes (Phase 6).
    atomicWrite(p.target, p.after, p.writeMode ?? p.mode, () => { if (!sameFile(p, readFile(p.target))) fail('changed'); });
  } catch (e) {
    drop();
    throw e;
  }
  // From here the target may hold the change: any failure keeps the pending entry and backup for revert.
  fsyncDir(path.dirname(p.target));
  o.afterRename?.(p.target);
  if (!selfCheck(p.target, p)) {
    if (before) { atomicWrite(p.target, before.bytes, before.mode); fsyncDir(path.dirname(p.target)); }
    else removeFile(p.target);
    drop();
    fail('self-check');
  }
  const applied = { ...entry, state: 'applied' as const };
  writeManifest(o.dataDir, [...others, applied]);
  return applied;
}

/** V1C-J-E1: the owned files of the claude-mcp-plugin route's plugin dir, relative to it. */
export const MCP_PLUGIN_FILES = ['.claude-plugin/marketplace.json', 'xaibo-mcp/.claude-plugin/plugin.json', 'xaibo-mcp/.mcp.json'] as const;
const MCP_PLUGIN_PHASES = new Set(['prepare', 'marketplace', 'install', 'cleanup']);
const HEX64 = /^[0-9a-f]{64}$/;

export function checkEntry(e: ManifestEntry) {
  if (!(ROUTES as readonly string[]).includes(e.route)) fail('manifest'); // P6-T02 design review L1: revert branches on the route
  if (e.backup !== null && !BACKUP_NAME.test(e.backup)) fail('manifest');
  if (e.registration !== undefined && (typeof e.registration !== 'string' || !UUID.test(e.registration))) fail('manifest');
  // XAIBO-PROD-749 (V1B-CL, DL-B8): revert() may write preMode back, so only permission bits are accepted
  if (e.preMode !== undefined && !(Number.isInteger(e.preMode) && (e.preMode & ~0o777) === 0)) fail('manifest');
  const t = e.text as unknown;
  const textRoute = e.route === 'codex-otel' || e.route === 'codex-notify' || e.route === 'codex-mcp';
  if (textRoute && !(isObj(t) && typeof t['block'] === 'string' && typeof t['prefix'] === 'string' && Array.isArray(t['kept']) && t['kept'].every((s) => typeof s === 'string'))) fail('manifest');
  if (!textRoute && t !== undefined) fail('manifest');
  // XAIBO-PROD-736 (design review r1 #7): exactly the wrapper argv at /notify, its profile key the entry's, an original (if any) an argv
  if (e.route === 'codex-notify' && !(e.owned.length === 1 && e.owned[0]!.pointer === '/notify' && isArgv(e.owned[0]!.value) && e.owned[0]!.value.length === 2
    && typeof e.profileKey === 'string' && isProfileKey(e.profileKey) && e.owned[0]!.value[1] === e.profileKey && isWrapperArgv(e.owned[0]!.value)
    && !e.created.length && (('old' in e.owned[0]!) ? isArgv(e.owned[0]!.old) && !isWrapperArgv(e.owned[0]!.old) && !!e.text?.kept.length : !e.text?.kept.length))) fail('manifest'); // review L5
  if (e.route === 'codex-otel' && !e.owned.every((x) => /^\/otel\/(log_user_prompt|exporter|metrics_exporter)$/.test(x.pointer))) fail('manifest');
  // V1C-T09a: exactly our command and its own registration, appended (no kept lines, no separator)
  // V1C-J-C1 (record L r2.1, security review 3, 5, 9): exactly Xaibo's entry in agy's one file; no text, mode or plugin fields
  if (e.route === 'agy-mcp') {
    const o = e.owned[0], v = o?.value;
    if (!(e.owned.length === 1 && o!.pointer === '/mcpServers/xaibo' && !('old' in o!) && isObj(v) && Object.keys(v).length === 2 && mcpCommandOk(v['command'])
      && typeof e.registration === 'string' && isDeepStrictEqual(v['args'], ['--registration', e.registration])
      && (e.created.length === 0 || (e.created.length === 1 && e.created[0] === '/mcpServers'))
      && e.text === undefined && e.preMode === undefined && e.phase === undefined && e.exe === undefined && e.profileKey === undefined
      && (e.backup === null) === !e.existed && agyMcpTarget(e.target))) fail('manifest');
  }
  if (e.route === 'codex-mcp') {
    const v = e.owned[0]?.value as { command?: unknown; args?: unknown } | undefined;
    if (!(e.owned.length === 1 && e.owned[0]!.pointer === '/mcp_servers/xaibo' && !('old' in e.owned[0]!) && isObj(v) && Object.keys(v).length === 2 && mcpCommandOk(v.command)
      && isDeepStrictEqual(v.args, ['--registration', e.registration]) && !e.created.length && !e.text?.kept.length && e.text?.prefix === '')) fail('manifest');
  }
  // V1C-J-E1 (security review H3, L4): claude-mcp-plugin names no file path of its own (its plugin dir comes from the data dir and the profile
  // key); exactly the three owned hashes, a uuid registration, snapshot ids in their own field, a known phase; no backup, values or text
  const f = e.files as unknown, snaps = e.snapshots as unknown, changes = e.changes as unknown, ck = e.claudeKey as unknown, rep = e.report as unknown;
  const cut = e.changesOmitted as unknown;
  const count = (x: unknown) => Number.isSafeInteger(x) && (x as number) > 0;
  const labels = (x: unknown) => Array.isArray(x) && x.length <= 256 && x.every((s) => typeof s === 'string' && s.length <= 512);
  if (e.route === 'claude-mcp-plugin') {
    const names = isObj(f) ? Object.keys(f).sort() : [];
    if (!(e.backup === null && Array.isArray(e.owned) && !e.owned.length && Array.isArray(e.created) && !e.created.length && e.text === undefined
      && typeof e.registration === 'string' && UUID.test(e.registration) && typeof e.profileKey === 'string' && isProfileKey(e.profileKey)
      && typeof e.phase === 'string' && MCP_PLUGIN_PHASES.has(e.phase)
      && isObj(f) && isDeepStrictEqual(names, [...MCP_PLUGIN_FILES].sort()) && names.every((k) => typeof f[k] === 'string' && HEX64.test(f[k]))
      && Array.isArray(snaps) && snaps.length <= 4 && snaps.every((s) => typeof s === 'string' && BACKUP_NAME.test(s))
      && (changes === undefined || labels(changes)) && (ck === undefined || (typeof ck === 'string' && ck.length > 0 && ck.length <= 256))
      && (cut === undefined || count(cut))
      && (rep === undefined || (isObj(rep) && Object.keys(rep).length === (rep['omitted'] === undefined ? 3 : 4) && labels(rep['residue']) && labels(rep['changes'])
        && (rep['omitted'] === undefined || count(rep['omitted']))
        && (rep['evidence'] === 'complete' || rep['evidence'] === 'missing' || rep['evidence'] === 'truncated'))))) fail('manifest');
  } else if (f !== undefined || snaps !== undefined || changes !== undefined || cut !== undefined || ck !== undefined || rep !== undefined) fail('manifest');
  [...e.owned.map((x) => x.pointer), ...e.created].forEach(segments);
}

/** XAIBO-PROD-561 (P6-T03 part 2c): puts `target` back to `bytes` with `mode`, or removes it (`bytes` null), only while it
 *  still hashes to `expect` (null = absent), rechecked just before the rename; a file already holding the result is left as
 *  it is (idempotent after a crash). ponytail: the recheck-to-rename window is the one apply() and revert() accept. */
export function restoreFile(target: string, bytes: Buffer | null, expect: string | null, mode: number): void {
  const cur = readFile(target);
  if (bytes === null ? cur === null : !!cur && cur.bytes.equals(bytes) && cur.mode === mode) return;
  const still = () => { const now = readFile(target); if ((now ? sha256(now.bytes) : null) !== expect) fail('changed'); };
  still();
  if (bytes === null) { removeFile(target); return; }
  atomicWrite(target, bytes, mode, still);
  fsyncDir(path.dirname(target));
}

/** XAIBO-PROD-736 (design review r1 #5): a reverted codex-notify entry's wrapper argv and original notifier argv (null: none), newest last,
 *  at most RETIRED_MAX, in a private file the notify runtime falls back to while a running Codex session still calls the wrapper. */
const RETIRED_MAX = 64, RETIRED_BYTES = 1 << 20; // RETIRED_BYTES: mirrored in forwarder.ts NOTIFY_RETIRED_MAX
const retiredFile = (dataDir: string) => path.join(path.dirname(privateDirs(dataDir).manifest), 'notify-retired.json');
export function retireNotify(dataDir: string, e: ManifestEntry) { // XAIBO-PROD-741 (GB-1 b2): also cleanup's, before it drops the entry
  const o = e.owned[0]!, file = retiredFile(dataDir);
  let list: unknown[] = [];
  try { const v = JSON.parse(readFile(file)?.bytes.toString('utf8') ?? '[]') as unknown; if (Array.isArray(v)) list = v; } catch { list = []; } // unreadable: start over
  const argv = o.value, rec = { argv, original: 'old' in o ? o.old : null };
  const next = [...list.filter((x) => !(isObj(x) && isDeepStrictEqual(x['argv'], argv))), rec].slice(-RETIRED_MAX);
  while (next.length > 1 && Buffer.byteLength(JSON.stringify(next)) > RETIRED_BYTES) next.shift(); // review L7: always readable again
  atomicWrite(file, `${JSON.stringify(next)}\n`, 0o600);
  fsyncDir(path.dirname(file));
}

export function revert(entry: ManifestEntry, o: { dataDir: string; bounds: Bounds }): RevertResult {
  if (entry.route === 'claude-plugin' || entry.route === 'claude-mcp-plugin') fail('route'); // uninstalls through `claude plugin`
  // V1C-J-C1 (security review 7): an MCP grant is revoked before any refusal, a malformed entry's too when its registration is a uuid
  const mcp = MCP_ROUTES.has(entry.route);
  const revoked = mcp && typeof entry.registration === 'string' && UUID.test(entry.registration) && dropGrant(o.dataDir, entry.registration);
  checkEntry(entry);
  // XAIBO-PROD-730 (review M1): an otel entry's access is revoked first, for every caller (removal, Disconnect, Uninstall, the dev
  // CLI), whatever happens to its config below; revoking is always safe (the receiver answers 401)
  if (OTEL_ROUTES.has(entry.route) && entry.registration) removeRegistration(o.dataDir, entry.registration);
  // XAIBO-PROD-736 (diff review M2): first, for every caller, best effort: running Codex sessions keep the original; a failed write never
  // blocks the removal (those sessions then skip the original until they restart, as the preview says)
  if (entry.route === 'codex-notify') { try { retireNotify(o.dataDir, entry); } catch { /* disclosed */ } }
  // V1C-T09a (record G r4 section 2): an MCP entry's grant is revoked first; a revocation that did not persist (an unreadable grant file)
  // writes nothing here and keeps the entry
  if (mcp && !revoked) fail('grant');
  if (resolveTarget(entry.target, o.bounds) !== entry.target) fail('outside-root');
  const dirs = privateDirs(o.dataDir);
  const others = readManifest(o.dataDir).filter((e) => e.id !== entry.id);
  const backupFile = entry.backup ? path.join(dirs.backups, entry.backup) : null;
  const done = (result: RevertResult['result']): RevertResult => {
    writeManifest(o.dataDir, others);
    // V1C-J-C1: an agy-mcp {} fallback ran because the 0-byte backup was missing or did not verify
    if (backupFile) { try { unlinkSync(backupFile); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; } }
    return { result, conflicts: [] };
  };
  const cur = readFile(entry.target);
  const hash = cur ? sha256(cur.bytes) : null;
  const unchangedSince = () => {
    const now = readFile(entry.target);
    if (!now || sha256(now.bytes) !== hash) fail('changed');
  };
  if (!cur || hash === entry.preHash) return done('unchanged'); // never applied, or the file is gone (and with it Xaibo's values)
  // XAIBO-PROD-730: an otel route's tightened mode goes back only while it is still the one Xaibo set (an owner chmod wins);
  // XAIBO-PROD-749 (V1B-CL, DL-B8): on the structural paths too, never while a JSON conflict leaves Xaibo's values in the file
  const widen = entry.preMode !== undefined && cur.mode === tight(entry.preMode);
  if (hash === entry.postHash && !entry.partial) {
    if (!entry.existed) { removeFile(entry.target); return done('removed'); }
    const b = backupFile ? readFile(backupFile) : null;
    if (!b || sha256(b.bytes) !== entry.preHash) fail('backup');
    atomicWrite(entry.target, b!.bytes, widen ? entry.preMode! : cur.mode, unchangedSince);
    fsyncDir(path.dirname(entry.target));
    return done('restored');
  }
  if (entry.text) { // codex-otel / codex-notify: the text inverse, or a conflict that writes nothing
    const out = (entry.route === 'codex-notify' ? codexNotifyRevert : entry.route === 'codex-mcp' ? codexMcpRevert : codexOtelRevert)(cur.bytes.toString('utf8'), { ...entry.text, owned: entry.owned });
    if (out === null) {
      if (!entry.partial) writeManifest(o.dataDir, upsert(readManifest(o.dataDir), { ...entry, partial: true }));
      return { result: 'structural', conflicts: entry.owned.map((x) => ({ pointer: x.pointer })) };
    }
    if (!entry.existed && out === '') { unchangedSince(); removeFile(entry.target); return done('removed'); }
    atomicWrite(entry.target, out, widen ? entry.preMode! : cur.mode, unchangedSince);
    fsyncDir(path.dirname(entry.target));
    return done('structural');
  }
  const { doc, style } = decode(cur.bytes, entry.route === 'agy-mcp');
  const { doc: stripped, conflicts } = strip(doc, entry.owned, entry.created, entry.route === 'codex-hooks', true);
  // V1C-J-C1 (record L r2.1 M2; security review 5, 6): nothing of the document left: a file Xaibo created goes (same file, same bytes);
  // a 0-byte original comes back only from its verified empty backup; anything else is written as {} below
  if (entry.route === 'agy-mcp' && !conflicts.length && !Object.keys(stripped).length) {
    if (!entry.existed) {
      const now = readFile(entry.target);
      if (!now || sha256(now.bytes) !== hash || now.dev !== cur.dev || now.ino !== cur.ino) fail('changed');
      removeFile(entry.target); // ponytail: the recheck-to-unlink window is the one revert's writes accept
      return done('removed');
    }
    const b = backupFile ? readFile(backupFile) : null;
    if (b && b.bytes.length === 0 && entry.preHash === sha256(b.bytes)) {
      atomicWrite(entry.target, b.bytes, cur.mode, unchangedSince);
      fsyncDir(path.dirname(entry.target));
      return done('restored');
    }
  }
  const text = encode(stripped, style);
  // V1C-J-C2 (security review J-C1 #8): Xaibo's agy entry removed outside Xaibo (agy mcp remove, an emptied file): nothing of it is left to
  // revert, so the record is forgotten (the grant was revoked first) and the file is not written; a changed entry stays a conflict below
  if (entry.route === 'agy-mcp' && conflicts.length && entry.owned.every((x) => get(doc, segments(x.pointer)) === undefined)) return done('structural');
  // V1C-J-C1/J-C2 (record L r2.1 M2): an agy-mcp owned-value conflict writes nothing (an empty mcpServers the user left stays as it is)
  if (!isDeepStrictEqual(stripped, doc) && !(entry.route === 'agy-mcp' && conflicts.length)) {
    atomicWrite(entry.target, text, widen && !conflicts.length ? entry.preMode! : cur.mode, unchangedSince);
    fsyncDir(path.dirname(entry.target));
  }
  if (!conflicts.length) return done('structural');
  const left = new Set(conflicts.map((c) => c.pointer));
  writeManifest(o.dataDir, upsert(readManifest(o.dataDir), { ...entry, owned: entry.owned.filter((x) => left.has(x.pointer)), postHash: sha256(text), partial: true }));
  return { result: 'structural', conflicts };
}
