// V1C-T09a (XAIBO-PROD-762; plan V1C-T09 record G r4 sections 5, 7 R6/R7/R8/S3/S4, 11 X7; code reviews C2-C5, S1-S3): what an MCP grant
// may name, for the opt-in sheet and the grant editor, and the saved grant read back. Candidates: every known profile; the effective
// groupings of visible sessions (manual project by uid, else repository key, else exact cwd; the reader's own visibility rule), each with
// Why grouped; and verified usage scope keys. An identity longer than MCP_ID is not a candidate (an item must fit a page and the native
// confirmation); R2-1: neither is one whose cursor would be over CURSOR, and both are decided in SQL before LIMIT (mcp_key_ok). Each list pages in SQL in a stable (kind, identity) order: keyset on a validated cursor and LIMIT, the filter a literal
// case-insensitive instr() (no LIKE). A page is <= 50 items and its whole serialized reply, next cursor included, <= 64 KiB. isCandidate
// and labelOf check one identity directly. The saved grant pages in grant order at its revision, each item resolved on its own; an
// identity that is no longer a candidate is marked unavailable, never dropped.
// ponytail: the groupings query still scans the visible sessions per page (SQLite, streaming, LIMIT 51); index the effective grouping if
// that shows up in a profile.
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { GRANT_FROM, visibleWhere, type Grant, type Project } from '../mcp/grants.ts';
import { MCP_ID, type McpCandidateList } from '../shared/ipc.ts';
import { profileLabel } from './api.ts';

const PAGE = 50, REPLY = 64 * 1024, CURSOR = 2048, FILTER = 128;
/** R2-1 (Codex round 2): a candidate's cursor tuple, exactly as key() builds it, is listable when every part is at most MCP_ID UTF-16 units
 *  (the IPC parser's bound; SQL length() counts code points) and its JSON is at most CURSOR. Never throws: anything else is 0. */
const keyOk = (...k: unknown[]): number => (k.every((s) => typeof s === 'string' && s.length <= MCP_ID) && JSON.stringify(k).length <= CURSOR ? 1 : 0);
const ready = new WeakSet<DatabaseSync>();
/** mcp_key_ok(a, b) and mcp_key_ok(a) on this connection, registered once before its first query, so no page is ever unfiltered. */
function eligible(db: DatabaseSync): void {
  if (ready.has(db)) return;
  db.function('mcp_key_ok', { deterministic: true, varargs: false }, (a, b) => keyOk(a, b));
  db.function('mcp_key_ok', { deterministic: true, varargs: false }, (a) => keyOk(a));
  ready.add(db);
}
const CWD_OK = 'length(s.cwd) BETWEEN 1 AND 32768';

export type Candidate =
  | { kind: 'profile'; agent: string; profile: string; label: string }
  | { kind: 'project'; uid: string; label: string; why: string } | { kind: 'repo'; key: string; label: string; why: string } | { kind: 'cwd'; path: string; label: string; why: string }
  | { kind: 'usage'; key: string; agent: string; profile: string; label: string; at: number | null };
export type Saved = Candidate | { kind: 'usage'; key: string; label: string };
export type Check = { kind: 'profile'; agent: string; profile: string } | { kind: 'project'; project: Project } | { kind: 'usage'; key: string };

const home = (p: string, h: string) => (h && (p === h || p.startsWith(h + '/')) ? '~' + p.slice(h.length) : p);
const repoLabel = (key: string) => path.basename(key === '/.git' || !key.endsWith('/.git') ? key : path.dirname(key)) || key;
const grouping = (kind: string, id: string, name: string | null, h: string): Candidate =>
  (kind === 'project' ? { kind: 'project', uid: id, label: name ?? id, why: `Manual project ${id}` }
    : kind === 'repo' ? { kind: 'repo', key: id, label: repoLabel(id), why: `Repository ${home(id, h)}` } : { kind: 'cwd', path: id, label: home(id, h), why: `Folder ${home(id, h)}` });

function cursorOf(c: string | null, n: number): string[] | null | false {
  if (c === null) return null;
  if (typeof c !== 'string' || c.length > CURSOR) return false;
  try { const v: unknown = JSON.parse(c); return Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'string') ? v as string[] : false; } catch { return false; }
}

/** Up to PAGE items while the whole reply (items, next cursor, revision fields) stays within REPLY; null when not even one fits. Rows
 *  are eligible already (SQL, R2-1); a cursor over CURSOR still ends the page here (fails closed), so no row is skipped in JS. */
function take<T>(rows: T[], key: (t: T) => string[], more: boolean): { items: T[]; next: string | null } | null {
  const out: T[] = [];
  let bytes = 128; // the envelope and the other fields
  const page = () => (out.length ? { items: out, next: JSON.stringify(key(out.at(-1)!)) } : null);
  for (const it of rows.slice(0, PAGE)) {
    const next = JSON.stringify(key(it)), b = Buffer.byteLength(JSON.stringify(it)) + 1;
    if (bytes + b + Buffer.byteLength(next) > REPLY || next.length > CURSOR) return page();
    out.push(it);
    bytes += b;
  }
  return !more && rows.length <= PAGE ? { items: out, next: null } : page();
}

/** One page of candidates; null for a malformed cursor or filter. */
export function mcpCandidates(db: DatabaseSync, q: { home: string; list: McpCandidateList; cursor: string | null; filter?: string }): { items: Candidate[]; next: string | null } | null {
  if (q.filter !== undefined && (typeof q.filter !== 'string' || q.filter.length > FILTER)) return null;
  const f = q.filter?.toLowerCase() ?? '';
  eligible(db);
  if (q.list === 'projects') {
    const after = cursorOf(q.cursor, 2);
    if (after === false) return null;
    const rows = db.prepare(`SELECT kind, id, name FROM (SELECT DISTINCT
        CASE WHEN o.project_id IS NOT NULL THEN 'project' WHEN s.repo_key IS NOT NULL THEN 'repo' ELSE 'cwd' END AS kind,
        CASE WHEN o.project_id IS NOT NULL THEN p.uid WHEN s.repo_key IS NOT NULL THEN s.repo_key ELSE s.cwd END AS id, p.name AS name
      FROM ${GRANT_FROM} LEFT JOIN projects p ON p.id = o.project_id
      WHERE ${visibleWhere(db).join(' AND ')} AND (o.project_id IS NOT NULL OR s.repo_key IS NOT NULL OR ${CWD_OK}))
      WHERE id IS NOT NULL AND mcp_key_ok(kind, id) AND (? IS NULL OR (kind, id) > (?, ?))
        AND (? = '' OR instr(lower(id), ?) > 0 OR instr(lower(coalesce(name, '')), ?) > 0)
      ORDER BY kind, id LIMIT ${PAGE + 1}`).all(after ? 1 : null, after?.[0] ?? null, after?.[1] ?? null, f, f, f) as { kind: string; id: string; name: string | null }[];
    return take(rows.map((r) => grouping(r.kind, r.id, r.name, q.home)), (c) => [c.kind, c.kind === 'project' ? c.uid : c.kind === 'repo' ? c.key : (c as { path: string }).path], false);
  }
  if (q.list === 'profiles') {
    const after = cursorOf(q.cursor, 2);
    if (after === false) return null;
    const rows = db.prepare(`SELECT id, agent, origin, root FROM profiles WHERE mcp_key_ok(agent, id) AND (? IS NULL OR (agent, id) > (?, ?))
        AND (? = '' OR instr(lower(agent || ' ' || id || ' ' || root), ?) > 0) ORDER BY agent, id LIMIT ${PAGE + 1}`)
      .all(after ? 1 : null, after?.[0] ?? null, after?.[1] ?? null, f, f) as { id: string; agent: string; origin: string; root: string }[];
    return take(rows.map((p): Candidate => ({ kind: 'profile', agent: p.agent, profile: p.id, label: profileLabel(p.origin, p.root, q.home) })),
      (c) => [(c as { agent: string }).agent, (c as { profile: string }).profile], false);
  }
  const after = cursorOf(q.cursor, 1);
  if (after === false) return null;
  const rows = db.prepare(`SELECT sc.scope_key AS key, sc.agent, sc.profile_id AS profile, p.origin, p.root,
      (SELECT max(x.measured_at) FROM usage_history x WHERE x.usage_scope_id = sc.id) AS at
    FROM usage_scopes sc LEFT JOIN profiles p ON p.id = sc.profile_id
    WHERE sc.verified = 1 AND mcp_key_ok(sc.scope_key) AND (? IS NULL OR sc.scope_key > ?) AND (? = '' OR instr(lower(sc.scope_key || ' ' || sc.agent), ?) > 0)
    ORDER BY sc.scope_key LIMIT ${PAGE + 1}`).all(after ? 1 : null, after?.[0] ?? null, f, f) as { key: string; agent: string; profile: string; origin: string | null; root: string | null; at: number | null }[];
  return take(rows.map((u): Candidate => ({ kind: 'usage', key: u.key, agent: u.agent, profile: u.profile, label: u.origin !== null && u.root !== null ? profileLabel(u.origin, u.root, q.home) : u.profile, at: u.at })),
    (c) => [(c as { key: string }).key], false);
}

const idLen = (c: Check) => (c.kind === 'profile' ? c.profile.length : c.kind === 'usage' ? c.key.length : c.project.kind === 'project' ? c.project.uid.length : c.project.kind === 'repo' ? c.project.key.length : c.project.path.length);
/** Whether one identity is a current candidate (S3: required for every addition). */
export function isCandidate(db: DatabaseSync, c: Check): boolean {
  if (idLen(c) > MCP_ID) return false;
  if (c.kind === 'profile') return db.prepare('SELECT 1 FROM profiles WHERE id = ? AND agent = ?').get(c.profile, c.agent) !== undefined;
  if (c.kind === 'usage') return db.prepare('SELECT 1 FROM usage_scopes WHERE scope_key = ? AND verified = 1').get(c.key) !== undefined;
  const p = c.project;
  const [term, arg] = p.kind === 'project' ? ['EXISTS (SELECT 1 FROM projects x WHERE x.id = o.project_id AND x.uid = ?)', p.uid]
    : p.kind === 'repo' ? ['(o.project_id IS NULL AND s.repo_key = ?)', p.key] : [`(o.project_id IS NULL AND s.repo_key IS NULL AND s.cwd = ? AND ${CWD_OK})`, p.path];
  return db.prepare(`SELECT 1 FROM ${GRANT_FROM} WHERE ${visibleWhere(db).join(' AND ')} AND ${term} LIMIT 1`).get(arg) !== undefined;
}

/** C5/S3: the human label shown beside an exact identity in main's confirmation; null when the identity is unknown here. */
export function labelOf(db: DatabaseSync, h: string, c: Check): string | null {
  if (c.kind === 'profile') {
    const p = db.prepare('SELECT origin, root FROM profiles WHERE id = ? AND agent = ?').get(c.profile, c.agent) as { origin: string; root: string } | undefined;
    return p ? profileLabel(p.origin, p.root, h) : null;
  }
  if (c.kind === 'usage') {
    const u = db.prepare('SELECT sc.agent, p.origin, p.root FROM usage_scopes sc LEFT JOIN profiles p ON p.id = sc.profile_id WHERE sc.scope_key = ?').get(c.key) as { agent: string; origin: string | null; root: string | null } | undefined;
    return u ? `${u.agent} · ${u.origin !== null && u.root !== null ? profileLabel(u.origin, u.root, h) : 'unknown profile'}` : null;
  }
  const p = c.project;
  if (p.kind === 'project') return (db.prepare('SELECT name FROM projects WHERE uid = ?').get(p.uid) as { name: string } | undefined)?.name ?? null;
  return p.kind === 'repo' ? repoLabel(p.key) : home(p.path, h);
}

/** S4: the saved grant in grant order (profiles, projects, usage keys), paged at its revision; never the credential or the id. */
export function grantPage(db: DatabaseSync, q: { home: string; grant: Grant; cursor: string | null }): { revision: number; control: boolean; items: (Saved & { available: boolean })[]; next: string | null } | null {
  const g = q.grant, after = cursorOf(q.cursor, 1);
  if (after === false || (after && !/^\d{1,4}$/.test(after[0]!))) return null;
  const checks: Check[] = [...(g.sessions?.profiles ?? []).map((p): Check => ({ kind: 'profile', agent: p.agent, profile: p.profile })),
    ...(g.sessions?.projects ?? []).map((p): Check => ({ kind: 'project', project: p })), ...g.usage.map((k): Check => ({ kind: 'usage', key: k }))];
  const start = after ? Number(after[0]) + 1 : 0;
  const rows = checks.slice(start, start + PAGE + 1).map((c, j) => {
    const available = isCandidate(db, c), label = labelOf(db, q.home, c), i = start + j;
    const item: Saved = c.kind === 'profile' ? { kind: 'profile', agent: c.agent, profile: c.profile, label: label ?? `${c.agent} · ${c.profile}` }
      : c.kind === 'usage' ? { kind: 'usage', key: c.key, label: label ?? c.key }
        : c.project.kind === 'project' ? { kind: 'project', uid: c.project.uid, label: label ?? 'Unavailable project', why: `Manual project ${c.project.uid}` }
          : grouping(c.project.kind, c.project.kind === 'repo' ? c.project.key : c.project.path, null, q.home);
    return { ...item, available, i };
  });
  const page = take(rows, (x) => [String(x.i)], start + rows.length < checks.length);
  return page && { revision: g.revision, control: g.control, items: page.items.map(({ i: _, ...x }) => x), next: page.next };
}
