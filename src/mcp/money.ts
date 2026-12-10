// V1C-T05c (XAIBO-PROD-755, run 394; PRD FR-40 usage + §5.12, plan V1C-T05 record C section 4): the one money object every MCP
// monetary value is. Built only from the contributions the session cost selection actually used (usage/session-cost.ts, the
// service's own semantics): basis and bases (owner fallback stays visible; several = mixed), coverage (uncertain kept), counts, gaps,
// the latest as_of, the applicable price revisions (newest first) and the reasons an amount is unavailable; no estimate at all is
// null with no-priced-component. Each session is reduced to a bounded part as it is read (T05c review: no page-wide row list), an
// unreadable stored estimate makes only that session unavailable, and the whole object is fitted to MONEY_MAX bytes by dropping list
// entries (with their more flag), so it can never push a result over the 8 KiB cap.
import type { DatabaseSync } from 'node:sqlite';
import { costRows, selectedRows, selectSessionCost, type CostFilter, type CostRow, type SessionCost } from '../service/usage/session-cost.ts';
import { clean, type Json } from './envelope.ts';

const CODE = 64, MONEY_MAX = 2048, GAPS = 16, REASONS = 8, REVISIONS = 4, REVISION_IDS = 64;
interface MoneyPart {
  amount: number | null; coverage: SessionCost['coverage']; opaque: boolean; bases: string[]; requests: number; priced: number;
  gaps: string[]; asOf: number | null; revisions: number[]; reasons: string[];
}
const distinct = <T>(xs: (T | null | undefined)[], max: number) => [...new Set(xs.filter((x): x is T => x !== null && x !== undefined && x !== ''))].slice(0, max);
/** a2: distinct revision ids newest (highest) first, so every cap keeps the newest. */
const newest = (ids: (number | null | undefined)[], max: number) => [...new Set(ids.filter((x): x is number => Number.isSafeInteger(x)))].sort((a, b) => b - a).slice(0, max);
/** The latest safe-integer time, or null. */
const latest = (xs: (number | null | undefined)[]) => xs.reduce<number | null>((m, x) => (Number.isSafeInteger(x) && (m === null || x! > m) ? x! : m), null);

/** One session's part (callers pass only ids from a predicate-checked statement in the same read). */
export function sessionMoney(db: DatabaseSync, sid: number, filter?: CostFilter): MoneyPart {
  let rows: CostRow[];
  try { rows = costRows(db, sid); } catch { // a malformed stored estimate: this session only
    return { amount: null, coverage: 'unavailable', opaque: false, bases: [], requests: 0, priced: 0, gaps: [], asOf: null, revisions: [], reasons: ['unreadable-estimate'] };
  }
  const cost = selectSessionCost(rows, filter), used = selectedRows(rows, filter);
  const requests = used.filter((r) => !r.reported);
  const asOf = latest(used.map((r) => r.asOf));
  return { amount: cost.amountUsd, coverage: cost.coverage, opaque: cost.opaqueExcluded, bases: distinct(used.map((r) => r.basis), 3),
    requests: requests.length, priced: requests.filter((r) => r.amountUsd !== null).length, gaps: distinct(used.flatMap((r) => r.gaps ?? []), GAPS + 1), asOf,
    revisions: newest(used.map((r) => r.revisionId), REVISION_IDS),
    reasons: distinct(used.filter((r) => r.amountUsd === null).map((r) => r.reason), REASONS + 1) };
}

const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x));
const listOf = (xs: string[], max: number, key: string): Json => {
  const out = distinct(xs.map((x) => clean(x, CODE)), Infinity).sort();
  return { [key]: out.slice(0, max), ...(out.length > max ? { [`${key}_more`]: true } : {}) };
};

export function money(db: DatabaseSync, parts: MoneyPart[]): Json {
  const known = parts.filter((p) => p.amount !== null);
  const amount = known.length ? known.reduce((n, p) => n + p.amount!, 0) : null;
  const bases = distinct(parts.flatMap((p) => p.bases), 3).sort();
  const coverage = amount === null ? 'unavailable' : parts.some((p) => p.coverage === 'uncertain') ? 'uncertain'
    : parts.some((p) => p.coverage !== 'full' || p.opaque) ? 'partial' : 'full';
  const requests = parts.reduce((n, p) => n + p.requests, 0), priced = parts.reduce((n, p) => n + p.priced, 0);
  const asOf = latest(parts.map((p) => p.asOf));
  const ids = newest(parts.flatMap((p) => p.revisions), REVISION_IDS);
  const revs = ids.length ? db.prepare('SELECT revision, prices_as_of, source FROM price_revisions WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT ?')
    .all(JSON.stringify(ids), REVISIONS + 1) as Json[] : [];
  const reasons = distinct(parts.flatMap((p) => p.reasons), Infinity);
  if (amount === null && reasons.length === 0) reasons.push('no-priced-component');
  const m: Json = {
    amount_usd: amount, estimated: true, currency: 'USD', basis: bases.length === 1 ? bases[0] : bases.length > 1 ? 'mixed' : null, bases, coverage,
    counts: { requests, priced, unpriced: requests - priced, sessions: parts.length },
    ...listOf(parts.flatMap((p) => p.gaps), GAPS, 'gaps'),
    as_of: asOf,
    revisions: revs.slice(0, REVISIONS).map((r) => ({ revision: clean(r.revision, CODE), prices_as_of: clean(r.prices_as_of, CODE), source: clean(r.source, CODE) })),
    ...(revs.length > REVISIONS ? { revisions_more: true } : {}),
    ...listOf(reasons, REASONS, 'reasons'),
    ...(parts.some((p) => p.opaque) ? { opaque_excluded: true } : {}),
  };
  // fit: drop the last entry of the largest list (its more flag set) until the object is within MONEY_MAX bytes
  while (bytes(m) > MONEY_MAX) {
    const key = (['gaps', 'reasons', 'revisions'] as const).filter((k) => (m[k] as unknown[]).length > 0).sort((a, b) => bytes(m[b]) - bytes(m[a]))[0];
    if (!key) break;
    m[key] = (m[key] as unknown[]).slice(0, -1);
    m[`${key}_more`] = true;
  }
  return m;
}
