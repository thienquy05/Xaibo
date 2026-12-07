// V1B-T12a (XAIBO-PROD-720; S-44, FR-59, EC-118; .handoff design "Review r1" + "API"): the local metrics store. Folds the
// service's 5 s metrics ticks into one sample per interval (300 s): stage counts, sums and maxima, peaks, the latest memory,
// cpu and counter deltas, error codes folded to the err_* allowlist; values clamped to METRIC_CAP, negatives and non-numbers
// dropped. Each sample is validated, then appended to <dir>/<UTC day of t1>.jsonl (0600, dir 0700). Gaps are recorded
// (restart, interrupted, disk-full), never zero-filled. Pruned at start, on day rollover and when the oldest kept sample expires (review): 30 elapsed days, then 16 MiB
// (blocks*512) oldest-first. One append per interval, never on the dispatch path (EC-100).
import { closeSync, constants, fchmodSync, fstatSync, openSync, readdirSync, readSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';
import { atomicWrite, privateDir } from '../fs-private.ts';
import { dayFiles, METRIC_CAP, METRIC_KEYS, readDay, readMetrics, RETAIN_BYTES, RETAIN_MS, validateSample, type MetricKey, type MetricSample } from '../../shared/metrics.ts';

export type Stage = { n: number; sumMs: number; maxMs: number };
/** One 5 s tick: stages are per tick; cpu (process.cpuUsage()) and accepted/committed are cumulative; errors are raw codes
 *  counted since the previous tick. */
export interface Tick {
  at: number; hook: Stage; file: Stage; paint: Stage; queueAgeMs: number; backlog: number; rssBytes: number; heapUsedBytes: number;
  cpuUserUs: number; cpuSystemUs: number; accepted: number; committed: number; errors: Record<string, number>;
}

const DAY_MS = 86_400_000;
const CUMULATIVE = ['cpuUserUs', 'cpuSystemUs', 'accepted', 'committed'] as const;
const KEYS = new Set<string>(METRIC_KEYS);
const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const ok = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const line = (s: MetricSample) => `${JSON.stringify(s)}\n`;

/** Removes leftover *.tmp, day files past RETAIN_MS, the expired lines of the oldest kept file (rewritten atomically), then
 *  the oldest files while the day files exceed RETAIN_BYTES (blocks*512). Throws on an unreadable dir.
 *  V1B-T12a (XAIBO-PROD-720, review): returns the first t1 of the oldest kept file (undefined when none), for the store's expiry check. */
export function prune(dir: string, now: number): number | undefined {
  const from = now - RETAIN_MS;
  for (const n of readdirSync(dir)) if (n.endsWith('.tmp')) rmSync(path.join(dir, n), { force: true });
  for (const f of dayFiles(dir) ?? []) if (Date.parse(f.name.slice(0, 10)) + DAY_MS <= from) rmSync(path.join(dir, f.name), { force: true });
  const oldest = dayFiles(dir)?.[0];
  if (oldest) {
    const file = path.join(dir, oldest.name), { samples } = readDay(file);
    if (samples.length && samples[0]!.t1 < from) {
      const kept = samples.filter((s) => s.t1 >= from);
      if (kept.length) atomicWrite(file, kept.map(line).join(''), 0o600); else rmSync(file, { force: true });
    }
  }
  const files = dayFiles(dir) ?? [];
  let total = files.reduce((a, f) => a + f.bytes, 0);
  while (total > RETAIN_BYTES && files.length) { const f = files.shift()!; rmSync(path.join(dir, f.name), { force: true }); total -= f.bytes; }
  return files[0] ? readDay(path.join(dir, files[0].name)).samples[0]?.t1 : undefined;
}

export function createMetricsStore(o: {
  dir: string; startedAt: number; intervalMs?: number; tickMs?: number; onLog?: (code: string) => void;
  /** Test seam (ENOSPC and short-write injection): returns the bytes written, as writeSync. */
  write?: (fd: number, s: string) => number;
}): { tick(t: Tick): void; paused(): 0 | 1 | 2; close(): void } {
  const { dir, startedAt, intervalMs = 300_000, tickMs = 5_000, onLog = () => {}, write = (fd: number, s: string) => writeSync(fd, s) } = o;
  let prevT1: number | undefined, firstT1: number | undefined; // V1B-T12a (XAIBO-PROD-720, review): the oldest kept sample's t1, kept after each prune
  // XAIBO-PROD-741 (GB-1 c1): a dir that failed the private-dir check starts paused, so append rechecks it before any write
  let dirOk = false;
  // XAIBO-PROD-741 (GB-1 c2): the day files' blocks*512, kept current per append, so same-day growth past RETAIN_BYTES prunes too
  const usage = () => (dayFiles(dir) ?? []).reduce((a, f) => a + f.bytes, 0);
  let total = 0;
  try { privateDir(dir); dirOk = true; firstT1 = prune(dir, startedAt); total = usage(); prevT1 = readMetrics(dir, { now: startedAt, limit: 1 }).samples[0]?.t1; } catch { onLog('metrics_start_failed'); }
  const fresh = (): Partial<Record<MetricKey, number>> => Object.fromEntries(METRIC_KEYS.filter((k) => k !== 'rssBytes' && k !== 'heapUsedBytes').map((k) => [k, 0]));
  // XAIBO-PROD-721 (V1B-T12b review #3): paused carries its reason: 0 recording, 1 paused (another error), 2 paused: disk full
  let t0 = startedAt, m = fresh(), last: number | undefined, paused: 0 | 1 | 2 = dirOk ? 0 : 1, closed = false, lastDay: string | undefined;
  let gap: MetricSample['gap'] = prevT1 !== undefined && startedAt - prevT1 > tickMs ? { from: prevT1, to: startedAt, reason: 'restart' } : undefined;
  const base: Record<(typeof CUMULATIVE)[number], number> = { cpuUserUs: 0, cpuSystemUs: 0, accepted: 0, committed: 0 };

  /** Returns the file's growth in blocks*512. */
  const append = (file: string, text: string): number => {
    if (paused) privateDir(dir); // the dir may have gone while paused
    const fd = openSync(file, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
    try {
      fchmodSync(fd, 0o600);
      const st = fstatSync(fd), size = st.size, b = Buffer.alloc(1);
      if (size > 0) readSync(fd, b, 0, 1, size - 1);
      const out = (size > 0 && b[0] !== 0x0a ? '\n' : '') + text; // a partial last line is ended first
      // V1B-T12a (XAIBO-PROD-720, review): a short write is a full disk, not a success
      if (write(fd, out) !== Buffer.byteLength(out)) throw Object.assign(new Error('short write'), { code: 'ENOSPC' });
      return (fstatSync(fd).blocks - st.blocks) * 512;
    } finally { closeSync(fd); }
  };

  const flush = (t1: number) => {
    const raw = { v: 1, t0, t1, m: Object.fromEntries(Object.entries(m).map(([k, n]) => [k, Math.min(n, METRIC_CAP[k as MetricKey])])), ...(gap ? { gap } : {}) };
    t0 = t1; m = fresh();
    const s = validateSample(raw);
    const lost = (reason: NonNullable<MetricSample['gap']>['reason']) => { gap = { from: raw.gap?.from ?? raw.t0, to: t1, reason }; };
    if (!s) { onLog('metrics_rejected'); lost('interrupted'); return; } // backstop: clamping keeps this unreachable
    const resumed = paused !== 0;
    try { total += append(path.join(dir, `${day(t1)}.jsonl`), line(s)); } catch (e) {
      const full = ['ENOSPC', 'EDQUOT'].includes((e as NodeJS.ErrnoException).code ?? '');
      onLog(full ? 'metrics_disk_full' : 'metrics_append_failed');
      paused = full ? 2 : 1; lost(full ? 'disk-full' : 'interrupted');
      return;
    }
    paused = 0; gap = undefined;
    if (resumed) total = usage(); // GB-1 review R6: the total may be stale after a pause; the first append after it recounts (pruned below if over)
    firstT1 ??= t1;
    // V1B-T12a (XAIBO-PROD-720, review): also prune once the oldest kept sample expires (O(1) check otherwise), so expired data never waits for the day change
    if ((lastDay !== undefined && lastDay !== day(t1)) || firstT1 < t1 - RETAIN_MS || total > RETAIN_BYTES) try { firstT1 = prune(dir, t1) ?? t1; total = usage(); } catch { onLog('metrics_prune_failed'); }
    lastDay = day(t1);
  };

  const fold = (t: Tick) => {
    for (const p of ['hook', 'file', 'paint'] as const) {
      const s = t[p] as Partial<Stage> | null | undefined;
      if (typeof s !== 'object' || s === null || !ok(s.n) || !ok(s.sumMs) || !ok(s.maxMs)) continue; // a bad observation is dropped
      m[`${p}N`]! += s.n; m[`${p}SumMs`]! += s.sumMs; m[`${p}MaxMs`] = Math.max(m[`${p}MaxMs`]!, s.maxMs);
    }
    if (ok(t.queueAgeMs)) m.queueAgeMaxMs = Math.max(m.queueAgeMaxMs!, t.queueAgeMs);
    if (ok(t.backlog)) m.backlogMax = Math.max(m.backlogMax!, t.backlog);
    if (ok(t.rssBytes)) m.rssBytes = t.rssBytes;
    if (ok(t.heapUsedBytes)) m.heapUsedBytes = t.heapUsedBytes;
    for (const k of CUMULATIVE) {
      const x = t[k];
      if (!ok(x)) continue;
      if (x >= base[k]) m[k]! += x - base[k]; // a counter that went back (never expected) adds nothing
      base[k] = x;
    }
    if (typeof t.errors === 'object' && t.errors !== null) {
      for (const [c, n] of Object.entries(t.errors)) if (ok(n)) { const k = KEYS.has(`err_${c}`) ? `err_${c}` as MetricKey : 'err_OTHER'; m[k]! += n; }
    }
  };

  return {
    tick(t) {
      if (closed || typeof t !== 'object' || t === null || !Number.isFinite(t.at)) return;
      if (last !== undefined && t.at - last > 2 * tickMs) { // ticks stopped: close at the last tick; the next sample says so
        if (last > t0) flush(last);
        t0 = t.at - tickMs;
        gap = { from: gap?.from ?? last, to: t0, reason: gap?.reason ?? 'interrupted' };
        for (const k of CUMULATIVE) if (ok(t[k])) base[k] = t[k]; // what ran across the stop is not this tick's work
      }
      fold(t);
      last = t.at;
      if (t.at - t0 >= intervalMs) flush(t.at);
    },
    paused: () => paused,
    close: () => { closed = true; },
  };
}
