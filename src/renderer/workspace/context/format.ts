// XAIBO-PROD-414 (P4-T06a; PRD FR-47, US-17; design §6.3.1, §7.1 D1): the Current context view from the newest
// generation's latest reading. The service keeps used and window in one generation (no old numerator over a new
// window); this module only presents: abbreviated visible values, exact integers in accessible text, a meter only for
// an in-range reading, Awaiting next usage after compaction, and unavailable (never 0) for anything not reported.
import { CATEGORY_IDS, type CategoryId, type CategoryReason, type ContextReading, type PortMessage } from '../../../shared/ipc.ts';
import { abbreviate } from '../../overview/totals.ts';
import { readingLabels, STALE_MS } from '../../usage/presentation.ts';

export interface ContextView {
  value: string; qualifier: string | null;
  /** Used share 0–100 for the meter; null replaces the meter with meterNote. */
  meter: number | null; meterNote: string | null; warning: string | null; unoccupied: string | null;
  source: string; freshness: string; stale: string | null;
  /** XAIBO-PROD-435 (design C20): the spoken form of `stale`. */
  staleLabel: string | null; generation: string;
  /** Accessible text: exact integers, percent, estimate state, source and generation. */
  label: string;
}

const SOURCE: Record<ContextReading['source'], string> = {
  transcript: 'Claude transcript', statusline: 'Claude statusLine', compaction: 'Compaction record', rollout: 'Codex rollout',
};
const exact = (n: number) => n.toLocaleString('en-US');

/** §7.1 Context: one decimal, trailing .0 dropped; a nonzero value below 0.1 reads <0.1%, never a forced 0. */
export function percentText(p: number): string {
  return p > 0 && p < 0.1 ? '<0.1%' : `${Math.round(p * 10) / 10}%`;
}
export const percentWords = (p: number) => percentText(p).replaceAll('<', 'less than ').replaceAll('%', ' percent');

function unavailable(reason: string): ContextView {
  return { value: 'Context unavailable', qualifier: null, meter: null, meterNote: `Context meter unavailable — ${reason}`, warning: null, unoccupied: null,
    source: 'Source unavailable', freshness: 'No observation', stale: null, staleLabel: null, generation: 'Generation unavailable', label: `Context unavailable: ${reason}` };
}

export function contextView(agent: string, live: boolean, r: ContextReading | null, now: number): ContextView {
  if (agent === 'agy') return unavailable('Antigravity CLI context inputs and window are unverified');
  if (r === null) return unavailable('no context reading from this source');
  const at = r.asOf ?? r.observedAt;
  const stale = live && now - at > STALE_MS;
  const base = {
    qualifier: null, meter: null, meterNote: null, warning: null, unoccupied: null,
    source: `Source: ${SOURCE[r.source]}`,
    ...readingLabels(r.asOf, r.observedAt, at, stale),
    generation: `Generation ${r.generation + 1}`,
  };
  const est = r.basis === 'inferred' ? '~est ' : '';
  const head = r.basis === 'inferred' ? 'Context, estimate: ' : 'Context: ';
  const tail = `; source ${SOURCE[r.source]}; generation ${r.generation + 1}`;
  const { used, window } = r;
  if (used === null && window !== null && r.source !== 'compaction') { // keep the evidenced window on its own (§6.3.1)
    return { ...base, value: `${est}Used unavailable · ${abbreviate(window)} window`, meterNote: 'Context meter unavailable — used tokens not reported',
      label: `${head}used tokens unavailable; window ${exact(window)} tokens${tail}` };
  }
  if (used === null) {
    const compacted = r.source === 'compaction';
    return { ...base, value: compacted ? 'Awaiting next usage' : 'Context unavailable',
      meterNote: `Context meter unavailable — ${compacted ? 'awaiting next usage after compaction' : 'used tokens not reported'}`,
      label: `${head}${compacted ? 'awaiting next usage after compaction' : 'used tokens unavailable'}${tail}` };
  }
  if (window === null) {
    return { ...base, value: `${est}${abbreviate(used)} used · window unavailable`,
      meterNote: `Context meter unavailable — window not reported${agent === 'claude' ? ' (no statusLine window yet)' : ''}`,
      label: `${head}percentage unavailable; ${exact(used)} tokens used; window unavailable${tail}` };
  }
  const pct = window > 0 ? (used * 100) / window : null;
  const pctText = pct === null ? '' : `${percentText(pct)} · `;
  const value = `${est}${pctText}${abbreviate(used)} / ${abbreviate(window)}`;
  if (pct === null || used > window) {
    return { ...base, value, warning: `Reading out of range: ${exact(used)} of ${exact(window)} tokens`, meterNote: 'Context meter unavailable — reading out of range',
      label: `${head}${pct === null ? '' : `${percentWords(pct)}; `}${exact(used)} of ${exact(window)} tokens, out of range${tail}` };
  }
  const interim = r.source === 'compaction';
  return { ...base, value, meter: pct, unoccupied: 'Unoccupied; buffer unknown', qualifier: interim ? 'Interim after compaction' : null,
    label: `${head}${percentWords(pct)}; ${exact(used)} of ${exact(window)} tokens${interim ? '; interim after compaction' : ''}${tail}` };
}

export interface CategoryRow { group: string; name: string; value: string; label: string }
/** XAIBO-PROD-725 (V1B-T08b; design §6.3.1 DD6, §6.16.2): the T08a composition reply as the renderer client returns it. */
export type CategoryReply = Omit<Extract<PortMessage, { type: 'categories' }>, 'v' | 'type' | 'id'>;
const NAME: Record<CategoryId, string> = {
  messages: 'Messages', systemPrompt: 'System prompt', memoryFiles: 'Memory files', skills: 'Skills', mcpInstructions: 'MCP server instructions',
  systemTools: 'System tool definitions', mcpTools: 'MCP tool definitions', customAgents: 'Custom agents', compactionBuffer: 'Compaction buffer',
  freeSpace: 'Free space', deferredMcpTools: 'Deferred MCP tool definitions', deferredSystemTools: 'Deferred system tool definitions',
};
const REASON: Record<CategoryReason, string> = {
  'incompatible-total': 'incompatible total', 'unknown-generation': 'unknown generation', 'system-incomplete': 'current system text incomplete',
  'version-untested': 'evidence not tested for this agent version', 'memory-incomplete': 'loaded memory evidence incomplete',
  'skills-incomplete': 'loaded skill text incomplete', 'instructions-not-observed': 'server instructions not observed',
  'system-defs-incomplete': 'system definitions incomplete', 'tool-defs-not-observed': 'tool definitions not observed',
  'agents-incomplete': 'agent definitions incomplete', 'buffer-not-observed': 'buffer inputs not observed', 'buffer-unavailable': 'compaction buffer unavailable',
  'deferred-incomplete': 'deferred inventory incomplete',
};
/** Without a reply (agy, no reading) the generation is unknown; buffer and free space keep their fixed reasons. */
const NO_REPLY: Partial<Record<CategoryId, CategoryReason>> = { compactionBuffer: 'buffer-not-observed', freeSpace: 'buffer-unavailable' };
const ok = (r: CategoryReply | null): r is CategoryReply => r !== null && r.failed !== true;
const remainderHead = (r: CategoryReply) => (r.remainder?.kind === 'residual' ? 'Messages/residual' : 'Unattributed used');
/** Rows 2–8 (used context, non-message) with a size. */
const knownUsed = (r: CategoryReply) => r.rows.slice(1, 8).filter((x): x is typeof x & { tokens: number } => x.tokens !== null);

/** §6.3.1: the 12 rows, always present; ~est sizes with exact spoken integers, row 1 the remainder, else the specific reason.
 *  Without a reply, `missing` says why (unknown generation, or a composition that failed to load). */
export function categoryRows(r: CategoryReply | null, missing = REASON['unknown-generation']): CategoryRow[] {
  return CATEGORY_IDS.map((id, i): CategoryRow => {
    const group = i < 8 ? 'Used context' : i < 10 ? 'Outside used context' : 'Deferred definitions', name = NAME[id];
    const text = (why: string) => { const t = `Unavailable — ${why}`; return { group, name, value: t, label: t }; };
    const gap = (reason: CategoryReason) => text(REASON[reason]);
    if (!ok(r)) return NO_REPLY[id] ? gap(NO_REPLY[id]) : text(missing);
    const row = r.rows[i]!;
    if (id === 'messages' && r.remainder) {
      const head = remainderHead(r), n = r.remainder.tokens; // a remainder involving estimates stays ~est (§6.16.2)
      return r.remainder.estimated ? { group, name, value: `${head} ~est ${abbreviate(n)}`, label: `${head}, estimated tokens, approximately ${exact(n)}` }
        : { group, name, value: `${head} ${abbreviate(n)}`, label: `${head}, ${exact(n)} tokens` };
    }
    if (row.tokens !== null) return { group, name, value: `~est ${abbreviate(row.tokens)}`, label: `Estimated tokens, approximately ${exact(row.tokens)}` };
    return gap(row.reason ?? 'unknown-generation');
  });
}

export interface CompositionBar { name: string; value: string; share: number }
/** §6.16.2: one bar per known disjoint used row plus the remainder, on the reported-used scale; only for a valid composition
 *  with at least one known size (a lone remainder is no composition). */
export function compositionBars(r: CategoryReply | null): CompositionBar[] | null {
  if (!ok(r) || r.state !== 'ok' || !r.remainder || !r.used) return null;
  const known = knownUsed(r).filter((x) => x.tokens > 0);
  if (known.length === 0) return null;
  const used = r.used, rem = r.remainder;
  const share = (n: number) => Math.min(100, (n * 100) / used); // review: never drawn past the reported-used scale
  return [...known.map((x) => ({ name: NAME[x.id], value: `~est ${abbreviate(x.tokens)}`, share: share(x.tokens) })),
    { name: remainderHead(r), value: `${rem.estimated ? '~est ' : ''}${abbreviate(rem.tokens)}`, share: share(rem.tokens) }];
}
export const remainderNote = (r: CategoryReply) => (r.remainder?.kind === 'residual' ? 'Remainder after complete non-message estimates' : 'Known disjoint subset; incomplete category evidence');
/** A mismatch keeps the reported meter and lists the source estimates only as diagnostics (no used-context table). */
export const usedTableShown = (r: CategoryReply | null) => !(ok(r) && r.state === 'mismatch');
export function mismatchView(r: CategoryReply | null): { title: string; note: string; sources: string } | null {
  if (!ok(r) || r.state !== 'mismatch' || r.used === null) return null;
  const known = knownUsed(r), sum = known.reduce((s, x) => s + x.tokens, 0);
  return { title: 'Composition mismatch — estimates exceed reported used', note: 'Composition and residual omitted. Reported total retained. No rescaling.',
    sources: [...known.map((x) => `${NAME[x.id]} ~est ${abbreviate(x.tokens)}`), `sum ~est ${abbreviate(sum)} exceeds reported ${abbreviate(r.used)}.`].join('; ') };
}
/** Never mix generations: a reply belongs to the shown reading only for its session, generation and used total (a
 *  compaction reading is no current total, so its reply carries none). */
export function replyFits(reading: ContextReading | null, r: CategoryReply | null, session: number): boolean {
  return reading !== null && ok(r) && r.session === session && r.generation === reading.generation && r.used === (reading.source === 'compaction' ? null : reading.used);
}
/** The last answer the pane got, with the request key it answered. */
export interface CompositionSlot { key: string; reply: CategoryReply | null; failed: boolean }
/** none: nothing to ask (agy, no reading); failed: the request for this very reading failed (Retry); ready: a reply that fits
 *  the shown reading; else loading (asked, or a valid reply for another reading while the detail catches up, never an alert). */
export function compositionStatus(key: string | null, slot: CompositionSlot | null, reading: ContextReading | null, session: number): 'none' | 'loading' | 'failed' | 'ready' {
  if (key === null) return 'none';
  if (slot?.key === key && slot.failed) return 'failed';
  return slot && replyFits(reading, slot.reply, session) ? 'ready' : 'loading';
}
