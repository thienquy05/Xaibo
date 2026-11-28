// XAIBO-PROD-641 (V1M-T10; design .handoff/v1m-t10-design.md and its security review): one mission launch's spend, from the only
// accepted source: the stream-json the supervisor captured from the bound launched process. Native transcripts and hooks are
// correlation only. Assistant events count once per message id (last line wins), priced with the cost engine; the agent-reported
// total replaces the token sum (never added) when it is valid, single and not below the table; child work, truncation, reordering,
// compaction, malformed events, overflow and price gaps are coverage gaps, never zero; a spoofed stream has no known spend.
import { isObj } from '../../shared/ipc.ts';
import { priceRequest, type Qualifiers } from '../usage/cost.ts';
import type { ModelList } from '../usage/models.ts';
import { ratesFor } from '../usage/prices.ts';
import { claudeUsage, type Usage } from '../usage/tokens.ts';

export type Coverage = 'full' | 'partial' | 'unavailable';
export interface Tokens { uncachedInput: number | null; cacheRead: number | null; cacheWrite: number | null; output: number | null }
export interface LaunchUsage {
  tokens: Tokens; tokenCoverage: Coverage; amountUsd: number | null; basis: 'agent_reported' | 'token_table'; coverage: Coverage; gaps: string[]; messages: number;
  /** The price table revision the token-table amount used (code review L-4); null when unknown. */
  priceRevisionId?: number | null;
}
export const MAX_MESSAGES = 4096;
/** Gaps that also make the token total incomplete (price gaps only affect the amount). */
const TOKEN_GAPS = new Set(['no-result', 'reordered', 'child-usage', 'compaction', 'malformed', 'overflow', 'partial-line', 'too-many-messages', 'token-missing']);
/** With a valid single result, these leave the reported total standing as partial (review M3). */
const REPORT_SURVIVES = new Set(['child-usage', 'compaction', 'malformed', 'overflow', 'partial-line', 'too-many-messages', 'token-missing', 'no-init']);
const QUALIFIERS = ['service_tier', 'speed']; // as cost.ts CLAUDE_QUALIFIERS
const NULL_TOKENS: Tokens = { uncachedInput: null, cacheRead: null, cacheWrite: null, output: null };

export function createAccountant(o: { session: string; cwd: string; table: ModelList; priceRevisionId?: number | null }) {
  // code review L-6: only normalized components and qualifiers are kept, never the raw usage objects
  const msgs = new Map<string, { model: string | null; u: Usage; q: Qualifiers }>();
  const gaps = new Set<string>();
  let spoofed = false, seenInit = false, results = 0, afterResult = false, result: Record<string, unknown> | null = null;
  return {
    line(s: string): void {
      let e: unknown;
      try { e = JSON.parse(s); } catch { gaps.add('malformed'); return; }
      if (!isObj(e)) { gaps.add('malformed'); return; }
      if (e.session_id !== o.session) { spoofed = true; return; } // review L4: strict, including a missing session
      if (results) afterResult = true; // any event after the result (review M4/L1)
      if (e.type === 'system' && e.subtype === 'init') { seenInit = true; if (e.cwd !== o.cwd) spoofed = true; }
      if (e.type === 'system' && e.subtype === 'compact_boundary') gaps.add('compaction');
      if (e.type === 'assistant') {
        if (e.parent_tool_use_id !== null && e.parent_tool_use_id !== undefined) { gaps.add('child-usage'); return; } // delegation is disabled
        const m = isObj(e.message) ? e.message : null;
        const id = typeof m?.id === 'string' && m.id ? m.id : null;
        if (!m || !id || !isObj(m.usage)) { gaps.add('malformed'); return; }
        if (!msgs.has(id) && msgs.size >= MAX_MESSAGES) { gaps.add('too-many-messages'); return; }
        const u = claudeUsage(m.usage);
        if (u.uncachedInput === null || u.cacheRead === null || u.cacheWrite === null || u.output === null) gaps.add('token-missing'); // code review L-1
        const q: Qualifiers = {};
        for (const k of QUALIFIERS) if (k in m.usage) q[k] = typeof m.usage[k] === 'string' ? m.usage[k] : null;
        msgs.set(id, { model: typeof m.model === 'string' ? m.model : null, u, q });
      }
      if (e.type === 'result' && ++results === 1) result = e;
    },
    /** V1M-T11 review M7: the running launch's known spend so far (priced messages and known tokens), for the watchdog; no gaps here. */
    peek(): { usd: number; tokens: number } {
      let usd = 0, tokens = 0;
      for (const { model, u, q } of msgs.values()) {
        for (const k of ['uncachedInput', 'cacheRead', 'cacheWrite', 'output'] as const) tokens += u[k] ?? 0;
        const c = priceRequest({ ...u, cacheWriteInPrompt: true }, ratesFor(o.table, 'claude', model), q, model);
        if (c.amountUsd !== null) usd += c.amountUsd;
      }
      return { usd: Number.isFinite(usd) ? usd : 0, tokens: Number.isFinite(tokens) ? tokens : 0 };
    },
    overflow(): void { gaps.add('overflow'); },
    partial(): void { gaps.add('partial-line'); },
    finish(): LaunchUsage {
      const priceRevisionId = o.priceRevisionId ?? null;
      if (spoofed) return { tokens: { ...NULL_TOKENS }, tokenCoverage: 'unavailable', amountUsd: null, basis: 'token_table', coverage: 'unavailable', gaps: ['spoofed'], messages: msgs.size, priceRevisionId };
      if (!result) gaps.add('no-result');
      if (!seenInit) gaps.add('no-init'); // code review L-10: the cwd was never confirmed
      if (afterResult) gaps.add('reordered');
      const tokens: Tokens = { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
      const priceGaps = new Set<string>();
      let table = 0, priced = false;
      for (const { model, u, q } of msgs.values()) {
        for (const k of Object.keys(tokens) as (keyof Tokens)[]) tokens[k] = tokens[k] === null || u[k] === null ? null : tokens[k]! + u[k]!;
        if (u.uncachedInput === 0 && u.cacheRead === 0 && u.cacheWrite === 0 && u.output === 0) { priced = true; continue; } // review L2: zero is zero
        const c = priceRequest({ ...u, cacheWriteInPrompt: true }, ratesFor(o.table, 'claude', model), q, model);
        if (c.amountUsd !== null) { table += c.amountUsd; priced = true; }
        if (c.coverage !== 'full') priceGaps.add(c.reason === 'unpriced-model' || c.reason === 'model-unavailable' ? 'unpriced-model' : 'price-gap');
      }
      // code review L-5: a sum that is no longer finite is unknown, never Infinity
      for (const k of Object.keys(tokens) as (keyof Tokens)[]) if (tokens[k] !== null && !Number.isFinite(tokens[k])) { tokens[k] = null; gaps.add('overflow'); }
      if (!Number.isFinite(table)) { table = 0; priced = false; gaps.add('overflow'); }
      const rep = result?.total_cost_usd;
      const repValid = typeof rep === 'number' && Number.isFinite(rep) && rep >= 0;
      if (result && !repValid) gaps.add('reported-invalid');
      const single = repValid && results === 1 && !afterResult && [...gaps].every((g) => REPORT_SURVIVES.has(g));
      let amountUsd: number | null, basis: LaunchUsage['basis'];
      if (single && !(priced && (rep as number) < table * 0.99 - 0.0001)) { amountUsd = rep as number; basis = 'agent_reported'; }
      else {
        if (single) gaps.add('reported-below-table'); // review M2: one value, the table's, never both
        for (const g of priceGaps) gaps.add(g);
        amountUsd = priced ? table : null; basis = 'token_table';
      }
      const list = [...gaps].sort();
      return {
        tokens, tokenCoverage: list.some((g) => TOKEN_GAPS.has(g)) ? 'partial' : 'full', amountUsd, basis,
        coverage: amountUsd === null ? 'unavailable' : list.length ? 'partial' : 'full', gaps: list, messages: msgs.size, priceRevisionId,
      };
    },
  };
}
