// XAIBO-PROD-521 (P5-T14) FTS helpers, moved to an import-light leaf by V1C-T05b (record C r4 section 0) so the xaibo-mcp bundle can
// share them; search/query.ts re-exports ftsQuery and snippetOf by name, so the service behaviour is unchanged.
import { QUERY_MAX, QUERY_MAX_TERMS, SNIPPET_MAX } from '../../shared/ipc.ts';

// Review M1: snippet() re-tokenizes a hit's whole stored content (an event up to the 8 MiB parse cap: ~450 ms when a term
// repeats through it), so the snippet is cut from this many leading characters instead.
export const SNIPPET_SCAN = 16_384;
const SNIPPET_LEAD = 60;

/** The FTS5 query for user text: each whitespace-separated term as a quoted string (inner quotes doubled), at most
 *  QUERY_MAX_TERMS terms from the first QUERY_MAX characters; control characters separate terms. null = nothing to find. */
export function ftsQuery(input: string): string | null {
  const terms = termsOf(input);
  return terms.length ? terms.map((t) => `"${t.replaceAll('"', '""')}"`).join(' ') : null;
}

export function termsOf(input: string): string[] {
  // review L3: bound the input before any whole-string work (2x keeps every code point of the first QUERY_MAX)
  const text = [...input.slice(0, 2 * QUERY_MAX).replace(/\p{Cc}/gu, ' ')].slice(0, QUERY_MAX).join('');
  return text.split(/\s+/u).filter(Boolean).slice(0, QUERY_MAX_TERMS);
}

/** A plain-text window of at most SNIPPET_MAX characters around the first literal (case-insensitive) occurrence of a
 *  term in `text`, whitespace collapsed; the start of the text when none is found (a folded or later match). */
export function snippetOf(text: string, terms: string[]): string {
  const t = text.replace(/\s+/gu, ' ').trim();
  const re = terms.length ? new RegExp(terms.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'iu') : null;
  let from = Math.max(0, (re?.exec(t)?.index ?? 0) - SNIPPET_LEAD);
  if (/[\uDC00-\uDFFF]/.test(t[from] ?? '')) from++; // never start inside a surrogate pair
  const lead = from > 0 ? '…' : '';
  const rest = [...t.slice(from)], room = SNIPPET_MAX - lead.length;
  return lead + (rest.length <= room ? rest.join('') : `${rest.slice(0, room - 1).join('')}…`);
}
