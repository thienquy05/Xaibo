// V1B-T12a (XAIBO-PROD-720; S-44, FR-59, EC-118; design §6.16.5): the local metrics schema, validator and reader. One
// JSONL line per 300 s sample under <data>/metrics/YYYY-MM-DD.jsonl (UTC day of t1), numbers under a fixed key allowlist
// only; the service writes (service/metrics/store.ts), main reads for the diagnostics bundle (and T12b's view).
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync } from 'node:fs';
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

/** The valid samples of one file in file order; invalid lines counted. */
export function readDay(file: string): { samples: MetricSample[]; skipped: number } {
  let text: string;
  // XAIBO-PROD-741 (GB-1 c3): never through a symlink, and a file over RETAIN_BYTES is one skipped item, never read whole
  // XAIBO-PROD-742 (GB-2 1): O_NONBLOCK so a FIFO named like a day file never blocks the open; anything not a regular file is skipped
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try { const st = fstatSync(fd); if (!st.isFile() || st.size > RETAIN_BYTES) return { samples: [], skipped: 1 }; text = readFileSync(fd, 'utf8'); } finally { closeSync(fd); }
  } catch { return { samples: [], skipped: 0 }; }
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
  // XAIBO-PROD-721 (V1B-T12b review #8): a page before a time never reads the day files after that time's UTC day
  const last = o.before === undefined ? null : `${new Date(o.before).toISOString().slice(0, 10)}.jsonl`;
  // XAIBO-PROD-721 (security review M1): day files before the retention line's UTC day hold only expired samples; never read them
  const first = `${new Date(o.now - RETAIN_MS).toISOString().slice(0, 10)}.jsonl`;
  const limit = Math.min(PAGE_MAX, Math.max(1, Math.floor(Number.isFinite(o.limit) ? o.limit! : PAGE_MAX)));
  const from = o.now - RETAIN_MS;
  const keep = (s: MetricSample) => s.t1 >= from && (o.before === undefined || s.t1 < o.before);
  // XAIBO-PROD-742 (GB-2 1): one RETAIN_BYTES budget of logical size per query, newest first over the files this query may read; a file
  // past it is one skipped item and never parsed, so a day dir grown past the cap (or a stray big file) cannot make one read unbounded
  const within = new Set<string>();
  for (let i = files.length - 1, used = 0; i >= 0 && files[i]!.name >= first; i--) {
    const f = files[i]!;
    if (last !== null && f.name > last) continue;
    if (used + f.size > RETAIN_BYTES) continue; // GB-2 review L1: skip only this file; a stray big newest file never hides older days
    used += f.size;
    within.add(f.name);
  }
  const samples: MetricSample[] = [];
  let skipped = 0, oldest: number | null = null;
  // the oldest retained sample's start, for the first page only (security review M1: a later page does not rescan old files)
  if (o.before === undefined) {
    for (const f of files) {
      if (f.name < first || !within.has(f.name)) continue;
      const s = readDay(path.join(dir, f.name)).samples.find((x) => x.t1 >= from);
      if (s) { oldest = s.t0; break; }
    }
  }
  for (let i = files.length - 1; i >= 0 && samples.length < limit; i--) {
    if (files[i]!.name < first) break;
    if (last !== null && files[i]!.name > last) continue;
    if (!within.has(files[i]!.name)) { skipped++; continue; }
    const r = readDay(path.join(dir, files[i]!.name));
    skipped += r.skipped;
    for (let j = r.samples.length - 1; j >= 0 && samples.length < limit; j--) if (keep(r.samples[j]!)) samples.push(r.samples[j]!);
  }
  return { samples, skipped, bytes: files.reduce((a, f) => a + f.bytes, 0), oldest };
}
