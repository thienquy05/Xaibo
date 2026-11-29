// XAIBO-PROD-656 (V1M-T16a; design §6.14, owner-approved mock 2026-11-29, D-M-23): the Missions area. One-line inventory (search
// on Enter, state on selection), one mission page (header with Plan, PRD, Audit log and Stop while live; four summary values; Needs
// you; Tasks in approved order with expandable facts), temporary read-only text and audit views with Close, and the run strip. Every
// read goes through main (window.xaibo.mission, run ids only) and is re-validated in model.ts; text from the repository or the
// journal renders as React text, never HTML. Approval, Resume, Stop all and the owner actions behind Needs you arrive in T16b..T16d.
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatTime } from '../model.ts';
import { evidenceText, filterItems, STOPPING, taskStateLabel, urgentStop, nameOf, needText, PAGE, parseAudit, parseList, parseSlice, parseTasks, parseView, spendText, stateLabel, STATES,
  type AuditItem, type MissionItem, type MissionView, type TaskItem } from './model.ts';

export type MissionCall = (request: unknown) => Promise<unknown>;
type ListState = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ok'; total: number; next: number | null; items: MissionItem[] };
type ViewState = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ok'; view: MissionView };
type TasksState = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ok'; total: number; next: number | null; items: TaskItem[] };
export type TextName = 'plan' | 'prd' | 'audit';
const POLL_MS = 5000;
const TEXT_SLICES = 4; // design §6.14.7: 16 KiB slices, 4 per open item
const AUDIT_MAX = 150; // three retained 50-record pages

const tone = (s: string) => (s === 'paused' || s === 'stopping' ? ' x-mstate-warn' : s === 'running' || s === 'completed' ? ' x-mstate-ok' : s === 'failed' ? ' x-mstate-bad' : '');
const Chip = ({ state, task }: { state: string; task?: boolean }) => <span className={`x-chip x-mstate${tone(state)}`}>{task ? taskStateLabel(state) : stateLabel(state)}</span>;

export function MissionList(p: { state: ListState; query: string; filter: string; onQuery(q: string): void; onFilter(f: string): void; onOpen(runId: string): void; onMore(): void; onRetry(): void }) {
  const [draft, setDraft] = useState(p.query);
  const s = p.state;
  const shown = s.kind === 'ok' ? filterItems(s.items, p.query, p.filter) : [];
  return (
    <section aria-labelledby="missions-heading">
      <div className="x-mhead"><h1 id="missions-heading" tabIndex={-1}>Missions</h1></div>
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
            <span>Needs you {m.needsYou}</span>
            <span>{m.prepared} PR ready</span>
            <span>{spendText(m.spend, m.state)}</span>
          </li>))}</ul>}
      {s.kind === 'ok' && <p className="x-vlist-end">{`${s.items.length} of ${s.total} missions loaded`}{s.next !== null && <> <button type="button" className="x-btn x-btn-quiet" onClick={p.onMore}>Load more</button></>}</p>}
    </section>
  );
}

function Tasks({ tasks, onMore }: { tasks: TasksState; onMore(): void }) {
  if (tasks.kind === 'loading') return <p className="x-hint">Loading tasks…</p>;
  if (tasks.kind === 'failed') return <p className="x-hint">Tasks unavailable.</p>;
  if (!tasks.items.length) return <p className="x-hint">No approved tasks.</p>;
  return (<>
    <ul className="x-tasks">{tasks.items.map((t) => (
      <li key={t.id} id={`task-${t.id}`}><details className="x-task">
        <summary><span>{t.id}</span><Chip state={t.state} task /><span>{t.role}</span><span>{t.tier}</span>
          <span className={t.evidence === 'current' ? 'x-tone-success' : t.evidence === 'unavailable' ? 'x-tone-muted' : 'x-tone-danger'}>{evidenceText(t.evidence)}</span></summary>
        <div className="x-tbody"><dl>
          <dt>State</dt><dd>{taskStateLabel(t.state)}</dd>
          <dt>Dependencies</dt><dd>{t.deps.length ? t.deps.join(', ') : 'none'}</dd>
          <dt>Evidence</dt><dd>{evidenceText(t.evidence)}</dd>
        </dl></div>
      </details></li>))}</ul>
    {tasks.next !== null && <button type="button" className="x-btn x-btn-quiet" onClick={onMore}>Load more tasks</button>}
  </>);
}

export function MissionPage(p: { view: ViewState; tasks: TasksState; onBack(): void; onOpenView(name: TextName, invoker: HTMLElement): void; onStop(): void; stopNote: string;
  onMoreTasks(): void; onRetry(): void }) {
  const v = p.view.kind === 'ok' ? p.view.view : null;
  const back = <a className="x-back" href="#missions" onClick={(e) => { e.preventDefault(); p.onBack(); }}>← Missions</a>;
  // the same h1 element in every state (same position under the same div), so focus survives the load
  if (!v) return (<section aria-labelledby="mission-heading">{back}
    <div className="x-mhead"><h1 id="mission-heading" tabIndex={-1}>Mission</h1></div>
    {p.view.kind === 'loading' ? <p className="x-hint">Loading mission…</p>
      : <p className="x-row-actions"><span>Mission could not be loaded.</span><button type="button" className="x-btn x-btn-secondary" onClick={p.onRetry}>Retry</button></p>}
  </section>);
  const sp = v.summary.spend;
  const open = (name: TextName) => (e: { currentTarget: HTMLElement }) => p.onOpenView(name, e.currentTarget);
  return (
    <section aria-labelledby="mission-heading">{back}
      <div className="x-mhead">
        <h1 id="mission-heading" tabIndex={-1}>{nameOf(v)}</h1><Chip state={v.state} />
        <button type="button" className="x-btn x-btn-secondary" onClick={open('plan')}>Plan</button>
        <button type="button" className="x-btn x-btn-secondary" onClick={open('prd')}>PRD</button>
        <button type="button" className="x-btn x-btn-secondary" onClick={open('audit')}>Audit log</button>
        <span className="x-spacer" />
        {v.actions.stop && <button type="button" className="x-btn x-btn-stop" aria-label={`Stop ${nameOf(v)} run`} disabled={p.stopNote === STOPPING} onClick={p.onStop}>Stop</button>}
      </div>
      <p className="x-qual" aria-live="polite">{p.stopNote || (v.pauseReason ? `Paused: ${v.pauseReason}` : '')}</p>
      <dl className="x-sum">
        <div><dt>PR ready</dt><dd>{v.summary.prepared}</dd></div>
        <div><dt>Needs you</dt><dd>{v.summary.needsYou}</dd></div>
        <div><dt>Blocked</dt><dd>{v.summary.blocked}</dd></div>
        <div><dt>Spend</dt><dd>{spendText(sp, v.state)}</dd></div>
      </dl>
      <details><summary>Spend details</summary>
        <p className="x-hint">{`Tokens ${sp.tokens.toLocaleString('en-US')}${sp.limitTokens === null ? '' : ` / ${sp.limitTokens.toLocaleString('en-US')}`} · coverage ${sp.coverage} · ${sp.unpriced} ${sp.unpriced === 1 ? 'launch' : 'launches'} without a price · overshoot unavailable · thresholds are not hard budgets`}</p>
      </details>
      <div className="x-block"><h2>Needs you</h2>
        {v.needs.length ? <ul className="x-needs">{v.needs.map((n, i) => { const t = needText(n); return (
          <li key={i}><span>{t.line}</span><span className="x-hint">{t.action}: see the report in the mission folder</span></li>); })}</ul>
          : <p className="x-hint">Nothing needs you.</p>}
        {v.needsTotal > v.needs.length && <p className="x-hint">{`${v.needsTotal - v.needs.length} more not shown`}</p>}
        <details><summary>Run details</summary>
          <p className="x-hint">{`Escalations ${v.details.escalations} · unresolved PR packages ${v.details.packages}`}</p>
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
    <pre className="x-mtext">{parts.map((x) => x.text).join('')}</pre>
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
export function RunStrip(p: { runs: MissionItem[]; notes: Record<string, string>; stale: boolean; onOpen(runId: string): void; onStop(runId: string): void; onDismiss(runId: string): void }) {
  if (!p.runs.length) return null;
  return (
    <div className="x-strip" role="region" aria-label="Running missions">
      {p.stale && <span className="x-hint">Last known</span>}
      {p.runs.map((r) => {
        const note = p.notes[r.runId];
        return (
          <span key={r.runId} className="x-strip-run">
            <span className="x-dot" aria-hidden="true" /><span>{stateLabel(r.state)} · </span>
            <a href={`#mission-${r.runId}`} onClick={(e) => { e.preventDefault(); p.onOpen(r.runId); }}>{nameOf(r)}</a>
            <button type="button" className="x-btn x-btn-stop" aria-label={`Stop ${nameOf(r)} run`} disabled={note === STOPPING} onClick={() => p.onStop(r.runId)}>Stop</button>
            {note && (urgentStop(note) ? <span key="alert" className="x-hint" role="alert">{note}</span> : <span key="note" className="x-hint">{note}</span>)}
            {note && note !== STOPPING && <button type="button" className="x-btn x-btn-quiet" onClick={() => p.onDismiss(r.runId)}>Dismiss</button>}
          </span>);
      })}
    </div>
  );
}

/** The Missions area: inventory, then one mission at a time; Back restores the list, its query/filter and the opened row's focus. */
export function Missions(p: { call: MissionCall | undefined; openRun: string | null; onOpenRun(runId: string | null): void; onStop(runId: string): void; notes: Record<string, string> }) {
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

  const loadList = useCallback((cursor: number | null, prev: MissionItem[]) => {
    if (!call) { setList({ kind: 'failed' }); return; }
    void call({ op: 'list', cursor, limit: PAGE }).then((r) => {
      const l = parseList(r);
      setList(l ? { kind: 'ok', total: l.total, next: l.next, items: [...prev, ...l.items] } : prev.length ? (s) => s : { kind: 'failed' });
    }, () => setList((s) => (s.kind === 'ok' ? s : { kind: 'failed' })));
  }, [call]);
  useEffect(() => { if (runId === null) loadList(null, []); }, [runId, loadList]);

  // security review M1: a reply for another run (Back, then another mission) is dropped, so the page and its Stop name the same run
  const current = useRef<string | null>(null);
  current.current = runId;
  const loadRun = useCallback((id: string, first: boolean): Promise<unknown> => {
    if (!call) { setView({ kind: 'failed' }); setTasks({ kind: 'failed' }); return Promise.resolve(); }
    const mine = () => current.current === id;
    return Promise.all([
      call({ op: 'view', runId: id }).then((r) => { if (!mine()) return; const v = parseView(r); setView((s) => (v ? { kind: 'ok', view: v } : first || s.kind !== 'ok' ? { kind: 'failed' } : s)); },
        () => { if (mine()) setView((s) => (first || s.kind !== 'ok' ? { kind: 'failed' } : s)); }),
      // ponytail: a refresh re-reads the first task page only; later pages refresh on Load more
      call({ op: 'tasks', runId: id, cursor: 0, limit: PAGE }).then((r) => { if (!mine()) return; const t = parseTasks(r);
        setTasks((s) => (t ? (s.kind === 'ok' && s.items.length > t.items.length ? { ...s, items: [...t.items, ...s.items.slice(t.items.length)] } : { kind: 'ok', ...t }) : first || s.kind !== 'ok' ? { kind: 'failed' } : s)); },
      () => { if (mine()) setTasks((s) => (first || s.kind !== 'ok' ? { kind: 'failed' } : s)); }),
    ]);
  }, [call]);
  useEffect(() => {
    if (runId === null) return;
    setView({ kind: 'loading' }); setTasks({ kind: 'loading' }); setReading(null);
    // security review M2: one refresh in flight at a time; a hung service never piles up requests
    let busy = true;
    void loadRun(runId, true).finally(() => { busy = false; });
    const t = setInterval(() => { if (busy) return; busy = true; void loadRun(runId, false).finally(() => { busy = false; }); }, POLL_MS);
    return () => clearInterval(t);
  }, [runId, loadRun]);
  useEffect(() => { requestAnimationFrame(() => document.getElementById(runId === null ? 'missions-heading' : 'mission-heading')?.focus()); }, [runId]);

  const moreTasks = () => {
    if (!call || runId === null || tasks.kind !== 'ok' || tasks.next === null) return;
    const at = tasks.next;
    // code review L: a second click (or a late reply) appends only to the page it asked after
    void call({ op: 'tasks', runId, cursor: at, limit: PAGE }).then((r) => { const t = parseTasks(r); if (t && current.current === runId) setTasks((s) => (s.kind === 'ok' && s.next === at ? { kind: 'ok', total: t.total, next: t.next, items: [...s.items, ...t.items] } : s)); });
  };
  const open = (id: string) => { lastRun.current = id; p.onOpenRun(id); };
  const back = () => {
    p.onOpenRun(null);
    const id = lastRun.current;
    requestAnimationFrame(() => requestAnimationFrame(() => (document.querySelector(`a[data-run="${CSS.escape(id ?? '')}"]`) as HTMLElement | null ?? document.getElementById('missions-heading'))?.focus()));
  };
  const closeView = () => { setReading(null); const el = invoker.current; requestAnimationFrame(() => (el?.isConnected ? el : document.getElementById('mission-heading'))?.focus()); };

  // the page stays mounted (hidden) under a read-only view, so Close returns focus to the very button that opened it
  if (runId !== null) return (<>
    <div hidden={reading !== null && !!call}><MissionPage view={view} tasks={tasks} onBack={back} stopNote={p.notes[runId] ?? ''} onStop={() => p.onStop(runId)} onMoreTasks={moreTasks} onRetry={() => loadRun(runId, true)}
      onOpenView={(name, el) => { invoker.current = el; setReading(name); requestAnimationFrame(() => document.getElementById('mission-view-heading')?.focus()); }} /></div>
    {reading && call && <ReadView call={call} runId={runId} name={reading} mission={view.kind === 'ok' ? nameOf(view.view) : 'Mission'} onClose={closeView} />}
  </>);
  return <MissionList state={list} query={query} filter={filter} onQuery={setQuery} onFilter={setFilter} onOpen={open}
    onMore={() => { if (list.kind === 'ok' && list.next !== null) loadList(list.next, list.items); }} onRetry={() => { setList({ kind: 'loading' }); loadList(null, []); }} />;
}
