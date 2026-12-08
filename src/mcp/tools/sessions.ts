// V1C-T05a (XAIBO-PROD-753, run 392; PRD FR-40 sessions, record C r4 sections 1-3): the sessions tool and the session row shared with
// the session tool. Only granted, visible sessions (record B predicate over GRANT_FROM); order last_activity DESC (unknown last), id;
// keyset cursor. Live state never comes from here: lifecycle and health are null and live is unavailable until T06 asks the service.
import type { DatabaseSync } from 'node:sqlite';
import { GRANT_FROM, grantWhere, narrow, type Filter, type Grant, type Scope } from '../grants.ts';
import { clean, count, cursors, fail, int, OMITTED, only, page, stored, TEXT, type Json, type ToolResult } from '../envelope.ts';

export const LIVE = { available: false, reason: 'Live state unavailable' };
/** Text fields in the order a too-large result gives them up (shape kept: project keeps its kind). */
const TEXT_FIELDS = ['title', 'native_id', 'cwd', 'model', 'project.label', 'agent', 'profile'];

/** The columns of one session row (sessions as s, overlays as o). */
export const ROW_COLS = `s.id, ${stored('s.agent')} AS agent, ${stored('s.profile_id')} AS profile, ${stored('s.native_session_id')} AS native,
  CASE WHEN s.title IS NOT NULL THEN ${stored('s.title')} ELSE ${stored('s.ai_title')} END AS title, ${stored('s.cwd')} AS cwd, ${stored('s.current_model')} AS model, s.started_at, s.last_activity,
  s.native_available, s.native_archived, s.drift, s.quarantined_count,
  CASE WHEN o.project_id IS NOT NULL THEN 'project' WHEN s.repo_key IS NOT NULL THEN 'repo' WHEN length(s.cwd) BETWEEN 1 AND 32768 THEN 'cwd' END AS pkind,
  CASE WHEN o.project_id IS NOT NULL THEN (SELECT ${stored('p.name')} FROM projects p WHERE p.id = o.project_id) WHEN s.repo_key IS NOT NULL THEN ${stored('s.repo_key')}
    ELSE ${stored('s.cwd')} END AS plabel,
  (SELECT CASE WHEN COUNT(u.uncached_input) + COUNT(u.cache_read) + COUNT(u.cache_write) + COUNT(u.output) = 0 THEN NULL
    ELSE TOTAL(COALESCE(u.uncached_input, 0) + COALESCE(u.cache_read, 0) + COALESCE(u.cache_write, 0) + COALESCE(u.output, 0)) END
    FROM usage u WHERE u.session_id = s.id AND u.scope = 'message') AS tokens,
  EXISTS (SELECT 1 FROM usage u WHERE u.session_id = s.id AND u.scope = 'message' AND (u.uncached_input IS NULL OR u.cache_read IS NULL
    OR u.output IS NULL OR (u.cache_write IS NULL AND json_extract(u.completeness, '$.cacheWrite') = 'missing'))) AS tokens_gap`;
export type Row = Record<string, unknown> & { id: number; last_activity: number | null };

/** The item with each text field produced by `text` (cleaned, or OMITTED for the minimal form, which never sanitizes). */
function build(r: Row, text: (v: unknown, max?: number) => string | null): Json {
  return {
    ref: `s${r.id}`, agent: text(r.agent), profile: text(r.profile), native_id: text(r.native), title: text(r.title, TEXT), cwd: text(r.cwd),
    project: r.pkind ? { kind: r.pkind, label: text(r.plabel) } : null, model: text(r.model),
    started_at: int(r.started_at) ? r.started_at : null, last_activity: int(r.last_activity) ? r.last_activity : null,
    tokens: count(r.tokens), tokens_complete: r.tokens_gap === 0, native: { available: r.native_available !== 0, archived: r.native_archived === 1 },
    lifecycle: null, health: null,
  };
}
export const item = (r: Row): Json => build(r, clean);
/** What still fits when nothing else does: every text field OMITTED, built from the raw row without sanitizing (review #5). */
export const minimal = (r: Row): Json => build(r, (v) => (v === null || v === undefined ? null : OMITTED));
export { TEXT_FIELDS };

const FILTER_KEYS = ['agents', 'profiles', 'projects', 'since', 'until', 'cursor'];
const time = (x: unknown) => x === undefined || (int(x) && x >= 0);

/** Validated filter arguments, or the fixed error to answer. */
export function filtersOf(g: Grant, a: Json): { scope: Scope; since?: number; until?: number } | ToolResult {
  if (!time(a.since) || !time(a.until)) return fail('Invalid arguments');
  const n = narrow(g, { agents: a.agents, profiles: a.profiles, projects: a.projects } as Filter);
  if (n === 'denied') return fail('Xaibo access not granted');
  if (n === 'outside') return fail('Outside this grant');
  return { scope: n, ...(a.since !== undefined ? { since: a.since as number } : {}), ...(a.until !== undefined ? { until: a.until as number } : {}) };
}

export function sessionsTool(db: DatabaseSync, g: Grant, a: Json, now: number): ToolResult {
  if (!only(a, FILTER_KEYS)) return fail('Invalid arguments');
  const c = cursors('sessions', a);
  const k = c.decode();
  const key = k === undefined ? null : k !== null && typeof k === 'object' && !Array.isArray(k) && Object.keys(k).length === 2
    && int((k as Json).id) && ((k as Json).a === null || int((k as Json).a)) ? k as { a: number | null; id: number } : undefined;
  if (key === undefined) return fail('Invalid arguments');
  const f = filtersOf(g, a);
  if ('content' in f) return f;
  const w = grantWhere(db, f.scope);
  const where = [...w.where], args: (string | number)[] = [...w.args];
  if (f.since !== undefined) { where.push('coalesce(s.last_activity, s.started_at) >= ?'); args.push(f.since); }
  if (f.until !== undefined) { where.push('coalesce(s.started_at, s.last_activity) < ?'); args.push(f.until); }
  if (key) {
    if (key.a === null) { where.push('(s.last_activity IS NULL AND s.id > ?)'); args.push(key.id); }
    else { where.push('(s.last_activity < ? OR s.last_activity IS NULL OR (s.last_activity = ? AND s.id > ?))'); args.push(key.a, key.a, key.id); }
  }
  const rows = db.prepare(`SELECT ${ROW_COLS} FROM ${GRANT_FROM} WHERE ${where.join(' AND ')} ORDER BY s.last_activity DESC, s.id LIMIT 21`).all(...args) as Row[];
  const head: Json = { as_of: now, live: LIVE, ...(rows.length === 0 && !key ? { note: 'No sessions in this grant' } : {}) };
  return page(head, rows, { item, minimal, next: (r) => c.encode({ a: int(r.last_activity) ? r.last_activity : null, id: r.id }) });
}
