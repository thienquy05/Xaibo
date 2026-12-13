// XAIBO-PROD-723 (V1B-T07b; S-16, US-10; design §6.16.1, §7.1): the Compare view model. Values: exact integers with en-US
// grouping, durations in s/min, cost ~$ (known subtotal when partly covered); unavailable values are words with their reason,
// never 0. Completeness per metric: percent · covered/eligible basis, Below 80% strictly below 80 (0% included). Ranges: the
// local calendar month to date, or an inclusive custom start/end with corrective errors (at most 400 days). Bars keep the
// stable agent order of the reply (no ranking).
import type { CompareMetric, CompareMetricId, CompareRow } from '../../shared/ipc.ts';
import { clock } from '../model.ts';

export const COMPARE_LABEL: Record<CompareMetricId, string> = {
  sessions: 'Sessions', turns: 'Turns', wallTime: 'Wall time', activeTime: 'Active time', input: 'Input (uncached)', cacheRead: 'Cache read',
  cacheWrite: 'Cache write', output: 'Output', cost: 'Estimated cost', toolCalls: 'Tool calls', toolErrors: 'Tool errors', failedTurns: 'Failed turns',
  permissionRequests: 'Permission requests', permissionDenials: 'Permission denials', interventions: 'Interventions', findings: 'Findings',
};
const REASON: Record<NonNullable<CompareMetric['reason']>, string> = {
  'no-eligible': 'No eligible records', 'none-covered': 'Unavailable', 'not-recorded': 'Not recorded', unsupported: 'Not reported by this agent',
  'not-attributable': 'Not attributable to a model', 'opaque-excluded': 'Unavailable: agent total not split', 'priced-none': 'Unavailable',
};
const int = (n: number) => Math.round(n).toLocaleString('en-US');
const duration = (s: number) => (s < 60 ? `${Math.round(s)} s` : `${int(s / 60)} min`);

export function valueText(id: CompareMetricId, m: CompareMetric): string {
  if (m.value === null) return id === 'cost' && m.reason === 'priced-none' ? '~$ unavailable' : m.reason ? REASON[m.reason] : 'Unavailable';
  if (id === 'cost') {
    const v = m.value, t = v === 0 ? '~$0.00' : v < 0.01 ? '~$<0.01' : `~$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    return m.subtotal ? `${t} known subtotal` : t;
  }
  const t = id === 'wallTime' || id === 'activeTime' ? duration(m.value) : int(m.value);
  return m.subtotal ? `${t} · Observed subtotal` : t;
}

export function completeness(m: CompareMetric): { text: string; below: boolean } {
  if (m.covered === null || m.eligible === null) return { text: 'Data completeness unavailable', below: false };
  if (m.eligible === 0) return { text: 'Data completeness unavailable · No eligible records', below: false };
  const below = m.covered * 5 < m.eligible * 4; // strictly below 80 %, exact
  let pct = Math.round((m.covered / m.eligible) * 1000) / 10;
  if (below && pct >= 80) pct = 79.9; // never print 80 % next to Below 80%
  return { text: `Data completeness ${pct}% · ${m.covered}/${m.eligible} ${m.basis}${m.uncertain ? ' · Aggregate coverage uncertain' : ''}`, below };
}

export type RangeDraft = { kind: 'month' } | { kind: 'custom'; start: string; end: string };
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
export function defaultRange(now: number): { from: number; to: number } {
  const d = new Date(now);
  return { from: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), to: now };
}
const dayStart = (s: string, plus = 0): number | null => {
  const m = DAY.exec(s);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + plus).getTime() : null;
};
export function rangeOf(r: RangeDraft, now: number): { from: number; to: number } | { error: string } {
  if (r.kind === 'month') return defaultRange(now);
  const from = dayStart(r.start), to = dayStart(r.end, 1);
  if (from === null || to === null) return { error: 'Enter a start date and an end date.' };
  if (from <= 0) return { error: 'Choose a start date after 1970-01-01.' }; // XAIBO-PROD-750 (V1B-CL): the service drops from <= 0 (ipc.ts parse), never answering
  if (to <= from) return { error: 'The end date is before the start date.' };
  // XAIBO-PROD-742 (GB-2 6): calendar days, not elapsed ms: a local day across a DST change is 23 or 25 h
  const utc = (s: string) => { const m = DAY.exec(s)!; return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])); };
  if ((utc(r.end) - utc(r.start)) / 86_400_000 + 1 > 400) return { error: 'Choose a range of at most 400 days.' };
  return { from, to };
}
export function rangeText(r: RangeDraft, now: number): string {
  if (r.kind === 'custom') return `${r.start} to ${r.end}`;
  const d = new Date(now);
  return `Month to date from ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

/** A chart mark's short completeness: the percent, with Below 80% when it applies; empty when unavailable. */
function markCompleteness(m: CompareMetric): string {
  const c = completeness(m), pct = /(\d+(?:\.\d)?)%/.exec(c.text)?.[1];
  return pct === undefined ? '' : `${pct}%${c.below ? ' · Below 80%' : ''}`;
}

/** XAIBO-PROD-741 (GB-1 d1): the selection summary. A shown result carries the scope it was calculated for, so after a failed query
 *  the summary names that scope and its Calculated time, never the failed request's scope above the older chart. */
export function summaryText(status: 'loading' | 'ok' | 'failed' | 'gone', applied: string, data: { asOf: number; scope: string } | null): string {
  if (status === 'loading') return 'Loading comparison…';
  return data && status !== 'gone' ? `${data.scope} · Calculated ${clock(data.asOf)}` : applied;
}

/** XAIBO-PROD-796 (V1D, L05a-F1): the service answers one Compare at a time and refuses an overlap as busy, so each job starts only
 *  after the one in flight settles (resolved or not). A job superseded while it waited returns nothing and sends nothing. */
export function oneInFlight(): (job: () => Promise<unknown> | undefined) => Promise<void> {
  let tail: Promise<void> = Promise.resolve();
  return (job) => (tail = tail.then(job).then(() => undefined, () => undefined));
}

export function barsOf(rows: CompareRow[], id: CompareMetricId, plot: number): { agent: string; height: number | null; zero: boolean; text: string; mark: string }[] {
  const max = rows.reduce((a, r) => Math.max(a, r.metrics[id].value ?? 0), 0);
  return rows.map((r) => {
    const v = r.metrics[id].value;
    return { agent: r.agent, height: v === null ? null : max === 0 ? 0 : (v / max) * plot, zero: v === 0, text: valueText(id, r.metrics[id]), mark: markCompleteness(r.metrics[id]) };
  });
}
