// V1C-T04 (XAIBO-PROD-752, run 391; plan V1C-T04 EC-75, setup record E/F/G, record B r3): MCP grants as xaibo-mcp reads them.
// <dataDir>/mcp-grants.json (0600, written only by src/service/mcp-grants.ts) holds one record per registration; it is opened
// without following links, checked on the fd (regular, own uid, no group/other bits, <= 1 MiB) and parsed strictly (exact keys,
// no duplicates); anything else makes the whole file invalid, which denies every registration and is never "no grants". The
// file is re-read on every call, so a revocation applies to the next call with the app running or quit; one call already past
// its check finishes under the old grant. Disclosed limit: a same-uid process can read this file and xaibo.db or start the shim
// with another registration id; the grant bounds what the MCP tools expose, nothing more. A repeated JSON member name keeps its
// last value (JSON.parse); only a same-uid writer can produce one, so it sits inside that limit. Built-ins fs/path only (bundle).
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { notPurging } from '../service/history/suppression.ts';
import { AGENT, isProfileKey, UUID } from '../shared/hook-protocol.ts';

export const GRANTS_FILE = 'mcp-grants.json';
export const MAX_BYTES = 1 << 20, MAX_RECORDS = 64;

export interface Pair { agent: string; profile: string }
/** The effective project (setup record F): a manual project by its never-reused uid (migration 045), else the persisted
 *  repository identity, else the exact cwd of an automatically grouped session. */
export type Project = { kind: 'project'; uid: string } | { kind: 'repo'; key: string } | { kind: 'cwd'; path: string };
export interface Scope { profiles: Pair[]; projects: Project[] }
export interface Grant {
  id: string; client: Pair; credential: string; revision: number; created_at: number;
  sessions: Scope | null; usage: string[]; control: boolean;
}
export interface Filter { agents?: string[]; profiles?: Pair[]; projects?: Project[] }

type O = Record<string, unknown>;
const obj = (x: unknown): x is O => typeof x === 'object' && x !== null && !Array.isArray(x);
const exact = (x: O, k: string[]) => Object.keys(x).length === k.length && k.every((key) => Object.hasOwn(x, key));
const int = (x: unknown, min: number) => Number.isSafeInteger(x) && (x as number) >= min;
const str = (x: unknown, max: number): x is string => typeof x === 'string' && x.length >= 1 && x.length <= max;
const CREDENTIAL = /^[A-Za-z0-9_-]{43}$/, UID = /^[0-9a-f]{32}$/;
const RECORD = ['id', 'client', 'credential', 'revision', 'created_at', 'sessions', 'usage', 'control'];

const pairKey = (p: Pair) => `${p.agent}\0${p.profile}`;
const projectKey = (p: Project) => (p.kind === 'project' ? `p\0${p.uid}` : p.kind === 'repo' ? `r\0${p.key}` : `c\0${p.path}`);
const isPair = (x: unknown): x is Pair => obj(x) && exact(x, ['agent', 'profile']) && typeof x.agent === 'string' && AGENT.test(x.agent)
  && typeof x.profile === 'string' && isProfileKey(x.profile);
const isProject = (x: unknown): x is Project => obj(x) && (
  x.kind === 'project' ? exact(x, ['kind', 'uid']) && typeof x.uid === 'string' && UID.test(x.uid)
    : x.kind === 'repo' ? exact(x, ['kind', 'key']) && str(x.key, 4096)
      : x.kind === 'cwd' ? exact(x, ['kind', 'path']) && typeof x.path === 'string' && [...x.path].length >= 1 && [...x.path].length <= 32768 // code points, as SQLite length()
        : false);
function list<T>(x: unknown, ok: (v: unknown) => v is T, key: (v: T) => string, min: number, max: number): x is T[] {
  return Array.isArray(x) && x.length >= min && x.length <= max && x.every(ok) && new Set((x as T[]).map(key)).size === x.length;
}

export function validRecord(x: unknown): x is Grant {
  if (!obj(x) || !exact(x, RECORD)) return false;
  const s = x.sessions;
  const sessions = s === null || (obj(s) && exact(s, ['profiles', 'projects']) && list(s.profiles, isPair, pairKey, 1, 64) && list(s.projects, isProject, projectKey, 1, 256));
  return typeof x.id === 'string' && UUID.test(x.id) && isPair(x.client) && typeof x.credential === 'string' && CREDENTIAL.test(x.credential)
    && int(x.revision, 1) && int(x.created_at, 0) && sessions && list(x.usage, (u): u is string => str(u, 1024), String, 0, 64)
    && typeof x.control === 'boolean' && (!x.control || s !== null); // control never without a session grant
}

/** The records of a grant file's text, or null when it is not exactly a valid file. */
export function parseGrants(text: string): Grant[] | null {
  let x: unknown;
  try { x = JSON.parse(text); } catch { return null; }
  if (!obj(x) || !exact(x, ['version', 'registrations']) || x.version !== 1 || !Array.isArray(x.registrations) || x.registrations.length > MAX_RECORDS) return null;
  const regs: unknown[] = x.registrations;
  return regs.every(validRecord) && new Set(regs.map((r) => r.id)).size === regs.length ? regs : null;
}

/** [] when absent; null when present but not ours, not private, too large or not valid. `identity` (V1C-T06 verifier cache) gets
 *  the file identity from fstat of the same fd that is read, so a cached result is never paired with another file's key. */
export function readGrants(dataDir: string, identity?: (key: string) => void): Grant[] | null {
  let fd: number;
  try { fd = openSync(path.join(dataDir, GRANTS_FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
  }
  try {
    const st = fstatSync(fd);
    const uid = process.getuid?.();
    if (!st.isFile() || (uid !== undefined && st.uid !== uid) || (st.mode & 0o077) !== 0 || st.size > MAX_BYTES) return null;
    const before = identity ? fileKey(fstatSync(fd, { bigint: true })) : null;
    const buf = Buffer.alloc(st.size);
    let n = 0;
    for (let got = 1; n < buf.length && got > 0; n += got) got = readSync(fd, buf, n, buf.length - n, null);
    if (n !== buf.length) return null;
    // only content read whole from an unchanged file names its identity (never a read error, never a file changed meanwhile)
    if (identity && before === fileKey(fstatSync(fd, { bigint: true }))) identity(before);
    return parseGrants(new TextDecoder('utf-8', { fatal: true }).decode(buf));
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/** A file's identity: any rewrite (the writer's atomic replacement is a new inode) or touch changes it. */
export const fileKey = (st: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }): string => `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;

/** The current record of a registration, or null (never registered, revoked, or an invalid file). */
export const loadGrant = (dataDir: string, id: string): Grant | null => readGrants(dataDir)?.find((r) => r.id === id) ?? null;

/** The registered command line is exactly `--registration <uuid>`; the id is a selector, never proof of identity. */
export const registrationArg = (argv: string[]): string | null =>
  argv.length === 2 && argv[0] === '--registration' && UUID.test(argv[1]!) ? argv[1]! : null;

/** Requested filters intersected with the grant: 'denied' without a session grant; 'outside' when any requested value (or an
 *  empty filter list) is not in the grant. The scope holds the grant's own entries, compared by value, never by row id. */
export function narrow(g: Pick<Grant, 'sessions'>, f: Filter): Scope | 'denied' | 'outside' {
  const s = g.sessions;
  if (!s) return 'denied';
  // tool arguments arrive here: a malformed filter is refused, never coerced
  const arr = <T>(x: unknown, ok: (v: unknown) => v is T) => x === undefined || (Array.isArray(x) && x.length <= 256 && x.every(ok));
  if (!arr(f.agents, (a): a is string => typeof a === 'string' && AGENT.test(a)) || !arr(f.profiles, isPair) || !arr(f.projects, isProject)) return 'outside';
  if ([f.agents, f.profiles, f.projects].some((a) => a !== undefined && a.length === 0)) return 'outside';
  const pairs = new Set(f.profiles?.map(pairKey)), projects = new Set(f.projects?.map(projectKey));
  if (f.agents && !f.agents.every((a) => s.profiles.some((p) => p.agent === a))) return 'outside';
  if (f.profiles && ![...pairs].every((k) => s.profiles.some((p) => pairKey(p) === k))) return 'outside';
  if (f.projects && ![...projects].every((k) => s.projects.some((p) => projectKey(p) === k))) return 'outside';
  const profiles = s.profiles.filter((p) => (!f.agents || f.agents.includes(p.agent)) && (!f.profiles || pairs.has(pairKey(p))));
  if (profiles.length === 0) return 'outside';
  return { profiles, projects: f.projects ? s.projects.filter((p) => projects.has(projectKey(p))) : s.projects };
}

const OVERLAY = 'LEFT JOIN overlays o ON o.agent = s.agent AND o.profile_id = s.profile_id AND o.native_session_id = s.native_session_id';
/** The FROM every granted session query uses (sessions as `s`, overlays as `o`). */
export const GRANT_FROM = `sessions s ${OVERLAY}`;
/** The same sessions and overlays joined to an outer table (V1C-T05b search: FTS outer), on the given condition. */
export const grantJoin = (on: string): string => `CROSS JOIN sessions s ON ${on} ${OVERLAY}`;
const UNSUPPRESSED = `NOT EXISTS (SELECT 1 FROM suppressions x WHERE x.agent = s.agent AND x.profile_id = s.profile_id
  AND x.native_session_id = s.native_session_id AND x.cleared_at IS NULL)`;

/** The one session predicate (record B section 3): visible (not in Trash, not being purged, no uncleared suppression), a
 *  granted agent/profile pair, and an effective project in the scope. Each OR is one parenthesized term; every value is bound.
 *  The uid is resolved to a project row inside this same statement, never earlier. */
/** Visible: not in Trash, not being purged, no uncleared suppression (V1C-T09a: also the service's grant candidate lists). */
export const visibleWhere = (db: DatabaseSync): string[] => ['o.trashed_at IS NULL', notPurging(db), UNSUPPRESSED];

export function grantWhere(db: DatabaseSync, scope: Scope): { where: string[]; args: string[] } {
  if (scope.profiles.length === 0 || scope.projects.length === 0) throw new Error('empty grant scope');
  const args: string[] = [];
  const pairs = scope.profiles.map((p) => { args.push(p.agent, p.profile); return '(s.agent = ? AND s.profile_id = ?)'; });
  const projects = scope.projects.map((p) => {
    if (p.kind === 'project') { args.push(p.uid); return 'EXISTS (SELECT 1 FROM projects p WHERE p.id = o.project_id AND p.uid = ?)'; }
    if (p.kind === 'repo') { args.push(p.key); return '(o.project_id IS NULL AND s.repo_key = ?)'; }
    args.push(p.path);
    return '(o.project_id IS NULL AND s.repo_key IS NULL AND s.cwd = ? AND length(s.cwd) BETWEEN 1 AND 32768)';
  });
  return { where: [...visibleWhere(db), `(${pairs.join(' OR ')})`, `(${projects.join(' OR ')})`], args };
}

/** Account-level usage history: only a scope the grant names that is verified in the store (an unverified per-session scope
 *  is ambiguous). Session grants never imply it. */
export const usageAllowed = (db: DatabaseSync, g: Pick<Grant, 'usage'>, scopeKey: string): boolean =>
  g.usage.includes(scopeKey) && db.prepare('SELECT 1 FROM usage_scopes WHERE scope_key = ? AND verified = 1').get(scopeKey) !== undefined;
