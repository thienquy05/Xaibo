// XAIBO-PROD-415 (P4-T06b; PRD FR-47, US-17; design §6.3.1, C21): the Context section of an open session, in design
// order: model · effort, value, meter (or its unavailable note), source/time/Stale, generation, category tables.
// Every value comes from contextView; this component only lays it out. XAIBO-PROD-725 (V1B-T08b; design §6.3.1 DD6,
// §6.16.2): the Estimated composition from the T08a reply, requested per (session, generation, used); a reply for another
// reading is never shown (no mixed generations); Loading composition with the generation, local Retry on failure; one
// decorative cyan bar per known category on the reported-used scale (the ledger is the text alternative); a mismatch
// keeps the reported meter, omits the graphic and lists the source estimates as diagnostics.
import { useEffect, useReducer, useRef, useState } from 'react';
import type { ContextReading, SessionDetail, SessionRow } from '../../../shared/ipc.ts';
import { LoadingLine, RetryNotice } from '../../components/RetryNotice.tsx';
import { retryIdle, retryStep, type Retry } from '../../retry.ts';
import { Icon } from '../../status/StatusBadge.tsx';
import { visible } from '../../text.ts';
import type { WorkspaceApi } from '../workspace-api.ts';
import { categoryRows, compositionBars, compositionStatus, contextView, mismatchView, percentWords, remainderNote, usedTableShown, type CompositionSlot } from './format.ts';

const GROUPS = ['Used context', 'Outside used context', 'Deferred definitions'];
type Api = Pick<WorkspaceApi, 'categories'>;

/** Review M: loading until the detail arrives; a failed detail is unavailable with Retry, never endless loading. */
export function ContextPane({ row, api, detail, failed, onRetry, now, retry = { ...retryIdle, failures: 1 } }: {
  row: SessionRow; api: Api; detail: SessionDetail | null; failed: boolean; onRetry: () => void; now: number; retry?: Retry;
}) {
  // XAIBO-PROD-452 (G4d-5): a failed refresh keeps the last reading and still offers Retry
  if (detail) return <>{failed ? <RetryNotice thing="context" retry={retry} onRetry={onRetry} /> : null}<ContextSection row={row} api={api} reading={detail.context} now={now} /></>;
  if (!failed) return <LoadingLine text="Loading context…" className="x-context-note" />;
  return <RetryNotice thing="context" retry={retry} onRetry={onRetry} />; // XAIBO-PROD-438 (D-P4-10)
}

/** One categories request at a time per pane (the service runs one job): keyed by (session, generation, used, source);
 *  a reading that moved on while a request was in flight is asked again when it settles. agy and no reading never ask.
 *  Review: the slot keeps the key it answered, so nothing flashes as failed before the first answer; Retry uses the
 *  shared retry state, so its button stays mounted (busy) while it runs. */
function useComposition(api: Api, row: SessionRow, reading: ContextReading | null) {
  const key = row.agent !== 'agy' && reading !== null ? `${row.id}:${reading.generation}:${reading.used}:${reading.source}` : null;
  const [slot, setSlot] = useState<CompositionSlot | null>(null);
  const [rt, rtDo] = useReducer(retryStep, retryIdle);
  const [ask, setAsk] = useState(0);
  const latest = useRef(key);
  latest.current = key;
  const inflight = useRef(false), live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    if (key === null || inflight.current) return;
    inflight.current = true;
    const k = key;
    void api.categories(row.id).then((r) => r, () => null).then((r) => {
      inflight.current = false;
      if (!live.current) return;
      const failed = r === null || r.failed === true;
      setSlot({ key: k, reply: failed ? null : r, failed });
      rtDo(failed ? { type: 'fail', at: Date.now() } : { type: 'ok' });
      if (latest.current !== k) setAsk((n) => n + 1);
    });
  }, [api, key, ask, row.id]);
  const status = compositionStatus(key, slot, reading, row.id);
  return { status, reply: status === 'ready' ? slot!.reply : null, rt, retry: () => { rtDo({ type: 'start' }); setAsk((n) => n + 1); } };
}

export function ContextSection({ row, api, reading, now }: { row: SessionRow; api: Api; reading: ContextReading | null; now: number }) {
  const v = contextView(row.agent, row.live !== null && row.live.lifecycle !== 'ended', reading, now);
  const awaiting = v.value === 'Awaiting next usage';
  const c = useComposition(api, row, reading);
  const reply = c.reply;
  const bars = compositionBars(reply), mismatch = mismatchView(reply);
  const rows = categoryRows(reply, c.status === 'failed' ? 'composition not loaded' : undefined);
  const showTables = c.status !== 'loading'; // while loading, no rows of another reading are shown
  return (
    <div className="x-context">
      <h3>Current context</h3>
      <p className="x-context-model">{visible(row.model)}</p>
      <p className={`x-context-value${awaiting ? ' x-tone-muted' : ''}`}>
        {awaiting ? <Icon id="hourglass" /> : null}
        <span aria-hidden="true">{v.value}</span><span className="x-sr-only">{v.label}</span>
        {v.qualifier ? <span className="x-chip">{v.qualifier}</span> : null}
      </p>
      {v.meter !== null ? (
        <>
          <div className="x-meter" role="img" aria-label={`Context meter: ${percentWords(v.meter)} used`}>
            <span className="x-meter-used" style={{ width: `${v.meter}%` }} />
          </div>
          <p className="x-context-note">{v.unoccupied}</p>
        </>
      ) : <p className="x-context-note">{v.meterNote}</p>}
      {v.warning ? <p className="x-gap"><Icon id="finding" />{v.warning}</p> : null}
      <p className="x-context-meta">
        <span>{v.source}</span><span>{v.freshness}</span>
        {v.stale ? <span className="x-tone-warning"><Icon id="clock-gap" /><span aria-hidden="true">{v.stale}</span><span className="x-sr-only">{v.staleLabel}</span></span> : null}
        <span>{v.generation}</span>
      </p>
      <h4>Estimated composition</h4>
      {c.status === 'failed' ? <RetryNotice thing="composition" retry={c.rt} onRetry={c.retry} /> : null}
      {c.status === 'loading' ? <LoadingLine text={`Loading composition… · ${v.generation}`} className="x-context-note" /> : null}
      {c.status === 'ready' ? <p className="x-context-note">Estimates are UTF-8 bytes / 4 (~est), never billable tokens or a measured count.</p> : null}
      {bars ? (
        <>
          <svg className="x-composition" viewBox={`0 0 400 ${bars.length * 36 + 4}`} aria-hidden="true" focusable="false">
            {bars.map((b, i) => (
              <g key={b.name}>
                <text x="0" y={i * 36 + 13}>{`${b.name} ${b.value}`}</text>
                <rect x="0" y={i * 36 + 19} width={b.share > 0 ? Math.max(1, b.share * 4) : 0} height="8" rx="2" />
              </g>
            ))}
            <path className="x-chart-axis" d={`M0 ${bars.length * 36 + 3}H400`} />
          </svg>
          <p className="x-context-note">{remainderNote(reply!)}</p>
        </>
      ) : null}
      {mismatch ? (
        <>
          <p className="x-gap"><Icon id="finding" />{mismatch.title}</p>
          <p className="x-context-note">{mismatch.note}</p>
          <details><summary>Source estimates · diagnostic only</summary><p className="x-context-note">{mismatch.sources}</p></details>
        </>
      ) : null}
      {showTables ? GROUPS.filter((g) => g !== 'Used context' || usedTableShown(reply)).map((g) => (
        <table key={g} className="x-table x-context-table">
          <caption>{g}</caption>
          <tbody>
            {rows.filter((r) => r.group === g).map((r) => (
              <tr key={r.name}><th scope="row">{r.name}</th><td><span aria-hidden="true">{r.value}</span><span className="x-sr-only">{r.label}</span></td></tr>
            ))}
          </tbody>
        </table>
      )) : null}
    </div>
  );
}
