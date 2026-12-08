// V1B-T12a (S-44, FR-59, EC-118; design §6.16.5; .handoff design "Review r1" + "API"): the local metrics store. Samples are
// numbers under a fixed key allowlist, validated before private persistence (strings, unknown keys, NaN, negatives never
// reach disk); JSONL day files, dir 0700 / files 0600; 30 elapsed days and 16 MiB (blocks*512) oldest-first; gaps are
// recorded (restart, interrupted, disk-full), never zero-filled; broker/guard keys are absent (unavailable, never 0).
// canary: local-metrics (EGRESS id; the bundle's localMetrics section comes from readMetrics, which skips invalid lines)
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, truncateSync, writeFileSync, writeSync } from 'node:fs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { buildBundle } from '../../src/main/diagnostics.ts';
import { createPaintStats } from '../../src/renderer/paint-stats.ts';
import { createMetricsStore, prune, type Tick } from '../../src/service/metrics/store.ts';
import { EGRESS } from '../../src/shared/egress.ts';
import { METRIC_CAP, METRIC_KEYS, PAGE_MAX, readDay, readMetrics, RETAIN_BYTES, RETAIN_MS, validateSample, type MetricSample } from '../../src/shared/metrics.ts';
import { METRIC_GAP_REASONS as GAP_REASONS, parsePaintStats } from '../../src/shared/ipc.ts';
import { canaries } from '../helpers/canary.ts';
import { tempDir } from '../helpers/tmp.ts';

const S = Date.UTC(2026, 10, 18, 12); // service start; noon UTC so a short run never crosses a day
const MIN = 60_000, DAY_MS = 86_400_000;
const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const line = (t0: number, t1: number, m: Record<string, unknown> = { hookN: 1 }, extra: Record<string, unknown> = {}) => JSON.stringify({ v: 1, t0, t1, m, ...extra }) + '\n';
const metricsDir = () => { const d = join(tempDir('xmetrics-'), 'metrics'); mkdirSync(d, { mode: 0o700 }); return d; };
/** Appends each sample to the day file of its t1, as the store does. */
const plant = (dir: string, samples: { t0: number; t1: number; m?: Record<string, unknown> }[]) => {
  for (const s of samples) appendFileSync(join(dir, day(s.t1) + '.jsonl'), line(s.t0, s.t1, s.m), { mode: 0o600 });
};
const blocks = (dir: string, names: string[]) => names.reduce((a, n) => a + statSync(join(dir, n)).blocks * 512, 0);
const dayFiles = (dir: string) => readdirSync(dir).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort();
const allText = (dir: string) => readdirSync(dir).map((n) => readFileSync(join(dir, n), 'utf8')).join('\n');
const forms = (c: Record<string, string>) => Object.values(c).flatMap((v) => [v, JSON.stringify(v).slice(1, -1)]);
const hits = (text: string, c: Record<string, string>) => forms(c).filter((f) => text.includes(f));
type Canaries = Record<string, string> & { prompt: string; title: string; home: string; 'secret-anthropic': string };
const withContent = (): Canaries => ({ ...canaries() as Canaries, prompt: 'please refactor the billing module before the Friday release', title: 'Fix login redirect loop on the settings page' });

const stage = (n = 0, sumMs = 0, maxMs = 0) => ({ n, sumMs, maxMs });
const tick = (at: number, o: Partial<Tick> = {}): Tick => ({
  at, hook: stage(), file: stage(), paint: stage(), queueAgeMs: 0, backlog: 0, rssBytes: 1000, heapUsedBytes: 500,
  cpuUserUs: 0, cpuSystemUs: 0, accepted: 0, committed: 0, errors: {}, ...o,
});
const store = (dir: string, o: Partial<Parameters<typeof createMetricsStore>[0]> = {}) => createMetricsStore({ dir, startedAt: S, intervalMs: 20_000, tickMs: 5_000, ...o });
/** Ticks every 5 s in [from, to]. */
const run = (s: { tick(t: Tick): void }, from: number, to: number, f: (at: number) => Tick = (at) => tick(at)) => { for (let at = from; at <= to; at += 5_000) s.tick(f(at)); };
const chrono = (dir: string, now = S + 3_600_000) => readMetrics(dir, { now }).samples.slice().reverse();
const v = (s: MetricSample, k: (typeof METRIC_KEYS)[number]) => s.m[k] ?? 0; // an absent count is 0 (Partial record)

// ---- schema and validator ----

test('METRIC_KEYS is the fixed allowlist; no broker or guard key exists (unavailable, never 0); caps cover every key', () => {
  assert.deepEqual([...METRIC_KEYS], ['hookN', 'hookSumMs', 'hookMaxMs', 'fileN', 'fileSumMs', 'fileMaxMs', 'paintN', 'paintSumMs', 'paintMaxMs',
    'queueAgeMaxMs', 'backlogMax', 'rssBytes', 'heapUsedBytes', 'cpuUserUs', 'cpuSystemUs', 'accepted', 'committed',
    'err_ENOSPC', 'err_EDQUOT', 'err_EACCES', 'err_EPERM', 'err_ENOENT', 'err_EMFILE', 'err_SQLITE_BUSY', 'err_OTHER']);
  assert.ok(METRIC_KEYS.every((k) => !/broker|guard/i.test(k)));
  for (const k of METRIC_KEYS) assert.ok(Number.isFinite(METRIC_CAP[k]) && METRIC_CAP[k] > 0, k);
  assert.deepEqual([...GAP_REASONS], ['restart', 'disk-full', 'interrupted']);
  assert.equal(RETAIN_MS, 30 * DAY_MS);
  assert.equal(RETAIN_BYTES, 16 * 1024 * 1024);
  assert.equal(PAGE_MAX, 288);
});

test('validateSample accepts exact numeric samples, with or without a gap', () => {
  const a = { v: 1, t0: S, t1: S + 300_000, m: { hookN: 3, hookSumMs: 12.5, rssBytes: 1 << 20, err_OTHER: 1 } };
  assert.deepEqual(validateSample(a), a);
  const b = { ...a, gap: { from: S - MIN, to: S, reason: 'restart' } };
  assert.deepEqual(validateSample(b), b);
  for (const reason of GAP_REASONS) assert.ok(validateSample({ ...a, gap: { from: S - 1, to: S, reason } }), reason);
  const capped = { ...a, m: { queueAgeMaxMs: METRIC_CAP.queueAgeMaxMs } };
  assert.deepEqual(validateSample(capped), capped, 'a value at its cap is accepted');
});

test('validateSample rejects the whole sample on any wrong key, type, value or shape', () => {
  const ok = { v: 1, t0: S, t1: S + 300_000, m: { hookN: 1 } };
  const bad: [string, unknown][] = [
    ['unknown key', { ...ok, m: { hookN: 1, prompt: 1 } }],
    ['broker key', { ...ok, m: { brokerLatencyMs: 1 } }],
    ['guard key', { ...ok, m: { guardMaxMs: 1 } }],
    ['string value', { ...ok, m: { hookN: '1' } }],
    ['NaN', { ...ok, m: { hookN: NaN } }],
    ['Infinity', { ...ok, m: { hookSumMs: Infinity } }],
    ['negative', { ...ok, m: { hookN: -1 } }],
    ['over cap', { ...ok, m: { hookMaxMs: METRIC_CAP.hookMaxMs + 1 } }],
    ['null value', { ...ok, m: { hookN: null } }],
    ['nested value', { ...ok, m: { hookN: { n: 1 } } }],
    ['extra top-level key', { ...ok, note: 1 }],
    ['missing m', { v: 1, t0: S, t1: S + 1 }],
    ['m array', { ...ok, m: [1] }],
    ['v 2', { ...ok, v: 2 }],
    ['v string', { ...ok, v: '1' }],
    ['t1 = t0', { ...ok, t1: S }],
    ['t1 < t0', { ...ok, t1: S - 1 }],
    ['t0 not integer', { ...ok, t0: S + 0.5 }],
    ['t1 string', { ...ok, t1: String(S + 1) }],
    ['bad gap reason', { ...ok, gap: { from: S - 1, to: S, reason: 'crash' } }],
    ['gap.to > t0', { ...ok, gap: { from: S - 1, to: S + 1, reason: 'restart' } }],
    ['gap.from = gap.to', { ...ok, gap: { from: S, to: S, reason: 'restart' } }],
    ['gap extra key', { ...ok, gap: { from: S - 1, to: S, reason: 'restart', note: 'x' } }],
    ['gap null', { ...ok, gap: null }],
    ['null', null], ['string', 'x'], ['array', [ok]], ['number', 1],
  ];
  for (const [why, x] of bad) assert.equal(validateSample(x), null, why);
});

// ---- reader ----

test('readMetrics: newest first across day files; before; limit clamped to [1, PAGE_MAX]', () => {
  const dir = metricsDir();
  const step = 5 * MIN, first = S - 300 * step;
  plant(dir, Array.from({ length: 300 }, (_, i) => ({ t0: first + i * step, t1: first + (i + 1) * step }))); // spans two UTC days
  assert.ok(dayFiles(dir).length >= 2);
  const now = S + 1;
  const all = readMetrics(dir, { now, limit: 1000 });
  assert.equal(all.samples.length, PAGE_MAX, 'limit clamped to PAGE_MAX');
  assert.equal(all.skipped, 0);
  assert.equal(all.samples[0]!.t1, S, 'newest first');
  for (let i = 1; i < all.samples.length; i++) assert.ok(all.samples[i]!.t1 < all.samples[i - 1]!.t1, 'strictly newest first');
  assert.ok(readMetrics(dir, { now }).samples.length <= PAGE_MAX, 'default limit within PAGE_MAX');
  assert.equal(readMetrics(dir, { now, limit: 0 }).samples.length, 1, 'limit clamped up to 1');
  assert.equal(readMetrics(dir, { now, limit: -5 }).samples.length, 1);
  assert.equal(readMetrics(dir, { now, limit: 10 }).samples.length, 10);
  const before = first + 101 * step; // t1 of sample 100
  const page = readMetrics(dir, { now, before, limit: 10 });
  assert.deepEqual(page.samples.map((s) => s.t1), Array.from({ length: 10 }, (_, i) => first + (100 - i) * step), 't1 < before, newest first');
});

test('readMetrics drops samples whose t1 is older than now - RETAIN_MS (30 elapsed days)', () => {
  const dir = metricsDir();
  const expired = S - RETAIN_MS - 1, kept = S - RETAIN_MS + MIN;
  plant(dir, [{ t0: expired - 1000, t1: expired }, { t0: kept - 1000, t1: kept }, { t0: S - 2000, t1: S - 1000 }]);
  assert.deepEqual(readMetrics(dir, { now: S }).samples.map((s) => s.t1), [S - 1000, kept]);
});

test('readMetrics: missing dir is empty with bytes 0; only regular YYYY-MM-DD.jsonl files count (names, symlinks); bytes = blocks*512', () => {
  const base = tempDir('xmetrics-');
  assert.deepEqual(readMetrics(join(base, 'missing'), { now: S }), { samples: [], skipped: 0, bytes: 0, oldest: null });
  const dir = metricsDir();
  plant(dir, [{ t0: S - 2 * MIN, t1: S - MIN }]);
  const decoy = line(S - 4 * MIN, S - 3 * MIN);
  for (const n of ['notes.jsonl', '2026-11-18.jsonl.bak', '20261118.jsonl', '2026-11-18.json', '.2026-11-18.jsonl.0b8f0d1e.tmp']) writeFileSync(join(dir, n), decoy);
  const outside = join(base, 'outside.jsonl');
  writeFileSync(join(base, 'outside.jsonl'), decoy.repeat(100));
  symlinkSync(outside, join(dir, '2026-11-17.jsonl')); // a matching name that is a symlink: neither followed nor counted
  const r = readMetrics(dir, { now: S });
  assert.deepEqual(r.samples.map((s) => s.t1), [S - MIN]);
  assert.equal(r.skipped, 0);
  assert.equal(r.bytes, blocks(dir, ['2026-11-18.jsonl']));
  assert.notEqual(r.oldest, null);
});

test('readMetrics skips invalid and partial lines and counts them in skipped', () => {
  const dir = metricsDir();
  writeFileSync(join(dir, day(S) + '.jsonl'), line(S - 2 * MIN, S - MIN) + 'not json\n' + line(S - 3 * MIN, S - 2 * MIN, { hookN: -1 })
    + line(S - MIN, S, { hookN: 1 }, { note: 1 }) + '{"v":1,"t0":', { mode: 0o600 });
  const r = readMetrics(dir, { now: S + 1 });
  assert.deepEqual(r.samples.map((s) => s.t1), [S - MIN]);
  assert.equal(r.skipped, 4);
});

// Gate B r4 c3 (GB-4, XAIBO-PROD-744): the oldest-first scan that finds `oldest` reads within the budget left after the page; a file there
// past that remaining budget is skipped unread, and like every skipped file it is counted in skipped (the retained range is disclosed).
test('GB-4 c3: limit 1, newest file fills the page; an older file past the remaining budget in the oldest scan counts in skipped', () => {
  const dir = metricsDir();
  plant(dir, [{ t0: S - 2 * MIN, t1: S - MIN }, { t0: S - MIN, t1: S }]); // the newest day file: valid samples, a few hundred bytes
  const newest = statSync(join(dir, day(S) + '.jsonl')).size;
  const old = join(dir, day(S - 2 * DAY_MS) + '.jsonl');
  writeFileSync(old, '', { mode: 0o600 });
  truncateSync(old, RETAIN_BYTES - newest + 1); // within RETAIN_BYTES alone, past what the newest read left
  const r = readMetrics(dir, { now: S + 1, limit: 1 });
  assert.deepEqual(r.samples.map((s) => s.t1), [S], 'the newest file satisfies the page');
  assert.equal(r.skipped, 1, 'the older file the oldest scan could not read within the budget left is counted');
});

// ---- store: folding ----

test('createMetricsStore folds ticks into one sample per interval: sums, maxima, latest, deltas, error codes', { timeout: 10_000 }, () => {
  const dir = join(tempDir('xmetrics-'), 'metrics');
  const s = store(dir);
  try {
    const t1 = [
      tick(S + 5_000, { hook: stage(2, 30, 20), file: stage(1, 100, 100), paint: stage(3, 48, 20), queueAgeMs: 7, backlog: 4, rssBytes: 1000, heapUsedBytes: 500,
        cpuUserUs: 1_000_000, cpuSystemUs: 200_000, accepted: 10, committed: 50, errors: { ENOSPC: 1 } }),
      tick(S + 10_000, { hook: stage(1, 50, 50), queueAgeMs: 3, backlog: 9, rssBytes: 2000, heapUsedBytes: 700, cpuUserUs: 1_300_000, cpuSystemUs: 260_000,
        accepted: 13, committed: 80, errors: { EWEIRD: 2 } }),
      tick(S + 15_000, { queueAgeMs: 12, backlog: 1, rssBytes: 1500, heapUsedBytes: 600, cpuUserUs: 1_400_000, cpuSystemUs: 300_000, accepted: 15, committed: 81,
        errors: { SQLITE_BUSY: 1, 'free text code': 1 } }),
      tick(S + 20_000, { rssBytes: 1800, heapUsedBytes: 650, cpuUserUs: 1_500_000, cpuSystemUs: 330_000, accepted: 16, committed: 90 }),
    ];
    for (const t of t1) s.tick(t);
    assert.deepEqual(dayFiles(dir), [day(S + 20_000) + '.jsonl'], 'one day file named by the UTC day of t1');
    const [a] = chrono(dir);
    assert.ok(a);
    assert.equal(a.t0, S, 'the first sample starts at service start');
    assert.equal(a.t1, S + 20_000);
    assert.equal(a.gap, undefined, 'no previous sample: no gap');
    const want: Partial<Record<(typeof METRIC_KEYS)[number], number>> = {
      hookN: 3, hookSumMs: 80, hookMaxMs: 50, fileN: 1, fileSumMs: 100, fileMaxMs: 100, paintN: 3, paintSumMs: 48, paintMaxMs: 20,
      queueAgeMaxMs: 12, backlogMax: 9, rssBytes: 1800, heapUsedBytes: 650, err_ENOSPC: 1, err_SQLITE_BUSY: 1, err_OTHER: 3,
      err_EDQUOT: 0, err_EACCES: 0, err_EPERM: 0, err_ENOENT: 0, err_EMFILE: 0,
    };
    for (const [k, n] of Object.entries(want)) assert.equal(v(a, k as (typeof METRIC_KEYS)[number]), n, k);
    // the second interval: cpu and counters are deltas of the cumulative inputs against the previous tick
    run(s, S + 25_000, S + 40_000, (at) => tick(at, { rssBytes: 1900, cpuUserUs: 1_500_000 + (at - S - 20_000) * 20, cpuSystemUs: 330_000 + (at - S - 20_000) * 3.5,
      accepted: 16 + (at - S - 20_000) / 5_000, committed: 90 + Math.round((at - S - 20_000) / 2_000) }));
    const [, b] = chrono(dir);
    assert.ok(b);
    assert.equal(b.t0, S + 20_000, 'samples are contiguous');
    assert.equal(b.t1, S + 40_000);
    assert.equal(b.gap, undefined);
    assert.equal(v(b, 'cpuUserUs'), 400_000);
    assert.equal(v(b, 'cpuSystemUs'), 70_000);
    assert.equal(v(b, 'accepted'), 4);
    assert.equal(v(b, 'committed'), 10);
    assert.equal(v(b, 'hookN'), 0);
    assert.equal(v(b, 'err_OTHER'), 0, 'error counts reset per sample');
    for (const x of [a, b]) for (const k of Object.keys(x.m)) assert.ok((METRIC_KEYS as readonly string[]).includes(k) && !/broker|guard/i.test(k), k);
  } finally { s.close(); }
});

test('store: over-cap values are clamped; negative observations are dropped; the sample is still written', { timeout: 10_000 }, () => {
  const dir = join(tempDir('xmetrics-'), 'metrics');
  const s = store(dir);
  try {
    s.tick(tick(S + 5_000, { hook: stage(1, METRIC_CAP.hookSumMs * 2, METRIC_CAP.hookMaxMs * 2), queueAgeMs: METRIC_CAP.queueAgeMaxMs * 10 }));
    s.tick(tick(S + 10_000, { hook: stage(-1, -3, -3), file: stage(1, 7, 7), queueAgeMs: -5, backlog: -1 }));
    s.tick(tick(S + 15_000, { backlog: 2 }));
    s.tick(tick(S + 20_000, { rssBytes: 2 ** 50 }));
    const r = readMetrics(dir, { now: S + MIN });
    assert.equal(r.skipped, 0);
    assert.equal(r.samples.length, 1, 'clamping, not rejection');
    const [a] = r.samples;
    assert.equal(v(a!, 'queueAgeMaxMs'), METRIC_CAP.queueAgeMaxMs);
    assert.equal(v(a!, 'hookSumMs'), METRIC_CAP.hookSumMs);
    assert.equal(v(a!, 'hookMaxMs'), METRIC_CAP.hookMaxMs);
    assert.equal(v(a!, 'hookN'), 1, 'the negative stage observation is dropped');
    assert.equal(v(a!, 'fileN'), 1);
    assert.equal(v(a!, 'fileSumMs'), 7);
    assert.equal(v(a!, 'backlogMax'), 2);
    assert.equal(v(a!, 'rssBytes'), METRIC_CAP.rssBytes);
    for (const [k, n] of Object.entries(a!.m) as [string, number][]) assert.ok(n >= 0 && n <= METRIC_CAP[k as (typeof METRIC_KEYS)[number]], k);
  } finally { s.close(); }
});

test('store: restart gap when the previous retained t1 is more than one tick before start; none within one tick', { timeout: 10_000 }, () => {
  for (const [prev, gap] of [[S - MIN, true], [S - 3_000, false]] as const) {
    const dir = metricsDir();
    plant(dir, [{ t0: prev - 20_000, t1: prev }]);
    const s = store(dir);
    try {
      run(s, S + 5_000, S + 20_000);
      const [, a] = chrono(dir);
      assert.ok(a);
      assert.equal(a.t0, S);
      if (gap) assert.deepEqual(a.gap, { from: prev, to: S, reason: 'restart' });
      else assert.equal(a.gap, undefined, 'within one tick: no gap');
    } finally { s.close(); }
  }
});

test('store: ticks stopping for more than 2 ticks close the sample at the last tick; the next sample carries an interrupted gap', { timeout: 10_000 }, () => {
  const dir = join(tempDir('xmetrics-'), 'metrics');
  const s = store(dir);
  try {
    const cum = (n: number) => (at: number) => tick(at, { cpuUserUs: n, cpuSystemUs: n, accepted: n, committed: n });
    run(s, S + 5_000, S + 10_000, cum(100));
    run(s, S + 30_000, S + 60_000, cum(900)); // 20 s without a tick (> 2 x 5 s); the counters moved across the stop
    const [a, b] = chrono(dir);
    assert.ok(a && b);
    assert.equal(a.t0, S);
    assert.equal(a.t1, S + 10_000, 'closed at the last tick before the stop');
    assert.equal(a.gap, undefined);
    assert.equal(b.gap?.reason, 'interrupted');
    assert.equal(b.gap?.from, S + 10_000);
    assert.equal(b.gap?.to, b.t0);
    assert.ok(b.t0 > S + 10_000 && b.t0 <= S + 30_000);
    // V1B-T12a (XAIBO-PROD-720, review): what ran across the stop is not the resume tick's work
    for (const k of ['cpuUserUs', 'cpuSystemUs', 'accepted', 'committed'] as const) assert.equal(v(b, k), 0, k);
  } finally { s.close(); }
});

test('store: a partial last line (no trailing newline) is ended first, so the next line is intact', { timeout: 10_000 }, () => {
  const dir = metricsDir();
  const file = join(dir, day(S + 20_000) + '.jsonl');
  const prior = line(S - 22_000, S - 2_000);
  writeFileSync(file, prior + '{"v":1,"t0":123', { mode: 0o600 });
  const s = store(dir);
  try {
    run(s, S + 5_000, S + 20_000);
    const text = readFileSync(file, 'utf8');
    assert.ok(text.startsWith(prior + '{"v":1,"t0":123\n'), 'one newline written before the new line');
    assert.ok(text.endsWith('\n'));
    const lines = text.split('\n').filter(Boolean);
    assert.equal(lines.length, 3);
    assert.ok(validateSample(JSON.parse(lines[2]!)));
    const r = readMetrics(dir, { now: S + MIN });
    assert.deepEqual(r.samples.map((x) => x.t1), [S + 20_000, S - 2_000]);
    assert.equal(r.skipped, 1);
  } finally { s.close(); }
});

test('store: an append error pauses recording without throwing; the next sample carries disk-full (ENOSPC, EDQUOT) or interrupted', { timeout: 10_000 }, () => {
  for (const [code, reason] of [['ENOSPC', 'disk-full'], ['EDQUOT', 'disk-full'], ['EIO', 'interrupted']] as const) {
    const dir = join(tempDir('xmetrics-'), 'metrics');
    let fail = true;
    const logs: string[] = [];
    const s = store(dir, { onLog: (c) => logs.push(c), write: (fd, text) => { if (fail) throw Object.assign(new Error('write failed'), { code }); return writeSync(fd, text); } });
    try {
      assert.equal(s.paused(), 0);
      assert.doesNotThrow(() => run(s, S + 5_000, S + 20_000));
      assert.equal(s.paused(), reason === 'disk-full' ? 2 : 1, code); // XAIBO-PROD-721 (T12b review #3): the paused reason
      assert.ok(logs.length >= 1, 'the failure is logged');
      for (const c of logs) assert.match(c, /^[A-Za-z0-9_.:-]{1,64}$/, 'log codes only');
      fail = false;
      run(s, S + 25_000, S + 40_000);
      assert.equal(s.paused(), 0, 'resumed after a successful append');
      const [newest] = readMetrics(dir, { now: S + MIN }).samples;
      assert.ok(newest);
      assert.equal(newest.t1, S + 40_000);
      assert.equal(newest.gap?.reason, reason, code);
      assert.equal(newest.gap?.from, S, 'from the lost sample\'s t0'); // V1B-T12a (XAIBO-PROD-720, review)
      assert.equal(newest.gap?.to, newest.t0);
    } finally { s.close(); }
  }
});

// V1B-T12a (XAIBO-PROD-720, review): a short write is not a success: paused, and the next sample carries disk-full.
test('store: a short write pauses recording; the next sample carries a disk-full gap from the lost sample', { timeout: 10_000 }, () => {
  const dir = join(tempDir('xmetrics-'), 'metrics');
  let short = true;
  const logs: string[] = [];
  const s = store(dir, { onLog: (c) => logs.push(c), write: (fd, text) => writeSync(fd, short ? text.slice(0, 5) : text) });
  try {
    run(s, S + 5_000, S + 20_000);
    assert.equal(s.paused(), 2);
    assert.deepEqual(logs, ['metrics_disk_full']);
    short = false;
    run(s, S + 25_000, S + 40_000);
    assert.equal(s.paused(), 0);
    const [newest] = readMetrics(dir, { now: S + MIN }).samples;
    assert.ok(newest);
    assert.deepEqual(newest.gap, { from: S, to: S + 20_000, reason: 'disk-full' });
  } finally { s.close(); }
});

test('store: day files are 0600 in a 0700 dir', { timeout: 10_000 }, () => {
  const dir = join(tempDir('xmetrics-'), 'metrics');
  const s = store(dir);
  try {
    run(s, S + 5_000, S + 20_000);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    const files = dayFiles(dir);
    assert.equal(files.length, 1);
    assert.equal(statSync(join(dir, files[0]!)).mode & 0o777, 0o600);
  } finally { s.close(); }
  const loose = join(tempDir('xmetrics-'), 'metrics');
  mkdirSync(loose);
  chmodSync(loose, 0o755);
  const t = store(loose);
  try { run(t, S + 5_000, S + 20_000); assert.equal(statSync(loose).mode & 0o777, 0o700, 'group/other bits cleared'); } finally { t.close(); }
});

test('store: canary strings in any tick field never reach disk; written lines always validate', { timeout: 10_000 }, () => {
  const c = withContent();
  const codes = Object.values(c);
  const dir = join(tempDir('xmetrics-'), 'metrics');
  const logs: string[] = [];
  const s = store(dir, { onLog: (x) => logs.push(x) });
  try {
    // error codes are raw strings: anything off the allowlist folds into err_OTHER, the string itself is never stored
    run(s, S + 5_000, S + 20_000, (at) => tick(at, { errors: at === S + 5_000 ? { ...Object.fromEntries(codes.map((k) => [k, 1])), ENOSPC: 1 } : {} }));
    const [a] = chrono(dir);
    assert.ok(a);
    assert.equal(v(a, 'err_OTHER'), codes.length);
    assert.equal(v(a, 'err_ENOSPC'), 1);
    // strings where numbers belong, and extra fields: the whole sample is rejected (or the value dropped), never written
    const str = (x: string) => x as unknown as number;
    run(s, S + 25_000, S + 40_000, (at) => ({ ...tick(at, { rssBytes: str(c.title), hook: { n: str(c.prompt), sumMs: str(c.home), maxMs: 1 }, queueAgeMs: str(c['secret-anthropic']) }),
      note: c.prompt, [c.title]: 1 }) as unknown as Tick);
    const text = allText(dir);
    assert.deepEqual(hits(text, c), []);
    for (const l of text.split('\n').filter(Boolean)) assert.ok(validateSample(JSON.parse(l)), 'every persisted line validates');
    for (const x of logs) { assert.match(x, /^[A-Za-z0-9_.:-]{1,64}$/); assert.deepEqual(hits(x, c), []); }
  } finally { s.close(); }
});

// ---- retention ----

test('prune: files past 30 elapsed days removed; the oldest file rewritten without expired lines; leftover *.tmp removed', () => {
  const dir = metricsDir();
  const at = (m: number, d: number, h: number) => Date.UTC(2026, m, d, h);
  const kept = at(9, 19, 18); // now - 30 d = 2026-10-19T12:00Z
  plant(dir, [
    { t0: at(9, 1, 6) - 1000, t1: at(9, 1, 6) },
    { t0: at(9, 18, 23) - 1000, t1: at(9, 18, 23) },
    { t0: at(9, 19, 6) - 1000, t1: at(9, 19, 6) }, // expired first line of the oldest kept file
    { t0: kept - 1000, t1: kept },
    { t0: at(10, 17, 6) - 1000, t1: at(10, 17, 6) },
  ]);
  writeFileSync(join(dir, '.2026-11-17.jsonl.leftover.tmp'), 'x');
  writeFileSync(join(dir, 'stale.tmp'), 'x');
  prune(dir, S);
  assert.deepEqual(readdirSync(dir).sort(), ['2026-10-19.jsonl', '2026-11-17.jsonl']);
  const oldest = readFileSync(join(dir, '2026-10-19.jsonl'), 'utf8');
  assert.deepEqual(oldest.trim().split('\n').map((l) => JSON.parse(l)), [{ v: 1, t0: kept - 1000, t1: kept, m: { hookN: 1 } }]);
  assert.equal(statSync(join(dir, '2026-10-19.jsonl')).mode & 0o777, 0o600);
  assert.deepEqual(readMetrics(dir, { now: S }).samples.map((s) => s.t1), [at(10, 17, 6), kept]);
});

test('prune: while the day files exceed RETAIN_BYTES (blocks*512) the oldest file is removed first', { timeout: 20_000 }, () => {
  const dir = metricsDir();
  const size = 3.5 * 1024 * 1024; // 6 files = 21 MiB: two oldest go (17.5 MiB is still over 16 MiB)
  const days = [12, 13, 14, 15, 16, 17].map((d) => Date.UTC(2026, 10, d, 6));
  for (const t of days) { const l = line(t - 1000, t); writeFileSync(join(dir, day(t) + '.jsonl'), l.repeat(Math.ceil(size / l.length)), { mode: 0o600 }); }
  assert.ok(blocks(dir, dayFiles(dir)) > RETAIN_BYTES);
  prune(dir, S);
  assert.deepEqual(dayFiles(dir), ['2026-11-14.jsonl', '2026-11-15.jsonl', '2026-11-16.jsonl', '2026-11-17.jsonl']);
  assert.ok(blocks(dir, dayFiles(dir)) <= RETAIN_BYTES);
});

// V1B-T12a (XAIBO-PROD-720, review): expired data does not wait for the UTC day change.
test('store: an append prunes once the oldest kept sample expires, within the same UTC day', { timeout: 10_000 }, () => {
  const dir = metricsDir();
  const old = S - RETAIN_MS + 10_000, keep = S - RETAIN_MS + 3_600_000; // not expired at start; old expires by the first append
  plant(dir, [{ t0: old - 1000, t1: old }, { t0: keep - 1000, t1: keep }]);
  const s = store(dir);
  try {
    assert.deepEqual(readMetrics(dir, { now: S }).samples.map((x) => x.t1).slice(-2), [keep, old], 'both kept at start');
    run(s, S + 5_000, S + 20_000);
    assert.equal(day(S + 20_000), day(S), 'no day change');
    assert.deepEqual(readFileSync(join(dir, day(keep) + '.jsonl'), 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as MetricSample).t1), [keep]);
  } finally { s.close(); }
});

test('store: ticking across UTC midnight with an expired file present removes it (day change and expiry)', { timeout: 10_000 }, () => {
  const M = Date.UTC(2026, 10, 19), start = M - 30_000;
  const dir = metricsDir();
  const old = M - RETAIN_MS - 5_000; // its day file ends at M - RETAIN_MS: kept at start, expired after midnight
  plant(dir, [{ t0: old - 1000, t1: old }]);
  const s = store(dir, { startedAt: start });
  try {
    assert.deepEqual(dayFiles(dir), [day(old) + '.jsonl']);
    run(s, start + 5_000, M + 10_000); // samples at M - 10 s and M + 10 s
    assert.deepEqual(dayFiles(dir), [day(M - 10_000) + '.jsonl', day(M) + '.jsonl']);
    assert.deepEqual(readMetrics(dir, { now: M + MIN }).samples.map((x) => x.t1), [M + 10_000, M - 10_000]);
  } finally { s.close(); }
});

test('store: prunes at start', { timeout: 10_000 }, () => {
  const dir = metricsDir();
  plant(dir, [{ t0: Date.UTC(2026, 9, 1, 6) - 1000, t1: Date.UTC(2026, 9, 1, 6) }, { t0: S - 2 * MIN, t1: S - MIN }]);
  const s = store(dir);
  try { assert.deepEqual(dayFiles(dir), [day(S) + '.jsonl']); } finally { s.close(); }
});

// ---- paint stage ----

test('parsePaintStats: exact keys, finite >= 0, n an integer <= 1e6, maxMs <= sumMs when n > 0', () => {
  assert.deepEqual(parsePaintStats({ n: 3, sumMs: 48.5, maxMs: 20 }), { n: 3, sumMs: 48.5, maxMs: 20 });
  assert.deepEqual(parsePaintStats({ n: 0, sumMs: 0, maxMs: 0 }), { n: 0, sumMs: 0, maxMs: 0 });
  assert.deepEqual(parsePaintStats({ n: 1e6, sumMs: 2e6, maxMs: 30 }), { n: 1e6, sumMs: 2e6, maxMs: 30 });
  const ok = { n: 3, sumMs: 48.5, maxMs: 20 };
  for (const [why, x] of [
    ['extra key', { ...ok, path: 1 }], ['missing key', { n: 3, sumMs: 48.5 }], ['n not integer', { ...ok, n: 1.5 }], ['n > 1e6', { ...ok, n: 1e6 + 1 }],
    ['negative n', { ...ok, n: -1 }], ['negative sum', { ...ok, sumMs: -1 }], ['negative max', { ...ok, maxMs: -1 }], ['NaN', { ...ok, sumMs: NaN }],
    ['Infinity', { ...ok, maxMs: Infinity }], ['string', { ...ok, n: '3' }], ['max > sum', { n: 2, sumMs: 10, maxMs: 11 }],
    ['null', null], ['array', [ok]], ['string input', 'x'],
  ] as const) assert.equal(parsePaintStats(x), null, why);
});

test('createPaintStats: first push of a frame only; painted adds the duration; no-op without a push; take resets', () => {
  const p = createPaintStats();
  assert.deepEqual(p.take(), { n: 0, sumMs: 0, maxMs: 0 });
  p.painted(p.begin(), 50); // nothing pending
  p.pushed(100);
  p.pushed(110); // a later push before paint is ignored
  p.painted(p.begin(), 130);
  p.painted(p.begin(), 140); // the pending push was cleared
  p.pushed(200);
  p.painted(p.begin(), 250);
  p.pushed(300);
  p.painted(p.begin(), 290); // a negative duration is dropped
  p.painted(p.begin(), 400);
  assert.deepEqual(p.take(), { n: 2, sumMs: 80, maxMs: 50 });
  assert.deepEqual(p.take(), { n: 0, sumMs: 0, maxMs: 0 }, 'take resets');
});

// V1B-T12a (XAIBO-PROD-720, review): a push whose batch never paints (overflow resync, hidden) is cancelled, not timed.
test('createPaintStats: cancel clears the pending push; a paint after cancel records nothing', () => {
  const p = createPaintStats();
  p.pushed(100);
  p.cancel();
  p.painted(p.begin(), 5_000);
  assert.deepEqual(p.take(), { n: 0, sumMs: 0, maxMs: 0 });
  p.pushed(6_000); // the next push starts fresh
  p.painted(p.begin(), 6_016);
  assert.deepEqual(p.take(), { n: 1, sumMs: 16, maxMs: 16 });
});

// ---- bundle egress ----

test('canary: local-metrics', () => {
  const c = withContent();
  assert.ok(EGRESS.some((e) => e.id === 'local-metrics' && e.test === 'test/unit/metrics.test.ts'), 'registered egress path');
  const dir = metricsDir();
  const good = line(S - 2 * MIN, S - MIN, { hookN: 2, rssBytes: 1 << 20 });
  writeFileSync(join(dir, day(S) + '.jsonl'), good
    + line(S - 3 * MIN, S - 2 * MIN, { hookN: 1 }, { title: c.title })
    + line(S - 4 * MIN, S - 3 * MIN, { [c['secret-anthropic']]: 1 })
    + line(S - 5 * MIN, S - 4 * MIN, { hookN: c.home })
    + c.prompt + '\n', { mode: 0o600 });
  const localMetrics = readMetrics(dir, { now: S, limit: PAGE_MAX });
  assert.equal(localMetrics.samples.length, 1);
  assert.equal(localMetrics.skipped, 4, 'invalid lines skipped before the bundle');
  const json = buildBundle({
    app: {}, os: {}, health: { v: 1, type: 'health', state: 'running', attempt: 0, readOnly: null }, counters: {}, logTail: [], localMetrics,
  });
  assert.deepEqual(hits(json, c), []);
  assert.deepEqual((JSON.parse(json) as { localMetrics: unknown }).localMetrics, localMetrics, 'numbers pass sanitize unchanged');
});

// XAIBO-PROD-721 (V1B-T12b review #8): a page before a time never reads day files after that time's UTC day.
test('readMetrics with before skips day files after the UTC day of before (their lines are not read or counted)', () => {
  const dir = join(tempDir('xmetrics-'), 'metrics');
  mkdirSync(dir, { recursive: true });
  const d1 = Date.UTC(2026, 10, 18, 12), d2 = Date.UTC(2026, 10, 19, 12);
  const line = (t1: number) => `${JSON.stringify({ v: 1, t0: t1 - 300_000, t1, m: { hookN: 1 } })}\n`;
  writeFileSync(join(dir, '2026-11-18.jsonl'), line(d1));
  writeFileSync(join(dir, '2026-11-19.jsonl'), `not json\n${line(d2)}`);
  const now = d2 + 60_000;
  assert.equal(readMetrics(dir, { now }).skipped, 1);
  const page = readMetrics(dir, { now, before: d1 + 1 });
  assert.deepEqual(page.samples.map((s) => s.t1), [d1]);
  assert.equal(page.skipped, 0);
  assert.equal(page.oldest, null, 'security review M1: oldest is computed for the first page only');
  assert.equal(readMetrics(dir, { now }).oldest, d1 - 300_000);
});

// XAIBO-PROD-721 (security review M1): a page never reads day files past the 30-day line, whatever before says.
test('readMetrics stops at day files older than the retention line', () => {
  const dir = join(tempDir('xmetrics-'), 'metrics');
  mkdirSync(dir, { recursive: true });
  const now = Date.UTC(2026, 11, 20, 12), recent = Date.UTC(2026, 11, 10, 12);
  writeFileSync(join(dir, '2026-10-01.jsonl'), 'not json\n'); // expired, not yet pruned
  writeFileSync(join(dir, '2026-12-10.jsonl'), `${JSON.stringify({ v: 1, t0: recent - 300_000, t1: recent, m: { hookN: 1 } })}\n`);
  const page = readMetrics(dir, { now, before: recent - 1 });
  assert.deepEqual(page.samples, []);
  assert.equal(page.skipped, 0, 'the expired file is not read');
});

// Gate B r1 c1 (XAIBO-PROD-741): a metrics dir that failed the startup private-dir check (a symlink to another dir) keeps the store
// paused; no append writes through it.
test('store: a symlinked metrics dir is never written through; the store is paused', { timeout: 10_000 }, () => {
  const base = tempDir('xmetrics-'), outside = join(base, 'outside'), dir = join(base, 'metrics');
  mkdirSync(outside, { mode: 0o700 });
  symlinkSync(outside, dir);
  const s = store(dir);
  try {
    run(s, S + 5_000, S + 20_000); // one interval
    assert.deepEqual(readdirSync(outside).filter((n) => n.endsWith('.jsonl')), [], 'nothing written outside');
    assert.notEqual(s.paused(), 0);
  } finally { s.close(); }
});

// Gate B r1 c2 (XAIBO-PROD-741): same-day appends never leave the day files over RETAIN_BYTES (blocks*512).
test('store: same-day appends past RETAIN_BYTES prune the oldest file', { timeout: 20_000 }, () => {
  const dir = metricsDir();
  const t = S - DAY_MS, l = line(t - 1000, t);
  writeFileSync(join(dir, day(t) + '.jsonl'), l.repeat(Math.floor((RETAIN_BYTES - 1000) / l.length)), { mode: 0o600 });
  assert.ok(blocks(dir, dayFiles(dir)) <= RETAIN_BYTES, 'within the cap at start');
  const s = store(dir);
  try {
    run(s, S + 5_000, S + 60_000); // three same-day samples
    assert.equal(dayFiles(dir).at(-1), day(S) + '.jsonl');
    assert.ok(blocks(dir, dayFiles(dir)) <= RETAIN_BYTES, `day files ${blocks(dir, dayFiles(dir))} bytes, cap ${RETAIN_BYTES}`);
  } finally { s.close(); }
});

// Gate B r1 c3 (XAIBO-PROD-741): readDay never reads an oversized day file whole: a sparse 20 MiB file is skipped, not parsed.
test('readDay skips an oversized day file (sparse 20 MiB) without parsing it', () => {
  const dir = metricsDir(), file = join(dir, day(S) + '.jsonl');
  writeFileSync(file, line(S - 2 * MIN, S - MIN), { mode: 0o600 });
  truncateSync(file, 20 * 1024 * 1024);
  const r = readDay(file);
  assert.deepEqual([r.samples.length, r.skipped], [0, 1]);
});

// Gate B r1 d3 (XAIBO-PROD-741): each paint callback is bound to the batch it measured (begin() at flush, painted(start, now)).
test('createPaintStats: painted(start) times its own batch; a later batch never takes an older start', () => {
  const p = createPaintStats() as ReturnType<typeof createPaintStats> & { begin(): unknown; painted(start: unknown, now: number): void };
  p.pushed(0);
  const a = p.begin();
  p.pushed(10);
  const b = p.begin();
  p.painted(a, 30);
  p.painted(b, 40);
  assert.deepEqual(p.take(), { n: 2, sumMs: 60, maxMs: 30 });
});

// GB-1 review R3: cancel() also voids a batch already flushed: its scheduled painted(batch) records nothing; a later batch does.
test('createPaintStats: cancel makes an already scheduled painted(batch) a no-op', () => {
  const p = createPaintStats();
  p.pushed(0);
  const a = p.begin();
  p.cancel();
  p.painted(a, 30);
  assert.deepEqual(p.take(), { n: 0, sumMs: 0, maxMs: 0 });
  p.pushed(50);
  const b = p.begin();
  p.painted(b, 66);
  assert.deepEqual(p.take(), { n: 1, sumMs: 16, maxMs: 16 });
});

// GB-1 review R6: the byte total may be stale after a pause (files grew meanwhile); the first successful append recounts and prunes.
test('store: the first append after a pause recounts the day files and prunes past RETAIN_BYTES', { timeout: 20_000 }, () => {
  const dir = metricsDir();
  let fail = true;
  const s = store(dir, { write: (fd, text) => { if (fail) throw Object.assign(new Error('write failed'), { code: 'EIO' }); return writeSync(fd, text); } });
  try {
    run(s, S + 5_000, S + 20_000); // the first sample fails: paused
    assert.notEqual(s.paused(), 0);
    const t = S - DAY_MS, l = line(t - 1000, t); // an older day file grows past the cap while paused
    writeFileSync(join(dir, day(t) + '.jsonl'), l.repeat(Math.ceil((RETAIN_BYTES + 4096) / l.length)), { mode: 0o600 });
    fail = false;
    run(s, S + 25_000, S + 40_000); // same day: only the recount can trigger the prune
    assert.equal(s.paused(), 0);
    assert.ok(blocks(dir, dayFiles(dir)) <= RETAIN_BYTES, `day files ${blocks(dir, dayFiles(dir))} bytes, cap ${RETAIN_BYTES}`);
    assert.deepEqual(dayFiles(dir), [day(S) + '.jsonl'], 'the oldest file went');
  } finally { s.close(); }
});

// Gate B r2 (GB-2, XAIBO-PROD-742): one read parses at most RETAIN_BYTES of day files by logical size, newest first; each file past
// that budget is one skipped item and is never parsed (its samples are not returned, its lines not counted, oldest not taken from it).
test('readMetrics: day files past RETAIN_BYTES of logical size (newest first) are skipped whole, not parsed', () => {
  const dir = metricsDir();
  const pad = ' '.repeat(6 * 1024 * 1024); // JSON allows trailing whitespace: one valid line of ~6 MiB per file
  const at = (d: number) => S - d * DAY_MS - MIN;
  const big = (d: number, tail = '') => writeFileSync(join(dir, day(at(d)) + '.jsonl'), line(at(d) - MIN, at(d)).slice(0, -1) + pad + '\n' + tail, { mode: 0o600 });
  big(0); big(1);
  big(2, 'not json\nnot json\n'); // 6 + 6 + 6 MiB > 16 MiB: past the budget; parsed it would add a sample and two skipped lines
  const r = readMetrics(dir, { now: S });
  assert.deepEqual(r.samples.map((s) => s.t1), [at(0), at(1)], 'the file past the budget is not parsed');
  assert.equal(r.skipped, 1, 'the file past the budget is one skipped item');
  assert.equal(r.oldest, at(1) - MIN, 'oldest comes from the files within the budget');
});

test('GB-2 review L1: a newest day file alone past the budget is skipped, older days still read', () => {
  const dir = metricsDir();
  const at = (d: number) => S - d * DAY_MS - MIN;
  writeFileSync(join(dir, day(at(1)) + '.jsonl'), line(at(1) - MIN, at(1)), { mode: 0o600 });
  const newest = join(dir, day(at(0)) + '.jsonl');
  writeFileSync(newest, line(at(0) - MIN, at(0)), { mode: 0o600 });
  truncateSync(newest, 20 * 1024 * 1024); // sparse: logical size past RETAIN_BYTES on its own
  const r = readMetrics(dir, { now: S });
  assert.deepEqual(r.samples.map((s) => s.t1), [at(1)], 'the older day still shows');
  assert.equal(r.skipped, 1);
});

// Gate B r2 (GB-2, XAIBO-PROD-742): a FIFO named like a day file is never opened for a blocking read; readDay reports it skipped at once.
// The read runs in a child process killed after 5 s, because a blocked synchronous open would also block this test's own timeout.
test('readDay on a FIFO named like a day file returns skipped without blocking', { timeout: 15_000 }, () => {
  const dir = metricsDir(), fifo = join(dir, day(S) + '.jsonl');
  execFileSync('mkfifo', [fifo]);
  const url = new URL('../../src/shared/metrics.ts', import.meta.url).href;
  const code = `const { readDay } = await import(${JSON.stringify(url)}); process.stdout.write(JSON.stringify(readDay(${JSON.stringify(fifo)})));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 5_000 });
  assert.equal(r.signal, null, 'readDay blocked on the FIFO (child killed at the 5 s timeout)');
  assert.deepEqual(JSON.parse(r.stdout), { samples: [], skipped: 1, bytes: 0 });
});

// Gate B r3 c3 (GB-3, XAIBO-PROD-743): readMetrics bounds what it actually reads, not only what it listed. The query budget (RETAIN_BYTES)
// is charged with the bytes read, newest first, and each read is bounded at the descriptor by what is left; one scan reads each day
// file at most once (no second read for oldest). Test seam: node:fs spies made visible to metrics.ts's named imports.
function spyFs(o: { open?: (file: string, fd: number) => void; fstat?: (fd: number) => void }, body: () => void) {
  const open = fs.openSync, fstat = fs.fstatSync;
  mock.method(fs, 'openSync', ((...a: Parameters<typeof fs.openSync>) => { const fd = open(...a); if (typeof a[0] === 'string') o.open?.(a[0], fd); return fd; }) as typeof fs.openSync);
  mock.method(fs, 'fstatSync', ((...a: Parameters<typeof fs.fstatSync>) => { const st = fstat(...a); o.fstat?.(a[0]); return st; }) as typeof fs.fstatSync);
  syncBuiltinESMExports();
  try { body(); } finally { mock.restoreAll(); syncBuiltinESMExports(); }
}
/** One valid sample line padded (JSON allows trailing whitespace) to about `bytes`. */
const padded = (t0: number, t1: number, bytes: number) => line(t0, t1).slice(0, -1) + ' '.repeat(bytes) + '\n';

test('c3: a day file that grew after listing is read only up to the budget left; an older file past the rest is skipped', () => {
  const dir = metricsDir();
  const at = (d: number) => S - d * DAY_MS - MIN;
  const newest = join(dir, day(at(0)) + '.jsonl'), older = join(dir, day(at(1)) + '.jsonl');
  writeFileSync(newest, line(at(0) - MIN, at(0)), { mode: 0o600 });
  writeFileSync(older, padded(at(1) - MIN, at(1), 10 * 1024 * 1024), { mode: 0o600 }); // listed: small + 10 MiB, within 16 MiB
  let grown = false;
  let r!: ReturnType<typeof readMetrics>;
  spyFs({ open: (file) => {
    if (file !== newest || grown) return;
    grown = true; // after listing, before the read: +8 MiB of an expired (kept out, never counted) sample
    appendFileSync(newest, padded(S - 40 * DAY_MS, S - 40 * DAY_MS + MIN, 8 * 1024 * 1024));
  } }, () => { r = readMetrics(dir, { now: S }); });
  assert.ok(grown, 'the newest file was opened');
  assert.deepEqual(r.samples.map((s) => s.t1), [at(0)], 'the older file is past the budget left after the grown newest one: not parsed');
  assert.equal(r.skipped, 1, 'the older file is one skipped item');
  assert.equal(r.oldest, at(0) - MIN, 'oldest comes only from what the budget read');
});

test('c3: a day file that grows after its descriptor check is never read past the budget left (counted skipped)', () => {
  const dir = metricsDir();
  const at = (d: number) => S - d * DAY_MS - MIN;
  const newest = join(dir, day(at(0)) + '.jsonl'), older = join(dir, day(at(1)) + '.jsonl');
  writeFileSync(newest, padded(at(0) - MIN, at(0), 10 * 1024 * 1024), { mode: 0o600 }); // read first: about 6 MiB of budget left
  writeFileSync(older, line(at(1) - 3 * MIN, at(1) - 2 * MIN), { mode: 0o600 });
  let fdOf: number | null = null, grown = false;
  let r!: ReturnType<typeof readMetrics>;
  spyFs({ open: (f, fd) => { if (f === older && !grown) fdOf = fd; },
    // after fstat on its descriptor (size still small): +8 MiB, under the per-file cap but past the budget left, ending in a sample
    fstat: (fd) => { if (fd !== fdOf || grown) return; grown = true; appendFileSync(older, padded(at(1) - 2 * MIN, at(1), 8 * 1024 * 1024)); } },
  () => { r = readMetrics(dir, { now: S }); });
  assert.ok(grown, 'the older file grew after fstat on its descriptor');
  assert.ok(!r.samples.some((s) => s.t1 === at(1)), 'the sample past the budget left is never read');
  assert.equal(r.skipped, 1, 'the cut file is counted skipped');
});

test('c3: the first page reads each day file once (oldest comes from the same scan)', () => {
  const dir = metricsDir();
  const at = (d: number) => S - d * DAY_MS - MIN;
  for (const d of [0, 1, 2]) plant(dir, [{ t0: at(d) - MIN, t1: at(d) }]);
  const opens = new Map<string, number>();
  let r!: ReturnType<typeof readMetrics>;
  spyFs({ open: (f) => { if (f.startsWith(dir)) opens.set(f, (opens.get(f) ?? 0) + 1); } }, () => { r = readMetrics(dir, { now: S }); });
  assert.deepEqual(r.samples.map((s) => s.t1), [at(0), at(1), at(2)]);
  assert.equal(r.oldest, at(2) - MIN);
  assert.deepEqual([...opens.entries()].filter(([, n]) => n !== 1).map(([f, n]) => [f.slice(dir.length + 1), n]), [], 'a day file read more than once');
});

// XAIBO-PROD-743 (GB-3 review L1): the first page stops reading newest first at the limit; only to find oldest it walks oldest first
// over the files not yet read, stopping at the first retained sample (an expired-only file at the retention line is passed over).
test('GB-3 review L1: readMetrics(dir, {limit: 1}) opens the newest file plus only the files needed for oldest', () => {
  const dir = metricsDir();
  const at = (d: number) => S - d * DAY_MS - MIN;
  for (const d of [0, 1, 2, 3]) plant(dir, [{ t0: at(d) - MIN, t1: at(d) }]);
  const expired = S - RETAIN_MS - MIN; // same UTC day as the retention line: listed and readable, but holds no retained sample
  plant(dir, [{ t0: expired - MIN, t1: expired }]);
  const opened: string[] = [];
  let r!: ReturnType<typeof readMetrics>;
  spyFs({ open: (f) => { if (f.startsWith(dir)) opened.push(f.slice(dir.length + 1)); } }, () => { r = readMetrics(dir, { now: S, limit: 1 }); });
  assert.deepEqual(r.samples.map((s) => s.t1), [at(0)]);
  assert.equal(r.oldest, at(3) - MIN);
  assert.deepEqual(opened, [day(at(0)), day(expired), day(at(3))].map((d) => d + '.jsonl'), 'newest, then oldest first up to the first retained sample');
});
