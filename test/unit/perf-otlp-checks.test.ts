// Gate B r1 e3: the --otlp perf run fails when its extra workload did not run (test/perf/t2-otlp.ts otlpChecks). Pure; synthetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OTLP_RECORDS, otlpChecks } from '../perf/t2-otlp.ts';

const restart = { from: 100n, to: 200n };
/** n accepted batches of OTLP_RECORDS, each ended at okAt[i] (default: before the window). */
const s = (okAt: bigint[], failedAt: bigint[] = []) => ({ ok: okAt.length, records: okAt.length * OTLP_RECORDS, okAt, failedAt });
const three = s([10n, 20n, 30n]);

test('otlpChecks: accepted batches all stored, failures only inside the restart window, a rendered category open', () => {
  assert.deepEqual(otlpChecks(s([10n, 20n, 30n], [100n, 150n, 200n]), 3 * OTLP_RECORDS, restart, 1), { otlpStored: true, otlpAccepted: true, categoryJobs: true });
});

test('otlpChecks: no workload, lost records, failures outside the window or without a restart, no category open all fail', () => {
  assert.deepEqual(otlpChecks(null, 0, restart, 0), { otlpStored: false, otlpAccepted: false, categoryJobs: false });
  assert.equal(otlpChecks(s([]), 0, restart, 1).otlpStored, false, 'no batch accepted');
  assert.equal(otlpChecks(three, 2 * OTLP_RECORDS, restart, 1).otlpStored, false, 'accepted records not stored');
  assert.equal(otlpChecks(s([10n, 20n, 30n], [99n]), 3 * OTLP_RECORDS, restart, 1).otlpAccepted, false, 'before the window');
  assert.equal(otlpChecks(s([10n, 20n, 30n], [201n]), 3 * OTLP_RECORDS, restart, 1).otlpAccepted, false, 'after the window');
  assert.equal(otlpChecks(s([10n, 20n, 30n], [150n]), 3 * OTLP_RECORDS, null, 1).otlpAccepted, false, 'no planned restart');
  assert.equal(otlpChecks(three, 3 * OTLP_RECORDS, null, 1).otlpAccepted, true, 'no failure needs no window');
});

// Gate B review R4: a batch accepted inside the restart window may be lost with the restart; one accepted outside never.
test('otlpChecks: records accepted inside the restart window may be lost; stored never exceeds accepted', () => {
  const mixed = s([50n, 120n, 250n]); // one batch inside the window
  assert.equal(otlpChecks(mixed, 3 * OTLP_RECORDS, restart, 1).otlpStored, true, 'all stored');
  assert.equal(otlpChecks(mixed, 2 * OTLP_RECORDS, restart, 1).otlpStored, true, 'the inside batch lost');
  assert.equal(otlpChecks(mixed, 2 * OTLP_RECORDS - 1, restart, 1).otlpStored, false, 'an outside record lost');
  assert.equal(otlpChecks(mixed, 3 * OTLP_RECORDS + 1, restart, 1).otlpStored, false, 'more stored than accepted');
  assert.equal(otlpChecks(mixed, 2 * OTLP_RECORDS, null, 1).otlpStored, false, 'no window: nothing may be lost');
});
