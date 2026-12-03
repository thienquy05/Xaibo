// XAIBO-PROD-529 (P5-T18 part 3a; design §6.4; look D-P5-09): the Session list pane as a history browser. Mode group
// (All sessions, Live, Archived, Trash; roving focus, manual activation), search with Apply, Filters (agent) and
// Projects and folders (map groups on demand) above a paged record list. Rows keep the compact record and add the
// history lines; snippets are text runs with the terms emphasized. Every transcript-derived string is a React text node
// through visible() (EC-55). Logic lives in browse.ts.
// XAIBO-PROD-532 (P5-T18 part 3b-3; design §6.4, §5.1, §5.4): each record outside Trash has More actions (Pin, Archive,
// Keep, Move to Trash) from the session's fresh history row; outcomes are polite and in words; Move to Trash shows the
// Undo notice. Logic lives in actions.ts.
// XAIBO-PROD-535 (P5-T18 part 3b-6; design §5.4): Move to… opens the Move dialog; a moved record is placed back (or
// leaves a map-group view it no longer belongs to) and takes focus, else the results heading with View moved session.
import { useEffect, useRef, useState } from 'react';
import { CWD_FILTER_MAX, HISTORY_STATES, QUERY_MAX, type AgentStatus, type HistoryFilter, type HistoryKey, type HistoryRow, type MapGroup, type MapNode, type OverlayOp, type OverlayResult, type PurgeResult, type SearchKey,
  type SessionRow, type SuppressedRow } from '../../shared/ipc.ts';
import { Menu, type MenuEntry } from '../components/Menu.tsx';
import { VirtualList } from '../components/VirtualList.tsx';
import { Title } from '../SessionList.tsx';
import { day, findingBadges, formatTime, PAGE, recordLabel } from '../model.ts';
import { StatusPill, Icon } from '../status/StatusBadge.tsx';
import { OwnershipBadge } from '../status/Ownership.tsx';
import { ownershipOf } from '../status/ownership-view.ts';
import { useTerminalList } from '../terminal/terminal-list.ts';
import { useOwnedList } from '../owned/owned-list.ts'; // XAIBO-PROD-709
import { useAcpList } from '../owned/acp-list.ts'; // XAIBO-PROD-710
import { visible } from '../text.ts';
import { compactStatus, type SessionChanges } from '../workspace/view.ts';
import { canLoadMore, capped, COVERAGE, emptyShown, focusLost, incompleteAfter, incompleteNote, emphasis, failureNote, dayRange, filterOf, filterSummary, freshList, groupLabel, initialQuery, STATE_LABEL, isPlain, listTexts, mergeLive, mergeRows,
  folderLabel, LIST_MENU_MODES, lastKnownRows, refill, rowLines, SEARCH_SETTLE_MS, SEGMENTS, startLoad, type BrowseRow, type ListState, type LiveState, type Mode, type Query } from './browse.ts';
import { doneText, errorText, goneUndo, menuClosed, menuItems, NOTICE, opOf, place, trashed, undoFocus, undoLabel, undone, type Shared, type Toggle, type Undo } from './actions.ts';
import { MoveDialog, type MoveApi, type MoveOutcome, type MoveTarget } from './MoveDialog.tsx';
import { moveFocus } from './move.ts';
import { SuppressedList, type Gone, type SuppressedApi } from './SuppressedList.tsx';
import { PurgeDialog, type PurgeTarget } from './PurgeDialog.tsx';
import { neighbourId } from './trash.ts';
import { holdsSessions } from '../agent-map/tree.ts';
import { nextFocus } from '../components/virtual-list-model.ts';
import { IconButton } from '../components/IconButton.tsx';

export interface BrowseApi extends MoveApi, SuppressedApi {
  history(filter: HistoryFilter, cursor: HistoryKey | null, limit: number): Promise<{ rows: HistoryRow[]; next: HistoryKey | null }>;
  search(query: string, filter: HistoryFilter, cursor: SearchKey | null, limit: number): Promise<{ hits: { row: HistoryRow; snippet: string }[]; next: SearchKey | null; failed?: true; capped?: true }>;
  mapGroups(parent: MapGroup | null, cursor: MapGroup | null, limit: number): Promise<{ groups: MapNode[]; next: MapGroup | null }>;
  /** XAIBO-PROD-532: an overlay op, and one session's fresh history row (null = gone; throws when unavailable). */
  overlay(op: OverlayOp): Promise<OverlayResult>;
  historyRow(session: number): Promise<HistoryRow | null>;
  /** XAIBO-PROD-534: purge one session (after the confirmation). */
  purge(session: number): Promise<PurgeResult>;
}
const MENU = 'session-row-menu';
const LIST_MENU = 'session-list-menu'; // XAIBO-PROD-693 (design §6.4 DD5): Trash and Suppressed
/** The Dashboard's live set as Live mode shows it. */
export type LiveRows = LiveState & { rows: SessionRow[] };

const keyOf = (r: BrowseRow) => r.id;
const sameGroup = (a: MapGroup | null, b: MapGroup | null) => JSON.stringify(a) === JSON.stringify(b);

function Row({ row, open, lastKnown, search, snippet, onOpen, onMore, trash }: {
  row: BrowseRow; open: boolean; lastKnown: boolean; search: string; snippet: string | undefined; onOpen: (r: HistoryRow) => void;
  /** More actions (null for a Trash row: Restore and Purge instead), with its button (the Move dialog's trigger). */
  onMore: ((r: BrowseRow, trigger: HTMLElement) => void) | null;
  /** XAIBO-PROD-534: a Trash row's Restore and Purge (null elsewhere). */
  trash: { restore: (r: BrowseRow) => void; purge: (r: BrowseRow, trigger: HTMLElement) => void } | null;
}) {
  const terms = useTerminalList(); // XAIBO-PROD-705
  const owned = useOwnedList(); // XAIBO-PROD-709: Owned controls channels (ownership by agent, profile, native id)
  const acp = useAcpList(); // XAIBO-PROD-710: Agent protocol channels (by stored session, or agent, profile, native id)
  const status = compactStatus(row.live);
  const lines = rowLines(row);
  return (
    <div className="x-srow-wrap">
    <button type="button" className="x-srow" data-row={row.id} aria-current={open || undefined} onClick={() => onOpen(row)}>
      <span className="x-s-title" data-field="title">
        {row.pinned ? <span className="x-pin"><Icon id="pin" /><span className="x-sr-only">Pinned: </span></span> : null}<Title row={row} />
      </span>
      <span className="x-s-meta">
        {/* XAIBO-PROD-693 (DD5-04): agent · folder label; the full path is in the open session's Details */}
        <span data-field="agent">{visible(row.agent)} · <span data-field="folder">{visible(folderLabel(row.cwd))}</span></span>
        <span data-field="status">{lastKnown ? 'Last known: ' : null}<StatusPill p={status} />{status.rest ? ` · ${status.rest}` : null}
          {findingBadges(row.live).map((t) => <span key={t} className="x-tone-warning"> · {t}</span>)}</span>
        <span data-field="activity">{formatTime(row.lastActivity)}</span>
        <OwnershipBadge kind={ownershipOf(row, terms, owned, acp)} />
      </span>
      {snippet !== undefined ? (
        <span className="x-snippet" data-field="snippet">
          {emphasis(visible(snippet), search).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
        </span>
      ) : null}
      {lines.length ? (
        <span className="x-flags" data-field="history">
          {lines.map((l) => <span key={l.text} className={l.tone ? `x-tone-${l.tone}` : undefined}>{l.text}</span>)}
        </span>
      ) : null}
    </button>
    {onMore ? (
      <IconButton icon="more" label={`More actions for ${recordLabel(row)}`} className="x-srow-more" popoverTarget={MENU} aria-haspopup="menu"
        onClick={(e) => onMore(row, e.currentTarget)} />
    ) : null}
    {trash ? ( // design §6.4: Trash rows offer Restore and Purge (Purge only through its confirmation)
      <div className="x-acts x-srow-trash">
        <button type="button" className="x-btn x-btn-secondary" aria-label={`Restore ${recordLabel(row)}`} onClick={() => trash.restore(row)}>Restore</button>
        <button type="button" className="x-btn x-btn-danger" aria-label={`Purge ${recordLabel(row)}`} onClick={(e) => trash.purge(row, e.currentTarget)}>Purge</button>
      </div>
    ) : null}
    </div>
  );
}

type Groups = { groups: MapNode[]; next: MapGroup | null; status: 'loading' | 'ready' | 'failed' };

/** One level of map groups under `parent`, paged on demand. */
function GroupLevel({ api, parent, selected, onPick }: { api: BrowseApi; parent: MapGroup | null; selected: MapGroup | null; onPick: (g: MapGroup, label: string) => void }) {
  const [s, setS] = useState<Groups>({ groups: [], next: null, status: 'loading' });
  const live = useRef(true);
  const load = (cursor: MapGroup | null) => {
    setS((x) => ({ ...x, status: 'loading' }));
    api.mapGroups(parent, cursor, PAGE).then(
      (r) => { if (live.current) setS((x) => ({ groups: cursor ? [...x.groups, ...r.groups] : r.groups, next: r.next, status: 'ready' })); },
      () => { if (live.current) setS((x) => ({ ...x, status: 'failed' })); });
  };
  // ponytail: levels load when first shown and are never evicted or refreshed; the Agent Map tree (P5-T18a) adds page
  // caps, eviction and resync
  useEffect(() => { live.current = true; load(null); return () => { live.current = false; }; }, []);
  return (
    <ul className="x-tree">
      {s.groups.map((n) => <GroupItem key={JSON.stringify(n.group)} api={api} node={n} selected={selected} onPick={onPick} />)}
      {s.status === 'loading' ? <li className="x-hint">Loading…</li> : null}
      {s.status === 'failed' ? <li className="x-hint">Groups could not be loaded. <button type="button" className="x-btn x-btn-quiet" onClick={() => load(null)}>Retry</button></li> : null}
      {s.status === 'ready' && s.next ? <li><button type="button" className="x-btn x-btn-quiet x-more-link" onClick={() => load(s.next)}>Load more</button></li> : null}
      {s.status === 'ready' && !s.next && s.groups.length === 0 && parent === null ? <li className="x-hint">No projects yet.</li> : null}
    </ul>
  );
}

function GroupItem({ api, node, selected, onPick }: { api: BrowseApi; node: MapNode; selected: MapGroup | null; onPick: (g: MapGroup, label: string) => void }) {
  const l = groupLabel(node);
  const [open, setOpen] = useState(false);
  const expandable = !holdsSessions(node.group);
  return (
    <li>
      <div className="x-tree-row">
        {expandable ? (
          <button type="button" className="x-tree-toggle" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${visible(l.label)}`} onClick={() => setOpen((o) => !o)}>
            <Icon id="chevron" />
          </button>
        ) : <span className="x-tree-spacer" />}
        <button type="button" className="x-tree-pick" aria-pressed={sameGroup(selected, node.group)} onClick={() => onPick(node.group, l.label)}>
          <Icon id={l.kind === 'folder' ? 'folder' : 'branch'} /><span className="x-tree-label">{visible(l.label)}</span>
          {node.sessions !== null ? <span className="x-n">{node.sessions}</span> : null}
        </button>
      </div>
      {l.note ? <span className="x-note">{l.note}</span> : null}
      {open ? <GroupLevel api={api} parent={node.group} selected={selected} onPick={onPick} /> : null}
    </li>
  );
}

type List = ListState<HistoryKey | SearchKey>;
type Page = { rows: HistoryRow[]; next: HistoryKey | SearchKey | null; snippets: (readonly [number, string])[]; capped?: true };
const fresh = (): List => freshList();

export function SessionBrowser({ api, agents, live, changes, lastKnown, openId, onOpen, hide, history = null, onHistory, headerTrash = null, onOpenSuppressed, suppressedOpen = null, suppressedGone = null, preset = null, onReturnList = null }: {
  api: BrowseApi; agents: AgentStatus[]; live: LiveRows; changes: SessionChanges; lastKnown: boolean;
  openId: number | null; onOpen: (r: HistoryRow) => void;
  /** The Hide session list button, shown while a session is open. */
  hide: (() => void) | null;
  /** XAIBO-PROD-533: a history row refreshed elsewhere (the open session), and the way to share one refreshed here. */
  history?: Shared | null; onHistory?: (id: number, r: HistoryRow | null) => void;
  /** Gate 5 G5d-3: a Move to Trash from the open session's header (each new n), shown in this list's Undo notice. */
  headerTrash?: { id: number; n: number } | null;
  /** XAIBO-PROD-536: open a suppressed record's metadata pane; the one open; a record that left (Re-import). */
  onOpenSuppressed?: (r: SuppressedRow | null) => void; suppressedOpen?: string | null; suppressedGone?: Gone | null;
  /** XAIBO-PROD-555 (design §6.1.1): the Dashboard month detail's query, read at mount (the month link always mounts the
   *  Session area); the list's Return to Dashboard. */
  preset?: Partial<Query> | null; onReturnList?: (() => void) | null;
}) {
  const [q, setQ] = useState<Query>(() => ({ ...initialQuery, ...preset }));
  const [list, setList] = useState<List>(fresh);
  const [incomplete, setIncomplete] = useState(false); // round 2 B: a search page was capped
  const [draft, setDraft] = useState(q.search);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [agentDraft, setAgentDraft] = useState(q.agent ?? '');
  // XAIBO-PROD-555 (design §6.4 Filters): the form's drafts; a half-empty or reversed date range says so on Apply
  const [cwdDraft, setCwdDraft] = useState(q.cwd ?? '');
  const [fromDraft, setFromDraft] = useState(q.from !== null ? day(q.from) : '');
  const [toDraft, setToDraft] = useState(q.to !== null ? day(q.to - 1) : '');
  const [stateDraft, setStateDraft] = useState<Query['state']>(q.state);
  const [dateError, setDateError] = useState<string | null>(null);
  const fromRef = useRef<HTMLInputElement>(null);
  const [groupName, setGroupName] = useState<string | null>(null);
  const [treeShown, setTreeShown] = useState(false); // review L10: the tree loads when its disclosure first opens
  const [focusMode, setFocusMode] = useState(0);
  const modeRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const gen = useRef(0);
  const current = useRef(list);
  current.current = list;
  // review M3 (as main.tsx holds, XAIBO-PROD-447): live updates flushed while a first page or a resync loads are replayed
  // on its reply (the page may be older than an update)
  const held = useRef<Map<number, SessionRow> | null>(null);
  const query = useRef(q);
  query.current = q;

  // XAIBO-PROD-532: row actions. The menu shows the session's fresh row (the list's copy may be stale); an action's
  // refreshed row is placed back (actions.place); a failed refresh keeps the record and says so (design review L3).
  const [menu, setMenu] = useState<{ id: number; row: HistoryRow | null; status: 'loading' | 'ready' | 'failed' } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [restored, setRestored] = useState<HistoryRow | null>(null);
  const menuGen = useRef(0);
  // a restored record to focus once the list holds it (Undo); not rendered (outside the virtual window: review L5),
  // the heading and Open restored session
  const focusRow = useRef<HistoryRow | null>(null);
  useEffect(() => {
    const row = focusRow.current;
    if (row === null) return;
    focusRow.current = null;
    const el = document.querySelector<HTMLElement>(`.x-list-pane [data-row="${row.id}"]`);
    if (el) el.focus(); else { setRestored(row); heading.current?.focus(); }
  }, [list]);
  /** The refreshed row (null = gone) into the list; true when the row is in it. Live shows the live set: nothing to place. */
  const applyRow = (id: number, row: HistoryRow | null, fallback = true): boolean => {
    if (query.current.mode === 'live') return false;
    const p = place(current.current.rows, id, row, query.current, current.current.next !== null);
    current.current = { ...current.current, rows: p.rows };
    setList((x) => ({ ...x, rows: place(x.rows, id, row, query.current, x.next !== null).rows }));
    if (fallback && !p.rows.length) requestAnimationFrame(() => heading.current?.focus()); // design §5.4: the list heading when nothing is left
    return p.placed;
  };
  /** A refreshed row into the list and to the open session (XAIBO-PROD-533). */
  const share = (id: number, row: HistoryRow | null): boolean => { onHistory?.(id, row); return applyRow(id, row); }; // review #1: gone is shared too
  // a row refreshed in the open session updates its record here (only one shown: never an insertion from elsewhere)
  const seenHistory = useRef(history?.n);
  useEffect(() => {
    if (!history || seenHistory.current === history.n) return;
    seenHistory.current = history.n;
    if (current.current.rows.some((r) => r.id === history.id)) applyRow(history.id, history.row, false);
    // design §5.1: an Undo that a purge made impossible explains why instead of offering Undo
    if (history.row === null) setUndo((u) => goneUndo(u, history.id)); // review L4: never over an Undo in flight
  }, [history]);
  // by session id: Retry works in Live too, whose rows are not the paged list's (3b-3 re-review)
  const openMenu = (id: number) => {
    const g = ++menuGen.current;
    setMenu({ id, row: null, status: 'loading' });
    api.historyRow(id).then((row) => {
      if (g !== menuGen.current) return;
      const closed = menuClosed(row); // review M3: gone, or in Trash since the list was read
      if (closed) { document.getElementById(MENU)?.hidePopover(); setMenu(null); share(id, row); setNote(closed); return; }
      setMenu({ id, row, status: 'ready' });
      share(id, row);
    }, () => { if (g === menuGen.current) setMenu({ id, row: null, status: 'failed' }); });
  };
  const refresh = (id: number) => api.historyRow(id).then((row) => share(id, row), () => {
    setNote((n) => `${n ?? ''} The list could not be refreshed.`.trim());
    return false;
  });
  const run = async (kind: Toggle, row: HistoryRow) => {
    const op = opOf(kind, row);
    setNote(null);
    setMovedRow(null);
    const r = await api.overlay(op).catch(() => null);
    if (!r) { setNote('The result is unavailable.'); void refresh(row.id); return; } // a lost reply never means success
    if (!r.ok) { setNote(errorText(r.error)); if (r.error === 'not-found') void refresh(row.id); return; } // review L6: a gone record leaves
    if (op.kind === 'trash') { setRestored(null); setUndo((u) => trashed(u, row.id)); } else if ('on' in op) setNote(doneText(kind as Exclude<Toggle, 'trash'>, op.on));
    void refresh(row.id);
  };
  const undoTrash = async () => {
    const u = undo;
    if (!u || u.status === 'undoing' || u.status === 'restored' || u.status === 'gone') return;
    // review M1: each reply changes the notice only while it is still this session's (a newer Trash keeps its Undo)
    setUndo((cur) => undone(cur, u.id, { status: 'undoing', note: null }));
    const r = await api.overlay({ kind: 'trash', session: u.id, on: false }).catch(() => null);
    if (!r || !r.ok) { setUndo((cur) => undone(cur, u.id, { status: 'failed', note: r && !r.ok ? errorText(r.error) : 'The result is unavailable.' })); return; }
    let row: HistoryRow | null = null;
    try { row = await api.historyRow(u.id); } catch { /* restored; the row could not be read */ }
    const placed = row ? share(u.id, row) : false;
    setUndo((cur) => undone(cur, u.id, { status: 'restored', note: row ? null : 'The list could not be refreshed.' }));
    // design §5.4: Undo focuses the restored record; outside the current list, the list heading and Open restored session;
    // Gate 5 G5d-3: the open session's title when it is the restored one
    const to = undoFocus(u.id, openNow.current, placed);
    setRestored(to === 'heading' ? row : null);
    if (to === 'title') requestAnimationFrame(() => document.getElementById('open-session-title')?.focus());
    else if (to === 'record') focusRow.current = row; else heading.current?.focus();
  };
  const openNow = useRef(openId);
  openNow.current = openId;
  // Gate 5 G5d-3: the header's Move to Trash takes this list's Undo notice (replacing an earlier one), as a row's does
  const seenTrash = useRef(headerTrash?.n);
  useEffect(() => {
    if (!headerTrash || seenTrash.current === headerTrash.n) return;
    seenTrash.current = headerTrash.n;
    setNote(null);
    setRestored(null);
    setUndo((u) => trashed(u, headerTrash.id));
  }, [headerTrash]);
  // XAIBO-PROD-534: Trash rows. Restore is immediate (the record leaves Trash; the list hands focus to its neighbour);
  // Purge asks first; a purged record leaves the list and, if open, its conversation (shared as gone)
  const [purgeTarget, setPurgeTarget] = useState<PurgeTarget>(null);
  const focusAfter = useRef<number | null | undefined>(undefined); // a record (or null: the heading) to focus after a commit
  useEffect(() => {
    if (focusAfter.current === undefined) return;
    const id = focusAfter.current;
    focusAfter.current = undefined;
    const el = id === null ? null : document.querySelector<HTMLElement>(`.x-list-pane [data-row="${id}"]`);
    if (el) el.focus(); else heading.current?.focus();
  }, [list]);
  const restoring = useRef(new Set<number>()); // review L3: one Restore per record at a time
  const restore = async (row: HistoryRow) => {
    if (restoring.current.has(row.id)) return;
    restoring.current.add(row.id);
    try { await restoreNow(row); } finally { restoring.current.delete(row.id); }
  };
  const restoreNow = async (row: HistoryRow) => {
    setNote(null);
    const r = await api.overlay({ kind: 'trash', session: row.id, on: false }).catch(() => null);
    if (!r) { setNote('The result is unavailable.'); void refresh(row.id); return; }
    if (!r.ok) { setNote(errorText(r.error)); if (r.error === 'not-found') void refresh(row.id); return; }
    setNote('Restored from Trash.');
    void refresh(row.id);
  };
  const purged = (id: number, to: { done: boolean; note: string | null }) => {
    if (to.note) setNote(to.note);
    if (!to.done) return;
    // design §5.4: following, previous, then the list heading; only for a record this list shows (review M2: otherwise
    // nothing changes here and a later unrelated change would take focus)
    if (query.current.mode !== 'live' && current.current.rows.some((r) => r.id === id)) focusAfter.current = neighbourId(current.current.rows, id);
    share(id, null);
  };
  // XAIBO-PROD-535 (design §5.4): Move. Cancel returns to the More button; a moved record that is shown takes focus,
  // otherwise the results heading with View moved session
  const [moveTarget, setMoveTarget] = useState<MoveTarget>(null);
  const [movedRow, setMovedRow] = useState<HistoryRow | null>(null);
  const moreTrigger = useRef<HTMLElement | null>(null);
  const moveTrigger = useRef<HTMLElement | null>(null); // review L2: the trigger of the dialog that was opened
  const moved = async (id: number, to: MoveOutcome) => {
    setMovedRow(null);
    if (to.note) setNote(to.note);
    if (!to.refresh) return; // review M3: a lost reply or not-found reads the row again too
    let row: HistoryRow | null;
    try { row = await api.historyRow(id); } catch {
      setNote((n) => `${n ?? ''} The list could not be refreshed.`.trim());
      if (moveFocus(to, 'failed').focus) moveTrigger.current?.focus();
      return;
    }
    if (query.current.mode === 'live') { // Live shows the live set: the record stays where it is
      onHistory?.(id, row);
      if (to.close) requestAnimationFrame(() => (document.querySelector<HTMLElement>(`.x-list-pane [data-row="${id}"]`) ?? heading.current)?.focus());
      return;
    }
    onHistory?.(id, row);
    const placed = applyRow(id, row, moveFocus(to, 'placed').fallback); // review L1: a late result never takes focus
    const f = moveFocus(to, placed ? 'placed' : 'left').focus;
    if (f === 'record') focusAfter.current = id;
    else if (f === 'heading') { if (row) setMovedRow(row); heading.current?.focus(); }
  };
  const menuRow = menu?.status === 'ready' ? menu.row : null;
  const entries: MenuEntry[] = menu?.status === 'failed'
    ? [{ key: 'retry', label: 'Retry', checked: null, keepOpen: true, onSelect: () => openMenu(menu.id) }]
    : menuRow ? menuItems(menuRow).map((i) => ({ key: i.kind, label: i.label, checked: i.checked,
      onSelect: () => {
        if (i.kind !== 'move') { void run(i.kind, menuRow); return; }
        moveTrigger.current = moreTrigger.current;
        setMoveTarget({ row: menuRow, trigger: moreTrigger.current });
      } })) : [];

  const fetchPage = (query: Query, f: HistoryFilter, cursor: HistoryKey | SearchKey | null, limit: number): Promise<Page> => query.search
    ? api.search(query.search, f, cursor as SearchKey | null, limit).then((r) => {
      if (r.failed) throw new Error('search failed');
      return { rows: r.hits.map((h) => h.row), next: r.next, snippets: r.hits.map((h) => [h.row.id, h.snippet] as const), ...(r.capped ? { capped: true as const } : {}) };
    })
    : api.history(f, cursor as HistoryKey | null, limit).then((r) => ({ rows: r.rows, next: r.next, snippets: [] }));

  /** 'new': another query (rows cleared, review M2); 'resync': the same query again, its loaded window (L9); 'more': Load more. */
  const load = (query: Query, kind: 'new' | 'resync' | 'more') => {
    const f = filterOf(query);
    if (!f) return;
    const before = current.current;
    if (kind === 'more' && !canLoadMore(before)) return;
    const g = kind === 'more' ? gen.current : ++gen.current; // a new query or resync drops replies for the old one
    if (kind !== 'more') held.current = new Map();
    if (kind === 'new') setIncomplete(false);
    setList(kind === 'new' ? fresh() : (x) => startLoad(x, kind));
    const page: Promise<Page> = kind === 'more' ? fetchPage(query, f, before.next, PAGE)
      : kind === 'resync' ? refill(before.capacity, PAGE, (cursor: HistoryKey | SearchKey | null, limit) => fetchPage(query, f, cursor, limit)
        .then((p) => ({ rows: p.rows.map((row) => ({ row, snip: p.snippets.find(([id]) => id === row.id)?.[1] })), next: p.next, capped: !!p.capped })))
        .then((r) => ({ rows: r.rows.map((x) => x.row), next: r.next, snippets: r.rows.flatMap((x) => (x.snip === undefined ? [] : [[x.row.id, x.snip] as const])),
          ...(r.capped ? { capped: true as const } : {}) }))
      : fetchPage(query, f, null, PAGE);
    page.then((r) => {
      if (g !== gen.current) return;
      setIncomplete((x) => incompleteAfter(x, kind, !!r.capped)); // round 2 review: only for the reply that applies
      const replay = kind === 'more' ? [] : [...(held.current?.values() ?? [])];
      if (kind !== 'more') held.current = null;
      setList((x) => {
        const have = new Set(kind === 'more' ? x.rows.map((row) => row.id) : []);
        const snippets = new Map(kind === 'more' ? x.snippets : []);
        for (const [id, s] of r.snippets) snippets.set(id, s);
        const capacity = kind === 'more' ? x.capacity + PAGE : kind === 'resync' ? Math.max(PAGE, x.capacity) : PAGE;
        let rows: BrowseRow[] = [...(kind === 'more' ? x.rows : []), ...r.rows.filter((row) => !have.has(row.id))];
        let next = r.next;
        if (replay.length) {
          rows = mergeRows(rows, replay, isPlain(query), next !== null);
          if (isPlain(query)) { const c = capped(rows, capacity); rows = c.rows; next = c.next ?? next; }
        }
        return { rows, snippets, next, status: 'ready', capacity, failed: null };
      });
    }, () => {
      if (g !== gen.current) return;
      if (kind !== 'more') held.current = null;
      setList((x) => ({ ...x, status: 'failed', failed: kind }));
    });
    // G5St-2: a Load more whose reply unmounts the list (an empty last page, a failure with no rows) leaves focus on the
    // body; checked after that render commits (the effect below), not in a frame that may run before it (round 4 review M1)
    if (kind === 'more') {
      const from = document.activeElement;
      const settle = () => { moreFocus.current = { g, from }; };
      page.then(settle, settle);
    }
  };
  const moreFocus = useRef<{ g: number; from: Element | null } | null>(null);
  useEffect(() => {
    const m = moreFocus.current;
    if (!m || list.status === 'more') return;
    moreFocus.current = null;
    if (m.g === gen.current && focusLost(document.activeElement, document.body, m.from)) heading.current?.focus();
  }, [list]);
  // applying a mode, search or filter resets only this list's cursor (design §6.4); a service resync reloads it
  useEffect(() => { setMovedRow(null); load(q, 'new'); }, [q]); // review L3: View moved session belongs to the list it left
  const resyncs = useRef(changes.resync);
  useEffect(() => { if (resyncs.current !== changes.resync) { resyncs.current = changes.resync; load(q, 'resync'); } }, [changes.resync]);
  const seen = useRef(changes.n);
  useEffect(() => { // live updates by id (the frame current at mount is not a change)
    if (seen.current === changes.n) return;
    seen.current = changes.n;
    const holding = held.current !== null;
    if (held.current) for (const r of changes.rows) { held.current.delete(r.id); held.current.set(r.id, r); }
    setList((x) => ({ ...x, ...mergeLive(x, changes.rows, isPlain(q), holding) })); // the plain view stays within the loaded window
  }, [changes]);

  // XAIBO-PROD-536: a Re-import outcome is said beside the list heading (the pane that asked has closed)
  useEffect(() => { if (suppressedGone) setNote(suppressedGone.note); }, [suppressedGone]);
  // review L2: leaving Suppressed closes its pane (a later outcome is said beside the list heading)
  useEffect(() => { if (q.mode !== 'suppressed' && suppressedOpen) onOpenSuppressed?.(null); }, [q.mode]);
  const apply = (next: Query) => { setQ(next); requestAnimationFrame(() => heading.current?.focus()); };
  // XAIBO-PROD-693 (design §6.4 DD5): search takes the settled draft; focus stays in the field
  const applySearch = (text: string) => { const s = text.trim(); setQ((x) => (x.search === s ? x : { ...x, search: s })); };
  useEffect(() => {
    if (draft.trim() === q.search) return undefined;
    const t = setTimeout(() => applySearch(draft), SEARCH_SETTLE_MS);
    return () => clearTimeout(t);
  }, [draft, q.search]);
  const selectMode = (mode: Mode) => {
    if (mode === 'trash') setGroupName(null); // review L7: map groups never hold Trash rows
    setQ((x) => ({ ...x, mode, group: mode === 'trash' ? null : x.group }));
  };
  useEffect(() => { if (preset) requestAnimationFrame(() => heading.current?.focus()); }, []); // the month link lands on the results
  const applyFilters = () => {
    const range = dayRange(fromDraft, toDraft);
    if (range === undefined) { setDateError('Enter both dates, with From on or before To.'); fromRef.current?.focus(); return; }
    setDateError(null);
    apply({ ...q, agent: agentDraft || null, cwd: cwdDraft.trim() || null, from: range?.from ?? null, to: range?.to ?? null, state: stateDraft });
  };
  const resetFilters = () => {
    setAgentDraft(''); setCwdDraft(''); setFromDraft(''); setToDraft(''); setStateDraft(null); setDateError(null); setGroupName(null);
    setQ((x) => ({ ...x, agent: null, cwd: null, from: null, to: null, state: null, model: null, group: null })); // XAIBO-PROD-693: Projects and folders sits in Filters
  };
  const isLive = q.mode === 'live';
  const isSupp = q.mode === 'suppressed';
  const t = listTexts(q, live);
  const fallback = isLive ? null : lastKnownRows(q, list, live.rows, lastKnown); // XAIBO-PROD-541
  const rows: BrowseRow[] = isLive ? (live.rows as HistoryRow[]) : fallback ? (fallback as HistoryRow[]) : list.rows;
  const ready = isLive ? live.loaded && !live.failed : list.status === 'ready' || list.status === 'more';
  const agentName = q.agent ? (agents.find((a) => a.agent === q.agent)?.name ?? q.agent) : null;
  const more = isLive ? live.more : list.next !== null;
  const summary = filterSummary({ agent: agentName, group: groupName, cwd: q.cwd, from: q.from, to: q.to, state: q.state, model: q.model });

  return (
    <section className="x-pane x-list-pane" aria-labelledby="session-list-heading">
      <div className="x-pane-head">
        <h2 id="session-list-heading">Session list</h2>
        {onReturnList ? <IconButton icon="back" label="Return to Dashboard" onClick={onReturnList} /> : null}
        <IconButton icon="more" label="More list actions" popoverTarget={LIST_MENU} aria-haspopup="menu" />
        {hide ? <IconButton icon="back" label="Hide session list" wrapClassName="x-wide-only" onClick={hide} /> : null}
      </div>
      <div className="x-browse">
        {/* XAIBO-PROD-693 (design §6.4 DD5): search applies the settled query (or at once on Enter) and never moves focus */}
        <div className="x-browse-tools" hidden={isLive || isSupp}>
          <form className="x-search" role="search" aria-label="Search sessions" onSubmit={(e) => { e.preventDefault(); const s = draft.trim(); setQ((x) => ({ ...x, search: s })); }} /* review: Enter always re-runs */>
            <label className="x-search-field">
              <span className="x-sr-only">Search sessions</span>
              <Icon id="search" />
              <input className="x-input" type="search" value={draft} maxLength={QUERY_MAX} placeholder="Search sessions" onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && e.repeat) e.preventDefault(); }} /* security review LOW-1: no re-run per key repeat */ />
            </label>
            <IconButton icon="information" label="About search" aria-expanded={aboutOpen} aria-controls="search-about" onClick={() => setAboutOpen((o) => !o)} />
          </form>
          <p id="search-about" className="x-hint x-browse-note" hidden={!aboutOpen}>{COVERAGE}</p>
        </div>
        <div className="x-browse-row">
          <div className="x-modes" role="group" aria-label="Session list mode">
            {SEGMENTS.map((m, i) => (
              <button key={m.mode} ref={(el) => { modeRefs.current[i] = el; }} type="button" className="x-mode" aria-pressed={q.mode === m.mode}
                aria-controls="session-results" tabIndex={i === focusMode ? 0 : -1} onFocus={() => setFocusMode(i)}
                onKeyDown={(e) => { const n = nextFocus(i, e.key, SEGMENTS.length, 'horizontal'); if (n === null) return; e.preventDefault(); setFocusMode(n); modeRefs.current[n]?.focus(); }}
                onClick={() => selectMode(m.mode)}>{m.label}</button>
            ))}
          </div>
          {/* review L5: Live and Suppressed take no list filter (filterOf), so Filters is not offered there */}
          {isLive || isSupp ? null : <IconButton icon="filter" label="Filters" aria-expanded={filtersOpen} aria-controls="session-filters"
            onClick={() => { setFiltersOpen((o) => !o); setTreeShown(true); }} />}
        </div>
        {!isLive && !isSupp && summary ? <p className="x-hint x-browse-note" data-field="filter-summary">Filtered: {visible(summary)}</p> : null}
        {isSupp ? <p className="x-hint x-browse-note">Purged sessions Xaibo no longer imports. Open one to Re-import it.</p> : null}
        {/* kept mounted (review L10): the drafts and tree survive a visit to Live or Suppressed */}
        <div id="session-filters" className="x-filter-region" role="region" aria-label="Filters" hidden={!filtersOpen || isLive || isSupp}>
          <form className="x-filters" onSubmit={(e) => { e.preventDefault(); applyFilters(); }}>
            <label>Agent
              <select value={agentDraft} onChange={(e) => setAgentDraft(e.target.value)}>
                <option value="">Any agent</option>
                {agents.map((a) => <option key={a.agent} value={a.agent}>{visible(a.name)}</option>)}
              </select>
            </label>
            <label>Cwd
              <input className="x-input" type="text" value={cwdDraft} maxLength={CWD_FILTER_MAX} placeholder="Folder and below" onChange={(e) => setCwdDraft(e.target.value)} />
            </label>
            <fieldset className="x-date-range">
              <legend>Activity between</legend>
              <label>From<input ref={fromRef} className="x-input" type="date" min="1970-01-01" value={fromDraft} aria-invalid={dateError ? true : undefined}
                aria-describedby={dateError ? 'filter-date-error' : undefined} onChange={(e) => setFromDraft(e.target.value)} /></label>
              <label>To<input className="x-input" type="date" min="1970-01-01" value={toDraft} aria-invalid={dateError ? true : undefined}
                aria-describedby={dateError ? 'filter-date-error' : undefined} onChange={(e) => setToDraft(e.target.value)} /></label>
              {dateError ? <p id="filter-date-error" className="x-field-error">{dateError}</p> : null}
            </fieldset>
            <label>State
              <select value={stateDraft ?? ''} onChange={(e) => setStateDraft((e.target.value || null) as Query['state'])}>
                <option value="">Any state</option>
                {HISTORY_STATES.map((s) => <option key={s} value={s}>{STATE_LABEL[s]}</option>)}
              </select>
            </label>
            {q.model !== null ? <p className="x-filter-model">Model <span className="x-mono">{visible(q.model)}</span>{' '}
              <button type="button" className="x-btn x-btn-quiet" onClick={() => apply({ ...q, model: null })}>Remove model filter</button></p> : null}
            <div className="x-acts">
              {/* DD5-03: Session's one filled primary is Launch */}
              <button type="submit" className="x-btn x-btn-secondary">Apply</button>
              <button type="button" className="x-btn x-btn-quiet" onClick={resetFilters}>Reset</button>
            </div>
          </form>
          <fieldset className="x-tree-root" hidden={q.mode === 'trash'}>
            <legend>Projects and folders</legend>
            <p className="x-hint">Counts cover sessions outside Trash.</p>
            <button type="button" className="x-tree-pick x-tree-all" aria-pressed={q.group === null} onClick={() => { setGroupName(null); setQ((x) => ({ ...x, group: null })); }}>All projects</button>
            {treeShown ? <GroupLevel api={api} parent={null} selected={q.group} onPick={(g, name) => { setGroupName(name); setQ((x) => ({ ...x, group: g })); }} /> : null}
          </fieldset>
        </div>
      </div>
      <div className="x-results-head" id="session-results">
        <h3 id="results-heading" ref={heading} tabIndex={-1}>{t.title}</h3>
        {t.order ? <span>{t.order}</span> : null}
        <span className="x-sr-only" aria-live="polite">{ready && !isSupp ? `${t.title}: ${rows.length}${more ? ' or more' : ''} shown${t.searching && incomplete ? `. ${incompleteNote(list.next)}` : ''}` : ''}</span>
      </div>
      <p className="x-action-note" aria-live="polite">{note}</p>
      {movedRow ? <button type="button" className="x-btn x-btn-quiet x-moved-link" onClick={() => onOpen(movedRow)}>View moved session</button> : null}
      <div className="x-section-list">
        {isSupp ? <SuppressedList api={api} openKey={suppressedOpen ?? null} gone={suppressedGone ?? null} onOpen={(r) => onOpenSuppressed?.(r)} /> : <>
        {/* re-review N4: a failed live set says so even while its last rows are shown */}
        {isLive && live.failed && rows.length > 0 ? <p className="x-empty-note">{t.empty}</p> : null}
        {!isLive && list.status === 'failed' && list.rows.length === 0 && !fallback ? (
          <p className="x-empty-note">{failureNote(list)} <button type="button" className="x-btn x-btn-quiet" onClick={() => load(q, list.failed === 'more' ? 'more' : 'new')}>Retry</button></p>
        ) : emptyShown(rows.length, isLive ? null : list.next) && (ready || isLive) ? <p className="x-empty-note">{t.empty}</p> : (
          <VirtualList key={JSON.stringify(q)} items={rows} getKey={keyOf} label="Sessions" itemLabel={recordLabel} estimateSize={t.searching ? 112 : 76}
            hasMore={!isLive && list.next !== null} loading={!isLive && (list.status === 'more' || list.status === 'loading')} onLoadMore={() => load(q, 'more')}
            render={(r) => <Row row={r} open={r.id === openId} lastKnown={lastKnown} search={q.search} snippet={t.searching ? list.snippets.get(r.id) : undefined} onOpen={onOpen}
              onMore={r.trashedAt != null ? null : (x, el) => { moreTrigger.current = el; openMenu(x.id); }}
              trash={r.trashedAt != null && !isLive ? { restore: (x) => void restore(x), purge: (x, el) => setPurgeTarget({ id: x.id, trigger: el }) } : null} />} />
        )}
        {fallback ? (
          <p className="x-empty-note">{failureNote(list) ?? 'Loading the list…'} Showing the last-known live sessions.{' '}
            {list.status === 'failed' ? <button type="button" className="x-btn x-btn-quiet" onClick={() => load(q, 'new')}>Retry</button> : null}</p>
        ) : !isLive && list.status === 'failed' && list.rows.length > 0 ? ( // re-review N2: Retry repeats what failed
          <p className="x-empty-note">{failureNote(list)} <button type="button" className="x-btn x-btn-quiet" onClick={() => load(q, list.failed === 'more' ? 'more' : 'resync')}>Retry</button></p>
        ) : null}
        </>}
      </div>
      {t.searching && incomplete ? <p className="x-list-foot">{incompleteNote(list.next)}</p> : null}
      <MoveDialog target={moveTarget} api={api} onDone={(id, to) => void moved(id, to)} onClosed={() => setMoveTarget(null)} />
      <PurgeDialog target={purgeTarget} purge={(id) => api.purge(id)} onDone={purged} onClosed={() => setPurgeTarget(null)} />
      <Menu id={LIST_MENU} label="More list actions" note={null}
        entries={LIST_MENU_MODES.map((m) => ({ key: m.mode, label: m.label, checked: q.mode === m.mode, onSelect: () => selectMode(m.mode) }))} />
      <Menu id={MENU} label="More actions" entries={entries} note={menu?.status === 'loading' ? <p className="x-hint">Loading actions…</p>
        : menu?.status === 'failed' ? <p className="x-hint">Actions could not be loaded.</p> : null} />
      {/* design §5.1 Undo notice: one at a time, polite (aria-live: the one status role is health, P4-T03), no timer, no
          focus theft; the live region stays mounted so the first notice is read (review M2) */}
      <div aria-live="polite">{undo ? (
        <div className="x-undo">
          <p>{undo.status === 'restored' ? 'Restored from Trash.' : NOTICE}</p>
          {undo.note ? <p className="x-tone-warning">{undo.note}</p> : null}
          <div className="x-acts">
            {undo.status === 'gone' ? null : undo.status !== 'restored' ? <button type="button" className="x-btn x-btn-secondary" aria-disabled={undo.status === 'undoing' || undefined} onClick={() => void undoTrash()}>{undoLabel(undo)}</button>
              : restored ? <button type="button" className="x-btn x-btn-secondary" onClick={() => onOpen(restored)}>Open restored session</button> : null}
            <button type="button" className="x-btn x-btn-quiet" onClick={() => { setUndo(null); setRestored(null); heading.current?.focus(); }}>Dismiss</button>
          </div>
        </div>
      ) : null}</div>
    </section>
  );
}
