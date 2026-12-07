// Diagnostics bundle (P1-T13; EC-33, EC-35, M9): versions, health, counters and the tail of the content-free logs,
// with every string (keys included) through sanitize(), written 0600 to the file the user picks. No Electron import.
import { chmodSync, closeSync, fstatSync, openSync, readSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { METRICS_PAGE, parseMetricsRequest, type Health, type MetricsReply, type ServiceMetrics } from '../shared/ipc.ts';
import type { readMetrics } from '../shared/metrics.ts';
import { sanitize } from '../shared/sanitize.ts';

export interface BundleInput {
  app: Record<string, string>;
  os: Record<string, string>;
  health: Health;
  counters: Record<string, number>;
  /** P4-T10c2: the service's latest content-free metrics (validated numbers); null before its first report. */
  serviceMetrics?: ServiceMetrics | null;
  logTail: string[];
  /** V1B-T12a (XAIBO-PROD-720): the last 24 h of local metrics samples (readMetrics, limit 288; invalid lines skipped). */
  localMetrics?: ReturnType<typeof readMetrics>;
}

function sanitizeDeep(v: unknown): unknown {
  if (typeof v === 'string') return sanitize(v);
  if (Array.isArray(v)) return v.map(sanitizeDeep);
  if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [sanitize(k), sanitizeDeep(x)]));
  return v;
}

export const buildBundle = (input: BundleInput): string =>
  JSON.stringify({ format: 'xaibo-diagnostics-1', ...(sanitizeDeep(input) as object) }, null, 2);

export function writeBundle(file: string, json: string): void {
  writeFileSync(file, json, { mode: 0o600 });
  chmodSync(file, 0o600); // an existing file keeps its old mode otherwise
}

function tail(file: string, lines: number, bytes: number): string[] {
  let fd: number;
  try { fd = openSync(file, 'r'); } catch { return []; }
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const parts = buf.toString('utf8').split('\n');
    return (start > 0 ? parts.slice(1) : parts).filter(Boolean).slice(-lines); // drop a line cut by the byte bound
  } finally { closeSync(fd); }
}

/** The last lines of the current app log, then of the service log; each file read is bounded by `bytes`. */
export const readLogTail = (dir: string, o: { lines: number; bytes: number }): string[] =>
  [path.join(dir, 'xaibo.log'), path.join(dir, 'service', 'xaibo.log')].flatMap((f) => tail(f, o.lines, o.bytes));

/** P4-T10c2 review M1: reports carry the peaks of their 5 s interval; the bundle shows the largest since the service
 *  (re)started, so a spike is still there when the user saves the bundle later. Every other value is the latest. */
export const foldMetrics = (prev: ServiceMetrics | null, next: ServiceMetrics): ServiceMetrics => (!prev ? next
  : { ...next, writerQueueAgeMs: Math.max(prev.writerQueueAgeMs, next.writerQueueAgeMs), parseLagMs: Math.max(prev.parseLagMs, next.parseLagMs) });

/** XAIBO-PROD-721 (V1B-T12b; design §6.16.5): main's answer on the Diagnostics query channel (renderer -> main, our window
 *  only, checked by the caller). A page reads METRICS_PAGE samples before the given t1 from the private day files; export
 *  runs the existing owner-started sanitized bundle save. Nothing is read or saved for an invalid request. */
export async function answerMetrics(request: unknown, d: {
  read(before: number | undefined, limit: number): ReturnType<typeof readMetrics>;
  save(): Promise<'saved' | 'canceled'>; paused(): 0 | 1 | 2 | null; now(): number;
  /** the time of the last physical mouse or key press in our window (0: none yet) */
  lastInput(): number;
  /** security review L4: fixed codes only, never the error text */
  log(code: string): void;
}): Promise<MetricsReply> {
  const r = parseMetricsRequest(request);
  if (!r) return { status: 'invalid' };
  // XAIBO-PROD-742 (GB-2 5): an export without a physical press in the last 2 s is canceled, never a failure: no dialog, nothing logged
  if (r.op === 'export' && d.now() - d.lastInput() >= 2_000) return { status: 'canceled' };
  if (r.op === 'export') return d.save().then((s) => ({ status: s }), () => { d.log('diagnostics_failed'); return { status: 'failed' as const }; });
  try {
    const { samples, skipped, bytes, oldest } = d.read(r.before, METRICS_PAGE);
    return { status: 'ok', now: d.now(), samples, more: samples.length === METRICS_PAGE, skipped, bytes, oldest, paused: d.paused() };
  } catch { d.log('metrics_read_failed'); return { status: 'failed' }; }
}

