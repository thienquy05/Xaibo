// XAIBO-PROD-643 (V1M-T12; design .handoff/v1m-t12-design.md v2, review M8): the PR title and body, prepared locally from facts only
// (nothing leaves the machine; the owner copies them by hand). Tier and limitations come first and survive truncation; free text is
// stripped of control, bidi, zero-width and line-separator characters and put in inline code with a fence longer than any backtick run,
// so pasting into a host never creates a mention, link, image or HTML. The body is bounded in UTF-8 bytes, cut on code points. No
// absolute paths, user names, evidence ids, spend or finding text.
export const MAX_TITLE = 120;
export const MAX_BODY = 16 * 1024;

export interface PrFacts {
  slug: string; tier: 'small' | 'large'; candidateHead: string; targetHead: string; branch: string;
  tasks: { id: string; title: string }[]; checks: { id: string; exit: number | null }[];
  review: { verdict: string; sameFamily: boolean }; notes: 'present' | 'absent'; excluded: string[];
}

// C0, DEL, C1, bidi embeddings and isolates, zero-width characters, BOM, line and paragraph separators
const INVISIBLE = /[\u{0}-\u{1F}\u{7F}-\u{9F}\u{AD}\u{61C}\u{180E}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{FEFF}\u{2028}\u{2029}\u{E0000}-\u{E007F}]/gu;
export const clean = (s: string) => s.normalize('NFC').replace(INVISIBLE, ' ').replace(/ {2,}/g, ' ').trim();
/** Inline code whose fence is longer than any backtick run inside (CommonMark), padded so a leading or trailing backtick stays text. */
export const code = (s: string) => { const t = clean(s); const run = Math.max(0, ...(t.match(/\x60+/g) ?? []).map((m) => m.length)); const f = '\x60'.repeat(run + 1); return f + ' ' + t + ' ' + f; };
const HEX = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const bytes = (s: string) => Buffer.byteLength(s, 'utf8');
/** The longest prefix of s within n UTF-8 bytes, never splitting a code point. */
const cutBytes = (s: string, n: number) => { let out = '', used = 0; for (const ch of s) { const b = bytes(ch); if (used + b > n) break; out += ch; used += b; } return out; };

export function preparePr(f: PrFacts): { title: string; body: string } {
  const slug = clean(f.slug).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64);
  const title = cutBytes('Mission ' + slug + ': ' + f.tasks.length + ' task' + (f.tasks.length === 1 ? '' : 's') + (f.review.sameFamily ? ' (same-family review)' : ''), MAX_TITLE);
  const limitations = ['merge disabled: Q39 unmet (D-M-04)', 'no host transport in v1-M: copy this branch and text by hand'];
  if (f.review.sameFamily) limitations.push('same-family review: not cross-family evidence');
  if (f.tier === 'large' && f.notes === 'absent') limitations.push('incomplete: large tier without lead notes');
  // re-review 3: at most 20 ids on that line, so it can never push the heads and review out of the head
  if (f.excluded.length) limitations.push(f.excluded.length + ' task(s) not integrated: ' + f.excluded.slice(0, 20).map(code).join(', ') + (f.excluded.length > 20 ? ', ' + (f.excluded.length - 20) + ' more' : ''));
  const head = [
    '## ' + (f.tier === 'large' ? 'Large' : 'Small') + ' change, prepared locally by Xaibo',
    '', '### Limitations', ...limitations.map((l) => '- ' + l), '',
    'Candidate ' + (HEX.test(f.candidateHead) ? f.candidateHead : 'unavailable') + ' on pinned target ' + (HEX.test(f.targetHead) ? f.targetHead : 'unavailable'),
    'Local branch ' + code(f.branch), 'Review: ' + code(f.review.verdict) + (f.review.sameFamily ? ' (same family)' : ' (cross family)'),
    'Lead notes: ' + f.notes, '',
    '### Checks', ...f.checks.map((c) => '- ' + code(c.id) + ': ' + (c.exit === 0 ? 'passed' : 'exit ' + String(c.exit))), '',
    '### Tasks',
  ].join('\n') + '\n';
  // code review L-4: never a cut inside a line (a code span); the head keeps whole lines and says how many it left out
  let body = '';
  const headLines = head.split('\n');
  for (let i = 0; i < headLines.length; i++) {
    const line = headLines[i]! + '\n';
    if (bytes(body) + bytes(line) > MAX_BODY / 2) { body += '- ' + (headLines.length - i) + ' more lines\n'; break; }
    body += line;
  }
  let shown = 0;
  for (const t of f.tasks) {
    const line = '- ' + code(t.id) + ' ' + code(t.title) + '\n';
    if (bytes(body) + bytes(line) > MAX_BODY - 64) break;
    body += line; shown++;
  }
  if (shown < f.tasks.length) body += '- ' + (f.tasks.length - shown) + ' more\n';
  return { title, body: cutBytes(body, MAX_BODY) };
}
