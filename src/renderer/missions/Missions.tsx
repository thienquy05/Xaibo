// XAIBO-PROD-656 (V1M-T16a; design §6.14, owner-approved mock 2026-11-29, D-M-23): the Missions area. One-line inventory (search
// on Enter, state on selection), one mission page (header with Plan, PRD, Audit log and Stop while live; four summary values; Needs
// you; Tasks in approved order with expandable facts), temporary read-only text and audit views with Close, and the run strip. Every
// read goes through main (window.xaibo.mission, run ids only) and is re-validated in model.ts; text from the repository or the
// journal renders as React text, never HTML. XAIBO-PROD-657 (V1M-T16b): the approval sheet (Approval.tsx), Resume, Stop all, unique Stop and
// Dismiss names, bidi controls shown in repository text, and the Dashboard's mission attention records. Owner actions behind Needs you: T16c/T16d.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApprovalSheet } from './Approval.tsx';
import { Intake } from './Intake.tsx';
import { needsNotice, parseSetup } from '../settings/MissionSetup.tsx';
import { formatTime, shortTime } from '../model.ts';
import { visibleBlock } from '../text.ts';
import { evidenceShown, evidenceText, filterItems, rowFacts, summaryLine, isLive, leftText, resumeText, runName, stopLabel, STOPPING, taskStateLabel, urgentStop, nameOf, needText, PAGE, parseAudit, parseList, parseSlice, parseTasks, parseView, stateLabel, STATES,
  refreshed, type AuditItem, type MissionItem, type MissionView, type Refreshed, type TaskItem } from './model.ts';

export type MissionCall = (request: unknown) => Promise<unknown>;
type ListState = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ok'; total: number; next: number | null; items: MissionItem[] };
type ViewState = Refreshed<{ view: MissionView }>; // XAIBO-PROD-684 (GM-5 f3): stale + seenAt after a failed refresh
type TaskPage = { total: number; next: number | null; items: TaskItem[] };
type TasksState = Refreshed<TaskPage>;
const lastKnown = (s: { kind: string; seenAt?: number; stale?: boolean }) => (!s.stale ? '' : s.seenAt === undefined ? 'last known' : `last known · as of ${shortTime(s.seenAt, Date.now())}`);
export type TextName = 'plan' | 'prd' | 'audit';
const POLL_MS = 5000;
const TEXT_SLICES = 4; // design §6.14.7: 16 KiB slices, 4 per open item
const AUDIT_MAX = 150; // three retained 50-record pages

const tone = (s: string) => (s === 'paused' || s === 'stopping' ? ' x-mstate-warn' : s === 'running' || s === 'completed' ? ' x-mstate-ok' : s === 'failed' ? ' x-mstate-bad' : '');
const Chip = ({ state, task }: { state: string; task?: boolean }) => <span className={`x-chip x-mstate${tone(state)}`}>{task ? taskStateLabel(state) : stateLabel(state)}</span>;

export function MissionList(p: { state: ListState; query: string; filter: string; onQuery(q: string): void; onFilter(f: string): void; onOpen(runId: string): void; onMore(): void; onRetry(): void;
  setup?: string | null; onOpenSetup?(): void; onNew?(): void }) {
  const [draft, setDraft] = useState(p.query);
  const s = p.state;
  const shown = s.kind === 'ok' ? filterItems(s.items, p.query, p.filter) : [];
  return (
    <section aria-labelledby="missions-heading">
      <div className="x-mhead"><h1 id="missions-heading" tabIndex={-1}>Missions</h1><span className="x-spacer" />
        {p.onNew && <button type="button" className="x-btn x-btn-primary" onClick={p.onNew}>New mission</button>}</div>
      {/* XAIBO-PROD-658 (D-M-23): one line when the setup needs the owner */}
      {needsNotice(p.setup ?? null) && p.onOpenSetup && <p className="x-hint x-setup-note">Setup incomplete · <a href="#settings" onClick={(e) => { e.preventDefault(); p.onOpenSetup!(); }}>Open setup</a></p>}
      <div className="x-mfilters">
        <label>Search<input className="x-input" type="search" value={draft} placeholder="Mission name" onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') p.onQuery(draft); }} onBlur={() => { if (!draft) p.onQuery(''); }} /></label>
        <label>State<select value={p.filter} onChange={(e) => p.onFilter(e.target.value)}>
          <option value="all">All states</option>{STATES.map((st) => <option key={st} value={st}>{stateLabel(st)}</option>)}
        </select></label>
      </div>
      {s.kind === 'loading' ? <p className="x-hint">Loading missions…</p>
        : s.kind === 'failed' ? <p className="x-row-actions"><span>Missions could not be loaded.</span><button type="button" className="x-btn x-btn-secondary" onClick={p.onRetry}>Retry</button></p>
        : !s.items.length ? <p className="x-hint">No missions yet.</p>
        : !shown.length ? <p className="x-hint">No missions match this search.</p>
        : <ul className="x-mlist">{shown.map((m) => (
          <li key={m.runId} className="x-mrow">
            <a href={`#mission-${m.runId}`} data-run={m.runId} onClick={(e) => { e.preventDefault(); p.onOpen(m.runId); }}>{nameOf(m)}</a>
            <Chip state={m.state} />
            {rowFacts(m).map((f) => <span key={f}>{f}</span>)}{/* XAIBO-PROD-696: no zero columns */}
          </li>))}</ul>}
      {s.kind === 'ok' && s.next !== null && <p className="x-vlist-end">{`${s.items.length} of ${s.total} missions loaded`} <button type="button" className="x-btn x-btn-quiet" onClick={p.onMore}>Load more</button></p>}
    </section>
  );
}

function Tasks({ tasks, onMore }: { tasks: TasksState; onMore(): void }) {
  if (tasks.kind === 'loading') return <p className="x-hint">Loading tasks…</p>;
  if (tasks.kind === 'failed') return <p className="x-hint">Tasks unavailable.</p>;
  const lk = lastKnown(tasks), old = lk && <p className="x-hint">{`Tasks: ${lk}`}</p>;
  if (!tasks.items.length) return <>{old}<p className="x-hint">No approved tasks.</p></>;
  return (<>{old}
    <ul className="x-tasks">{tasks.items.map((t) => (
      <li key={t.id} id={`task-${t.id}`}><details className="x-task">
        <summary><span>{t.id}</span><Chip state={t.state} task /><span>{t.role}</span><span>{t.tier}</span>
          {evidenceShown(t) && <span className={t.evidence === 'current' ? 'x-tone-success' : t.evidence === 'unavailable' ? 'x-tone-muted' : 'x-tone-danger'}>{evidenceText(t.evidence)}</span>}</summary>
        <div className="x-tbody"><dl>
          <dt>State</dt><dd>{taskStateLabel(t.state)}</dd>
          <dt>Dependencies</dt><dd>{t.deps.length ? t.deps.join(', ') : 'none'}</dd>
          {evidenceShown(t) && <><dt>Evidence</dt><dd>{evidenceText(t.evidence)}</dd></>}
        </dl></div>
      </details></li>))}</ul>
    {tasks.next !== null && <button type="button" className="x-btn x-btn-quiet" onClick={onMore}>Load more tasks</button>}
  </>);
}

export function MissionPage(p: { view: ViewState; tasks: TasksState; onBack(): void; onOpenView(name: TextName, invoker: HTMLElement): void; onStop(): void; stopNote: string;
  onMoreTasks(): void; onRetry(): void; stopName?: string; note?: string; busy?: boolean; onReview?(invoker: HTMLElement): void; onResume?(): void; backTo?: 'Dashboard' | null }) {
  const v = p.view.kind === 'ok' ? p.view.view : null;
  const back = <a className="x-back" href={p.backTo ? '#dashboard' : '#missions'} onClick={(e) => { e.preventDefault(); p.onBack(); }}>{p.backTo ? 'Return to Dashboard' : '← Missions'}</a>;
  // the same h1 element in every state (same position under the same div), so focus survives the load
  if (!v) return (<section aria-labelledby="mission-heading">{back}
    <div className="x-mhead"><h1 id="mission-heading" tabIndex={-1}>Mission</h1></div>
    {p.view.kind === 'loading' ? <p className="x-hint">Loading mission…</p>
      : <p className="x-row-actions"><span>Mission could not be loaded.</span><button type="button" className="x-btn x-btn-secondary" onClick={p.onRetry}>Retry</button></p>}
  </section>);
  const sp = v.summary.spend;
  const known = lastKnown(p.view), old = known && 'L' + known.slice(1); // GM-5 f3: stale facts say so
  const open = (name: TextName) => (e: { currentTarget: HTMLElement }) => p.onOpenView(name, e.currentTarget);
  return (
    <section aria-labelledby="mission-heading">{back}
      <div className="x-mhead">
        <h1 id="mission-heading" tabIndex={-1}>{nameOf(v)}</h1><Chip state={v.state} />
        {/* XAIBO-PROD-696 (DD5): compact domain controls; Review approval stays the one filled action */}
        <button type="button" className="x-btn x-btn-quiet" onClick={open('plan')}>Plan</button>
        <button type="button" className="x-btn x-btn-quiet" onClick={open('prd')}>PRD</button>
        <button type="button" className="x-btn x-btn-quiet" onClick={open('audit')}>Audit log</button>
        {v.actions.approve && <button type="button" className="x-btn x-btn-primary" onClick={(e) => p.onReview?.(e.currentTarget)}>Review approval</button>}
        {v.actions.resume && <button type="button" className="x-btn x-btn-secondary" disabled={p.busy} onClick={p.onResume}>Resume</button>}
        <span className="x-spacer" />
        {v.actions.stop && <button type="button" className="x-btn x-btn-stop" aria-label={p.stopName ?? `Stop ${nameOf(v)} run`} disabled={p.stopNote === STOPPING} onClick={p.onStop}>Stop</button>}
      </div>
      <p className="x-qual" aria-live="polite">{[p.stopNote || p.note || (v.pauseReason ? `Paused: ${v.pauseReason}` : ''), old].filter(Boolean).join(' · ')}</p>
      {(old || lastKnown(p.tasks) || p.tasks.kind === 'failed') && <p className="x-row-actions"><button type="button" className="x-btn x-btn-secondary" onClick={p.onRetry}>Retry</button></p>}
      {/* XAIBO-PROD-696 (design §6.14 DD5): one summary line, no tiles of zeros; Not started once before a run */}
      <p className="x-msum" data-field="mission-summary">{summaryLine(v, p.tasks.kind === 'loading' || p.tasks.kind === 'failed' ? null : p.tasks.total)}</p>
      {v.state !== 'draft' && <details><summary>Spend details</summary>
        <p className="x-hint">{`Tokens ${sp.tokenCoverage === 'full' ? '' : 'at least '}${sp.tokens.toLocaleString('en-US')}${sp.limitTokens === null ? '' : ` / ${sp.limitTokens.toLocaleString('en-US')}`} · coverage ${sp.coverage} · ${sp.unpriced} ${sp.unpriced === 1 ? 'launch' : 'launches'} without a price · overshoot unavailable · thresholds are not hard budgets`}</p>
      </details>}
      <div className="x-block"><h2 id="mission-needs-heading" tabIndex={-1}>Needs you</h2>
        {v.needs.length ? <ul className="x-needs">{v.needs.map((n, i) => { const t = needText(n); return (
          <li key={i}><span>{t.line}</span><span className="x-hint">{t.action}: see the report in the mission folder</span></li>); })}</ul>
          : <p className="x-hint">Nothing needs you.</p>}
        {v.needsTotal > v.needs.length && <p className="x-hint">{`${v.needsTotal - v.needs.length} more not shown`}</p>}
        <details><summary>Run details</summary>
          <p className="x-hint">{`PR ready ${v.summary.prepared} · Needs you ${v.summary.needsYou} · Blocked ${v.summary.blocked} · Escalations ${v.details.escalations} · unresolved PR packages ${v.details.packages}`
            + (v.details.branches ? ` · ${v.details.branches} integration ${v.details.branches === 1 ? 'branch' : 'branches'} no longer used (listed in the report)` : '')}</p>
        </details>
      </div>
      <div className="x-block"><h2>Tasks</h2><Tasks tasks={p.tasks} onMore={p.onMoreTasks} /></div>
    </section>
  );
}

function TextBlock({ call, runId, name, title }: { call: MissionCall; runId: string; name: 'plan' | 'prd' | 'tasks'; title: string }) {
  const [parts, setParts] = useState<{ text: string; next: number | null }[] | 'loading' | 'failed'>('loading');
  const load = useCallback((offset: number, prev: { text: string; next: number | null }[]) =>
    call({ op: 'artifact', runId, name, offset }).then((r) => { const s = parseSlice(r); setParts(s ? [...prev, { text: s.text, next: s.next }] : prev.length ? prev : 'failed'); }, () => setParts(prev.length ? prev : 'failed')), [call, runId, name]);
  useEffect(() => { void load(0, []); }, [load]);
  if (parts === 'loading') return <p className="x-hint">Loading {title}…</p>;
  if (parts === 'failed') return <p className="x-hint">{title} unavailable.</p>;
  const next = parts.at(-1)!.next;
  return (<>
    <pre className="x-mtext">{visibleBlock(parts.map((x) => x.text).join(''))}</pre>
    {next !== null && (parts.length < TEXT_SLICES ? <button type="button" className="x-btn x-btn-quiet" onClick={() => void load(next, parts)}>Load more</button>
      : <p className="x-hint">Showing the first {parts.length * 16} KiB.</p>)}
  </>);
}

function AuditView({ call, runId }: { call: MissionCall; runId: string }) {
  const [rows, setRows] = useState<{ items: AuditItem[]; next: number | null; moreFailed?: boolean } | 'loading' | 'failed'>('loading');
  // code review M3: a failed later page keeps its cursor and says so; it never reads as the end of the log
  const load = useCallback((after: number | null, prev: AuditItem[]) => call({ op: 'audit', runId, after, limit: PAGE }).then((r) => {
    const a = parseAudit(r);
    setRows(a ? { items: [...prev, ...a.items], next: a.next } : prev.length ? { items: prev, next: after, moreFailed: true } : 'failed');
  }, () => setRows(prev.length ? { items: prev, next: after, moreFailed: true } : 'failed')), [call, runId]);
  useEffect(() => { void load(null, []); }, [load]);
  if (rows === 'loading') return <p className="x-hint">Loading audit log…</p>;
  if (rows === 'failed') return <p className="x-hint">Audit log unavailable.</p>;
  if (!rows.items.length) return <p className="x-hint">No audit events.</p>;
  return (<>
    <table className="x-audit"><thead><tr><th scope="col">Time</th><th scope="col">Event</th><th scope="col">Subject</th><th scope="col">Change</th><th scope="col">By</th></tr></thead>
      <tbody>{rows.items.map((e) => <tr key={e.seq}><td>{formatTime(e.at)}</td><td>{e.kind ?? 'other'}</td><td>{e.subject}</td><td>{e.from || e.to ? `${e.from ?? '—'} → ${e.to ?? '—'}` : '—'}</td><td>{e.actor ?? '—'}</td></tr>)}</tbody></table>
    {rows.moreFailed && <p className="x-hint">More events unavailable.</p>}
    {rows.next !== null && (rows.items.length < AUDIT_MAX ? <button type="button" className="x-btn x-btn-quiet" onClick={() => void load(rows.next, rows.items)}>Load more</button>
      : <p className="x-hint">Showing the first {AUDIT_MAX} events.</p>)}
  </>);
}

function ReadView({ call, runId, name, mission, onClose }: { call: MissionCall; runId: string; name: TextName; mission: string; onClose(): void }) {
  const title = name === 'plan' ? 'Plan' : name === 'prd' ? 'PRD' : 'Audit log';
  return (
    <section aria-labelledby="mission-view-heading" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div className="x-mhead"><h1 id="mission-view-heading" tabIndex={-1}>{`${title} · ${mission}`}</h1><span className="x-spacer" />
        <button type="button" className="x-btn x-btn-secondary" onClick={onClose}>Close</button></div>
      <p className="x-qual">{name === 'audit' ? 'Read-only: journal events, without details.' : 'Read-only: the approved version.'}</p>
      <div className="x-block">
        {name === 'audit' ? <AuditView call={call} runId={runId} />
          : name === 'prd' ? <TextBlock call={call} runId={runId} name="prd" title="PRD" />
          : <><TextBlock call={call} runId={runId} name="plan" title="plan.md" /><h2>tasks.json</h2><TextBlock call={call} runId={runId} name="tasks" title="tasks.json" /></>}
      </div>
    </section>
  );
}

/** Reviews: the last known runs stay (with a qualifier) while list reads fail, so Stop stays reachable; Stop is disabled while one is
 *  in flight; a final result stays until Dismiss (the run may already have left the live states); urgent results mount a fresh alert. */
/** XAIBO-PROD-657: Stop only for runs that may still hold authority (a run kept for its result shows the result and Dismiss); names from
 *  the same peer list as the page's Stop; Stop all with two or more live runs. */
export function RunStrip(p: { runs: MissionItem[]; peers?: MissionItem[]; notes: Record<string, string>; stale: boolean; seenAt?: number; onOpen(runId: string): void; onStop(runId: string): void; onDismiss(runId: string): void; onStopAll?(): void }) {
  // XAIBO-PROD-678 (V1M-T17f6, design §6.14.3): time left, re-rendered once a second while a fresh live run has an end; not a live region.
  // Stale data shows the last known end and when it was read instead (no countdown from old data).
  const [now, setNow] = useState(() => Date.now());
  const timed = !p.stale && p.runs.some((r) => isLive(r.state) && r.endsAt !== null);
  useEffect(() => { if (!timed) return undefined; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [timed]);
  // code review 4: a Stop or Stop all that is disabled or removed under focus hands focus to its run's next control or name, else the
  // first run's name, else the area heading (design §6.14.5: restore focus to surviving mission status)
  const host = useRef<HTMLDivElement>(null);
  const lastRun = useRef<string | null>(null);
  useEffect(() => {
    const a = document.activeElement, id = lastRun.current;
    if ((a && a !== document.body) || id === null) return;
    lastRun.current = null;
    const row = host.current?.querySelector<HTMLElement>(`.x-strip-run[data-run="${CSS.escape(id)}"]`);
    (row?.querySelector<HTMLElement>('button:not(:disabled)') ?? row?.querySelector<HTMLElement>('a') ?? host.current?.querySelector<HTMLElement>('.x-strip-run a')
      ?? document.querySelector<HTMLElement>('main h1'))?.focus();
  });
  if (!p.runs.length) return null;
  const peers = p.peers ?? p.runs;
  const live = p.runs.filter((r) => isLive(r.state));
  return (
    <div ref={host} className="x-strip" role="region" aria-label="Running missions"
      onFocus={(e) => { lastRun.current = (e.target as HTMLElement).closest<HTMLElement>('.x-strip-run')?.dataset.run ?? ''; }}
      // re-review N1: only a control disabled or removed under focus hands it on; any other blur forgets the run (never a later jump to Stop).
      // Decided after the commit: Chromium blurs a removed button while it is still connected
      onBlur={(e) => {
        if (e.relatedTarget) { lastRun.current = null; return; }
        const t = e.target as Element & { disabled?: boolean };
        queueMicrotask(() => { if (t.isConnected && !t.disabled) lastRun.current = null; });
      }}>
      {p.stale && <span className="x-hint">Last known</span>}
      {p.runs.map((r) => {
        const note = p.notes[r.runId];
        return (
          <span key={r.runId} className="x-strip-run" data-run={r.runId}>
            <span className="x-dot" aria-hidden="true" /><span>{stateLabel(r.state)} · </span>
            <a href={`#mission-${r.runId}`} onClick={(e) => { e.preventDefault(); p.onOpen(r.runId); }}>{nameOf(r)}</a>
            {isLive(r.state) && r.endsAt !== null && <span>{p.stale ? ` · ends ${shortTime(r.endsAt, now)}${p.seenAt ? ` (as of ${shortTime(p.seenAt, now)})` : ''}` : ` · ${leftText(r.endsAt, now)}`}</span>}
            {isLive(r.state) && <button type="button" className="x-btn x-btn-stop" aria-label={stopLabel(r, peers)} disabled={note === STOPPING} onClick={() => p.onStop(r.runId)}>Stop</button>}
            {note && (urgentStop(note) ? <span key="alert" className="x-hint" role="alert">{note}</span> : <span key="note" className="x-hint">{note}</span>)}
            {note && note !== STOPPING && <button type="button" className="x-btn x-btn-quiet" aria-label={`Dismiss Stop result for ${runName(r, peers)}`} onClick={() => p.onDismiss(r.runId)}>Dismiss</button>}
          </span>);
      })}
      {live.length >= 2 && p.onStopAll && <button type="button" className="x-btn x-btn-stop" aria-label="Stop all mission runs" disabled={live.every((r) => p.notes[r.runId] === STOPPING)} onClick={p.onStopAll}>Stop all</button>}
    </div>
  );
}

/** XAIBO-PROD-657 (design §6.14.3, DD3-01): the Dashboard attention records for missions: one per run that needs the owner, its count a
 *  service total, opening the mission's Needs you. ponytail: from the strip's first-page read (newest 50 runs); older runs show on their page. */
export function MissionAttention(p: { items: MissionItem[]; stale: boolean; onOpen(runId: string, label: string): void }) {
  const need = p.items.filter((i) => i.needsYou > 0);
  if (!need.length) return null;
  return (
    <section aria-labelledby="queue-missions">
      <h3 id="queue-missions">{p.stale ? 'Last known mission decisions' : 'Mission decisions'}</h3>
      <ul aria-label="Mission decisions" className="x-needs">{need.map((m) => {
        const name = runName(m, p.items), label = `Open Needs you for ${name}`;
        return <li key={m.runId}><span>{`${name} · Needs you ${m.needsYou}`}</span><button type="button" className="x-btn x-btn-secondary" aria-label={label} onClick={() => p.onOpen(m.runId, label)}>Open Needs you</button></li>;
      })}</ul>
    </section>
  );
}

/** The Missions area: inventory, then one mission at a time; Back restores the list, its query/filter and the opened row's focus. */
export function Missions(p: { call: MissionCall | undefined; openRun: string | null; onOpenRun(runId: string | null): void; onStop(runId: string): void; notes: Record<string, string>;
  peers?: MissionItem[]; anchor?: 'needs' | null; backTo?: 'Dashboard' | null; onReturn?(): void; onOpenSetup?(): void }) {
  const call = p.call;
  const [list, setList] = useState<ListState>({ kind: 'loading' });
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [view, setView] = useState<ViewState>({ kind: 'loading' });
  const [tasks, setTasks] = useState<TasksState>({ kind: 'loading' });
  const [reading, setReading] = useState<TextName | null>(null);
  const invoker = useRef<HTMLElement | null>(null);
  const lastRun = useRef<string | null>(null);
  const runId = p.openRun;
  // XAIBO-PROD-657: the approval sheet and its invoker, the page's own note (approve/resume outcomes) and Resume in flight
  const [sheet, setSheet] = useState(false);
  const sheetInvoker = useRef<HTMLElement | null>(null);
  const [pageNote, setPageNote] = useState('');
  const [resumeBusy, setResumeBusy] = useState(false);
  const anchored = useRef<string | null>(null);

  const loadList = useCallback((cursor: number | null, prev: MissionItem[]) => {
    if (!call) { setList({ kind: 'failed' }); return; }
    void call({ op: 'list', cursor, limit: PAGE }).then((r) => {
      const l = parseList(r);
      setList(l ? { kind: 'ok', total: l.total, next: l.next, items: [...prev, ...l.items] } : prev.length ? (s) => s : { kind: 'failed' });
    }, () => setList((s) => (s.kind === 'ok' ? s : { kind: 'failed' })));
  }, [call]);
  useEffect(() => { if (runId === null) loadList(null, []); }, [runId, loadList]);
  // XAIBO-PROD-658: the setup notice; ponytail: one status read per list mount (it hashes the installed files in main)
  const [setup, setSetup] = useState<string | null>(null);
  const [intake, setIntake] = useState(false); // XAIBO-PROD-659: the New mission flow (one intake at a time, held by the service)
  useEffect(() => { if (runId !== null || !call) return; void call({ op: 'missionSetup' }).then((r) => setSetup(parseSetup(r)?.state ?? null), () => setSetup(null)); }, [runId, call]);

  // security review M1: a reply for another run (Back, then another mission) is dropped, so the page and its Stop name the same run
  const current = useRef<string | null>(null);
  current.current = runId;
  const loadRun = useCallback((id: string, first: boolean): Promise<unknown> => {
    if (!call) { setView({ kind: 'failed' }); setTasks({ kind: 'failed' }); return Promise.resolve(); }
    const mine = () => current.current === id;
    return Promise.all([
      call({ op: 'view', runId: id }).then((r) => { if (!mine()) return; const v = parseView(r); setView((s) => refreshed<{ view: MissionView }>(s, v ? { view: v } : null, first, Date.now())); },
        () => { if (mine()) setView((s) => refreshed<{ view: MissionView }>(s, null, first, Date.now())); }),
      // ponytail: a refresh re-reads the first task page only; later pages refresh on Load more
      call({ op: 'tasks', runId: id, cursor: 0, limit: PAGE }).then((r) => { if (!mine()) return; const t = parseTasks(r);
        setTasks((s) => refreshed<TaskPage>(s, t ? (s.kind === 'ok' && s.items.length > t.items.length ? { total: s.total, next: s.next, items: [...t.items, ...s.items.slice(t.items.length)] } : t) : null, first, Date.now())); },
      () => { if (mine()) setTasks((s) => refreshed<TaskPage>(s, null, first, Date.now())); }),
    ]);
  }, [call]);
  // T16a re-review L (design review 11): reset before paint, so the previous run's page never shows for a frame
  useLayoutEffect(() => {
    anchored.current = null;
    if (runId === null) return;
    setView({ kind: 'loading' }); setTasks({ kind: 'loading' }); setReading(null); setSheet(false); setPageNote('');
    setIntake(false); // T16d code review 5: a run page opened from the strip ends the New mission flow (its intake is closed on unmount)
    // security review M2: one refresh in flight at a time; a hung service never piles up requests
    let busy = true;
    void loadRun(runId, true).finally(() => { busy = false; });
    const t = setInterval(() => { if (busy) return; busy = true; void loadRun(runId, false).finally(() => { busy = false; }); }, POLL_MS);
    return () => clearInterval(t);
  }, [runId, loadRun]);
  useEffect(() => { requestAnimationFrame(() => document.getElementById(runId === null ? 'missions-heading' : 'mission-heading')?.focus()); }, [runId]);
  // DD3-01: opened from a Dashboard attention record, focus lands on Needs you once the page has read the run (once per opening)
  useEffect(() => {
    if (p.anchor !== 'needs' || runId === null || view.kind !== 'ok' || anchored.current === runId) return;
    anchored.current = runId;
    requestAnimationFrame(() => document.getElementById('mission-needs-heading')?.focus());
  }, [p.anchor, runId, view]);

  const moreTasks = () => {
    if (!call || runId === null || tasks.kind !== 'ok' || tasks.next === null) return;
    const at = tasks.next;
    // code review L: a second click (or a late reply) appends only to the page it asked after
    void call({ op: 'tasks', runId, cursor: at, limit: PAGE }).then((r) => { const t = parseTasks(r); if (t && current.current === runId) setTasks((s) => (s.kind === 'ok' && s.next === at ? { ...s, total: t.total, next: t.next, items: [...s.items, ...t.items] } : s)); }); // GM-5 review 2: stale/seenAt kept
  };
  const open = (id: string) => { lastRun.current = id; p.onOpenRun(id); };
  const back = () => {
    if (p.backTo && p.onReturn) { p.onReturn(); return; }
    p.onOpenRun(null);
    const id = lastRun.current;
    requestAnimationFrame(() => requestAnimationFrame(() => (document.querySelector(`a[data-run="${CSS.escape(id ?? '')}"]`) as HTMLElement | null ?? document.getElementById('missions-heading'))?.focus()));
  };
  const resume = () => {
    if (!call || runId === null || resumeBusy) return;
    setResumeBusy(true);
    void call({ op: 'resume', runId }).then(resumeText, () => 'Resume result unavailable.')
      .then((t) => { if (current.current === runId) { setPageNote(t); void loadRun(runId, false); } }).finally(() => setResumeBusy(false));
  };
  const checkRun = (id: string) => (call ? call({ op: 'view', runId: id }).then((r) => {
    const v = parseView(r);
    if (v && current.current === id) setView((s) => refreshed<{ view: MissionView }>(s, { view: v }, false, Date.now())); // GM-5 review 2: seenAt set
    return v?.state ?? null;
  }, () => null) : Promise.resolve(null));
  const closeSheet = (note: string, gone: boolean) => {
    setSheet(false);
    if (note) setPageNote(note);
    const el = sheetInvoker.current, id = runId;
    if (id !== null) void loadRun(id, false);
    // code review 6: a run that left draft loses its Review approval button: focus the page heading, which stays
    requestAnimationFrame(() => (el?.isConnected && !gone ? el : document.getElementById('mission-heading'))?.focus());
  };
  const closeView = () => { setReading(null); const el = invoker.current; requestAnimationFrame(() => (el?.isConnected ? el : document.getElementById('mission-heading'))?.focus()); };

  // the page stays mounted (hidden) under a read-only view, so Close returns focus to the very button that opened it
  if (runId !== null) return (<>
    <div hidden={reading !== null && !!call}><MissionPage view={view} tasks={tasks} onBack={back} stopNote={p.notes[runId] ?? ''} onStop={() => p.onStop(runId)} onMoreTasks={moreTasks} onRetry={() => void loadRun(runId, false).then(() => requestAnimationFrame(() => { if (document.activeElement === document.body) document.getElementById('mission-heading')?.focus(); }))}
      stopName={view.kind === 'ok' ? stopLabel({ runId, slug: view.view.slug }, p.peers ?? []) : undefined} note={pageNote} busy={resumeBusy} onResume={resume} backTo={p.backTo ?? null}
      onReview={(el) => { sheetInvoker.current = el; setPageNote(''); setSheet(true); }}
      onOpenView={(name, el) => { invoker.current = el; setReading(name); requestAnimationFrame(() => document.getElementById('mission-view-heading')?.focus()); }} /></div>
    {reading && call && <ReadView call={call} runId={runId} name={reading} mission={view.kind === 'ok' ? nameOf(view.view) : 'Mission'} onClose={closeView} />}
    {sheet && call && view.kind === 'ok' && <ApprovalSheet call={call} runId={runId} name={nameOf(view.view)} state={view.view.state} onClose={closeSheet} onCheck={() => checkRun(runId)} />}
  </>);
  if (intake && call) return <Intake call={call} onBack={() => { setIntake(false); loadList(null, []); }} onOpenRun={(id) => { setIntake(false); open(id); }} />;
  return <MissionList state={list} query={query} filter={filter} onQuery={setQuery} onFilter={setFilter} onOpen={open} setup={setup} onOpenSetup={p.onOpenSetup}
    onNew={call ? () => setIntake(true) : undefined}
    onMore={() => { if (list.kind === 'ok' && list.next !== null) loadList(list.next, list.items); }} onRetry={() => { setList({ kind: 'loading' }); loadList(null, []); }} />;
}
