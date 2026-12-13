// XAIBO-PROD-723 (V1B-T07b; S-16, US-10; design §6.16.1): Dashboard > Compare. Heading and the fixed sentence; Compare filters
// (Agent, Model, Project from the Agent Map roots, Time range month to date or custom start/end) that query only on Apply,
// Reset restoring the defaults with focus kept; the selection summary; a Metric select for one hand-written SVG bar chart
// (one bar per agent in the reply's stable order, the value above each bar, words where unavailable, an outlined baseline
// for an observed zero); a shared table with exact values and each metric's completeness (Below 80% badge); All metrics
// in a disclosure; Observed quota history opens Usage and history (account history keeps its own scope and range). The
// state lives in the app (snap/onSnap), so it survives view and area switches. Logic in compare-view.ts.
// ponytail: deferred from design §6.16.1 (recorded in the T07b ledger row): drill-through from a bar to the matching retained
// sessions with Return to Compare, roving bar controls, and Observed quota history preselecting the agent's scope with Back
// to Compare (it opens Usage and history; Compare's state is kept). Add a History filter bridge when wanted.
import { useEffect, useId, useRef, useState } from 'react';
import { COMPARE_METRICS, type CompareFilter, type CompareMetricId, type CompareRow, type MapGroup } from '../../shared/ipc.ts';
import { Icon } from '../status/StatusBadge.tsx';
import { utcOffset } from '../model.ts';
import { visible } from '../text.ts';
import { barsOf, COMPARE_LABEL, completeness, oneInFlight, rangeOf, rangeText, summaryText, valueText, type RangeDraft } from './compare-view.ts';

export interface CompareApi {
  compare(filter: CompareFilter): Promise<{ asOf: number; rows: CompareRow[]; failed?: true }>;
  /** Agent Map root groups as Project options (bounded); absent or failing leaves All projects only. */
  projects?(): Promise<{ key: string; label: string; group: MapGroup }[]>;
  models?(): Promise<string[]>;
}
interface Draft { agent: string; model: string; project: string; range: 'month' | 'custom'; start: string; end: string }
export interface CompareSnap { draft: Draft; applied: Draft; metric: CompareMetricId }
const DEFAULT_DRAFT: Draft = { agent: '', model: '', project: '', range: 'month', start: '', end: '' };
const PLOT = 160, COL = 120, TOP = 28, HEIGHT = 220;
const rangeDraft = (d: Draft): RangeDraft => (d.range === 'month' ? { kind: 'month' } : { kind: 'custom', start: d.start, end: d.end });
/** scope: XAIBO-PROD-741 (GB-1 d1): the summary text of the request this result answers. */
type Data = { asOf: number; rows: CompareRow[]; scope: string };
/** review: a failed query keeps the last result (with Retry); gone = the applied project is no longer listed (never widened). */
type Status = 'loading' | 'ok' | 'failed' | 'gone';

export function CompareView({ api, name, agents, snap, onSnap, onQuota }: {
  api: CompareApi; name: (agent: string) => string; agents: string[]; snap: CompareSnap | null; onSnap: (s: CompareSnap) => void; onQuota: () => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<Draft>(snap?.draft ?? DEFAULT_DRAFT);
  const [applied, setApplied] = useState<Draft>(snap?.applied ?? DEFAULT_DRAFT);
  const [metric, setMetric] = useState<CompareMetricId>(snap?.metric ?? 'cost');
  const [data, setData] = useState<Data | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const heading = useRef<HTMLHeadingElement>(null);
  const [projects, setProjects] = useState<{ key: string; label: string; group: MapGroup }[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const seq = useRef(0);
  // XAIBO-PROD-796 (L05a-F1): never two queries at once (the service refuses the overlap). ponytail: a superseded query already in flight
  // still runs to its end (the service cannot cancel), so the newer one waits for it, at most the service timeout
  const [queue] = useState(oneInFlight);
  const projectRef = useRef(projects);
  projectRef.current = projects;
  const appliedRef = useRef(applied);
  appliedRef.current = applied;
  useEffect(() => { onSnap({ draft, applied, metric }); }, [draft, applied, metric]); // onSnap only writes the app's ref
  const run = (d: Draft) => {
    const r = rangeOf(rangeDraft(d), Date.now());
    if ('error' in r) return;
    const mine = ++seq.current; // a newer request wins; an older answer is dropped
    const group = d.project ? projectRef.current.find((p) => p.key === d.project)?.group : null;
    if (group === undefined) { setStatus('gone'); return; } // never a wider scope than the label says
    setStatus('loading');
    const fail = () => { if (mine === seq.current) setStatus('failed'); };
    const sc = scopeOf(d);
    void queue(() => (mine !== seq.current ? undefined : api.compare({ agent: d.agent || null, model: d.model || null, group, from: r.from, to: r.to })
      .then((x) => { if (mine !== seq.current) return; if (x.failed) fail(); else { setData({ asOf: x.asOf, rows: x.rows, scope: sc }); setStatus('ok'); } }, fail)));
  };
  const alive = useRef(true);
  function scopeOf(d: Draft): string { // the options as last fetched (projectRef), so a request's own scope can be kept with its result
    const projectLabel = d.project ? projectRef.current.find((p) => p.key === d.project)?.label ?? 'Project' : 'All projects';
    const offset = d.range === 'custom' ? ` (local time, ${utcOffset()})` : '';
    return [d.agent ? name(d.agent) : 'All agents', d.model ? visible(d.model) : 'All models', visible(projectLabel), rangeText(rangeDraft(d), Date.now()) + offset].join(' · ');
  }
  // options are re-read when their select takes focus, so groups and models ingested after the view opened appear
  // XAIBO-PROD-741 (GB-1 d2): the ref first, so the first query after a restore reads the fetched options, not the state before the render
  const loadProjects = () => api.projects?.().then((p) => { if (alive.current) { projectRef.current = p; setProjects(p); } }, () => {}) ?? Promise.resolve();
  const loadModels = () => { void api.models?.().then((m) => { if (alive.current) setModels(m); }, () => {}); };
  useEffect(() => {
    alive.current = true;
    loadModels();
    const start = seq.current; // an Apply sent while the options load wins over this first query
    void loadProjects().then(() => { if (alive.current && seq.current === start) run(appliedRef.current); }); // the applied project needs its group
    return () => { alive.current = false; seq.current++; };
  }, [api]);
  const range = rangeOf(rangeDraft(draft), Date.now());
  const error = 'error' in range ? range.error : null;
  const apply = () => { if (error) return; setApplied(draft); run(draft); };
  // Reset: the live summary below then announces the default scope and range
  const reset = () => { setDraft(DEFAULT_DRAFT); setApplied(DEFAULT_DRAFT); run(DEFAULT_DRAFT); };
  const retry = () => { run(applied); heading.current?.focus(); }; // Retry's button leaves while loading
  const set = (k: keyof Draft) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value });
  const scope = scopeOf(applied);
  const filtered = !!(applied.agent || applied.model || applied.project);
  const label = COMPARE_LABEL[metric];
  return (
    <>
      <h2 id="view-compare-heading" ref={heading} tabIndex={-1}>Compare</h2>
      <p className="x-hint">observed workload, not a quality benchmark</p>
      <fieldset className="x-compare-filters">
        <legend>Compare filters</legend>
        <label className="x-field">Agent<select value={draft.agent} onChange={set('agent')}><option value="">All agents</option>{agents.map((a) => <option key={a} value={a}>{name(a)}</option>)}</select></label>
        <label className="x-field">Model<select value={draft.model} onChange={set('model')} onFocus={loadModels}><option value="">All models</option>{models.map((m) => <option key={m} value={m}>{visible(m)}</option>)}</select></label>
        <label className="x-field">Project<select value={draft.project} onChange={set('project')} onFocus={() => { void loadProjects(); }}><option value="">All projects</option>{projects.map((p) => <option key={p.key} value={p.key}>{visible(p.label)}</option>)}</select></label>
        <label className="x-field">Time range<select value={draft.range} onChange={set('range')}><option value="month">Month to date</option><option value="custom">Custom range</option></select></label>
        {draft.range === 'custom' ? <>
          <label className="x-field">Start date<input type="date" value={draft.start} onChange={set('start')} aria-invalid={error !== null && (!draft.start || !!draft.end) ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} /></label>
          <label className="x-field">End date<input type="date" value={draft.end} onChange={set('end')} aria-invalid={error !== null && (!draft.end || !!draft.start) ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} /></label>
        </> : null}
        <div className="x-save-row">
          <button type="button" className="x-btn x-btn-primary" aria-disabled={error !== null || undefined} onClick={apply}>Apply</button>
          <button type="button" className="x-btn x-btn-secondary" onClick={reset}>Reset</button>
        </div>
        {error ? <p className="x-error" id={`${id}-error`} aria-live="polite">{error}</p> : null}
      </fieldset>
      <p className="x-hint" aria-live="polite">{summaryText(status, scope, data)}</p>
      {status === 'gone' ? <p className="x-error">The selected project is no longer listed. Choose another project and Apply.</p> : null}
      {status === 'failed' ? <p>The comparison could not be calculated{data ? '; the last result is shown below' : ''}. <button type="button" className="x-btn x-btn-quiet" onClick={retry}>Retry</button></p> : null}
      {!data || status === 'gone' ? null
        : !data.rows.length ? <p>{filtered ? 'No matching groups' : 'No observations in this range'}</p>
        : (() => { const result = data; return (
          <section className="x-panel x-compare-panel" aria-labelledby="compare-metric-heading">
            <div className="x-compare-head">
              <h3 id="compare-metric-heading">{label}</h3>
              <label className="x-field">Metric<select value={metric} onChange={(e) => setMetric(e.target.value as CompareMetricId)}>
                {COMPARE_METRICS.map((k) => <option key={k} value={k}>{COMPARE_LABEL[k]}</option>)}</select></label>
            </div>
            <Chart rows={result.rows} metric={metric} name={name} />
            <p className="x-chart-caption">{label} by agent · zero-origin scale · exact values and completeness in the table</p>
            <table className="x-compare-table">
              <caption>Selected metric by agent</caption>
              <thead><tr><th scope="col">Agent</th><th scope="col">{label}</th><th scope="col">Data completeness</th></tr></thead>
              <tbody>{result.rows.map((r) => <tr key={r.agent}><th scope="row">{name(r.agent)}</th><td data-label={label}>{valueText(metric, r.metrics[metric])}</td><td data-label="Data completeness"><Completeness m={r.metrics[metric]} /></td></tr>)}</tbody>
            </table>
            <details className="x-compare-all">
              <summary>All metrics</summary>
              <table className="x-compare-table">
                <caption>All metrics by agent</caption>
                <thead><tr><th scope="col">Metric</th>{result.rows.map((r) => <th key={r.agent} scope="col">{name(r.agent)}</th>)}</tr></thead>
                <tbody>{COMPARE_METRICS.map((k) => <tr key={k}><th scope="row">{COMPARE_LABEL[k]}</th>
                  {result.rows.map((r) => <td key={r.agent} data-label={name(r.agent)}>{valueText(k, r.metrics[k])}<br /><Completeness m={r.metrics[k]} /></td>)}</tr>)}</tbody>
              </table>
              <p className="x-hint">Tool errors come from Claude results; agy records tool arguments only; Codex records custom tool calls only. Interventions count owner interrupts reported by hooks. Wall time counts sessions wholly inside the range. Findings are not recorded for sessions. Estimates never add an agent total to its requests.</p>
            </details>
          </section>
        ); })()}
      <p><button type="button" className="x-link" aria-label={`Observed quota history for ${applied.agent ? name(applied.agent) : 'all agents'}`} onClick={onQuota}>Observed quota history</button> · Account history uses its own scope and range</p>
    </>
  );
}

function Completeness({ m }: { m: CompareRow['metrics'][CompareMetricId] }) {
  const c = completeness(m);
  return <span className="x-compare-cov">{c.text}{c.below ? <span className="x-chip x-chip-warning"><Icon id="finding" /> Below 80%</span> : null}</span>;
}

/** A bar label over at most two lines (long reasons wrap instead of running into the next bar). */
function lines(t: string): string[] {
  if (t.length <= 16) return [t];
  const cut = t.lastIndexOf(' ', Math.ceil(t.length / 2) + 4);
  return cut > 0 ? [t.slice(0, cut), t.slice(cut + 1)] : [t];
}

function Chart({ rows, metric, name }: { rows: CompareRow[]; metric: CompareMetricId; name: (agent: string) => string }) {
  // ponytail: one page of bars (adapters define at most a handful of agents); add the 12-per-page controls if that grows
  const b = barsOf(rows, metric, PLOT), width = Math.max(rows.length, 1) * COL;
  return (
    <svg className="x-monthly-chart" viewBox={`0 0 ${width} ${HEIGHT}`} preserveAspectRatio="xMinYMid meet" role="img"
      aria-label={`${COMPARE_LABEL[metric]} by agent, ${rows.length} agents; exact values in the table below`}>
      <line className="x-chart-axis" x1={0} x2={width} y1={TOP + PLOT} y2={TOP + PLOT} />
      {b.map((bar, i) => {
        const x = i * COL + COL / 2, top = TOP + PLOT - (bar.height ?? 0);
        return (
          <g key={bar.agent}>
            {bar.height !== null && bar.height > 0 ? <rect className="x-monthly-bar" x={x - 18} y={top} width={36} height={bar.height} /> : null}
            {bar.zero ? <line className="x-zero" x1={x - 18} x2={x + 18} y1={TOP + PLOT - 1} y2={TOP + PLOT - 1} /> : null}
            <text className="x-monthly-value" x={x} y={bar.height === null ? TOP + PLOT / 2 - 16 : top - 22} textAnchor="middle">
              {lines(bar.text).map((l, j) => <tspan key={j} x={x} dy={j ? '1.2em' : 0}>{l}</tspan>)}
              {bar.mark ? <tspan x={x} dy="1.2em" className="x-compare-mark">{bar.mark}</tspan> : null}
            </text>
            <text className="x-monthly-month" x={x} y={HEIGHT - 8} textAnchor="middle">{name(bar.agent)}</text>
          </g>
        );
      })}
    </svg>
  );
}
