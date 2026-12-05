// XAIBO-PROD-414 (P4-T06a; PRD FR-47, US-17; design §6.3.1, §7.1 D1): the Current context view from one reading.
// Abbreviations show, exact integers are spoken; unavailable is never 0; compaction without a new reading never keeps
// an old meter; out-of-range readings keep their numbers without a meter. XAIBO-PROD-725 (V1B-T08b): the category ledger
// from the T08a composition reply (design §6.3.1 DD6, §6.16.2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { categoryRows, compositionBars, compositionStatus, contextView, mismatchView, percentText, percentWords, replyFits, usedTableShown, type CategoryReply } from '../../../src/renderer/workspace/context/format.ts';
import { formatTime } from '../../../src/renderer/model.ts';
import { CATEGORY_IDS, type CategoryReason, type ContextReading } from '../../../src/shared/ipc.ts';

const T = Date.parse('2026-01-02T10:00:00.000Z');
const read = (o: Partial<ContextReading> = {}): ContextReading => ({ generation: 0, used: 40000, window: 200000, basis: 'reported', source: 'statusline',
  asOf: T, observedAt: T + 1, ...o });

test('percent: one decimal, trailing .0 dropped, a nonzero value below 0.1 is <0.1%, zero stays 0%', () => {
  assert.deepEqual([0, 0.04, 20, 12.34, 99.96, 100].map(percentText), ['0%', '<0.1%', '20%', '12.3%', '100%', '100%']);
});

test('percent words: the spoken form of percentText', () => {
  assert.deepEqual([0, 0.04, 12.34].map(percentWords), ['0 percent', 'less than 0.1 percent', '12.3 percent']);
});

// CodeQL js/incomplete-sanitization: a string-pattern .replace() swaps only the first match; use replaceAll or a /g regex.
test('src/ has no first-match-only string .replace()', () => {
  const src = join(import.meta.dirname, '..', '..', '..', 'src');
  const hits = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f))
    .filter((f) => /\.replace\(\s*['"`]/.test(readFileSync(join(src, f), 'utf8')));
  assert.deepEqual(hits, []);
});

test('a reported reading: abbreviated visible value, exact integers in accessible text, meter, generation 1-based', () => {
  const v = contextView('claude', true, read(), T + 2);
  assert.equal(v.value, '20% · 40k / 200k');
  assert.equal(v.meter, 20);
  assert.equal(v.meterNote, null);
  assert.equal(v.unoccupied, 'Unoccupied; buffer unknown');
  assert.equal(v.source, 'Source: Claude statusLine');
  assert.equal(v.generation, 'Generation 1');
  assert.equal(v.label, 'Context: 20 percent; 40,000 of 200,000 tokens; source Claude statusLine; generation 1');
  const big = contextView('codex', false, read({ used: 123456, window: 1000000, source: 'rollout', generation: 4 }), T);
  assert.equal(big.value, '12.3% · 123.5k / 1M');
  assert.match(big.label, /123,456 of 1,000,000 tokens; source Codex rollout; generation 5$/);
});

test('no reading, or agy: unavailable with a reason, never 0, no meter', () => {
  for (const v of [contextView('claude', true, null, T), contextView('agy', true, read(), T)]) {
    assert.equal(v.value, 'Context unavailable');
    assert.equal(v.meter, null);
    assert.equal(v.unoccupied, null);
    assert.equal(v.generation, 'Generation unavailable');
    assert.match(v.meterNote!, /^Context meter unavailable — /);
    assert.doesNotMatch(`${v.value} ${v.label}`, /\b0\b|40,000|200,000/);
  }
  assert.match(contextView('agy', true, read(), T).meterNote!, /Antigravity CLI/);
});

test('Claude transcript-only: used tokens kept, window and percentage unavailable until the statusLine reports a window', () => {
  const v = contextView('claude', true, read({ source: 'transcript', used: 9000, window: null, basis: 'unavailable' }), T);
  assert.equal(v.value, '9k used · window unavailable');
  assert.equal(v.meter, null);
  assert.match(v.meterNote!, /^Context meter unavailable — window not reported/);
  assert.equal(v.label, 'Context: percentage unavailable; 9,000 tokens used; window unavailable; source Claude transcript; generation 1');
});

test('after compaction: awaiting next usage with no meter; a postTokens reading is interim', () => {
  const wait = contextView('claude', true, read({ source: 'compaction', used: null, generation: 2 }), T);
  assert.equal(wait.value, 'Awaiting next usage');
  assert.equal(wait.meter, null);
  assert.equal(wait.unoccupied, null);
  assert.match(wait.meterNote!, /awaiting next usage after compaction/);
  assert.doesNotMatch(wait.label, /200,000/); // the window is not shown against no reading
  assert.equal(wait.label, 'Context: awaiting next usage after compaction; source Compaction record; generation 3');
  const interim = contextView('claude', true, read({ source: 'compaction', used: 30000 }), T);
  assert.equal(interim.qualifier, 'Interim after compaction');
  assert.equal(interim.meter, 15);
  assert.match(interim.label, /interim after compaction/);
});

test('used not reported (not a compaction): a reported window is kept on its own, no meter, never 0', () => {
  const v = contextView('claude', true, read({ used: null }), T);
  assert.equal(v.value, 'Used unavailable · 200k window');
  assert.equal(v.meter, null);
  assert.equal(v.label, 'Context: used tokens unavailable; window 200,000 tokens; source Claude statusLine; generation 1');
  assert.equal(contextView('codex', true, read({ used: null, window: null, basis: 'unavailable', source: 'rollout' }), T).value, 'Context unavailable');
});

test('out of range: exact numbers with a warning, no meter', () => {
  const v = contextView('codex', true, read({ used: 210000 }), T);
  assert.equal(v.value, '105% · 210k / 200k');
  assert.equal(v.meter, null);
  assert.equal(v.warning, 'Reading out of range: 210,000 of 200,000 tokens');
  assert.match(v.meterNote!, /out of range/);
  const zero = contextView('codex', true, read({ used: 5, window: 0 }), T);
  assert.equal(zero.meter, null);
  assert.equal(zero.warning, 'Reading out of range: 5 of 0 tokens');
  assert.doesNotMatch(zero.value, /%/);
});

test('an inferred window is an estimate: ~est visible, estimate in accessible text', () => {
  const v = contextView('codex', true, read({ basis: 'inferred' }), T);
  assert.equal(v.value, '~est 20% · 40k / 200k');
  assert.match(v.label, /^Context, estimate: /);
});

test('freshness: measured time or source time unknown; Stale only while live and older than 15 minutes', () => {
  assert.equal(contextView('claude', true, read(), T).freshness, `Measured ${formatTime(T)} · observed ${formatTime(T + 1)}`);
  assert.equal(contextView('claude', true, read({ asOf: null }), T).freshness, `Source time unknown; observed ${formatTime(T + 1)}`);
  assert.equal(contextView('claude', true, read(), T + 15 * 60_000).stale, null);
  assert.equal(contextView('claude', true, read(), T + 15 * 60_000 + 1).stale, `Stale · ${formatTime(T)}`);
  assert.equal(contextView('claude', false, read(), T + 86_400_000).stale, null);
});

test('XAIBO-PROD-725: no reply (agy, no reading): 12 rows in design order and groups, specific reasons, no future-feature note', () => {
  const rows = categoryRows(null);
  assert.deepEqual(rows.map((r) => r.name), ['Messages', 'System prompt', 'Memory files', 'Skills', 'MCP server instructions',
    'System tool definitions', 'MCP tool definitions', 'Custom agents', 'Compaction buffer', 'Free space', 'Deferred MCP tool definitions',
    'Deferred system tool definitions']);
  assert.deepEqual([...new Set(rows.map((r) => r.group))], ['Used context', 'Outside used context', 'Deferred definitions']);
  assert.equal(rows[1]!.label, 'Unavailable — unknown generation');
  assert.equal(rows.find((r) => r.name === 'Compaction buffer')!.label, 'Unavailable — buffer inputs not observed');
  assert.equal(rows.find((r) => r.name === 'Free space')!.label, 'Unavailable — compaction buffer unavailable');
  for (const r of rows) {
    assert.equal(r.value, r.label, 'unavailable rows show their reason');
    assert.doesNotMatch(r.label, /v1-B|usable before compaction/i);
    assert.ok(!r.label.startsWith(r.name), `${r.name}: ${r.label}`); // XAIBO-PROD-435: the row header already says the name
  }
});

const REASON: Record<string, CategoryReason> = { systemPrompt: 'system-incomplete', memoryFiles: 'memory-incomplete', skills: 'skills-incomplete',
  mcpInstructions: 'instructions-not-observed', systemTools: 'system-defs-incomplete', mcpTools: 'tool-defs-not-observed', customAgents: 'agents-incomplete',
  compactionBuffer: 'buffer-not-observed', freeSpace: 'buffer-unavailable', deferredMcpTools: 'deferred-incomplete', deferredSystemTools: 'deferred-incomplete' };
const reply = (o: Partial<CategoryReply> & { sizes?: Partial<Record<string, number>> } = {}): CategoryReply => {
  const { sizes = {}, ...rest } = o;
  return { session: 1, generation: 0, used: 10_000, state: 'ok', remainder: { kind: 'unattributed', tokens: 10_000 - Object.values(sizes).reduce<number>((a, b) => a + (b ?? 0), 0), estimated: Object.keys(sizes).length > 0 },
    rows: CATEGORY_IDS.map((id) => (id === 'messages' ? { id, tokens: null, reason: null } : sizes[id] !== undefined ? { id, tokens: sizes[id]!, reason: null } : { id, tokens: null, reason: REASON[id]! })),
    ...rest };
};

test('XAIBO-PROD-725: a valid partial composition: ~est sizes, Unattributed used ~est, specific reasons, one bar per known row plus the remainder', () => {
  const r = reply({ sizes: { systemPrompt: 1000 } });
  const rows = categoryRows(r);
  assert.deepEqual(rows[1], { group: 'Used context', name: 'System prompt', value: '~est 1k', label: 'Estimated tokens, approximately 1,000' });
  assert.deepEqual(rows[0], { group: 'Used context', name: 'Messages', value: 'Unattributed used ~est 9k', label: 'Unattributed used, estimated tokens, approximately 9,000' });
  assert.equal(rows[3]!.label, 'Unavailable — loaded skill text incomplete');
  assert.equal(rows[6]!.label, 'Unavailable — tool definitions not observed');
  assert.deepEqual(compositionBars(r), [
    { name: 'System prompt', value: '~est 1k', share: 10 },
    { name: 'Unattributed used', value: '~est 9k', share: 90 },
  ]);
  assert.equal(usedTableShown(r), true);
  assert.equal(mismatchView(r), null);
});

test('XAIBO-PROD-725: nothing known: Unattributed used is the exact reported total and there is no graphic; residual reads Messages/residual ~est', () => {
  const exact = reply({ remainder: { kind: 'unattributed', tokens: 40_000, estimated: false }, used: 40_000 });
  assert.deepEqual(categoryRows(exact)[0], { group: 'Used context', name: 'Messages', value: 'Unattributed used 40k', label: 'Unattributed used, 40,000 tokens' });
  assert.equal(compositionBars(exact), null);
  const residual = reply({ sizes: { systemPrompt: 1000 }, remainder: { kind: 'residual', tokens: 9000, estimated: true } });
  residual.rows[0] = { id: 'messages', tokens: 9000, reason: null };
  assert.equal(categoryRows(residual)[0]!.value, 'Messages/residual ~est 9k');
  assert.equal(compositionBars(residual)!.at(-1)!.name, 'Messages/residual');
  assert.equal(categoryRows(reply({ rows: reply().rows.map((x) => (x.id === 'systemPrompt' ? { ...x, reason: 'version-untested' } : x)) }))[1]!.label,
    'Unavailable — evidence not tested for this agent version');
});

test('XAIBO-PROD-725: mismatch: no graphic, no remainder, used rows only as diagnostic source estimates against the reported total', () => {
  const r = reply({ used: 500, state: 'mismatch', remainder: null, sizes: { systemPrompt: 1000, memoryFiles: 200 } });
  r.rows[0] = { id: 'messages', tokens: null, reason: 'incompatible-total' };
  assert.equal(compositionBars(r), null);
  assert.equal(usedTableShown(r), false);
  assert.deepEqual(mismatchView(r), { title: 'Composition mismatch — estimates exceed reported used', note: 'Composition and residual omitted. Reported total retained. No rescaling.',
    sources: 'System prompt ~est 1k; Memory files ~est 200; sum ~est 1.2k exceeds reported 500.' });
  assert.equal(categoryRows(r)[0]!.label, 'Unavailable — incompatible total');
});

test('XAIBO-PROD-725: never mix generations: a reply fits only the reading of its generation and used total (compaction: no total)', () => {
  const r = reply();
  assert.equal(replyFits(read({ used: 10_000 }), r, 1), true);
  assert.equal(replyFits(read({ used: 10_000 }), r, 2), false, 'another session');
  assert.equal(replyFits(read({ used: 10_001 }), r, 1), false);
  assert.equal(replyFits(read({ used: 10_000, generation: 1 }), r, 1), false);
  assert.equal(replyFits(null, r, 1), false);
  assert.equal(replyFits(read({ generation: 1, source: 'compaction', used: 3000 }), reply({ generation: 1, used: null, state: 'no-total', remainder: null }), 1), true);
});

test('XAIBO-PROD-725 review: composition status: nothing to ask, loading until the answer for this reading, failed only for this reading, never a stale reply', () => {
  const now = read({ used: 10_000 }), k = '1:0:10000:statusline';
  assert.equal(compositionStatus(null, null, null, 1), 'none');
  assert.equal(compositionStatus(k, null, now, 1), 'loading', 'before the first answer: loading, never a failure flash');
  assert.equal(compositionStatus(k, { key: k, reply: reply(), failed: false }, now, 1), 'ready');
  assert.equal(compositionStatus(k, { key: k, reply: null, failed: true }, now, 1), 'failed');
  assert.equal(compositionStatus(k, { key: 'old', reply: null, failed: true }, now, 1), 'loading', 'a failure for an earlier reading is not this one');
  assert.equal(compositionStatus(k, { key: k, reply: reply({ used: 12_000 }), failed: false }, now, 1), 'loading', 'a newer reply waits for the detail');
  assert.equal(compositionStatus('1:1:10000:statusline', { key: k, reply: reply(), failed: false }, read({ used: 10_000, generation: 1 }), 1), 'loading', 'another generation is never shown');
  assert.equal(categoryRows(null, 'composition not loaded')[1]!.label, 'Unavailable — composition not loaded');
  assert.equal(categoryRows(null, 'composition not loaded')[8]!.label, 'Unavailable — buffer inputs not observed');
});

// XAIBO-PROD-435 (P4-T14b; design C20): Stale is spoken with what the time is.
test('Stale accessible text (C20): last measurement when the source time is known, else last observation', () => {
  const late = T + 16 * 60_000;
  assert.equal(contextView('claude', true, read(), late).staleLabel, `Stale, last measurement ${formatTime(T)}`);
  assert.equal(contextView('claude', true, read({ asOf: null }), late).staleLabel, `Stale, last observation ${formatTime(T + 1)}`);
  assert.equal(contextView('claude', true, read(), T).staleLabel, null);
  assert.equal(contextView('claude', false, read(), late).staleLabel, null);
});

