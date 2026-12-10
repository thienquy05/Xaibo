// V1C-T05c (XAIBO-PROD-755, run 394; PRD FR-40 usage, plan V1C-T05 record C sections 3-5, V1C-T04 record B usage scopes): the usage
// tool. kind sessions: keyset pages of at most 200 granted sessions (or one session by ref), each with the page's tokens and money
// (the client sums pages; complete on the last); with since/until only in-window requests count. kind scopes and history: account
// usage, only under the separate usage grant, only for granted scopes that are verified in the store, checked in the same
// statement; a missing, ungranted or unverified scope answers alike. Never the monthly ledger (setup record G).
import type { DatabaseSync } from 'node:sqlite';
import { clean, count, cursors, fail, int, OMITTED, ok, only, page, PAGE, type Json, type ToolResult } from '../envelope.ts';
import { GRANT_FROM, grantWhere, type Grant } from '../grants.ts';
import { NOT_INCLUDED_HEAD } from '../live.ts';
import { money, sessionMoney } from '../money.ts';
import { filtersOf } from './sessions.ts';

const SESSION_PAGE = 200, STREAMS = 8;
const REF = /^s[1-9][0-9]{0,15}$/, SCOPE = /^u[1-9][0-9]{0,15}$/;
const KEYS: Record<string, string[]> = {
  sessions: ['kind', 'agents', 'profiles', 'projects', 'since', 'until', 'ref', 'cursor'],
  scopes: ['kind', 'cursor'],
  history: ['kind', 'scope', 'stream', 'since', 'until', 'cursor'],
};
const refId = (x: unknown, re: RegExp) => (typeof x === 'string' && re.test(x) && int(Number(x.slice(1))) ? Number(x.slice(1)) : null);
const keyOf = (k: unknown, width: number) => (k === undefined ? null : Array.isArray(k) && k.length === width && k.every(int) ? k as number[] : undefined);
const DENIED = () => fail('Xaibo access not granted');
const time = (x: unknown) => x === undefined || (int(x) && x >= 0);

/** R-ab2-2: a call the reader would answer access-denied (its arguments valid, its kind not granted), so mcpTools answers before the
 *  store is opened; any other call reaches the read, whose own checks (kept) answer it as before. */
export function usageDenied(g: Grant, a: Json): boolean {
  const kind = a.kind;
  if (typeof kind !== 'string' || !Object.hasOwn(KEYS, kind) || !only(a, KEYS[kind]!) || (kind === 'sessions' ? g.sessions !== null : g.usage.length > 0)) return false;
  const key = keyOf(cursors('usage', a).decode(), kind === 'history' ? 2 : 1);
  return key !== undefined && (kind === 'sessions' ? a.ref === undefined || refId(a.ref, REF) !== null
    : kind === 'scopes' || (refId(a.scope, SCOPE) !== null && typeof a.stream === 'string' && a.stream.length > 0 && a.stream.length <= 128 && time(a.since) && time(a.until)));
}

export function usageTool(db: DatabaseSync, g: Grant, a: Json, now: number): ToolResult {
  const bad = () => fail('Invalid arguments');
  const kind = a.kind;
  if (typeof kind !== 'string' || !Object.hasOwn(KEYS, kind) || !only(a, KEYS[kind]!)) return bad();
  const c = cursors('usage', a);
  if (kind === 'sessions') return sessionsKind(db, g, a, now, c);
  if (kind === 'scopes') return scopesKind(db, g, a, now, c);
  return historyKind(db, g, a, now, c);
}

type C = ReturnType<typeof cursors>;

function sessionsKind(db: DatabaseSync, g: Grant, a: Json, now: number, c: C): ToolResult {
  const key = keyOf(c.decode(), 1);
  if (key === undefined) return fail('Invalid arguments');
  const ref = a.ref === undefined ? null : refId(a.ref, REF);
  if (a.ref !== undefined && ref === null) return fail('Invalid arguments');
  if (g.sessions === null) return DENIED();
  const f = filtersOf(g, a);
  if ('content' in f) return f;
  const w = grantWhere(db, f.scope);
  const where = [...w.where], args: (string | number)[] = [...w.args];
  if (f.since !== undefined) { where.push('coalesce(s.last_activity, s.started_at) >= ?'); args.push(f.since); }
  if (f.until !== undefined) { where.push('coalesce(s.started_at, s.last_activity) < ?'); args.push(f.until); }
  if (ref !== null) { where.push('s.id = ?'); args.push(ref); }
  if (key) { where.push('s.id > ?'); args.push(key[0]!); }
  const ids = (db.prepare(`SELECT s.id FROM ${GRANT_FROM} WHERE ${where.join(' AND ')} ORDER BY s.id LIMIT ${SESSION_PAGE + 1}`).all(...args) as { id: number }[]).map((r) => r.id);
  if (ref !== null && ids.length === 0) return fail('Session not found');
  const more = ids.length > SESSION_PAGE;
  const mine = ids.slice(0, SESSION_PAGE);
  const filter = f.since !== undefined || f.until !== undefined ? { ...(f.since !== undefined ? { from: f.since } : {}), ...(f.until !== undefined ? { to: f.until } : {}) } : undefined;
  const timed = filter ? ` AND source_ts IS NOT NULL${f.since !== undefined ? ' AND source_ts >= ?' : ''}${f.until !== undefined ? ' AND source_ts < ?' : ''}` : '';
  const tArgs = [JSON.stringify(mine), ...(f.since !== undefined ? [f.since] : []), ...(f.until !== undefined ? [f.until] : [])];
  // a component with no observation is null, not 0; completeness follows the app's token rule (api.ts ROW tokens_gap)
  const total = (c: string) => `CASE WHEN COUNT(${c}) = 0 THEN NULL ELSE TOTAL(${c}) END AS ${c}`;
  const t = db.prepare(`SELECT COUNT(*) AS n, ${total('uncached_input')}, ${total('output')}, ${total('cache_read')}, ${total('cache_write')},
    SUM(uncached_input IS NULL OR cache_read IS NULL OR output IS NULL OR (cache_write IS NULL AND json_extract(completeness, '$.cacheWrite') = 'missing')) AS gaps
    FROM usage WHERE scope = 'message' AND session_id IN (SELECT value FROM json_each(?))${timed}`).get(...tArgs) as Json;
  const undated = filter ? db.prepare("SELECT 1 FROM usage WHERE scope = 'message' AND source_ts IS NULL AND session_id IN (SELECT value FROM json_each(?)) LIMIT 1").get(JSON.stringify(mine)) !== undefined : false;
  const tokens = { input: count(t.uncached_input), output: count(t.output), cache_read: count(t.cache_read), cache_write: count(t.cache_write),
    complete: (t.n as number) > 0 && !t.gaps && !undated };
  const cost = money(db, mine.map((id) => sessionMoney(db, id, filter)));
  return ok({ as_of: now, live: NOT_INCLUDED_HEAD, kind: 'sessions', tokens, cost, sessions_counted: mine.length, complete: !more, truncated: false,
    ...(more ? { next: c.encode([mine.at(-1)!]) } : {}) });
}

/** Granted, verified scopes only: the scope's key must be in the grant (parameter: the grant's keys as JSON). */
const GRANTED = 'sc.verified = 1 AND sc.scope_key IN (SELECT value FROM json_each(?))';

function scopesKind(db: DatabaseSync, g: Grant, _a: Json, now: number, c: C): ToolResult {
  const key = keyOf(c.decode(), 1);
  if (key === undefined) return fail('Invalid arguments');
  if (g.usage.length === 0) return DENIED();
  const rows = db.prepare(`SELECT sc.id, sc.agent, sc.profile_id AS profile FROM usage_scopes sc
    WHERE ${GRANTED}${key ? ' AND sc.id > ?' : ''} ORDER BY sc.id LIMIT ${PAGE + 1}`).all(JSON.stringify(g.usage), ...(key ?? [])) as (Json & { id: number })[];
  // the streams first, then one indexed point read per stream (usage_history_stream), never a scan of the whole history
  const streamsOf = db.prepare(`SELECT DISTINCT limit_id FROM usage_history WHERE usage_scope_id = ? ORDER BY limit_id LIMIT ${STREAMS + 1}`);
  const lastOf = db.prepare(`SELECT limit_id AS stream, used_percent, window_minutes, resets_at, measured_at FROM usage_history
    WHERE usage_scope_id = ? AND limit_id = ? ORDER BY measured_at DESC, id DESC LIMIT 1`);
  const latest = { all: (id: number) => (streamsOf.all(id) as { limit_id: string }[]).map((s) => lastOf.get(id, s.limit_id) as Json) };
  const item = (r: Json & { id: number }, minimal = false): Json => {
    const streams = latest.all(r.id) as Json[];
    return { ref: `u${r.id}`, agent: minimal ? OMITTED : clean(r.agent), profile: minimal ? OMITTED : clean(r.profile),
      streams: streams.slice(0, STREAMS).map((s) => ({ stream: minimal ? OMITTED : clean(s.stream), used_percent: typeof s.used_percent === 'number' ? s.used_percent : null,
        window_minutes: count(s.window_minutes), resets_at: int(s.resets_at) ? s.resets_at : null, measured_at: int(s.measured_at) ? s.measured_at : null })),
      ...(streams.length > STREAMS ? { streams_more: true } : {}) };
  };
  return page({ as_of: now, live: NOT_INCLUDED_HEAD, kind: 'scopes' }, rows, { item: (r) => item(r), minimal: (r) => item(r, true), next: (r) => c.encode([r.id]) });
}

function historyKind(db: DatabaseSync, g: Grant, a: Json, now: number, c: C): ToolResult {
  const key = keyOf(c.decode(), 2);
  const id = refId(a.scope, SCOPE);
  if (key === undefined || id === null || typeof a.stream !== 'string' || a.stream.length === 0 || a.stream.length > 128 || !time(a.since) || !time(a.until)) return fail('Invalid arguments');
  if (g.usage.length === 0) return DENIED();
  const keys = JSON.stringify(g.usage);
  if (db.prepare(`SELECT 1 FROM usage_scopes sc WHERE sc.id = ? AND ${GRANTED}`).get(id, keys) === undefined) return fail('Usage scope not found');
  const where = [`sc.id = ? AND ${GRANTED}`, 'h.limit_id = ?'], args: (string | number)[] = [id, keys, a.stream];
  if (a.since !== undefined) { where.push('h.measured_at >= ?'); args.push(a.since as number); }
  if (a.until !== undefined) { where.push('h.measured_at < ?'); args.push(a.until as number); }
  if (key) { where.push('(h.measured_at > ? OR (h.measured_at = ? AND h.id > ?))'); args.push(key[0]!, key[0]!, key[1]!); }
  const rows = db.prepare(`SELECT h.id, h.measured_at, h.used_percent, h.window_minutes, h.resets_at, h.as_of IS NOT NULL AS known
    FROM usage_scopes sc JOIN usage_history h ON h.usage_scope_id = sc.id WHERE ${where.join(' AND ')} ORDER BY h.measured_at, h.id LIMIT ${PAGE + 1}`).all(...args) as (Json & { id: number; measured_at: number })[];
  const item = (r: Json): Json => ({ measured_at: r.measured_at, used_percent: typeof r.used_percent === 'number' ? r.used_percent : null,
    window_minutes: count(r.window_minutes), resets_at: int(r.resets_at) ? r.resets_at : null, source_time_known: r.known === 1 });
  return page({ as_of: now, live: NOT_INCLUDED_HEAD, kind: 'history', scope: a.scope, stream: clean(a.stream) }, rows, { item, minimal: item, next: (r) => c.encode([r.measured_at, r.id]) });
}
