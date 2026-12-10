// V1C-T05b (XAIBO-PROD-754, run 393; PRD FR-40 search, record C r4, security review S5-2/S5-3/S5-4, Codex C2-1): the search tool.
// One statement per batch: event_fts outer (CROSS JOIN, so FTS5 returns rows already in rowid order: no temp b-tree), events with
// VISIBLE's conditions (no content chunks, subagent, injected or non-current rows: what session/messages shows), and the grant
// predicate; ordered by rowid, newest first (BM25 rank depends on corpus-wide statistics, so it would let hidden documents move the
// visible order). Hidden sessions never reach this code, so nothing returned (order, count, cursor) derives from them. Per-match
// hits. A hit is kept only when every query term is still in its text after sanitize() and unicode61-like folding, so a search can
// not confirm a masked value; the check compares whole tokens in order, as FTS5 matches them (T05b security review #1: a substring
// check let a masked `admin` survive through `administrator`), with redaction labels removed first; text over the stored limit can
// not be checked and is dropped. Dropped hits do not end the page: rows are read lazily until PAGE + 1 hits survive or EXAMINE_MAX
// matches past the cursor were examined, then `next` continues from the last row examined. ponytail: residuals (record C r4):
// EXAMINE_MAX masked-only matches in granted sessions show as a short page with `next`; one call may sanitize up to EXAMINE_MAX
// stored texts (each <= 256 KiB) in its read transaction.
import type { DatabaseSync } from 'node:sqlite';
import { VISIBLE_EVENT } from '../../service/history/visible.ts';
import { ftsQuery, SNIPPET_SCAN, snippetOf, termsOf } from '../../service/search/fts.ts';
import { QUERY_MAX } from '../../shared/ipc.ts';
import { sanitize } from '../../shared/sanitize.ts';
import { cursors, fail, int, OMITTED, only, page, PAGE, stored, type Json, type ToolResult } from '../envelope.ts';
import { grantJoin, grantWhere, type Grant } from '../grants.ts';
import { NOT_INCLUDED_HEAD } from '../live.ts';
import { filtersOf } from './sessions.ts';

const EXAMINE_MAX = 2000;
const KEYS = ['query', 'agents', 'profiles', 'projects', 'since', 'until', 'cursor'];
/** unicode61-like: lowercase, then diacritics removed (review #2: lowercase first). */
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
/** Whole folded tokens joined by single spaces, redaction labels removed, padded so a phrase matches only on token edges. */
const tokens = (s: string) => ` ${fold(s.replace(/\[REDACTED(?::[\w-]+)?\]/g, ' ')).split(/[^\p{L}\p{N}\p{Co}]+/u).filter(Boolean).join(' ')} `;

/** The batch statement; parameters: the FTS query, the grant (and time) arguments, then the rowid to continue below. */
export function searchStatement(w: { where: string[] }, after: boolean, limit = EXAMINE_MAX): string {
  return `SELECT m.rowid AS event, e.session_id AS sid, e.source_ts AS at, ${stored('e.content')} AS text
    FROM event_fts m CROSS JOIN events e ON e.id = m.rowid ${grantJoin('s.id = e.session_id')}
    WHERE event_fts MATCH ? AND ${VISIBLE_EVENT} AND ${w.where.join(' AND ')}${after ? ' AND m.rowid < ?' : ''} ORDER BY m.rowid DESC LIMIT ${limit}`;
}

type R = { event: number; sid: number; at: unknown; text: unknown };
type Hit = R & { snippet: string };

export function searchTool(db: DatabaseSync, g: Grant, a: Json, now: number): ToolResult {
  const bad = () => fail('Invalid arguments');
  if (!only(a, KEYS) || typeof a.query !== 'string' || [...a.query].length > QUERY_MAX) return bad();
  const fq = ftsQuery(a.query);
  if (fq === null) return bad();
  const c = cursors('search', a);
  const k = c.decode();
  const key = k === undefined ? null : Array.isArray(k) && k.length === 1 && int(k[0]) && k[0] > 0 ? k[0] : undefined;
  if (key === undefined) return bad();
  const f = filtersOf(g, a);
  if ('content' in f) return f;
  const gw = grantWhere(db, f.scope);
  const w = { where: [...gw.where], args: [...gw.args] as (string | number)[] };
  if (f.since !== undefined) { w.where.push('coalesce(s.last_activity, s.started_at) >= ?'); w.args.push(f.since); }
  if (f.until !== undefined) { w.where.push('coalesce(s.started_at, s.last_activity) < ?'); w.args.push(f.until); }
  const raw = termsOf(a.query), phrases = raw.map((t) => tokens(t)).filter((p) => p.trim() !== '');
  const rows = db.prepare(searchStatement(w, key !== null)).iterate(...(key === null ? [fq, ...w.args] : [fq, ...w.args, key])) as Iterable<R>;
  const hits: Hit[] = [];
  let at = key, examined = 0;
  for (const r of rows) { // lazily: at most one row in memory beyond the kept hits (review #3)
    at = r.event;
    examined++;
    if (typeof r.text === 'string' && r.text !== OMITTED) {
      const text = sanitize(r.text);
      const doc = tokens(text);
      if (phrases.every((p) => doc.includes(p))) hits.push({ ...r, snippet: snippetOf(text.slice(0, SNIPPET_SCAN), raw) });
    }
    if (hits.length > PAGE || examined >= EXAMINE_MAX) break;
  }
  const ended = hits.length <= PAGE && examined < EXAMINE_MAX; // every match past the cursor was examined
  return page({ as_of: now, live: NOT_INCLUDED_HEAD }, hits, { // V1C-T06 (EC-65): history only, never live
    item: (h) => ({ ref: `s${h.sid}`, at: int(h.at) ? h.at : null, snippet: h.snippet }),
    minimal: (h) => ({ ref: `s${h.sid}`, at: int(h.at) ? h.at : null, snippet: OMITTED }),
    next: (h) => c.encode([h.event]),
    ...(!ended && hits.length <= PAGE && at !== null ? { tail: c.encode([at]) } : {}),
  });
}
