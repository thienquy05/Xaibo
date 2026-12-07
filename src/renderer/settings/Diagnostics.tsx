// XAIBO-PROD-721 (V1B-T12b; S-44, FR-59, EC-118; design §6.16.5, §6.16.6, §5.2): Settings > Diagnostics. The summary section
// sits after Storage; View diagnostics opens a temporary detail view in the Settings body (Settings stays mounted, hidden, so
// drafts are kept). Detail order: heading and Back, interval and as-of (Last known while the service is gone), notices, one
// table of the selected 300 s sample, previous/next paging (a page of METRICS_PAGE fetched once at the loaded edge), retention
// and size, Details, and Export masked bundle (the existing sanitized bundle and save dialog in main; never on open).
// ponytail: every loaded page stays in memory (one sample is shown at a time; at most 8,640 small samples for 30 days) instead
// of §5.2's 3-page eviction; add eviction if this view ever lists records.
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { MetricsPage, MetricsReply, MetricsRequest } from '../../shared/ipc.ts';
import { clock, formatTime } from '../model.ts';
import { absTime, exportText, intervalText, metricRows, notices, RETENTION_TEXT, sizeText, summaryText } from './diagnostics-view.ts';

export interface MetricsApi { metrics(request: MetricsRequest): Promise<MetricsReply | null> }
type Export = 'busy' | 'saved' | 'canceled' | 'failed' | null;

async function page(api: MetricsApi, before?: number): Promise<MetricsPage> {
  const r = await api.metrics(before === undefined ? { op: 'page' } : { op: 'page', before });
  if (r?.status !== 'ok') throw new Error('metrics page unavailable');
  return r;
}

export function DiagnosticsSection({ api, onOpen, viewRef }: { api: MetricsApi; onOpen: () => void; viewRef: RefObject<HTMLButtonElement | null> }) {
  const [state, setState] = useState<MetricsPage | 'loading' | 'failed'>('loading');
  useEffect(() => {
    let live = true;
    page(api).then((r) => { if (live) setState(r); }, () => { if (live) setState('failed'); });
    return () => { live = false; };
  }, [api]);
  return (
    <section className="x-settings-section" aria-labelledby="diagnostics-heading">
      <div>
        <h2 id="diagnostics-heading" tabIndex={-1}>Diagnostics</h2>
        <p className="x-hint">Content-free local metrics about Xaibo itself: collection latency, queue, memory, CPU and error codes. Nothing is uploaded.</p>
      </div>
      <div className="x-settings-controls x-stack">
        <p>{typeof state === 'object' ? summaryText(state.samples, state.now) : summaryText(state, 0)}</p>
        <p>{RETENTION_TEXT}</p>
        {typeof state === 'object' ? <p className="x-hint">{sizeText(state.bytes)}</p> : null}
        <button ref={viewRef} type="button" className="x-btn x-btn-secondary" onClick={onOpen}>View diagnostics</button>
      </div>
    </section>
  );
}

export function DiagnosticsDetail({ api, live, onBack }: { api: MetricsApi; live: boolean; onBack: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [data, setData] = useState<MetricsPage | 'loading' | 'failed'>('loading');
  const [index, setIndex] = useState(0);
  const [next, setNext] = useState<'idle' | 'loading' | 'failed'>('idle'); // the older page at the loaded edge
  const [exp, setExp] = useState<Export>(null);
  const alive = useRef(true);
  // review r2 #1: Retry's button goes away while loading, so a Retry ends with focus on the heading
  const load = (refocus = false) => {
    setData('loading');
    const done = () => { if (refocus) heading.current?.focus(); };
    page(api).then((r) => { if (alive.current) { setData(r); setIndex(0); done(); } }, () => { if (alive.current) { setData('failed'); done(); } });
  };
  useEffect(() => { alive.current = true; heading.current?.focus(); load(); return () => { alive.current = false; }; }, [api]);
  const d = typeof data === 'object' ? data : null;
  const s = d?.samples[index] ?? null;
  const atEnd = !d || (index >= d.samples.length - 1 && !d.more);
  const older = () => {
    if (!d || next === 'loading' || atEnd) return;
    if (index + 1 < d.samples.length) { setIndex(index + 1); return; }
    setNext('loading');
    const at = d.samples.length; // review r2 #3: the first new sample, whatever Next did meanwhile
    page(api, d.samples[at - 1]!.t1).then((r) => {
      if (!alive.current) return;
      // the first page's skipped/paused/size stay (review #7): a later page re-reads newer lines
      setData((p) => (typeof p === 'object' ? { ...p, samples: [...p.samples, ...r.samples], more: r.more && r.samples.length > 0 } : p));
      if (r.samples.length) setIndex(at);
      setNext('idle');
    }, () => { if (alive.current) setNext('failed'); });
  };
  const doExport = () => {
    if (exp === 'busy') return;
    setExp('busy');
    api.metrics({ op: 'export' }).then((r) => { if (alive.current) setExp(r?.status === 'saved' || r?.status === 'canceled' ? r.status : 'failed'); },
      () => { if (alive.current) setExp('failed'); });
  };
  const rows = metricRows(s);
  const list = d ? notices({ samples: d.samples, index, now: d.now, paused: d.paused, live, skipped: d.skipped, more: d.more }) : [];
  const newest = d?.samples[0];
  return (
    <div className="x-settings x-diag">
      <div>
        <h1 id="diagnostics-detail-heading" ref={heading} tabIndex={-1}>Diagnostics</h1>
        <p className="x-hint">Settings · content-free local metrics</p>
      </div>
      <div className="x-diag-head">
        <button type="button" className="x-btn x-btn-secondary x-back" onClick={onBack}>Back to settings</button>
      </div>
      {/* review r2 #2/#4: one polite region for the interval line, its notices and page loading (§6.16.6 one batched announcer;
          export keeps its result beside its button) */}
      <div className="x-diag-status" aria-live="polite">
        {data === 'loading' ? <p>Loading metrics…</p> : null}
        {d && s ? <p>{live ? `Interval ${formatTime(s.t0)}–${clock(s.t1)} · as of ${clock(d.now)}` : `Last known · ${formatTime(newest!.t1)} · interval ${formatTime(s.t0)}–${clock(s.t1)}`}</p> : null}
        {list.length ? <ul className="x-diag-notices">{list.map((n) => <li key={n}>{n}</li>)}</ul> : null}
        {next !== 'idle' ? <p>{next === 'loading' ? 'Loading next page' : 'The next page could not be loaded. Previous interval tries again.'}</p> : null}
      </div>
      {data === 'loading' ? null : data === 'failed' ? (
        <p>Metrics could not be loaded. <button type="button" className="x-btn x-btn-quiet" onClick={() => load(true)}>Retry</button></p>
      ) : (
        <>
          <table>
            <caption>Metrics for the selected interval</caption>
            <thead><tr><th scope="col">Metric</th><th scope="col">Value</th><th scope="col">Unit</th><th scope="col">Interval</th><th scope="col">Source / completeness</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <th scope="row">{r.metric}</th>
                  <td data-label="Value" className={r.value.startsWith('unavailable') ? 'x-un' : undefined}>{r.value}{r.details ? <><br /><span className="x-hint">{r.details}</span></> : null}</td>
                  <td data-label="Unit">{r.unit}</td>
                  <td data-label="Interval">{r.interval}</td>
                  <td data-label="Source / completeness">{r.source}{r.completeness ? <><br /><span className="x-hint">{r.completeness}</span></> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="x-hint">Stages are measured separately; the service-to-window hop is not measured, so no end-to-end total is shown.</p>
          <div className="x-diag-row">
            <button type="button" className="x-btn x-btn-secondary" aria-disabled={atEnd || next === 'loading' || undefined} aria-busy={next === 'loading' || undefined} onClick={older}>Previous interval</button>
            <button type="button" className="x-btn x-btn-secondary" aria-disabled={index === 0 || undefined} onClick={() => { if (index > 0) setIndex(index - 1); }}>Next interval</button>
          </div>
        </>
      )}
      <section className="x-diag-retention" aria-labelledby="diag-retention-heading">
        <div>
          <h2 id="diag-retention-heading">Local metrics</h2>
          <p>{RETENTION_TEXT}</p>
          <p className="x-hint">{d ? sizeText(d.bytes) : 'Size unavailable'}</p>
        </div>
        <div className="x-diag-row">
          <button type="button" className="x-btn x-btn-primary" aria-disabled={exp === 'busy' || undefined} aria-busy={exp === 'busy' || undefined} onClick={doExport}>Export masked bundle</button>
          <span aria-live="polite">{exportText(exp)}</span>
        </div>
      </section>
      <details className="x-diag-details">
        <summary>Export and recording details</summary>
        <ul>
          <li>30 days means elapsed 24-hour periods counted back from now, not calendar days. Size counts allocated disk blocks, so storage overhead is included; both limits apply, so the size limit can remove samples sooner. Session Keep and Never do not extend metrics.</li>
          <li>Retained range: {d?.oldest != null ? absTime(d.oldest) : 'unavailable'} to {newest ? absTime(newest.t1) : 'unavailable'}.</li>
          {s ? <li>Selected interval: {absTime(s.t0)} to {absTime(s.t1)} ({intervalText(s)}).</li> : null}
          <li>Internal IDs: M1 is the hook → commit stage followed by the delta → paint stage; M2 is the file → commit stage followed by the delta → paint stage. Older data that is not shown may have been pruned or never recorded.</li>
          <li>Prompts, paths, titles, secrets and raw error messages are excluded before storage. Export masks the bundle again and saves it only where you choose; nothing is uploaded.</li>
        </ul>
      </details>
    </div>
  );
}
