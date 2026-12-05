// XAIBO-PROD-721 (V1B-T12b; S-44, FR-59, EC-118; design §6.16.5, §6.16.6, §7.1): the Diagnostics view model. Every row has
// value, unit, interval, source and completeness; a stage with no observations is unavailable (never 0, never an invented
// mean); a measured zero is 0; broker and guard are unavailable — not available yet; stages are named in the row and never
// summed; gaps (recorded or not), paused recording, trailing gaps, skipped lines and the end of records are said in words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { absTime, exportText, metricRows, notices, RETENTION_TEXT, sizeText, summaryText } from '../../../src/renderer/settings/diagnostics-view.ts';
import type { MetricSample } from '../../../src/shared/ipc.ts';

const T = Date.UTC(2030, 3, 18, 9, 55);
const MIB = 1024 * 1024;
const zeros = { err_ENOSPC: 0, err_EDQUOT: 0, err_EACCES: 0, err_EPERM: 0, err_ENOENT: 0, err_EMFILE: 0, err_SQLITE_BUSY: 0, err_OTHER: 0 };
const sample = (o: Partial<MetricSample> = {}, m: MetricSample['m'] = {}): MetricSample => ({ v: 1, t0: T, t1: T + 300_000, m: {
  hookN: 4, hookSumMs: 50, hookMaxMs: 30, fileN: 2, fileSumMs: 80, fileMaxMs: 60, paintN: 0, paintSumMs: 0, paintMaxMs: 0,
  queueAgeMaxMs: 0, backlogMax: 0, rssBytes: 64 * MIB + 12_345, heapUsedBytes: 1_000, cpuUserUs: 2_400_000, cpuSystemUs: 600_000,
  accepted: 600, committed: 900, ...zeros, err_ENOENT: 2, ...m }, ...o });
const row = (rows: ReturnType<typeof metricRows>, key: string) => { const r = rows.find((x) => x.key === key); assert.ok(r, key); return r; };
const NOT_YET = 'unavailable — not available yet';
const NONE = 'unavailable — no samples in interval';

test('rows: stage latency as mean and max from stored sums, with per-stage counts; the stage is in the visible name', () => {
  const rows = metricRows(sample());
  const hook = row(rows, 'hook');
  assert.match(hook.metric, /^Hook to screen/);
  assert.match(hook.metric, /hook → commit/);
  assert.equal(hook.value, 'mean 12.5 · max 30');
  assert.equal(hook.unit, 'ms');
  assert.match(hook.source, /4 deliveries/);
  assert.equal(hook.completeness, 'complete interval');
  const file = row(rows, 'file');
  assert.match(file.metric, /^File to screen/);
  assert.match(file.metric, /file → commit/);
  assert.equal(file.value, 'mean 40 · max 60');
  assert.match(file.source, /2 batches/);
  const paint = row(rows, 'paint');
  assert.match(paint.metric, /delta → paint/);
  assert.equal(paint.value, NONE, 'no frames: unavailable, never a 0 ms mean');
  assert.match(paint.source, /0 frames/);
});

test('rows: queue, backlog, memory, CPU and rates with units and sources; a measured zero is 0', () => {
  const rows = metricRows(sample());
  assert.deepEqual([row(rows, 'queue').value, row(rows, 'queue').unit], ['0', 'ms']);
  assert.deepEqual([row(rows, 'backlog').value, row(rows, 'backlog').unit], ['0', 'events']);
  const mem = row(rows, 'memory');
  assert.deepEqual([mem.value, mem.unit], ['64.0', 'MiB']);
  assert.match(mem.source, /at interval end/);
  assert.match(mem.details ?? '', /67,121,209 bytes/);
  assert.match(mem.details ?? '', /1,000 bytes/);
  const cpu = row(rows, 'cpu');
  assert.deepEqual([cpu.value, cpu.unit], ['1.0', '% of one core']);
  assert.match(cpu.source, /over the interval/);
  assert.deepEqual([row(rows, 'accepted').value, row(rows, 'accepted').unit], ['2.00', 'events/s']);
  assert.deepEqual([row(rows, 'processed').value, row(rows, 'processed').unit], ['3.00', 'events/s']);
  assert.match(row(rows, 'accepted').source, /intake/);
  assert.match(row(rows, 'processed').source, /hooks and files/);
});

test('rows: one row per non-zero error code, else one 0 row; broker and guard are unavailable — not available yet', () => {
  const errs = metricRows(sample()).filter((r) => r.key.startsWith('err'));
  assert.deepEqual(errs.map((r) => [r.metric, r.value, r.unit]), [['Error code ENOENT', '2', 'events']]);
  const none = metricRows(sample({}, { err_ENOENT: 0 })).filter((r) => r.key.startsWith('err'));
  assert.deepEqual(none.map((r) => [r.metric, r.value]), [['Error codes', '0']]);
  for (const k of ['broker', 'guard']) {
    const r = row(metricRows(sample()), k);
    assert.equal(r.value, NOT_YET, k);
    assert.equal(r.interval, 'unavailable', k);
    assert.equal(r.source, 'unavailable', k);
  }
});

test('rows: no sample makes every measured row unavailable; a missing key is unavailable; nothing reads NaN or undefined', () => {
  const rows = metricRows(null);
  for (const r of rows) assert.equal(r.value, ['broker', 'guard'].includes(r.key) ? NOT_YET : NONE, r.key);
  const noMem = sample();
  delete noMem.m.rssBytes;
  assert.equal(row(metricRows(noMem), 'memory').value, NONE);
  for (const s of [sample(), noMem, null, sample({}, { hookN: 0, hookSumMs: 0, hookMaxMs: 0 })]) {
    for (const r of metricRows(s)) assert.doesNotMatch(Object.values(r).join(' '), /NaN|undefined|Infinity/);
  }
});

test('rows: interval and completeness; a short interval is partial with its length', () => {
  const r = row(metricRows(sample({ t1: T + 125_000 })), 'hook');
  assert.equal(r.completeness, 'partial interval (2:05)');
  assert.match(r.interval, /^\d{2}:\d{2}–\d{2}:\d{2}$/);
});

test('notices: a recorded gap with its reason; an unrecorded gap between samples; adjacent samples have none', () => {
  const older = sample({ t0: T - 300_000, t1: T });
  for (const [reason, words] of [['restart', 'restart'], ['disk-full', 'disk full'], ['interrupted', 'collection interruption']] as const) {
    const n = notices({ samples: [sample({ gap: { from: T - 60_000, to: T, reason } }), older], index: 0, now: T + 300_000, paused: 0, live: true, skipped: 0, more: true });
    assert.equal(n.length, 1, reason);
    assert.match(n[0]!, new RegExp(`^Recording gap · .+ · ${words} · no values filled across the gap$`));
  }
  const unrec = notices({ samples: [sample({ t0: T + 60_000, t1: T + 360_000 }), older], index: 0, now: T + 360_000, paused: 0, live: true, skipped: 0, more: true });
  assert.equal(unrec.length, 1);
  assert.match(unrec[0]!, /^Recording gap · .+ · reason unknown · no values filled across the gap$/);
  assert.deepEqual(notices({ samples: [sample(), older], index: 0, now: T + 300_000, paused: 0, live: true, skipped: 0, more: true }), []);
});

test('notices: trailing gap on the newest sample, paused (disk full or other, live only), skipped lines, end of records, no samples', () => {
  const base = { samples: [sample()], index: 0, now: T + 300_000, paused: 0 as const, live: true, skipped: 0, more: true };
  assert.match(notices({ ...base, now: T + 300_000 + 311_000 }).join('|'), /No samples since \d{2}:\d{2}/);
  assert.deepEqual(notices({ ...base, now: T + 300_000 + 100_000 }), []);
  assert.match(notices({ ...base, paused: 2 }).join('|'), /^Metrics recording paused — disk full · last retained interval /);
  const other = notices({ ...base, paused: 1 }).join('|');
  assert.match(other, /^Metrics recording paused · last retained interval /);
  assert.doesNotMatch(other, /disk full/);
  assert.deepEqual(notices({ ...base, paused: 2, live: false }), [], 'a stale flag is not shown while the service is gone');
  assert.deepEqual(notices({ ...base, skipped: 3 }), ['3 unreadable lines skipped']);
  assert.deepEqual(notices({ ...base, more: false }), ['End of available records']);
  assert.deepEqual(notices({ ...base, samples: [], more: false }), ['No samples in interval']);
});

test('summary, retention, size, export and absolute time texts', () => {
  assert.equal(summaryText('loading', T), 'Loading metrics…');
  assert.equal(summaryText('failed', T), 'Metrics are unavailable.');
  assert.equal(summaryText([], T), 'No samples yet');
  assert.match(summaryText([sample()], T + 300_000), /^Latest sample \d{2}:\d{2}$/);
  assert.equal(RETENTION_TEXT, 'Local metrics · up to 30 days · 16 MiB maximum');
  assert.equal(sizeText(null), 'Size unavailable');
  assert.equal(sizeText(8_192), 'Measured size: 8 KiB');
  assert.equal(sizeText(3 * MIB), 'Measured size: 3.0 MiB');
  assert.equal(exportText('busy'), 'Exporting…');
  assert.equal(exportText('saved'), 'Masked bundle saved.');
  assert.equal(exportText('failed'), 'The masked bundle was not saved.');
  assert.equal(exportText('canceled'), '');
  assert.equal(exportText(null), '');
  assert.match(absTime(T), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC[+-]\d{2}:\d{2}$/);
});
