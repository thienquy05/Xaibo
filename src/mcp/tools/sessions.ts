// V1C-T05a (XAIBO-PROD-753, run 392; PRD FR-40 sessions, record C r4 sections 1-3): the sessions tool and the session row shared with
// the session tool. Only granted, visible sessions (record B predicate over GRANT_FROM); order last_activity DESC (unknown last), id;
// keyset cursor. V1C-T06 (record D r3 section 5): the rows are read, then live state is asked for the (at most 20) shown rows only
// (row 21 only signals a next page), and the page is built from the answer: lifecycle and health per item, null when absent.
import type { DatabaseSync } from 'node:sqlite';
import { GRANT_FROM, grantWhere, narrow, type Filter, type Grant, type Scope } from '../grants.ts';
import { clean, count, cursors, DENIED, fail, int, OMITTED, only, page, PAGE, stored, TEXT, time, type Json, type ToolResult } from '../envelope.ts';
import { liveHead, type Deferred, type LiveState } from '../live.ts';
import { liveKey, type LiveKey } from '../../shared/hook-protocol.ts';

/** Text fields in the order a too-large result gives them up (shape kept: project keeps its kind). */
export const TEXT_FIELDS = ['title', 'native_id', 'cwd', 'model', 'project.label', 'agent', 'profile'];

/** The columns of one session row (sessions as s, overlays as o). */
export const ROW_COLS = `s.id, ${stored('s.agent')} AS agent, ${stored('s.profile_id')} AS profile, ${stored('s.native_session_id')} AS native,
  CASE WHEN s.title IS NOT NULL THEN ${stored('s.title')} ELSE ${stored('s.ai_title')} END AS title, ${stored('s.cwd')} AS cwd, ${stored('s.current_model')} AS model, s.started_at, s.last_activity,
  s.native_available, s.native_archived, s.drift, s.quarantined_count,
  s.agent AS k_agent, s.profile_id AS k_profile, CASE WHEN octet_length(s.native_session_id) <= 4096 THEN s.native_session_id END AS k_native,
  CASE WHEN o.project_id IS NOT NULL THEN 'project' WHEN s.repo_key IS NOT NULL THEN 'repo' WHEN length(s.cwd) BETWEEN 1 AND 32768 THEN 'cwd' END AS pkind,
  CASE WHEN o.project_id IS NOT NULL THEN (SELECT ${stored('p.name')} FROM projects p WHERE p.id = o.project_id) WHEN s.repo_key IS NOT NULL THEN ${stored('s.repo_key')}
    ELSE ${stored('s.cwd')} END AS plabel,
  (SELECT CASE WHEN COUNT(u.uncached_input) + COUNT(u.cache_read) + COUNT(u.cache_write) + COUNT(u.output) = 0 THEN NULL
    ELSE TOTAL(COALESCE(u.uncached_input, 0) + COALESCE(u.cache_read, 0) + COALESCE(u.cache_write, 0) + COALESCE(u.output, 0)) END
    FROM usage u WHERE u.session_id = s.id AND u.scope = 'message') AS tokens,
  EXISTS (SELECT 1 FROM usage u WHERE u.session_id = s.id AND u.scope = 'message' AND (u.uncached_input IS NULL OR u.cache_read IS NULL
    OR u.output IS NULL OR (u.cache_write IS NULL AND json_extract(u.completeness, '$.cacheWrite') = 'missing'))) AS tokens_gap`;
export type Row = Record<string, unknown> & { id: number; last_activity: number | null };

/** The live selector of a row (V1C-T06), or null when its identity is too large to have been stored whole. */
export const keyOf = (r: Row): LiveKey | null => (typeof r.k_native === 'string' && typeof r.k_agent === 'string' && typeof r.k_profile === 'string'
  ? { id: r.id, k: liveKey(r.k_agent, r.k_profile, r.k_native) } : null);
type Status = ReadonlyMap<number, LiveState> | null;

/** The item with each text field produced by `text` (cleaned, or OMITTED for the minimal form, which never sanitizes). */
function build(r: Row, text: (v: unknown, max?: number) => string | null, st: Status): Json {
  return {
    ref: `s${r.id}`, agent: text(r.agent), profile: text(r.profile), native_id: text(r.native), title: text(r.title, TEXT), cwd: text(r.cwd),
    project: r.pkind ? { kind: r.pkind, label: text(r.plabel) } : null, model: text(r.model),
    started_at: int(r.started_at) ? r.started_at : null, last_activity: int(r.last_activity) ? r.last_activity : null,
    tokens: count(r.tokens), tokens_complete: r.tokens_gap === 0, native: { available: r.native_available !== 0, archived: r.native_archived === 1 },
    lifecycle: st?.get(r.id)?.lifecycle ?? null, health: st?.get(r.id)?.health ?? null,
  };
}
export const item = (r: Row, st: Status): Json => build(r, clean, st);
/** What still fits when nothing else does: every text field OMITTED, built from the raw row without sanitizing (review #5). */
const minimal = (r: Row, st: Status): Json => build(r, (v) => (v === null || v === undefined ? null : OMITTED), st);

export const FILTER_KEYS = ['agents', 'profiles', 'projects', 'since', 'until', 'cursor'];

/** Validated filter arguments, or the fixed error to answer. `when`: the since/until terms over sessions as s, with their arguments. */
export function filtersOf(g: Grant, a: Json): { scope: Scope; since?: number; until?: number; when: { where: string[]; args: number[] } } | ToolResult {
  if (!time(a.since) || !time(a.until)) return fail('Invalid arguments');
  const n = narrow(g, { agents: a.agents, profiles: a.profiles, projects: a.projects } as Filter);
  if (n === 'denied') return fail(DENIED);
  if (n === 'outside') return fail('Outside this grant');
  const when = { where: [] as string[], args: [] as number[] };
  if (a.since !== undefined) { when.where.push('coalesce(s.last_activity, s.started_at) >= ?'); when.args.push(a.since as number); }
  if (a.until !== undefined) { when.where.push('coalesce(s.started_at, s.last_activity) < ?'); when.args.push(a.until as number); }
  return { scope: n, ...(a.since !== undefined ? { since: a.since as number } : {}), ...(a.until !== undefined ? { until: a.until as number } : {}), when };
}

export function sessionsTool(db: DatabaseSync, g: Grant, a: Json, now: number): ToolResult | Deferred {
  if (!only(a, FILTER_KEYS)) return fail('Invalid arguments');
  const c = cursors('sessions', a);
  const k = c.decode();
  const key = k === undefined ? null : k !== null && typeof k === 'object' && !Array.isArray(k) && Object.keys(k).length === 2
    && int((k as Json).id) && ((k as Json).a === null || int((k as Json).a)) ? k as { a: number | null; id: number } : undefined;
  if (key === undefined) return fail('Invalid arguments');
  const f = filtersOf(g, a);
  if ('content' in f) return f;
  const w = grantWhere(db, f.scope);
  const where = [...w.where, ...f.when.where], args: (string | number)[] = [...w.args, ...f.when.args];
  if (key) {
    if (key.a === null) { where.push('(s.last_activity IS NULL AND s.id > ?)'); args.push(key.id); }
    else { where.push('(s.last_activity < ? OR s.last_activity IS NULL OR (s.last_activity = ? AND s.id > ?))'); args.push(key.a, key.a, key.id); }
  }
  const rows = db.prepare(`SELECT ${ROW_COLS} FROM ${GRANT_FROM} WHERE ${where.join(' AND ')} ORDER BY s.last_activity DESC, s.id LIMIT 21`).all(...args) as Row[];
  const note = rows.length === 0 && !key ? { note: 'No sessions in this grant' } : {};
  return {
    live: rows.slice(0, PAGE).map(keyOf).filter((k) => k !== null),
    finish: (l) => {
      const st = l.available ? l.status : null;
      return page({ as_of: now, live: liveHead(l), ...note }, rows, { item: (r) => item(r, st), minimal: (r) => minimal(r, st),
        next: (r) => c.encode({ a: int(r.last_activity) ? r.last_activity : null, id: r.id }) });
    },
  };
}
