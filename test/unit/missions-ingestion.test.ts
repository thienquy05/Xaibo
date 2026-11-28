// XAIBO-PROD-641 (V1M-T10; design .handoff/v1m-t10-design.md and its security review): mission launch accounting. The only usage
// source is the bound launch stream: assistant events count once per message id, priced with the cost engine; the agent-reported
// total replaces the token sum (never added) when it is valid and not below the table; child work, truncation, reordering,
// compaction, malformed events and price gaps are coverage gaps, never zero; a spoofed stream has no known spend. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAccountant } from '../../src/service/missions/ingestion.ts';
import type { ModelList } from '../../src/service/usage/models.ts';

const S = '00000000-0000-4000-8000-0000000000a1';
const WT = '/opt/fixture-missions/wt/1-T1';
const table: ModelList = { schemaVersion: 1, revision: 'fixture', currency: 'USD', prices_as_of: '2026-11-01', sources: [{ id: 's', url: 'https://example.invalid/prices', retrieved: '2026-11-01' }],
  models: [{ id: 'fixture-model', display_name: 'Fixture', source: 's', prices_verified: true, rates: { input: 1, output: 2, cache_read: 0.5, cache_write: { '5m': 1.25, '1h': 2 } } }] };
const init = (o: Record<string, unknown> = {}) => JSON.stringify({ type: 'system', subtype: 'init', session_id: S, cwd: WT, ...o });
const msg = (id: string | null, o: Record<string, unknown> = {}, usage: Record<string, unknown> | null = { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }) =>
  JSON.stringify({ type: 'assistant', session_id: S, parent_tool_use_id: null, message: { ...(id ? { id } : {}), model: 'fixture-model', ...(usage ? { usage } : {}) }, ...o });
const result = (o: Record<string, unknown> = {}) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: S, total_cost_usd: 0.01, ...o });
const run = (lines: string[], extra?: (a: ReturnType<typeof createAccountant>) => void) => {
  const a = createAccountant({ session: S, cwd: WT, table });
  for (const l of lines) a.line(l);
  extra?.(a);
  return a.finish();
};
const EACH = 0.002; // (1000 * 1 + 500 * 2) / 1e6

test('a clean stream: one count per message id; the reported total is the launch cost, never added to the token sum', () => {
  const u = run([init(), msg('m1'), msg('m1'), msg('m2'), result()]);
  assert.deepEqual(u.tokens, { uncachedInput: 2000, cacheRead: 0, cacheWrite: 0, output: 1000 });
  assert.equal(u.tokenCoverage, 'full');
  assert.equal(u.messages, 2);
  assert.deepEqual([u.amountUsd, u.basis, u.coverage, u.gaps], [0.01, 'agent_reported', 'full', []]);
});

test('a missing result keeps the token-table subtotal as partial; a reported total below the table loses to it; an invalid one is ignored (review M2)', () => {
  const none = run([init(), msg('m1'), msg('m2')]);
  assert.deepEqual([none.amountUsd, none.basis, none.coverage, none.gaps, none.tokenCoverage], [2 * EACH, 'token_table', 'partial', ['no-result'], 'partial']);
  const below = run([init(), msg('m1'), msg('m2'), result({ total_cost_usd: 0.0001 })]);
  assert.deepEqual([below.amountUsd, below.basis, below.coverage, below.gaps], [2 * EACH, 'token_table', 'partial', ['reported-below-table']]);
  for (const bad of [-1, 'x', null, Number.MAX_VALUE * 10]) {
    const u = run([init(), msg('m1'), result({ total_cost_usd: bad })]);
    assert.deepEqual([u.amountUsd, u.basis, u.coverage, u.gaps], [EACH, 'token_table', 'partial', ['reported-invalid']], String(bad));
  }
});

test('child work is a gap and never added; with a valid result the reported total stands as partial (review M3); a null parent is not a child', () => {
  const u = run([init(), msg('m1'), msg('c1', { parent_tool_use_id: 'toolu_1' }), result()]);
  assert.deepEqual(u.tokens.output, 500, 'child tokens are not added');
  assert.deepEqual([u.amountUsd, u.basis, u.coverage, u.gaps, u.tokenCoverage], [0.01, 'agent_reported', 'partial', ['child-usage'], 'partial']);
  assert.deepEqual(run([init(), msg('m1', { parent_tool_use_id: null }), result()]).gaps, []);
});

test('an event after the result or a second result keeps the known subtotal as partial (review M4); a result alone is fine (L1)', () => {
  const after = run([init(), msg('m1'), result(), msg('m2')]);
  assert.deepEqual([after.amountUsd, after.basis, after.coverage, after.gaps], [2 * EACH, 'token_table', 'partial', ['reordered']]);
  const twice = run([init(), msg('m1'), result(), result()]);
  assert.deepEqual([twice.amountUsd, twice.coverage, twice.gaps], [EACH, 'partial', ['reordered']]);
  const early = run([init(), result({ subtype: 'error_during_execution', is_error: true, total_cost_usd: 0 })]);
  assert.deepEqual([early.amountUsd, early.basis, early.coverage, early.gaps], [0, 'agent_reported', 'full', []], 'a reported zero stays zero');
  const budget = run([init(), msg('m1'), result({ subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 0.5 })]);
  assert.deepEqual([budget.amountUsd, budget.basis], [0.5, 'agent_reported'], 'a budget stop still counts its reported cost');
});

test('a spoofed stream (another or a missing session, another cwd) has no known spend: unavailable, never zero (review L4)', () => {
  for (const lines of [[init(), msg('m1', { session_id: 'other' }), result()], [init(), JSON.stringify({ type: 'assistant', message: { id: 'm1', model: 'fixture-model', usage: { input_tokens: 1 } } }), result()],
    [init({ cwd: '/opt/fixture-missions/elsewhere' }), msg('m1'), result()], [msg('m1'), result({ session_id: 'other' })]]) {
    const u = run(lines);
    assert.deepEqual([u.amountUsd, u.coverage, u.gaps, u.tokenCoverage], [null, 'unavailable', ['spoofed'], 'unavailable']);
    assert.deepEqual(u.tokens, { uncachedInput: null, cacheRead: null, cacheWrite: null, output: null });
  }
});

test('price gaps keep the known subtotal; malformed events are gaps; zero usage costs 0 for any model (review L2); compaction is a token gap (M5)', () => {
  const unknown = run([init(), msg('m1'), JSON.stringify({ type: 'assistant', session_id: S, parent_tool_use_id: null, message: { id: 'm2', model: 'unlisted-model', usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } })]);
  assert.deepEqual([unknown.amountUsd, unknown.coverage, unknown.gaps], [EACH, 'partial', ['no-result', 'unpriced-model']]);
  assert.deepEqual(run([init(), msg(null), result()]).gaps, ['malformed']);
  assert.deepEqual(run([init(), msg('m1', {}, null), result()]).gaps, ['malformed']);
  const synthetic = run([init(), JSON.stringify({ type: 'assistant', session_id: S, parent_tool_use_id: null, message: { id: 'm9', model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } })]);
  assert.deepEqual([synthetic.amountUsd, synthetic.gaps], [0, ['no-result']]);
  const compact = run([init(), msg('m1'), JSON.stringify({ type: 'system', subtype: 'compact_boundary', session_id: S }), result()]);
  assert.deepEqual([compact.tokenCoverage, compact.gaps, compact.amountUsd, compact.coverage], ['partial', ['compaction'], 0.01, 'partial']);
});

test('overflow and a trailing partial line are gaps, never full (review L3); the message map is bounded (M8)', () => {
  assert.deepEqual(run([init(), msg('m1'), result()], (a) => a.overflow()).gaps, ['overflow']);
  assert.deepEqual(run([init(), msg('m1'), result()], (a) => a.partial()).gaps, ['partial-line']);
  const many = run([init(), ...Array.from({ length: 4097 }, (_, i) => msg('m' + i)), result()]);
  assert.ok(many.gaps.includes('too-many-messages'));
  assert.equal(many.messages, 4096);
});

test('code review: a missing token component, a huge count, a missing init and a non-JSON line are gaps (L-1, L-5, L-10); the price revision is kept (L-4)', () => {
  const missing = run([init(), msg('m1', {}, { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }), result()]);
  assert.deepEqual([missing.tokens.output, missing.tokenCoverage, missing.gaps], [null, 'partial', ['token-missing']]);
  const huge = run([init(), msg('m1', {}, { input_tokens: 1e308, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }), msg('m2', {}, { input_tokens: 1e308, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })]);
  assert.equal(huge.tokens.uncachedInput, null);
  assert.ok(huge.gaps.includes('overflow') && (huge.amountUsd === null || Number.isFinite(huge.amountUsd)));
  assert.deepEqual(run([msg('m1'), result()]).gaps, ['no-init']);
  assert.deepEqual(run([init(), 'not json', msg('m1'), result()]).gaps, ['malformed']);
  const a = createAccountant({ session: S, cwd: WT, table, priceRevisionId: 7 });
  a.line(init()); a.line(msg('m1'));
  assert.equal(a.finish().priceRevisionId, 7);
});
