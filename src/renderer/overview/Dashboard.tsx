// Dashboard (P4-T04c; design §6.1, §6.2, §5.2-§5.3): h1, the named "Dashboard view" group (Live sessions, Needs
// attention [n], Usage and history; Left/Right/Home/End rove, Enter/Space select and keep focus), the agent strip and
// coverage notices, the live-set summary and the active view. Quantity semantics come from the pure modules
// (totals.ts, queue.ts, usage/presentation.ts); while the collector is not running every live label reads "Last known".
// Service-supplied strings go through visible() (EC-55).
import { useMemo, useEffect, useReducer, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { uuid, type AgentStatus, type Banner, type HistoryCursor, type IntegrationKey, type LedgerFilter, type LiveStatus, type SessionRow, type UsageProfile, type UsageRecord, type UsageScope } from '../../shared/ipc.ts';
import { METHOD_TEXT, provenanceLines } from '../usage/sign-in-view.ts';
import { LoadingLine, RetryNotice } from '../components/RetryNotice.tsx';
import { VirtualList } from '../components/VirtualList.tsx';
import { retryIdle, retryStep, type Retry } from '../retry.ts';
import { rovingKey } from '../components/virtual-list-model.ts';
import { Coverage } from '../Coverage.tsx';
import { MonthlyChart, type LedgerSnap, type MonthlyApi } from '../history/MonthlyChart.tsx';
import { CompareView, type CompareApi, type CompareSnap } from '../compare/Compare.tsx';
import { AgentStrip } from '../Health.tsx';
import { clock, costText, formatTime, recordLabel, type LiveSetState } from '../model.ts';
import { IconButton } from '../components/IconButton.tsx';
import { RecordHead, Record as SessionRecord } from '../SessionList.tsx';
import type { IconId } from '../status/icons.ts';
import { lifecycleName } from '../status/presentation.ts';
import { Icon, StatusLine } from '../status/StatusBadge.tsx';
import { visible } from '../text.ts';
import { blockName, consumptionLines, dayRange, historyBounds, shiftDay, usageBlocks, usageRefreshDue, usageView, usageWakeIn } from '../usage/presentation.ts';
import { attentionQueue, attentionState, needsLabel, sinceText } from './queue.ts';
import { dismissible, MCP_STATE_TEXT, openRequests, requestLine } from './mcp-requests.ts';
import { askMcp, useMcpRequests } from './mcp-list.ts';
import type { McpControlEntry } from '../../shared/ipc.ts';
import { MissionAttention } from '../missions/Missions.tsx';
import type { MissionItem } from '../missions/model.ts';
import { barGeometry, historyGeometry, quotaArc, tileSeries, type Datum } from './charts.ts';
import { abbreviate, liveSetSummary, type Summary } from './totals.ts';

export interface UsageApi {
  /** XAIBO-PROD-587: the scopes and the per-profile list (sign-in method, consumption). */
  usage(): Promise<{ scopes: UsageScope[]; profiles: UsageProfile[] }>;
  history(scope: number, stream: string, from: number, to: number, cursor: HistoryCursor | null): Promise<{ records: UsageRecord[]; next: HistoryCursor | null }>;
  /** P5-T17b: the monthly usage ledger (optional where a caller has no service, e.g. render tests). */
  monthly?: MonthlyApi;
  /** XAIBO-PROD-723 (V1B-T07b): Compare rows and its Project options (Agent Map roots); absent, Compare says unavailable. */
  compare?: CompareApi['compare']; projects?: CompareApi['projects'];
}
export type View = 'live' | 'attention' | 'usage' | 'compare';
const VIEWS: View[] = ['live', 'attention', 'usage', 'compare'];

/** The local clock, re-read every `ms` while mounted (countdowns, Since); never a request to anything. */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

export function Dashboard(p: {
  live: LiveSetState; liveFailed: boolean; onRetryLive: () => void;
  /** XAIBO-PROD-438: the live-set Retry state (Retrying…, Still couldn't … · HH:MM) */
  liveRetry?: Retry; lastKnown: string | null; agents: AgentStatus[] | null; banners: Banner[];
  api: UsageApi; tick: number; onSetPath: (agent: string) => void;
  /** XAIBO-PROD-587 (design line 351, review R11): Change sign-in declaration and Review integration open that profile's panel. */
  onOpenIntegration?: (key: IntegrationKey, invoker: string) => void; // XAIBO-PROD-610: the button's name, for Return to Dashboard
  /** P4-T05d: a live record's primary button opens it in the Session area (XAIBO-PROD-694). */
  onOpen?: (row: SessionRow) => void;
  /** XAIBO-PROD-555: the monthly ledger's retained-sessions link and the ledger state Return to Dashboard restores. */
  onMonthSessions?: (month: string, filter: LedgerFilter, snap: LedgerSnap) => void; ledgerRestore?: LedgerSnap | null;
  /** XAIBO-PROD-437: the selected view lives in the app, so it survives an area switch and Return to Dashboard. */
  view: View; onView: (v: View) => void;
  /** XAIBO-PROD-723: the Compare filters, applied scope and metric, kept by the app across view and area switches. */
  compareSnap?: CompareSnap | null; onCompareSnap?: (s: CompareSnap) => void;
  /** XAIBO-PROD-437 review M1: the record Return to Dashboard restores (its row stays mounted in the Live list). */
  focusId: number | null;
  /** XAIBO-PROD-657 (DD3-01): mission runs from the strip's list read (stale = last known; more = older runs not read) and their Needs you link. */
  missions?: { items: MissionItem[]; stale: boolean; more: boolean }; onOpenMission?: (runId: string, label: string) => void;
}) {
  const { view, onView: setView } = p;
  const lastKnown = p.lastKnown ?? (p.live.loaded && p.liveFailed ? 'refresh unavailable' : null);
  const liveRetry = p.liveRetry ?? { ...retryIdle, failures: 1 };
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const summary = liveSetSummary(p.live.rows, p.live.more);
  const queue = attentionQueue(p.live.rows);
  const mcp = useMcpRequests(); // V1C-T08c: MCP interrupt requests count while they need the owner
  const waiting = queue.reduce((n, g) => n + g.rows.length, 0) + openRequests(mcp);
  // XAIBO-PROD-657: one attention record per run that needs the owner; while the mission read is stale its count is unavailable
  // code review 5: its own part of the label, independent of the live set; '+' when older runs were not read
  const ms = p.missions, mNeed = ms ? ms.items.filter((i) => i.needsYou > 0).length : 0;
  // a stale read qualifies only runs it knew; with none known there is nothing to call unavailable (the label stays as before missions)
  const mText = !ms ? '' : ms.stale ? (ms.items.length ? ' · missions unavailable' : '') : mNeed || ms.more ? ` · missions ${mNeed}${ms.more ? '+' : ''}` : '';
  const name = (id: string) => visible(p.agents?.find((a) => a.agent === id)?.name ?? id);
  const series = tileSeries(p.live.rows, name);
  const label: Record<View, string> = {
    live: 'Live sessions',
    attention: needsLabel(p.live.loaded, waiting, p.live.more, lastKnown) + mText, // XAIBO-PROD-694: no zero count
    usage: 'Usage and history',
    compare: 'Compare',
  };
  const onKey = (e: KeyboardEvent, i: number) => rovingKey(e, i, VIEWS.length, buttons.current);
  const showLive = () => { setView('live'); requestAnimationFrame(() => document.getElementById('view-live-heading')?.focus()); };
  // XAIBO-PROD-723: Compare's Observed quota history opens the existing Usage and history view (its own scope and range)
  const showUsage = () => { setView('usage'); requestAnimationFrame(() => document.getElementById('view-usage-heading')?.focus()); };
  const { compare, projects, monthly } = p.api;
  const compareApi = useMemo<CompareApi | null>(() => (compare ? { compare, projects, models: monthly ? () => monthly({ agent: null, model: null }, null, 1).then((x) => x.models) : undefined } : null), [compare, projects, monthly]);
  return (
    <div className="x-dashboard">
      <div className="x-dashboard-head">
        <h1 id="dashboard-heading" tabIndex={-1}>Dashboard</h1>
        <div role="group" aria-label="Dashboard view" className="x-views">
          {VIEWS.map((v, i) => (
            <button key={v} ref={(el) => { buttons.current[i] = el; }} type="button" className="x-view" aria-pressed={view === v}
              aria-controls={view === v ? `view-${v}` : undefined} tabIndex={view === v ? 0 : -1} onKeyDown={(e) => onKey(e, i)} onClick={() => setView(v)}>
              {label[v]}
            </button>
          ))}
        </div>
      </div>
      <Coverage banners={p.banners} agents={p.agents} />
      {p.live.loaded && p.liveFailed ? <RetryNotice thing="live sessions" verb="refresh" retry={liveRetry} onRetry={p.onRetryLive} /> : null}
      {/* XAIBO-PROD-723 (design §6.16.1): live-set tiles stay out of Compare (their scope differs); collection health stays */}
      {view === 'compare' ? null : p.live.loaded ? <LiveSummary s={summary} rows={p.live.rows} series={series} lastKnown={lastKnown} /> : (
        <section aria-labelledby="summary-heading" className="x-summary">
          <h2 id="summary-heading">Live-session set</h2>
          {p.liveFailed ? <RetryNotice thing="live sessions" retry={liveRetry} onRetry={p.onRetryLive} /> : <LoadingLine text="Loading live sessions…" />}
        </section>
      )}
      <div className="x-dashboard-panels">
        <section id={`view-${view}`} aria-labelledby={`view-${view}-heading`} className="x-view-body">
          {view === 'live' ? <LiveView live={p.live} lastKnown={lastKnown} focusId={p.focusId} onOpen={p.onOpen} />
            : view === 'compare' ? (compareApi ? <CompareView api={compareApi} name={name} agents={(p.agents ?? []).map((a) => a.agent)} snap={p.compareSnap ?? null}
                onSnap={(s) => p.onCompareSnap?.(s)} onQuota={showUsage} /> : <><h2 id="view-compare-heading" tabIndex={-1}>Compare</h2><p>Compare unavailable</p></>)
            : view === 'attention' ? <AttentionView queue={queue} mcp={mcp} loaded={p.live.loaded} failed={p.liveFailed} lastKnown={lastKnown} name={name} onShowLive={showLive} onOpen={p.onOpen} missions={ms} onOpenMission={p.onOpenMission} />
              : <>
                <UsageView api={p.api} tick={p.tick} name={name} lastKnown={lastKnown} onOpenIntegration={p.onOpenIntegration} />
                {/* P5-T17b (design §6.1.1): the ledger lives in this view below usage scopes, at the view's full width */}
                <section aria-labelledby="monthly-heading">
                  <h2 id="monthly-heading" tabIndex={-1}>Monthly usage</h2>
                  {p.api.monthly ? <MonthlyChart api={p.api.monthly} name={name} onSessions={p.onMonthSessions} restore={p.ledgerRestore ?? null} /> : <p>Monthly usage unavailable</p>}
                </section>
              </>}
        </section>
        {view === 'usage' ? <div className="x-dashboard-lower">
          <section className="x-panel" aria-labelledby="current-state-heading">
            <h2 id="current-state-heading">{lastKnown ? 'Last known current state' : 'Current state'}</h2>
            {p.live.loaded ? <><p className="x-chart-caption">{p.live.more ? 'Loaded subset' : 'Loaded live-session set'}{lastKnown ? ` · ${lastKnown}` : ''}</p><StateCounts data={series.states} /></> : <p>Current state unavailable</p>}
          </section>
          <AgentStrip agents={p.agents} onSetPath={p.onSetPath} />
        </div> : <AgentStrip agents={p.agents} onSetPath={p.onSetPath} />}
      </div>
    </div>
  );
}

function LiveSummary({ s, rows, series, lastKnown }: { s: Summary; rows: SessionRow[]; series: ReturnType<typeof tileSeries>; lastKnown: string | null }) {
  const cover = (n: number, of: number, verb: string) => (of === 0 ? 'coverage unavailable' : `${verb} for ${n} of ${of} sessions`);
  const tokens = s.tokens.value === null ? 'Unavailable' : `${abbreviate(s.tokens.value)}${s.tokens.partial ? ' known subtotal' : ''}`;
  const times = rows.map((r) => r.lastActivity).filter((t): t is number => t !== null);
  const observed = times.length ? `Latest loaded session activity ${formatTime(Math.max(...times))}` : 'Observation time unavailable';
  const cost = s.cost.usd === null ? '~$ unavailable' : costText(s.cost.usd, s.cost.partial ? 'partial' : 'full');
  return (
    <section aria-labelledby="summary-heading" className="x-summary">
      <h2 id="summary-heading">{lastKnown ? `Last known live-session set · ${lastKnown}` : 'Live-session set'}</h2>
      <p>{`${lastKnown ? 'Last known live-session set' : 'Live-session set'}: ${s.sessions}${s.atLeast ? ' or more' : ''} currently tracked, non-ended sessions`}</p>
      <dl className="x-metrics">
        <div><dt><MetricHead name="Active agents" icon="agent" tone="accent" /></dt><dd data-field="active-agents">{series.agents.length}</dd>
          <dd className="x-metric-chart"><Microchart title="Active sessions by agent" unit="sessions" data={series.agents} /></dd>
        </div>
        <div><dt><MetricHead name="Sessions" icon="session" tone="cyan" /></dt><dd data-field="sessions">{s.sessions}{s.atLeast ? ' or more' : ''}</dd>
          <dd className="x-metric-chart"><Microchart title="Sessions by live state" unit="sessions" data={series.states.map((d) => ({ ...d, label: lifecycleName(d.label as LiveStatus['lifecycle']) }))} /></dd>
        </div>
        <div>
          <dt><MetricHead name="Observed tokens" icon="tokens" tone="warning" /></dt>
          <dd data-field="tokens">
            <span aria-hidden={s.tokens.value !== null}>{tokens}</span>
            {s.tokens.value !== null ? <span className="x-sr-only">{`${s.tokens.value.toLocaleString('en-US')} tokens${s.tokens.partial ? ', known subtotal' : ''}`}</span> : null}
            {' '}<span className="x-metric-evidence">{cover(s.tokens.observed, s.tokens.eligible, 'observed')}{s.tokens.low ? ' · coverage below 80%' : ''}</span>
          </dd>
          <dd className="x-metric-chart"><Microchart title="Observed tokens by session" unit="tokens" data={series.tokens} /></dd>
        </div>
        <div>
          <dt><MetricHead name="Estimated cost" icon="cost" tone="success" /></dt>
          <dd data-field="cost">{cost}{' '}<span className="x-metric-evidence">{cover(s.cost.priced, s.cost.eligible, 'priced')}{s.cost.low ? ' · coverage below 80%' : ''}</span></dd>
          <dd className="x-metric-chart"><Microchart title="Estimated cost by session" unit="estimated USD" data={series.cost} /></dd>
        </div>
      </dl>
      <p className="x-chart-caption">{s.atLeast ? 'Loaded subset' : 'Loaded live-session set'} · {observed}. Categorical bars, not time trends. Session estimates retain service cost coverage; price provenance is unavailable in this view.</p>
      <details className="x-micro-details"><summary>Session measurement coverage</summary><ul>{rows.map((r, i) => <li key={r.id}>
        Session {i + 1}: tokens {r.tokens === null ? 'unavailable' : `${r.tokens.toLocaleString('en-US')} · ${r.tokensComplete ? 'complete' : 'known subtotal'}`} · estimated cost coverage {r.costCoverage} · {r.lastActivity === null ? 'Activity time unavailable' : `Activity ${formatTime(r.lastActivity)}`}
      </li>)}</ul></details>
    </section>
  );
}


/** XAIBO-PROD-694 (design §5 rev 2): the tile's name and its decorative metric icon chip; no comparison delta. */
function MetricHead({ name, icon, tone }: { name: string; icon: IconId; tone: 'accent' | 'cyan' | 'warning' | 'success' }) {
  return <span className="x-metric-head">{name}<span className={`x-metric-chip x-chip-${tone}`}><Icon id={icon} /></span></span>;
}

function StateCounts({ data }: { data: Datum[] }) {
  return <ul className="x-state-list">{data.map((d) => <li key={d.label}>{lifecycleName(d.label as LiveStatus['lifecycle'])}: {d.value}</li>)}</ul>;
}
function Microchart({ title, unit, data }: { title: string; unit: string; data: Datum[] }) {
  const bars = barGeometry(data.map((d) => d.value));
  const max = data.reduce((max, d) => Math.max(max, d.value ?? 0), 0);
  return <>
    <svg className="x-micro" viewBox="0 0 240 46" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      {bars.map((b, i) => b ? b.height === 0
        ? <path key={i} className="x-zero" d={`M${b.x} 43h${b.width}`} />
        : <rect key={i} x={b.x} y={44 - b.height} width={b.width} height={b.height} rx={2} /> : null)}
    </svg>
    <details className="x-micro-details"><summary>{title}</summary>
      <p>{data.some((d) => d.value !== null) ? `Local scale: zero to ${unit === 'estimated USD' ? costText(max, 'full') : max.toLocaleString('en-US')} ${unit}; loaded set only.` : 'Scale unavailable; no known values.'}</p>
      {data.length ? <ul>{data.map((d, i) => <li key={i}>{visible(d.label)}: {unit === 'estimated USD' ? `Estimated cost ${costText(d.value, d.coverage ?? 'unavailable')}` : d.value === null ? 'Unavailable' : `${d.value.toLocaleString('en-US')} ${unit}${d.partial ? ' known subtotal' : ''}`}</li>)}</ul> : <p>No active sessions observed.</p>}
    </details>
  </>;
}

const keyOf = (r: SessionRow) => r.id;

function LiveView({ live, lastKnown, focusId, onOpen }: { live: LiveSetState; lastKnown: string | null; focusId: number | null; onOpen?: (row: SessionRow) => void }) {
  return (
    <>
      <h2 id="view-live-heading" tabIndex={-1}>{lastKnown ? 'Last known live sessions' : 'Live sessions'}</h2>
      {live.more ? <p>Showing the {live.rows.length} most recently active live sessions; more are tracked.</p> : null}
      {!live.loaded ? <LoadingLine text="Loading live sessions…" /> : live.rows.length === 0 ? <p>No live sessions.</p> : (
        <VirtualList items={live.rows} getKey={keyOf} label="Live sessions" itemLabel={recordLabel} initialFocusKey={focusId} estimateSize={132} hasMore={false} loading={false} onLoadMore={() => undefined}
          render={(row) => <SessionRecord row={row} lastKnown={lastKnown !== null} onOpen={onOpen} />} />
      )}
    </>
  );
}

/** V1C-T08c (record F r4 section 5; design §6.17.4/§6.17.5): MCP interrupt requests, first in Needs attention. Arrival never focuses or
 *  opens anything. One stable polite region announces each arrival batch and each later state change (Review's outcome, an expiry, a
 *  Requested turn that stopped), never a dismissal, and a repeated text again; no recorded content is announced. Review sends the request
 *  id to main, which opens the native confirmation; focus returns to the entry's outcome. Closing a settled entry moves focus to the next
 *  entry, else the Needs attention heading. The recorded session title is shown as text. */
function McpRequests({ list, name }: { list: McpControlEntry[]; name: (id: string) => string }) {
  const [announce, setAnnounce] = useState('');
  const states = useRef(new Map<string, McpControlEntry['state']>());
  const say = (text: string) => { setAnnounce(''); requestAnimationFrame(() => setAnnounce(text)); }; // a repeated text is spoken again
  useEffect(() => {
    const arrived: McpControlEntry[] = [], changed: McpControlEntry[] = [];
    for (const e of list) {
      const was = states.current.get(e.req);
      if (was === undefined) { if (e.state === 'pending') arrived.push(e); else changed.push(e); } else if (was !== e.state) changed.push(e);
    }
    states.current = new Map(list.map((e) => [e.req, e.state])); // dismissed ones drop out silently
    const parts = [
      ...(arrived.length === 1 ? [`Interrupt requested for ${name(arrived[0]!.agent)}`] : arrived.length ? [`${arrived.length} interrupt requests`] : []),
      ...(changed.length === 1 ? [MCP_STATE_TEXT[changed[0]!.state]] : changed.length ? [`${changed.length} interrupt requests changed`] : []),
    ];
    if (parts.length) say(parts.join('. '));
  }, [list, name]);
  const review = async (e: McpControlEntry) => {
    const s = (await askMcp('review', e.req))?.status;
    if (s === 'busy') say('Review unavailable — another dialog is open');
    requestAnimationFrame(() => document.getElementById(`mcp-state-${e.req}`)?.focus());
  };
  const close = (e: McpControlEntry) => {
    const i = list.findIndex((x) => x.req === e.req), next = list[i + 1] ?? list[i - 1];
    void askMcp('dismiss', e.req).then(() => requestAnimationFrame(() => {
      const target = (next && document.getElementById(`mcp-state-${next.req}`)) || document.getElementById('view-attention-heading');
      target?.focus();
    }));
  };
  return (
    <>
      <p className="x-sr-only" aria-live="polite">{announce}</p>
      {list.length ? (
        <section aria-labelledby="queue-Interrupt-requests">
          <h3 id="queue-Interrupt-requests" tabIndex={-1}>Interrupt requests</h3>
          <ul aria-label="Interrupt requests" className="x-queue">
            {list.map((e) => (
              <li key={e.req} className="x-record">
                <p><strong id={`mcp-state-${e.req}`} tabIndex={-1}>{MCP_STATE_TEXT[e.state]}</strong></p>
                <p id={`mcp-title-${e.req}`}>{e.title === null ? 'Untitled' : visible(e.title)}</p>
                <p>{requestLine(e, name, () => null)}</p>
                <p>
                  {e.state === 'pending' ? <button type="button" className="x-button" aria-label={`Review interrupt request from ${name(e.from.agent)}`} aria-describedby={`mcp-title-${e.req}`}
                    onClick={() => { void review(e); }}>Review</button> : null}
                  {dismissible(e.state) ? <IconButton icon="close" label="Close interrupt request" aria-describedby={`mcp-title-${e.req}`} onClick={() => close(e)} /> : null}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function AttentionView({ queue, mcp, loaded, failed, lastKnown, name, onShowLive, onOpen, missions, onOpenMission }: { queue: ReturnType<typeof attentionQueue>; mcp: McpControlEntry[]; loaded: boolean; failed: boolean; lastKnown: string | null; name: (id: string) => string; onShowLive: () => void; onOpen?: (row: SessionRow) => void;
  missions?: { items: MissionItem[]; stale: boolean }; onOpenMission?: (runId: string, label: string) => void }) {
  const now = useNow(1000);
  const mission = missions && onOpenMission && missions.items.some((i) => i.needsYou > 0)
    ? <MissionAttention items={missions.items} stale={missions.stale} onOpen={onOpenMission} /> : null;
  const state = attentionState(loaded, failed, queue.length + (mission ? 1 : 0) + mcp.length); // XAIBO-PROD-448: the summary's notice keeps the one Retry
  return (
    <>
      <h2 id="view-attention-heading" tabIndex={-1}>{lastKnown ? `Last known needs attention · ${lastKnown}` : 'Needs attention'}</h2>
      <McpRequests list={mcp} name={name} />
      {state === 'loading' ? <LoadingLine text="Loading attention records…" />
        : state === 'failed' ? <p className="x-gap"><Icon id="finding" /><span>Couldn't load attention</span></p>
        : state === 'empty' ? (
        <p>Nothing needs attention. View Live sessions to continue monitoring. <button type="button" className="x-button" onClick={onShowLive}>Live sessions</button></p>
      ) : <>{queue.map((g) => (
        <section key={g.name} aria-labelledby={`queue-${g.name.replace(/ /g, '-')}`}>
          <h3 id={`queue-${g.name.replace(/ /g, '-')}`}>{g.name}</h3>
          <ul aria-label={g.name} className="x-queue">
            {g.rows.map((r) => (
              <li key={r.id} className="x-record">
                {/* XAIBO-PROD-694 (design §6.2 DD5): one primary button opens the session; described by its Since (review M1) */}
                {onOpen ? <button type="button" className="x-record-main" data-open-id={r.id} aria-describedby={`queue-since-${r.id}`} onClick={() => onOpen(r)}>
                  <RecordHead row={r}><span data-field="agent">{name(r.agent)}</span> · <span data-field="project">Project</span></RecordHead></button>
                  : <p className="x-record-main"><RecordHead row={r}><span data-field="agent">{name(r.agent)}</span> · <span data-field="project">Project</span></RecordHead></p>}
                <p className="x-record-status" data-field="status">
                  <StatusLine status={r.live} lastKnown={!!lastKnown} />
                </p>
                <p data-field="since" id={`queue-since-${r.id}`}>{sinceText(r.live?.since ?? null, now)}</p>
              </li>
            ))}
          </ul>
        </section>
      ))}</>}
      {mission}
    </>
  );
}

function UsageView({ api, tick, name, lastKnown, onOpenIntegration }: { api: UsageApi; tick: number; name: (id: string) => string; lastKnown: string | null; onOpenIntegration?: (key: IntegrationKey, invoker: string) => void }) {
  const now = useNow(1000);
  const [scopes, setScopes] = useState<UsageScope[] | null>(null);
  const [profiles, setProfiles] = useState<UsageProfile[]>([]);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const last = useRef(0);
  const seq = useRef(0);
  const failures = useRef(0); // consecutive failed reads
  const retrying = useRef(false); // the one immediate retry after a first failure is pending
  const [wake, setWake] = useState(0); // XAIBO-PROD-449: bumped by the end of a throttle window or a first failure
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    // Refreshed on open and on new session activity (at most every 5 s): a local service read, never a quota request.
    // An answer is dropped only on unmount or when a newer request was sent (review M1), never by the throttle.
    // XAIBO-PROD-436: a first failure retries at the next tick, once (review M: not while that retry is pending)
    // XAIBO-PROD-449: a throttled refresh wakes when the 5 s window ends; a first failure wakes once for its retry
    if (!usageRefreshDue(last.current, Date.now(), failures.current, retrying.current)) {
      const t = setTimeout(() => setWake((w) => w + 1), usageWakeIn(last.current, Date.now()));
      return () => clearTimeout(t);
    }
    const retry = failures.current === 1 && Date.now() - last.current < 5000;
    last.current = Date.now();
    retrying.current ||= retry;
    const n = ++seq.current;
    const done = () => { if (retry) retrying.current = false; };
    api.usage().then((u) => { done(); failures.current = 0; if (mounted.current && n === seq.current) { setScopes(u.scopes); setProfiles(u.profiles); setFailed(false); } },
      () => {
        done(); failures.current++;
        if (mounted.current && n === seq.current) setFailed(true);
        if (mounted.current && failures.current === 1) setWake((w) => w + 1);
      });
  }, [api, tick, wake]);
  const scopeKey = (s: UsageScope) => JSON.stringify([s.scope, s.agent, s.profile, s.stream]);
  const choice = scopes?.find((s) => scopeKey(s) === selected) ?? scopes?.find((s) => s.scope !== null && s.stream !== null) ?? scopes?.[0];
  return (
    <>
      <h2 id="view-usage-heading" tabIndex={-1}>Usage and history</h2>
      {scopes?.length ? <label className="x-scope-select">Usage scope and window
        <select value={choice ? scopeKey(choice) : ''} onChange={(e) => setSelected(e.target.value)}>
          {scopes.map((s) => <option key={scopeKey(s)} value={scopeKey(s)}>{name(s.agent)} · {visible(s.profile)} · {s.scope === null ? 'Scope unavailable' : `Scope ${s.scope}`} · {usageView(s, now).title}{s.stream ? ` · ${visible(s.stream)}` : ''}</option>)}
        </select>
      </label> : null}
      {/* XAIBO-PROD-438 (D-P4-10): short notices; usage retries on its own at the next tick */}
      {failed && scopes !== null ? <p className="x-gap"><Icon id="finding" /><span>Couldn't refresh usage · showing last known</span></p> : null}
      {failed && scopes === null ? <p className="x-gap"><Icon id="finding" /><span>Couldn't load usage</span></p> : scopes === null ? <LoadingLine text="Loading usage…" />
        : (() => {
          // XAIBO-PROD-587 (PRD §6.9): each block says its sign-in method and leads by it; consumption is never summed with quota
          const blocks = usageBlocks(scopes, profiles), linked = new Set<string>();
          if (!blocks.length) return <p>No usage scopes yet.</p>;
          return blocks.map((b) => {
            const label = blockName(b, name(b.agent));
            const n = b.consumption.length;
            const cons = n ? b.consumption.map((c, i) => ( // review L5: each list its own name
              <ul key={i} className="x-integration-list" aria-label={`Observed consumption, ${label}${n > 1 ? `, ${i + 1} of ${n}` : ''}`}>{consumptionLines(c, b.method).map((l, j) => <li key={j}>{l}</li>)}</ul>
            )) : null;
            const first = b.profileId !== null && !linked.has(b.profileId);
            const link = first && onOpenIntegration && uuid(b.profileId) ? b.profileId : null;
            if (b.profileId !== null) linked.add(b.profileId);
            return (
              <section key={b.key} className="x-scope" aria-label={label}>
                <h3>{label}</h3>
                {b.signIn ? <ul className="x-integration-list x-tone-muted" aria-label={`Sign-in method, ${label}`}>{provenanceLines(b.signIn).map((l, i) => <li key={i}>{visible(l)}</li>)}</ul> /* review M2: source and time */
                  : <p className="x-tone-muted">Sign-in method: {METHOD_TEXT[b.method]}{b.current ? '' : ' (an earlier usage epoch)'}</p>}
                {first && b.limited && !n ? <p className="x-tone-muted">Older requests beyond the read limit are not counted.</p> : null /* review M3 */}
                {b.unverified ? <p className="x-tone-warning">Account scope unverified</p> : null}
                {b.lead === 'consumption' ? cons : null}
                {b.rows.map((s, i) => <ScopeRow key={`${s.stream ?? 'none'}-${i}`} s={s} now={now} api={api} lastKnown={lastKnown} selected={choice !== undefined && scopeKey(choice) === scopeKey(s)} onSelect={() => setSelected(scopeKey(s))} />)}
                {b.lead !== 'consumption' ? cons : null}
                {link ? <div className="x-integration-actions">
                  <button type="button" className="x-btn x-btn-quiet" aria-label={`Change sign-in declaration: ${label}`} onClick={() => onOpenIntegration!({ agent: b.agent, profileId: link }, `Change sign-in declaration: ${label}`)}>Change sign-in declaration</button>
                  <button type="button" className="x-btn x-btn-quiet" aria-label={`Review integration: ${label}`} onClick={() => onOpenIntegration!({ agent: b.agent, profileId: link }, `Review integration: ${label}`)}>Review integration</button>
                </div> : null}
              </section>
            );
          });
        })()}
    </>
  );
}

function ScopeRow({ s, now, api, lastKnown, selected, onSelect }: { s: UsageScope; now: number; api: UsageApi; lastKnown: string | null; selected: boolean; onSelect: () => void }) {
  const v = usageView(s, now, lastKnown);
  const [open, setOpen] = useState(true);
  const button = useRef<HTMLButtonElement>(null);
  const arc = quotaArc(v.percent);
  const reading = <div className="x-gauge-reading">
    <h4>Observed quota · {v.title}</h4>
    <p><strong>{v.title}</strong>: <span data-field="usage-value" className={selected ? 'x-arc-value-text' : undefined}>{v.value}</span>
      {v.aboveScale ? <span> Above displayed scale</span> : null}
    </p>
    {selected && arc !== null ? <svg className="x-arc" viewBox="0 0 260 158" role="img" aria-label={`${v.title} utilization ${v.value}; displayed scale zero to 100 percent`}>
      <path className="x-arc-track" d="M8 130 A122 122 0 0 1 252 130" />
      {arc ? <path className="x-arc-value" d={arc} /> : null}
    </svg> : null}
    {selected && arc !== null ? <p className="x-chart-scale"><span>0%</span><span>100%</span></p> : null}
    {v.reset || v.countdown ? <p>{[v.reset, v.countdown].filter(Boolean).join(' · ')}</p> : null}
    {v.lastKnown ? <p className="x-tone-warning">{v.lastKnown}</p> : null}
    {v.stale ? <p className="x-tone-warning"><span aria-hidden="true">{v.stale}</span><span className="x-sr-only">{v.staleLabel}</span></p> : null}
    {v.plan || v.credits ? <p>{[v.plan, v.credits].filter(Boolean).join(' · ')}</p> : null}
    {v.freshness ? <p className="x-tone-muted">{v.freshness}</p> : null}
    <p className="x-chart-caption">{s.stream ? `Stream ${visible(s.stream)}` : 'Stream unavailable'} · {s.scope === null ? 'Scope unavailable' : `Scope ${s.scope}`} · local stored observation</p>
  </div>;
  return (
    <div className="x-scope-row" data-field="usage">
      {s.scope !== null && s.stream !== null ? <>
        <button ref={button} type="button" className="x-button" aria-expanded={selected && open} onClick={() => { if (selected) setOpen((o) => !o); else { setOpen(true); onSelect(); } }}>Observed history</button>
        <div className={selected && open ? 'x-instruments' : undefined}>
          {selected && open ? <History key={`${s.scope}-${s.stream}`} scope={s.scope} stream={s.stream} api={api} onClose={() => { setOpen(false); button.current?.focus(); }} /> : null}
          {reading}
        </div>
      </> : reading}
    </div>
  );
}

function History({ scope, stream, api, onClose }: { scope: number; stream: string; api: UsageApi; onClose: () => void }) {
  const [bounds] = useState(() => historyBounds(Date.now()));
  const [day, setDay] = useState(bounds.last);
  const [records, setRecords] = useState<UsageRecord[]>([]);
  const [next, setNext] = useState<HistoryCursor | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [rt, rtDo] = useReducer(retryStep, retryIdle); // XAIBO-PROD-438
  const range = dayRange(day);
  const seq = useRef(0);
  const load = (cursor: HistoryCursor | null, retrying = false) => {
    const n = ++seq.current; // review L: an answer for an earlier day or page never lands under the current heading
    if (retrying) rtDo({ type: 'start' });
    setState('loading');
    api.history(scope, stream, range.from, range.to, cursor).then((p) => {
      if (n !== seq.current) return;
      setRecords((r) => (cursor ? [...r, ...p.records] : p.records));
      setNext(p.next);
      setState('ready');
      rtDo({ type: 'ok' });
    }, () => { if (n === seq.current) { setState('failed'); rtDo({ type: 'fail', at: Date.now() }); } }); // prior observations stay visible; Retry below
  };
  // Review L: at a bound the button stays focusable (aria-disabled) so keyboard focus never drops to the body.
  const step = (days: number, blocked: boolean) => () => { if (!blocked) setDay((d) => shiftDay(d, days)); };
  const atFirst = day <= bounds.first, atLast = day >= bounds.last;
  useEffect(() => { setRecords([]); setNext(null); load(null); }, [day]); // reload per day only
  const row = (r: UsageRecord): ReactNode => (
    <li key={r.id}>
      {clock(r.measuredAt)} · {r.usedPercent === null ? 'Utilization unavailable' : `${Math.round(r.usedPercent * 10) / 10}%`}
      {r.windowMinutes === null ? ' · Window unavailable' : ` · ${r.windowMinutes}-minute window`}
      {r.resetsAt !== null ? ` · Resets ${formatTime(r.resetsAt)}` : ' · Reset unavailable'}{r.kind === 'transition' ? ' · Window or reset changed' : ''}
      {r.sourceTimeKnown ? '' : ' · Source time unknown'}
    </li>
  );
  return (
    <div className="x-history" role="region" aria-label={`Observed history ${range.date}`} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <h4>Observed quota history</h4>
      <p aria-live="polite">{range.date}</p>
      <p className="x-chart-caption">Scope {scope} · stream {visible(stream)} · utilization (%) · local stored observations</p>
      <div className="x-views">
        <button type="button" className="x-button" aria-disabled={atFirst} onClick={step(-1, atFirst)}>Previous day</button>
        <button type="button" className="x-button" aria-disabled={atLast} onClick={step(1, atLast)}>Next day</button>
        <IconButton icon="close" label="Close" onClick={onClose} />
      </div>
      <HistoryChart records={records} />
      <div className="x-history-scroll">
        {records.length ? <ul>{records.map(row)}</ul> : state === 'ready' ? <p>No observations yet</p> : null}
        {state === 'loading' && !rt.busy ? <LoadingLine text="Loading observations…" /> : null}
        {state === 'failed' || rt.busy ? <RetryNotice thing="history" retry={rt} onRetry={() => load(next, true)} /> : null}
        {state === 'ready' && next ? <button type="button" className="x-button" onClick={() => load(next)}>Load more</button> : null}
      </div>
    </div>
  );
}

function HistoryChart({ records }: { records: UsageRecord[] }) {
  const g = historyGeometry(records);
  if (!records.length) return null;
  return <>
    <p className="x-chart-caption">Utilization (%) · scale 0–{g.maxPercent}%</p>
    {g.points.length ? <svg className="x-history-chart" viewBox="0 0 560 235" role="img" aria-label={`Observed quota history, ${g.points.length} percentage observations; observation records below. Missing minutes and window changes break the line.`}>
      <path className="x-chart-axis" d="M32 16V208H528" />
      {g.segments.filter((part) => part.length > 1).map((part, i) => {
        const trace = part.map((p) => `${p.x} ${p.y}`).join(' L');
        return <g key={i}><path className="x-chart-area" d={`M${part[0]!.x} 200 L${trace} L${part.at(-1)!.x} 200 Z`} /><path className="x-chart-line" d={`M${trace}`} /></g>;
      })}
      {g.points.map((p) => <circle key={p.record.id} className="x-chart-point" cx={p.x} cy={p.y} r={3} />)}
    </svg> : <p>Utilization unavailable for loaded observations.</p>}
    <p className="x-chart-scale"><span>{clock(g.from)}</span><span>{clock(g.to)}</span></p>
    <p className="x-chart-caption">Loaded range: {formatTime(g.from)} – {formatTime(g.to)}. Displayed scale 0–{g.maxPercent}%; values rounded to one decimal below. Straight joins show sequence only between adjacent observed minutes of the same known window/reset; no measured intermediate values. Missing minutes, unknown source time and transitions break the line and area. {records.length} loaded records.</p>
  </>;
}
