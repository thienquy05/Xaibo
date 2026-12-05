// V1B-T12a (XAIBO-PROD-720; S-44, FR-59, EC-118; design §6.16.5): the local metrics schema, validator and reader. One
// JSONL line per 300 s sample under <data>/metrics/YYYY-MM-DD.jsonl (UTC day of t1), numbers under a fixed key allowlist
// only; the service writes (service/metrics/store.ts), main reads for the diagnostics bundle (and T12b's view).
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isObj } from './ipc.ts';
export { parsePaintStats } from './ipc.ts'; // V1B-T12a: lives in ipc.ts (renderer-safe, no node imports); re-exported here

export const METRIC_KEYS = ['hookN', 'hookSumMs', 'hookMaxMs', 'fileN', 'fileSumMs', 'fileMaxMs', 'paintN', 'paintSumMs', 'paintMaxMs',
  'queueAgeMaxMs', 'backlogMax', 'rssBytes', 'heapUsedBytes', 'cpuUserUs', 'cpuSystemUs', 'accepted', 'committed',
  'err_ENOSPC', 'err_EDQUOT', 'err_EACCES', 'err_EPERM', 'err_ENOENT', 'err_EMFILE', 'err_SQLITE_BUSY', 'err_OTHER'] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];
const MS = 86_400_000, SUM_MS = 1e12, BYTES = 2 ** 40, COUNT = 1e9, CPU_US = 1e12;
/** Upper bound per key: the store clamps to it, the validator rejects above it. */
export const METRIC_CAP: Record<MetricKey, number> = Object.fromEntries(METRIC_KEYS.map((k) => [k,
  k.endsWith('SumMs') ? SUM_MS : k.endsWith('Ms') ? MS : k.endsWith('Bytes') ? BYTES : k.endsWith('Us') ? CPU_US : COUNT])) as Record<MetricKey, number>;
export const GAP_REASONS = ['restart', 'disk-full', 'interrupted'] as const;
export type GapReason = (typeof GAP_REASONS)[number];
export type MetricSample = { v: 1; t0: number; t1: number; m: Partial<Record<MetricKey, number>>; gap?: { from: number; to: number; reason: GapReason } };

export const RETAIN_MS = 30 * 86_400_000;
export const RETAIN_BYTES = 16 * 1024 * 1024;
export const PAGE_MAX = 288;
/** Day file names; anything else in the dir is never read or counted. */
export const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;

type Obj = Record<string, unknown>;
const KEYS = new Set<string>(METRIC_KEYS);
const exact = (x: Obj, keys: string[]) => Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
const int = (x: unknown): x is number => Number.isSafeInteger(x);

/** The whole sample, or null on any wrong key, type, value or shape (never a partial sample). */
export function validateSample(x: unknown): MetricSample | null {
  if (!isObj(x) || !(exact(x, ['v', 't0', 't1', 'm']) || exact(x, ['v', 't0', 't1', 'm', 'gap']))) return null;
  const { t0, t1, m, gap } = x;
  if (x.v !== 1 || !int(t0) || !int(t1) || t0 >= t1 || !isObj(m)) return null;
  const out: MetricSample = { v: 1, t0, t1, m: {} };
  for (const [k, n] of Object.entries(m)) {
    if (!KEYS.has(k) || typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > METRIC_CAP[k as MetricKey]) return null;
    out.m[k as MetricKey] = n;
  }
  if (gap !== undefined) {
    if (!isObj(gap) || !exact(gap, ['from', 'to', 'reason']) || !int(gap.from) || !int(gap.to) || gap.from >= gap.to || gap.to > t0
      || !(GAP_REASONS as readonly unknown[]).includes(gap.reason)) return null;
    out.gap = { from: gap.from, to: gap.to, reason: gap.reason as GapReason };
  }
  return out;
}

const code = (e: unknown) => (e as NodeJS.ErrnoException).code;

/** Regular day files only (lstat: a symlink is neither followed nor counted), oldest first, with their blocks*512 bytes;
 *  null when the dir cannot be listed (a missing dir is empty). */
export function dayFiles(dir: string): { name: string; bytes: number }[] | null {
  let names: string[];
  try { names = readdirSync(dir); } catch (e) { return code(e) === 'ENOENT' ? [] : null; }
  const out: { name: string; bytes: number }[] = [];
  for (const name of names.filter((n) => DAY_FILE.test(n)).sort()) {
    try { const st = lstatSync(path.join(dir, name)); if (st.isFile()) out.push({ name, bytes: st.blocks * 512 }); } catch { /* gone */ }
  }
  return out;
}

/** The valid samples of one file in file order; invalid lines counted. */
export function readDay(file: string): { samples: MetricSample[]; skipped: number } {
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch { return { samples: [], skipped: 0 }; }
  const samples: MetricSample[] = [];
  let skipped = 0;
  for (const l of text.split('\n')) {
    if (!l) continue;
    let s: MetricSample | null = null;
    try { s = validateSample(JSON.parse(l)); } catch { /* not JSON */ }
    if (s) samples.push(s); else skipped++;
  }
  return { samples, skipped };
}

/** Newest first; t1 < before (when given); samples older than now - RETAIN_MS dropped; limit clamped to [1, PAGE_MAX]. */
export function readMetrics(dir: string, o: { now: number; before?: number; limit?: number }): { samples: MetricSample[]; skipped: number; bytes: number | null; oldest: number | null } {
  const files = dayFiles(dir);
  if (!files) return { samples: [], skipped: 0, bytes: null, oldest: null };
  const limit = Math.min(PAGE_MAX, Math.max(1, Math.floor(Number.isFinite(o.limit) ? o.limit! : PAGE_MAX)));
  const from = o.now - RETAIN_MS;
  const keep = (s: MetricSample) => s.t1 >= from && (o.before === undefined || s.t1 < o.before);
  const samples: MetricSample[] = [];
  let skipped = 0, oldest: number | null = null;
  for (const f of files) { // the oldest retained sample's start
    const first = readDay(path.join(dir, f.name)).samples.find((s) => s.t1 >= from);
    if (first) { oldest = first.t0; break; }
  }
  for (let i = files.length - 1; i >= 0 && samples.length < limit; i--) {
    const r = readDay(path.join(dir, files[i]!.name));
    skipped += r.skipped;
    for (let j = r.samples.length - 1; j >= 0 && samples.length < limit; j--) if (keep(r.samples[j]!)) samples.push(r.samples[j]!);
  }
  return { samples, skipped, bytes: files.reduce((a, f) => a + f.bytes, 0), oldest };
}
