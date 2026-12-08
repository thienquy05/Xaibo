// V1C-T05a (XAIBO-PROD-753, run 392; PRD FR-40 session, record C r4 sections 1-3, T05a review fixes): one session by its opaque ref.
// The ref is looked up together with the full grant predicate in one statement, so a ref outside the grant answers exactly like a
// missing one (record B S-8), and every view statement carries the predicate again (record C section 5). Views: summary (the row,
// stored coverage codes, the latest context reading, the money object: V1C-T05c), and forward pages of visible main-transcript
// messages, turns, main tool calls (both linked events in this session, not subagent, current: as the app's eachMainCall; no
// arguments or results; duration from the linked events as callDuration) and message-scope usage rows.
import type { DatabaseSync } from 'node:sqlite';
import { VISIBLE } from '../../service/history/visible.ts';
import { clean, count, cursors, fail, int, OMITTED, only, page, shrink, stored, TEXT, type Json, type ToolResult } from '../envelope.ts';
import { GRANT_FROM, grantWhere, narrow, type Grant } from '../grants.ts';
import { money, sessionMoney } from '../money.ts';
import { liveHead, NOT_INCLUDED_HEAD, type Deferred } from '../live.ts';
import { item, keyOf, ROW_COLS, TEXT_FIELDS, type Row } from './sessions.ts';

const VIEWS = ['summary', 'messages', 'turns', 'tools', 'usage'] as const;
type View = (typeof VIEWS)[number];
const REF = /^s[1-9][0-9]{0,15}$/;
const num = (x: unknown) => (int(x) ? x : null);
/** An event linked to a call counts when absent, or in this session, main thread, current revision. */
const MAIN = (e: string) => `(${e}.id IS NULL OR (${e}.session_id = t.session_id AND ${e}.subagent_native_id IS NULL AND ${e}.revision_status = 'current'))`;

type Q = Record<string, unknown> & { id: number };
interface List { from: string; cond: string; extra: (id: number) => number[]; after: string; order: string; cols: string; key: (r: Q) => number[]; item: (r: Q) => Json; minimal: (r: Q) => Json }
const LISTS: Record<Exclude<View, 'summary'>, List> = {
  messages: {
    from: 'JOIN events e ON e.session_id = s.id', cond: VISIBLE, extra: (id) => [id],
    cols: `e.id, e.source_seq AS q, e.source_ts AS at, ${stored('e.kind')} AS kind, ${stored('e.role')} AS role, ${stored('e.content')} AS text`,
    after: '(e.source_seq > ? OR (e.source_seq = ? AND e.id > ?))', order: 'e.source_seq, e.id', key: (r) => [r.q as number, r.id],
    item: (r) => ({ at: num(r.at), kind: clean(r.kind), role: clean(r.role), text: clean(r.text, TEXT) }),
    minimal: (r) => ({ at: num(r.at), kind: OMITTED, role: OMITTED, text: OMITTED }),
  },
  turns: {
    from: 'JOIN turns t ON t.session_id = s.id', cond: '1', extra: () => [],
    cols: `t.id, t.started_at, t.ended_at, ${stored('t.outcome')} AS outcome, ${stored('t.model_id')} AS model`,
    after: 't.id > ?', order: 't.id', key: (r) => [r.id],
    item: (r) => ({ started_at: num(r.started_at), ended_at: num(r.ended_at), outcome: clean(r.outcome), model: clean(r.model) }),
    minimal: (r) => ({ started_at: num(r.started_at), ended_at: num(r.ended_at), outcome: OMITTED, model: OMITTED }),
  },
  tools: {
    from: 'JOIN tool_calls t ON t.session_id = s.id LEFT JOIN events a ON a.id = t.args_event_id LEFT JOIN events r ON r.id = t.result_event_id',
    cond: `${MAIN('a')} AND ${MAIN('r')}`, extra: () => [],
    cols: `t.id, ${stored('t.tool')} AS tool, ${stored('t.server')} AS server, a.source AS a_src, a.source_ts AS a_ts, r.source AS r_src, r.source_ts AS r_ts,
      t.result_event_id IS NOT NULL AS has_result`,
    after: 't.id > ?', order: 't.id', key: (r) => [r.id],
    item: (r) => ({ tool: clean(r.tool), server: clean(r.server), at: num(r.a_ts), duration_ms: duration(r), has_result: r.has_result === 1 }),
    minimal: (r) => ({ tool: OMITTED, server: OMITTED, at: num(r.a_ts), duration_ms: duration(r), has_result: r.has_result === 1 }),
  },
  usage: {
    from: 'JOIN usage u ON u.session_id = s.id', cond: "u.scope = 'message'", extra: () => [],
    cols: `u.id, u.source_ts AS at, ${stored('u.model_id')} AS model, u.uncached_input, u.output, u.cache_read, u.cache_write`,
    after: 'u.id > ?', order: 'u.id', key: (r) => [r.id],
    item: (r) => ({ at: num(r.at), model: clean(r.model), input: count(r.uncached_input), output: count(r.output), cache_read: count(r.cache_read), cache_write: count(r.cache_write) }),
    minimal: (r) => ({ at: num(r.at), model: OMITTED, input: count(r.uncached_input), output: count(r.output), cache_read: count(r.cache_read), cache_write: count(r.cache_write) }),
  },
};
/** As the app's callDuration: both linked events from the same source with known times, never negative. */
function duration(r: Q): number | null {
  if (r.a_src === null || r.a_src !== r.r_src || !int(r.a_ts) || !int(r.r_ts)) return null;
  const ms = (r.r_ts as number) - (r.a_ts as number);
  return ms >= 0 ? ms : null;
}

const SUMMARY_COLS = `${ROW_COLS},
  EXISTS (SELECT 1 FROM source_files f WHERE f.session_id = s.id AND f.status = 'compressed_not_imported') AS c_compressed,
  EXISTS (SELECT 1 FROM source_files f WHERE f.session_id = s.id AND f.status = 'oversized') AS c_oversized,
  EXISTS (SELECT 1 FROM hook_gaps h WHERE h.agent = s.agent AND h.native_session_id = s.native_session_id) AS c_hook_gap,
  (SELECT json_object('used', c.used_tokens, 'window', c.window_tokens, 'percentage', c.percentage, 'as_of', c.as_of) FROM context_snapshots c
    WHERE c.session_id = s.id ORDER BY c.generation DESC, c.id DESC LIMIT 1) AS ctx`;

export function sessionTool(db: DatabaseSync, g: Grant, a: Json, now: number): ToolResult | Deferred {
  const bad = () => fail('Invalid arguments');
  if (!only(a, ['ref', 'view', 'cursor']) || typeof a.ref !== 'string' || !REF.test(a.ref) || !int(Number(a.ref.slice(1)))) return bad();
  const view = (a.view === undefined ? 'summary' : a.view) as View;
  if (!VIEWS.includes(view)) return bad();
  const c = cursors('session', a);
  const k = c.decode();
  const width = view === 'messages' ? 2 : 1;
  const key = k === undefined ? null : view !== 'summary' && Array.isArray(k) && k.length === width && k.every(int) ? k as number[] : undefined;
  if (key === undefined) return bad();
  const scope = narrow(g, {});
  if (scope === 'denied' || scope === 'outside') return fail('Xaibo access not granted');
  const id = Number(a.ref.slice(1));
  const w = grantWhere(db, scope);
  const G = `s.id = ? AND ${w.where.join(' AND ')}`;
  const row = db.prepare(`SELECT ${view === 'summary' ? SUMMARY_COLS : 's.id'} FROM ${GRANT_FROM} WHERE ${G}`).get(id, ...w.args) as Row | undefined;
  if (!row) return fail('Session not found');
  const head: Json = { as_of: now, ref: a.ref, view };
  if (view === 'summary') {
    const coverage = [row.c_compressed === 1 && 'compressed', row.c_oversized === 1 && 'oversized', int(row.quarantined_count) && row.quarantined_count > 0 && 'quarantined',
      int(row.drift) && row.drift > 0 && 'drift', row.c_hook_gap === 1 && 'hook-gap'].filter(Boolean);
    let context: Json | null = null;
    try {
      const cx = typeof row.ctx === 'string' ? JSON.parse(row.ctx) as Json : null;
      if (cx) context = { used: count(cx.used), window: count(cx.window), as_of: num(cx.as_of),
        percentage: typeof cx.percentage === 'number' && Number.isFinite(cx.percentage) ? Math.min(100, Math.max(0, cx.percentage)) : null };
    } catch { context = null; }
    const cost = money(db, [sessionMoney(db, id)]);
    const k = keyOf(row);
    // V1C-T06: live state for this one session is asked after the read; the summary is built from the answer
    return { live: k ? [k] : [], finish: (l) => {
      const { ref: _ref, ...fields } = item(row, l.available ? l.status : null);
      return shrink({ ...head, ...fields, live: liveHead(l), coverage, context, cost }, TEXT_FIELDS);
    } };
  }
  const l = LISTS[view];
  const sql = `SELECT ${l.cols} FROM ${GRANT_FROM} ${l.from} WHERE ${G} AND ${l.cond}${key ? ` AND ${l.after}` : ''} ORDER BY ${l.order} LIMIT 21`;
  const keyArgs = key === null ? [] : view === 'messages' ? [key[0]!, key[0]!, key[1]!] : key;
  const rows = db.prepare(sql).all(id, ...w.args, ...l.extra(id), ...keyArgs) as Q[];
  return page({ ...head, live: NOT_INCLUDED_HEAD }, rows, { item: l.item, minimal: l.minimal, next: (r) => c.encode(l.key(r)) });
}
