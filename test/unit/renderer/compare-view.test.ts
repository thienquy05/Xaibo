// XAIBO-PROD-723 (V1B-T07b; S-16, US-10; design §6.16.1, §7.1): the Compare view model. Missing values are words, never 0;
// each metric's completeness is its own (percent · covered/eligible basis), Below 80% below 80 only (0% included, exactly
// 80% not); exact integers with en-US grouping, ~$ cost with known subtotal, durations in s/min; ranges are local month to
// date or an inclusive custom start/end with corrective errors; bars keep the stable agent order (no ranking).
process.env.TZ = 'UTC';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barsOf, completeness, COMPARE_LABEL, defaultRange, rangeOf, rangeText, summaryText, valueText } from '../../../src/renderer/compare/compare-view.ts';
import { clock } from '../../../src/renderer/model.ts';
import { COMPARE_METRICS, type CompareMetric, type CompareRow } from '../../../src/shared/ipc.ts';

const m = (o: Partial<CompareMetric> = {}): CompareMetric => ({ value: 12_000, covered: 4, eligible: 4, basis: 'requests', subtotal: false, uncertain: false, reason: null, ...o });
const NOW = Date.UTC(2026, 11, 4, 15, 30);

test('labels cover every metric', () => {
  for (const k of COMPARE_METRICS) assert.ok(COMPARE_LABEL[k], k);
  assert.equal(COMPARE_LABEL.input, 'Input (uncached)');
});

test('values: exact grouped integers, subtotal labelled, durations, cost ~$ forms', () => {
  assert.equal(valueText('input', m()), '12,000');
  assert.equal(valueText('input', m({ covered: 3, subtotal: true })), '12,000 · Observed subtotal');
  assert.equal(valueText('wallTime', m({ value: 45, basis: 'sessions' })), '45 s');
  assert.equal(valueText('wallTime', m({ value: 7_200, basis: 'sessions' })), '120 min');
  assert.equal(valueText('cost', m({ value: 2.4, basis: 'sessions' })), '~$2.40');
  assert.equal(valueText('cost', m({ value: 2.4, covered: 1, eligible: 2, subtotal: true })), '~$2.40 known subtotal');
  assert.equal(valueText('cost', m({ value: 0 })), '~$0.00');
  assert.equal(valueText('cost', m({ value: 0.004 })), '~$<0.01');
  assert.equal(valueText('toolErrors', m({ value: 0, basis: 'calls' })), '0', 'an observed zero stays 0');
});

test('unavailable values say why in words, never 0', () => {
  const words: [CompareMetric['reason'], string][] = [['no-eligible', 'No eligible records'], ['none-covered', 'Unavailable'], ['not-recorded', 'Not recorded'],
    ['unsupported', 'Not reported by this agent'], ['not-attributable', 'Not attributable to a model'], ['opaque-excluded', 'Unavailable: agent total not split'], [null, 'Unavailable']];
  for (const [reason, text] of words) assert.equal(valueText('turns', m({ value: null, reason })), text, String(reason));
  assert.equal(valueText('cost', m({ value: null, reason: 'priced-none' })), '~$ unavailable');
});

test('completeness: percent · covered/eligible basis; Below 80% under 80 only; unknown and empty populations unavailable', () => {
  assert.deepEqual(completeness(m({ covered: 3, eligible: 4 })), { text: 'Data completeness 75% · 3/4 requests', below: true });
  assert.deepEqual(completeness(m({ covered: 4, eligible: 5, basis: 'sessions' })), { text: 'Data completeness 80% · 4/5 sessions', below: false });
  assert.deepEqual(completeness(m({ covered: 0, eligible: 2 })), { text: 'Data completeness 0% · 0/2 requests', below: true });
  assert.deepEqual(completeness(m({ covered: 2, eligible: 3, basis: 'calls' })), { text: 'Data completeness 66.7% · 2/3 calls', below: true });
  assert.deepEqual(completeness(m({ covered: null, eligible: null })), { text: 'Data completeness unavailable', below: false });
  assert.deepEqual(completeness(m({ covered: 0, eligible: 0, value: null, reason: 'no-eligible' })), { text: 'Data completeness unavailable · No eligible records', below: false });
  assert.match(completeness(m({ uncertain: true })).text, / · Aggregate coverage uncertain$/);
});

test('ranges: local month to date by default; custom start/end inclusive, with corrective errors', () => {
  assert.deepEqual(defaultRange(NOW), { from: Date.UTC(2026, 11, 1), to: NOW });
  assert.deepEqual(rangeOf({ kind: 'month' }, NOW), { from: Date.UTC(2026, 11, 1), to: NOW });
  assert.deepEqual(rangeOf({ kind: 'custom', start: '2026-11-03', end: '2026-11-05' }, NOW), { from: Date.UTC(2026, 10, 3), to: Date.UTC(2026, 10, 6) });
  assert.deepEqual(rangeOf({ kind: 'custom', start: '', end: '2026-11-05' }, NOW), { error: 'Enter a start date and an end date.' });
  assert.deepEqual(rangeOf({ kind: 'custom', start: '2026-11-05', end: '2026-11-03' }, NOW), { error: 'The end date is before the start date.' });
  // XAIBO-PROD-750 (V1B-CL, T07b low): the service drops a start at or before 1970, so the view says so instead of loading forever
  assert.deepEqual(rangeOf({ kind: 'custom', start: '1969-12-31', end: '1970-01-02' }, NOW), { error: 'Choose a start date after 1970-01-01.' });
  assert.deepEqual(rangeOf({ kind: 'custom', start: '2025-01-01', end: '2026-11-03' }, NOW), { error: 'Choose a range of at most 400 days.' });
  assert.equal(rangeText({ kind: 'month' }, NOW), 'Month to date from 2026-12-01');
  assert.equal(rangeText({ kind: 'custom', start: '2026-11-03', end: '2026-11-05' }, NOW), '2026-11-03 to 2026-11-05');
});

test('bars: stable agent order, heights scaled to the largest value, null as no bar, zero as a baseline', () => {
  const row = (agent: string, metric: CompareMetric): CompareRow => ({ agent, metrics: Object.fromEntries(COMPARE_METRICS.map((k) => [k, metric])) as CompareRow['metrics'] });
  const b = barsOf([row('agy', m({ value: null, reason: 'unsupported' })), row('claude', m({ value: 100 })), row('codex', m({ value: 0 }))], 'input', 160);
  assert.deepEqual(b.map((x) => [x.agent, x.height, x.zero]), [['agy', null, false], ['claude', 160, false], ['codex', 0, true]]);
  assert.deepEqual(b.map((x) => x.text), ['Not reported by this agent', '100', '0']);
  const sub = barsOf([row('claude', m({ value: 3, covered: 3, eligible: 4, subtotal: true }))], 'input', 160)[0]!;
  assert.deepEqual([sub.text, sub.mark], ['3 · Observed subtotal', '75% · Below 80%'], 'a chart mark keeps the subtotal and shows its completeness');
  assert.equal(barsOf([row('claude', m({ value: null, covered: null, eligible: null, reason: 'not-recorded' }))], 'findings', 160)[0]!.mark, '');
});

// Gate B r1 d1 (XAIBO-PROD-741): summaryText(status, applied, data): `applied` is the applied scope text, `data` the result shown with
// the scope it was calculated for. After a failed query the summary names the shown result's scope and Calculated time, never the
// failed request's scope above the older chart.
test('summaryText: a failed query keeps the shown result\'s scope and Calculated time', () => {
  const asOf = Date.UTC(2026, 11, 4, 15, 0);
  const shown = { asOf, rows: [], scope: 'All agents · All models · All projects · Month to date from 2026-12-01' };
  const failedScope = 'All agents · All models · demo-project · Month to date from 2026-12-01';
  assert.equal(summaryText('ok', shown.scope, shown), `${shown.scope} · Calculated ${clock(asOf)}`);
  const t = summaryText('failed', failedScope, shown);
  assert.ok(t.startsWith(shown.scope), t);
  assert.ok(t.includes(`Calculated ${clock(asOf)}`), t);
  assert.equal(summaryText('failed', failedScope, null), failedScope, 'nothing shown: the applied scope only');
  assert.equal(summaryText('loading', failedScope, shown), 'Loading comparison…');
});

// Gate B r2 (GB-2, XAIBO-PROD-742): 400 inclusive local days are allowed across DST changes (a local day is 23 or 25 h). In New York
// 2025-10-30..2026-12-03 holds two fall-backs and one spring-forward: 400 days + 1 h of wall time. 401 days is still refused.
test('ranges: a 400-day inclusive custom range across DST changes is accepted; 401 days is not', () => {
  const tz = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    assert.deepEqual(rangeOf({ kind: 'custom', start: '2025-10-30', end: '2026-12-03' }, NOW), { from: Date.UTC(2025, 9, 30, 4), to: Date.UTC(2026, 11, 4, 5) });
    assert.deepEqual(rangeOf({ kind: 'custom', start: '2025-10-30', end: '2026-12-04' }, NOW), { error: 'Choose a range of at most 400 days.' });
  } finally { process.env.TZ = tz; }
});
