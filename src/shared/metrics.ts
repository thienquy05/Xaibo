// V1B-T12a (XAIBO-PROD-720; S-44, FR-59, EC-118; design §6.16.5): the local metrics schema, validator and reader. One
// JSONL line per 300 s sample under <data>/metrics/YYYY-MM-DD.jsonl (UTC day of t1), numbers under a fixed key allowlist
// only; the service writes (service/metrics/store.ts), main reads for the diagnostics bundle (and T12b's view).
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import path from 'node:path';
import { validateSample, type MetricSample } from './ipc.ts';
// V1B-T12a: parsePaintStats lives in ipc.ts (renderer-safe, no node imports); XAIBO-PROD-721 (V1B-T12b review #14): so do the
// schema and validateSample, which the renderer needs to re-check main's Diagnostics replies. Re-exported here unchanged.
export { METRIC_GAP_REASONS as GAP_REASONS, METRIC_CAP, METRIC_KEYS, parsePaintStats, validateSample, type MetricGapReason as GapReason, type MetricKey, type MetricSample } from './ipc.ts';

export const RETAIN_MS = 30 * 86_400_000;
export const RETAIN_BYTES = 16 * 1024 * 1024;
export const PAGE_MAX = 288;
/** Day file names; anything else in the dir is never read or counted. */
export const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;

const code = (e: unknown) => (e as NodeJS.ErrnoException).code;

/** Regular day files only (lstat: a symlink is neither followed nor counted), oldest first, with their blocks*512 bytes and logical
 *  size; null when the dir cannot be listed (a missing dir is empty). */
export function dayFiles(dir: string): { name: string; bytes: number; size: number }[] | null {
  let names: string[];
  try { names = readdirSync(dir); } catch (e) { return code(e) === 'ENOENT' ? [] : null; }
  const out: { name: string; bytes: number; size: number }[] = [];
  for (const name of names.filter((n) => DAY_FILE.test(n)).sort()) {
    try { const st = lstatSync(path.join(dir, name)); if (st.isFile()) out.push({ name, bytes: st.blocks * 512, size: st.size }); } catch { /* gone */ }
  }
  return out;
}

/** The valid samples of one file in file order; invalid lines counted. A file over `budget` bytes is one skipped item. */
export function readDay(file: string, budget = RETAIN_BYTES): { samples: MetricSample[]; skipped: number } {
  const { samples, skipped } = scanDay(file, budget);
  return { samples, skipped };
}

/** readDay plus the bytes actually read (what readMetrics charges its budget with). */
function scanDay(file: string, budget: number): { samples: MetricSample[]; skipped: number; bytes: number } {
  const parts: Buffer[] = [];
  let bytes = 0;
  // XAIBO-PROD-741 (GB-1 c3): never through a symlink, and a file over RETAIN_BYTES is one skipped item, never read whole
  // XAIBO-PROD-742 (GB-2 1): O_NONBLOCK so a FIFO named like a day file never blocks the open; anything not a regular file is skipped
  // XAIBO-PROD-743 (GB-3 c3): the read itself is bounded through the same fd: at most budget + 1 bytes, so a file that grew past the
  // budget after fstat is one skipped item, never parsed past it
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > budget) return { samples: [], skipped: 1, bytes: 0 };
      for (;;) {
        const buf = Buffer.allocUnsafe(Math.min(budget + 1 - bytes, Math.max(st.size + 1, 64 << 10)));
        const n = readSync(fd, buf, 0, buf.length, null);
        if (n === 0) break;
        parts.push(buf.subarray(0, n));
        bytes += n;
        if (bytes > budget) return { samples: [], skipped: 1, bytes };
      }
    } finally { closeSync(fd); }
  } catch { return { samples: [], skipped: 0, bytes }; }
  const text = Buffer.concat(parts).toString('utf8');
  const samples: MetricSample[] = [];
  let skipped = 0;
  for (const l of text.split('\n')) {
    if (!l) continue;
    let s: MetricSample | null = null;
    try { s = validateSample(JSON.parse(l)); } catch { /* not JSON */ }
    if (s) samples.push(s); else skipped++;
  }
  return { samples, skipped, bytes };
}

/** Newest first; t1 < before (when given); samples older than now - RETAIN_MS dropped; limit clamped to [1, PAGE_MAX]. */
export function readMetrics(dir: string, o: { now: number; before?: number; limit?: number }): { samples: MetricSample[]; skipped: number; bytes: number | null; oldest: number | null } {
  const files = dayFiles(dir);
  if (!files) return { samples: [], skipped: 0, bytes: null, oldest: null };
  // XAIBO-PROD-721 (V1B-T12b review #8): a page before a time never reads the day files after that time's UTC day
  const last = o.before === undefined ? null : `${new Date(o.before).toISOString().slice(0, 10)}.jsonl`;
  // XAIBO-PROD-721 (security review M1): day files before the retention line's UTC day hold only expired samples; never read them
  const first = `${new Date(o.now - RETAIN_MS).toISOString().slice(0, 10)}.jsonl`;
  const limit = Math.min(PAGE_MAX, Math.max(1, Math.floor(Number.isFinite(o.limit) ? o.limit! : PAGE_MAX)));
  const from = o.now - RETAIN_MS;
  const keep = (s: MetricSample) => s.t1 >= from && (o.before === undefined || s.t1 < o.before);
  // XAIBO-PROD-742 (GB-2 1): one RETAIN_BYTES budget per query, newest first over the files this query may read; a file past it is one
  // skipped item and never parsed (GB-2 review L1: skip only that file; a stray big newest file never hides older days).
  // XAIBO-PROD-743 (GB-3 c3): the budget is charged with the bytes actually read, and each read is bounded by what is left (a file
  // that grew after listing cannot overrun it). Every page stops at the limit (security review M1: no rescan of old files).
  // XAIBO-PROD-743 (GB-3 review L1): only to find oldest, the first page then walks oldest first over the files not yet read, within the
  // budget left, stopping at the first retained sample; no file is read twice.
  const samples: MetricSample[] = [];
  let skipped = 0, oldest: number | null = null, left = RETAIN_BYTES, lo = files.length;
  const firstSample = (r: { samples: MetricSample[] }) => (o.before === undefined ? r.samples.find((x) => x.t1 >= from)?.t0 ?? null : null);
  for (let i = files.length - 1; i >= 0 && files[i]!.name >= first && samples.length < limit; i--) {
    if (last !== null && files[i]!.name > last) continue;
    const r = scanDay(path.join(dir, files[i]!.name), Math.max(0, left));
    left -= r.bytes;
    lo = i;
    skipped += r.skipped;
    for (let j = r.samples.length - 1; j >= 0 && samples.length < limit; j--) if (keep(r.samples[j]!)) samples.push(r.samples[j]!);
    oldest = firstSample(r) ?? oldest;
  }
  if (o.before === undefined) {
    for (let i = files.findIndex((f) => f.name >= first); i >= 0 && i < lo; i++) {
      const r = scanDay(path.join(dir, files[i]!.name), Math.max(0, left));
      left -= r.bytes;
      skipped += r.skipped; // XAIBO-PROD-744 (GB-4 c3): a file the oldest scan could not read within the budget is disclosed
      const t = firstSample(r);
      if (t !== null) { oldest = t; break; }
    }
  }
  return { samples, skipped, bytes: files.reduce((a, f) => a + f.bytes, 0), oldest };
}
