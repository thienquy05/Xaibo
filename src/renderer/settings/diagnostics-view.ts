// XAIBO-PROD-721 (V1B-T12b; S-44, FR-59, EC-118; design §6.16.5, §6.16.6, §7.1): the Diagnostics view model. Rows come from
// one stored 300 s sample: value, unit, interval, source and completeness each; a stage with no observations is unavailable
// (never a 0 ms mean), a measured zero is 0; means are sumMs / n from stored sums, no percentiles (none are stored); broker
// and guard are unavailable — not available yet. Stages are named in the row and never summed (the service -> window hop is
// not measured). Gaps, recorded or not, are said in words and never filled. Times: local 24-hour clock (model.ts).
import type { MetricSample } from '../../shared/ipc.ts';
import { clock, formatTime, shortTime } from '../model.ts';

export interface Row { key: string; metric: string; value: string; unit: string; interval: string; source: string; completeness: string; details?: string }
export interface NoticeInput { samples: MetricSample[]; index: number; now: number; paused: 0 | 1 | 2 | null; live: boolean; skipped: number; more: boolean }

export const RETENTION_TEXT = 'Local metrics · up to 30 days · 16 MiB maximum';
const NONE = 'unavailable — no samples in interval';
const NOT_YET = 'unavailable — not available yet';
const NOMINAL_MS = 300_000, TICK_MS = 5_000;
const num = (n: number, digits = 0) => n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const ms = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 1 });
const two = (n: number) => String(n).padStart(2, '0');

/** §7.1: the absolute local time with its UTC offset, for Details and accessible text. */
export function absTime(t: number): string {
  const d = new Date(t), off = -d.getTimezoneOffset(), a = Math.abs(off);
  return `${formatTime(t)}:${two(d.getSeconds())} UTC${off < 0 ? '-' : '+'}${two(Math.floor(a / 60))}:${two(a % 60)}`;
}
const span = (a: number, b: number) => `${formatTime(a)}–${shortTime(b, a)}`;
export const intervalText = (s: MetricSample) => `${clock(s.t0)}–${clock(s.t1)}`;

export function completeness(s: MetricSample): string {
  const d = s.t1 - s.t0;
  if (d >= NOMINAL_MS - TICK_MS) return 'complete interval';
  const sec = Math.round(d / 1000);
  return `partial interval (${Math.floor(sec / 60)}:${two(sec % 60)})`;
}

const STAGES = [
  { key: 'hook', metric: 'Hook to screen · hook → commit stage', source: 'Hook/report deliveries', count: 'deliveries' },
  { key: 'file', metric: 'File to screen · file → commit stage', source: 'Transcript file batches', count: 'batches' },
  { key: 'paint', metric: 'Hook and file to screen · delta → paint stage', source: 'Window frames, visible window only', count: 'frames' },
] as const;

export function metricRows(s: MetricSample | null): Row[] {
  const m = s?.m ?? {};
  const interval = s ? intervalText(s) : 'unavailable';
  const done = s ? completeness(s) : 'no samples in interval';
  const secs = s ? (s.t1 - s.t0) / 1000 : 0;
  const has = (k: keyof MetricSample['m']) => s !== null && typeof m[k] === 'number';
  const row = (key: string, metric: string, value: string | null, unit: string, source: string, details?: string): Row =>
    ({ key, metric, value: value ?? NONE, unit, interval, source, completeness: done, ...(details ? { details } : {}) });
  const rows: Row[] = STAGES.map(({ key, metric, source, count }) => {
    const n = m[`${key}N`], sum = m[`${key}SumMs`], max = m[`${key}MaxMs`];
    const ok = typeof n === 'number' && n > 0 && typeof sum === 'number' && typeof max === 'number';
    return row(key, metric, ok ? `mean ${ms(sum / n)} · max ${ms(max)}` : null, 'ms', `${source} · ${typeof n === 'number' ? num(n) : 'no'} ${count}`);
  });
  rows.push(row('queue', 'Oldest queue age', has('queueAgeMaxMs') ? num(m.queueAgeMaxMs!) : null, 'ms', 'Writer queue, peak in interval'));
  rows.push(row('backlog', 'Backlog', has('backlogMax') ? num(m.backlogMax!) : null, 'events', 'Writer queue, peak in interval'));
  rows.push(row('memory', 'Memory', has('rssBytes') ? num(m.rssBytes! / 1024 / 1024, 1) : null, 'MiB', 'Service resident memory at interval end',
    has('rssBytes') ? `${num(m.rssBytes!)} bytes resident${has('heapUsedBytes') ? ` · heap used ${num(m.heapUsedBytes!)} bytes` : ''}` : undefined));
  const cpu = has('cpuUserUs') && has('cpuSystemUs') && secs > 0 ? (m.cpuUserUs! + m.cpuSystemUs!) / (secs * 1e6) * 100 : null;
  rows.push(row('cpu', 'CPU', cpu === null ? null : num(cpu, 1), '% of one core', 'Service process, user and system time over the interval'));
  rows.push(row('accepted', 'Accepted rate', has('accepted') && secs > 0 ? num(m.accepted! / secs, 2) : null, 'events/s', 'Hook/report deliveries at intake'));
  rows.push(row('processed', 'Processed rate', has('committed') && secs > 0 ? num(m.committed! / secs, 2) : null, 'events/s', 'Records committed (hooks and files)'));
  const errs = Object.entries(m).filter(([k, n]) => k.startsWith('err_') && (n ?? 0) > 0);
  if (errs.length) for (const [k, n] of errs) rows.push(row(k, `Error code ${k.slice(4)}`, num(n!), 'events', 'Service log error codes (fixed list)'));
  else rows.push(row('err', 'Error codes', s ? '0' : null, 'events', 'Service log error codes (fixed list)'));
  for (const [key, metric, unit] of [['broker', 'Usage broker status / latency', 'status / ms'], ['guard', 'Guard decision latency', 'ms']] as const) {
    rows.push({ key, metric, value: NOT_YET, unit, interval: 'unavailable', source: 'unavailable', completeness: '' });
  }
  return rows;
}

const REASON = { restart: 'restart', 'disk-full': 'disk full', interrupted: 'collection interruption' } as const;

export function notices(o: NoticeInput): string[] {
  const out: string[] = [];
  const s = o.samples[o.index];
  if (!s) out.push('No samples in interval');
  else {
    const older = o.samples[o.index + 1];
    if (s.gap) out.push(`Recording gap · ${span(s.gap.from, s.gap.to)} · ${REASON[s.gap.reason]} · no values filled across the gap`);
    else if (older && s.t0 - older.t1 > TICK_MS) out.push(`Recording gap · ${span(older.t1, s.t0)} · reason unknown · no values filled across the gap`);
    if (o.index === 0 && o.now - s.t1 > NOMINAL_MS + 2 * TICK_MS) out.push(`No samples since ${shortTime(s.t1, o.now)}`);
  }
  const last = o.samples[0];
  if (o.live && o.paused) out.push(`Metrics recording paused${o.paused === 2 ? ' — disk full' : ''} · last retained interval ${last ? span(last.t0, last.t1) : 'none'}`);
  if (o.skipped > 0) out.push(`${num(o.skipped)} unreadable line${o.skipped === 1 ? '' : 's'} skipped`);
  if (s && o.index === o.samples.length - 1 && !o.more) out.push('End of available records');
  return out;
}

export function summaryText(state: MetricSample[] | 'loading' | 'failed', now: number): string {
  if (state === 'loading') return 'Loading metrics…';
  if (state === 'failed') return 'Metrics are unavailable.';
  return state[0] ? `Latest sample ${shortTime(state[0].t1, now)}` : 'No samples yet';
}

export function sizeText(bytes: number | null): string {
  if (bytes === null) return 'Size unavailable';
  return bytes < 1024 * 1024 ? `Measured size: ${num(Math.round(bytes / 1024))} KiB` : `Measured size: ${num(bytes / 1024 / 1024, 1)} MiB`;
}

export function exportText(s: 'busy' | 'saved' | 'canceled' | 'failed' | null): string {
  return s === 'busy' ? 'Exporting…' : s === 'saved' ? 'Masked bundle saved.' : s === 'failed' ? 'The masked bundle was not saved.' : '';
}
