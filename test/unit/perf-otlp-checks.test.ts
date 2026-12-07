// Gate B r1 e3: the --otlp perf run fails when its extra workload did not run (test/perf/t2-otlp.ts otlpChecks). Pure; synthetic.
// Gate B r3 e3 (GB-3, XAIBO-PROD-743): category jobs qualify on success times, not a count: a successful composition outside the restart
// window in each third of the load window, so one early success followed by failures fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OTLP_RECORDS, otlpChecks } from '../perf/t2-otlp.ts';

const restart = { from: 100n, to: 200n };
const load = { from: 0n, to: 600n }; // thirds: [0, 200], [200, 400], [400, 600]
const cats = [50n, 300n, 500n]; // one category success per third, all outside the restart window
/** n accepted batches of OTLP_RECORDS, each ended at okAt[i] (default: before the window). */
const s = (okAt: bigint[], failedAt: bigint[] = []) => ({ ok: okAt.length, records: okAt.length * OTLP_RECORDS, okAt, failedAt });
const three = s([10n, 20n, 30n]);

test('otlpChecks: accepted batches all stored, failures only inside the restart window, category successes across the load', () => {
  assert.deepEqual(otlpChecks(s([10n, 20n, 30n], [100n, 150n, 200n]), 3 * OTLP_RECORDS, restart, cats, load), { otlpStored: true, otlpAccepted: true, categoryJobs: true });
});

test('otlpChecks: no workload, lost records, failures outside the window or without a restart, no category success all fail', () => {
  assert.deepEqual(otlpChecks(null, 0, restart, [], load), { otlpStored: false, otlpAccepted: false, categoryJobs: false });
  assert.equal(otlpChecks(s([]), 0, restart, cats, load).otlpStored, false, 'no batch accepted');
  assert.equal(otlpChecks(three, 2 * OTLP_RECORDS, restart, cats, load).otlpStored, false, 'accepted records not stored');
  assert.equal(otlpChecks(s([10n, 20n, 30n], [99n]), 3 * OTLP_RECORDS, restart, cats, load).otlpAccepted, false, 'before the window');
  assert.equal(otlpChecks(s([10n, 20n, 30n], [201n]), 3 * OTLP_RECORDS, restart, cats, load).otlpAccepted, false, 'after the window');
  assert.equal(otlpChecks(s([10n, 20n, 30n], [150n]), 3 * OTLP_RECORDS, null, cats, load).otlpAccepted, false, 'no planned restart');
  assert.equal(otlpChecks(three, 3 * OTLP_RECORDS, null, cats, load).otlpAccepted, true, 'no failure needs no window');
});

// Gate B review R4: a batch accepted inside the restart window may be lost with the restart; one accepted outside never.
test('otlpChecks: records accepted inside the restart window may be lost; stored never exceeds accepted', () => {
  const mixed = s([50n, 120n, 250n]); // one batch inside the window
  assert.equal(otlpChecks(mixed, 3 * OTLP_RECORDS, restart, cats, load).otlpStored, true, 'all stored');
  assert.equal(otlpChecks(mixed, 2 * OTLP_RECORDS, restart, cats, load).otlpStored, true, 'the inside batch lost');
  assert.equal(otlpChecks(mixed, 2 * OTLP_RECORDS - 1, restart, cats, load).otlpStored, false, 'an outside record lost');
  assert.equal(otlpChecks(mixed, 3 * OTLP_RECORDS + 1, restart, cats, load).otlpStored, false, 'more stored than accepted');
  assert.equal(otlpChecks(mixed, 2 * OTLP_RECORDS, null, cats, load).otlpStored, false, 'no window: nothing may be lost');
});

test('otlpChecks e3: category jobs need a success outside the restart window in each third of the load window', () => {
  const jobs = (okAt: bigint[], r: { from: bigint; to: bigint } | null = restart) => otlpChecks(three, 3 * OTLP_RECORDS, r, okAt, load).categoryJobs;
  assert.equal(jobs(cats), true, 'one success per third');
  assert.equal(jobs([50n]), false, 'one early success, then failures through the rest of the load');
  assert.equal(jobs([50n, 300n]), false, 'none in the last third');
  assert.equal(jobs([300n, 500n]), false, 'none in the first third');
  assert.equal(jobs([150n, 300n, 500n]), false, 'the first third\'s only success is inside the restart window');
  assert.equal(jobs([150n, 300n, 500n], null), true, 'without a restart the same times qualify');
  assert.equal(jobs([150n, 90n, 300n, 500n]), true, 'any order; one success outside the window is enough');
  assert.equal(jobs([]), false, 'no success');
  assert.equal(jobs([50n, 300n, 700n]), false, 'a success after the load window does not count');
});
