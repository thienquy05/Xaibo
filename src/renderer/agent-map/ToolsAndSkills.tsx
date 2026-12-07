// XAIBO-PROD-727 (V1B-T09b; S-17, FR-35, design §6.16.3, §6.16.6, D-B-07): the Tools and skills disclosure in the integration
// panel. Opening it reads the profile's inspector evidence (T09a) again: Loading evidence first; a failure keeps what was shown
// and offers Retry; a first failure reads Unknown — evidence read failed. Items list with three labeled facets each (Observed
// with source, scope and read time, or Unknown with its reason), a manual All / Skills / Tool servers selector and 50-item
// pages; agy, Gemini and generic agents one Inventory row; an empty list says No eligible inventory observations with its
// source gaps. Every name is shown as data through visible(). ponytail: no per-item Details drawer and no Session evidence
// select (D-B-07: deferred to the first runtime or session-scoped facet; until then they repeat the inline facts).
import { useEffect, useReducer, useRef, useState } from 'react';
import { INSPECTOR_ITEMS, type InspectorFacet, type PortMessage } from '../../shared/ipc.ts';
import { LoadingLine, RetryNotice } from '../components/RetryNotice.tsx';
import { rovingKey } from '../components/virtual-list-model.ts';
import { retryIdle, retryStep } from '../retry.ts';
import { visible } from '../text.ts';
import { ABSENCE_NOTE, EMPTY, facetLabels, facetSpoken, facetText, FILTER_LABEL, FILTERS, gapText, kindText, limits, PAGE, READ_FAILED, shown, type Filter } from './inspector-view.ts';

type Reply = Extract<PortMessage, { type: 'inspector'; items: unknown }>;
export type InspectorAnswer = Omit<Reply, 'v' | 'type' | 'id'>;
export type InspectorFetch = (profile: string) => Promise<InspectorAnswer>;

/** The state word in bold, then its source, scope and time or its reason; a screen reader hears the copy-row sentence instead. */
function Facets({ name, labels, facets }: { name: string; labels: readonly string[]; facets: readonly InspectorFacet[] }) {
  return (
    <dl className="x-map-dl x-inspector-facets">
      {labels.map((l, i) => {
        const f = facets[i]!, text = facetText(f), head = f.state === 'observed' ? 'Observed' : 'Unknown';
        return <div key={l}><dt aria-hidden="true">{l}</dt><dd data-state={f.state}><span aria-hidden="true"><strong>{head}</strong>{text.slice(head.length)}</span><span className="x-sr-only">{facetSpoken(name, l, f)}</span></dd></div>;
      })}
    </dl>
  );
}

export function ToolsAndSkills({ profile, fetch }: { profile: string; fetch: InspectorFetch }) {
  const [reply, setReply] = useState<InspectorAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [rt, rtDo] = useReducer(retryStep, retryIdle);
  const [filter, setFilter] = useState<Filter>('all');
  const [count, setCount] = useState(PAGE);
  const [focusAt, setFocusAt] = useState<number | null>(null);
  const seq = useRef(0), alive = useRef(true);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []); // review L1: StrictMode remounts
  useEffect(() => { // Show more: focus the first newly shown item
    if (focusAt === null) return;
    list.current?.children[focusAt]?.querySelector<HTMLElement>('.x-inspector-name')?.focus();
    setFocusAt(null);
  }, [focusAt]);
  const load = () => { // the latest read wins; a failure keeps what is shown
    const t = ++seq.current;
    setBusy(true);
    void fetch(profile).then((r) => r, () => null).then((r) => {
      if (!alive.current || seq.current !== t) return;
      setBusy(false);
      if (r === null || r.failed) { rtDo({ type: 'fail', at: Date.now() }); return; }
      setReply(r);
      rtDo({ type: 'ok' });
    });
  };
  const failed = rt.failures > 0;
  const view = reply ? shown(reply.items, filter, count) : null;
  const notes = reply ? limits(reply.agent) : [];
  return (
    <details className="x-inspector" onToggle={(e) => { if (e.currentTarget.open) load(); }}>
      <summary>Tools and skills</summary>
      <div className="x-inspector-body">
        {!reply && busy && !failed ? <LoadingLine text="Loading evidence…" className="x-hint" /> : null}
        {!reply && failed ? <p className="x-hint">{READ_FAILED}</p> : null}
        {failed ? <RetryNotice thing="tools and skills" verb={reply ? 'refresh' : 'load'} retry={rt} onRetry={() => { rtDo({ type: 'start' }); load(); }} /> : null}
        {reply && view ? (
          <>
            {reply.placeholder ? (
              <ul className="x-inspector-list" aria-label="Tools and skills items">
                <li><p className="x-inspector-name">Inventory</p><p className="x-hint">This profile</p>
                  <Facets name="Inventory" labels={facetLabels(null)} facets={[reply.placeholder.configured, reply.placeholder.loaded, reply.placeholder.called].map((reason) => ({ state: 'unknown', reason }))} /></li>
              </ul>
            ) : reply.items.length ? (
              <>
                <div role="group" aria-label="Tools and skills filter" className="x-views">
                  {FILTERS.map((f, i) => (
                    <button key={f} ref={(el) => { buttons.current[i] = el; }} type="button" className="x-view" aria-pressed={filter === f} tabIndex={filter === f ? 0 : -1}
                      onKeyDown={(e) => rovingKey(e, i, FILTERS.length, buttons.current)} onClick={() => { setFilter(f); setCount(PAGE); }}>{FILTER_LABEL[f]}</button>
                  ))}
                </div>
                {view.total ? (
                  <ul ref={list} className="x-inspector-list" aria-label="Tools and skills items">
                    {view.rows.map((it) => (
                      <li key={`${it.kind}|${it.name}`}><p className="x-inspector-name" tabIndex={-1}>{visible(it.name)}</p><p className="x-hint">{kindText(it.kind)}</p>
                        <Facets name={visible(it.name)} labels={facetLabels(it.kind)} facets={[it.configured, it.loaded, it.called]} /></li>
                    ))}
                  </ul>
                ) : <p>{EMPTY}</p>}
                {view.rows.length < view.total ? (
                  <button type="button" className="x-btn x-btn-quiet" onClick={() => { setFocusAt(count); setCount((c) => c + PAGE); }}>Show more ({view.total - view.rows.length} more)</button>
                ) : null}
              </>
            ) : <p>{EMPTY}</p>}
            {reply.truncated ? <p className="x-hint">Showing the first {INSPECTOR_ITEMS} items.</p> : null}
            {reply.gaps.length ? <ul className="x-integration-list">{reply.gaps.map((g) => <li key={g.source}>{gapText(g)}</li>)}</ul> : null}
            <p className="x-hint">{ABSENCE_NOTE}</p>
            {notes.length ? <details><summary>Source limits</summary><ul className="x-integration-list">{notes.map((n) => <li key={n}>{n}</li>)}</ul></details> : null}
          </>
        ) : null}
      </div>
    </details>
  );
}
