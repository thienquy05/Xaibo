// P2-T10 session cost selection (PRD §5.12), moved to an import-free leaf by V1C-T05c (record C r4 section 0) so the xaibo-mcp bundle
// shares the exact semantics; usage/cost.ts re-exports these names, so every service result is unchanged. sessionCost selects at read
// time: an agent-reported session estimate replaces the calculated total (never added); a model filter uses only attributable
// requests (opaque totals never prorated). V1C-T05c adds a time window (from/to on each request's as_of) with the same rule: opaque
// totals are excluded and flagged, and a request without a time cannot be attributed (it makes the result partial). The new
// optional row fields and costRows/selectedRows serve the MCP money object; the service passes neither a window nor reads them.
// Security review S5-8: no grant or purge check here: the MCP calls these only for session ids from a predicate-checked statement
// in the same read transaction.
import type { DatabaseSync } from 'node:sqlite';

export interface CostRow {
  basis: 'agent_reported' | 'token_table' | 'owner_fallback'; amountUsd: number | null; coverage: string | null;
  reported: boolean; child: boolean; modelId: string | null;
  asOf?: number | null; revisionId?: number | null; gaps?: string[]; reason?: string | null;
}
export interface SessionCost { amountUsd: number | null; basis: 'agent_reported' | 'token_table'; coverage: 'full' | 'partial' | 'uncertain' | 'unavailable'; opaqueExcluded: boolean }
export interface CostFilter { modelId?: string; from?: number; to?: number }

function pick(rows: CostRow[], filter?: CostFilter) {
  const timed = filter?.from !== undefined || filter?.to !== undefined;
  const filtered = filter?.modelId !== undefined || timed;
  const model = (r: CostRow) => filter?.modelId === undefined || r.modelId === filter.modelId;
  const inWindow = (r: CostRow) => !timed || (typeof r.asOf === 'number' && (filter!.from === undefined || r.asOf >= filter!.from) && (filter!.to === undefined || r.asOf < filter!.to));
  const reported = rows.find((r) => r.reported && r.amountUsd !== null);
  const requests = rows.filter((r) => !r.reported && model(r) && inWindow(r));
  const undated = timed && rows.some((r) => !r.reported && model(r) && typeof r.asOf !== 'number');
  return { filtered, reported, requests, undated };
}

export function selectSessionCost(rows: CostRow[], filter?: CostFilter): SessionCost {
  const { filtered, reported, requests, undated } = pick(rows, filter);
  if (reported && !filtered) {
    // Inclusion of child work in a reported total is unknown (S13): children are not added, coverage is uncertain.
    return { amountUsd: reported.amountUsd, basis: 'agent_reported', coverage: rows.some((r) => r.child && !r.reported) ? 'uncertain' : 'full', opaqueExcluded: false };
  }
  const known = requests.filter((r) => r.amountUsd !== null);
  const opaqueExcluded = filtered && reported !== undefined;
  if (!known.length) return { amountUsd: null, basis: 'token_table', coverage: 'unavailable', opaqueExcluded };
  const amountUsd = known.reduce((n, r) => n + r.amountUsd!, 0);
  return { amountUsd, basis: 'token_table', coverage: !undated && requests.every((r) => r.amountUsd !== null && r.coverage === 'full') ? 'full' : 'partial', opaqueExcluded };
}

/** The contributions selectSessionCost used: the reported total alone, or the attributable requests. */
export function selectedRows(rows: CostRow[], filter?: CostFilter): CostRow[] {
  const { filtered, reported, requests } = pick(rows, filter);
  return reported && !filtered ? [reported] : requests;
}

/** A session's stored cost rows with provenance. */
export function costRows(db: DatabaseSync, sessionId: number | bigint): CostRow[] {
  return (db.prepare('SELECT basis, amount_usd, coverage, as_of, price_revision_id, unavailable_reason FROM cost_estimates WHERE session_id = ?').all(sessionId) as
    { basis: CostRow['basis']; amount_usd: number | null; coverage: string | null; as_of: number | null; price_revision_id: number | null; unavailable_reason: string | null }[]).map((r) => {
    const c = (r.coverage ? JSON.parse(r.coverage) : {}) as { coverage?: string; model?: string | null; child?: boolean; gaps?: unknown };
    return { basis: r.basis, amountUsd: r.amount_usd, coverage: c.coverage ?? null, reported: r.basis === 'agent_reported', child: c.child === true, modelId: c.model ?? null,
      asOf: r.as_of, revisionId: r.price_revision_id, gaps: Array.isArray(c.gaps) ? c.gaps.filter((g): g is string => typeof g === 'string') : [], reason: r.unavailable_reason };
  });
}

/** The session's selected cost (read time). */
export function sessionCost(db: DatabaseSync, sessionId: number | bigint, filter?: CostFilter): SessionCost {
  return selectSessionCost(costRows(db, sessionId), filter);
}
