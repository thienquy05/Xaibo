// XAIBO-PROD-529 (P5-T18 part 3a; design §6.4; look D-P5-09): the Session list as a history browser. Pure logic in
// history/browse.ts: the query becomes the service filter, rows merge live updates by id (plain All view reorders and
// inserts), row lines say pin/Keep/purge/Archived/Trash/native state, snippets split into text runs with the search
// terms emphasized (never HTML), and map-group labels (the mode group's roving keys: virtual-list-model nextFocus). Synthetic rows only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { HistoryRow, MapNode, SessionRow } from '../../../src/shared/ipc.ts';
import { canLoadMore, capped, COVERAGE, emphasis, failureNote, filterOf, filterSummary, groupLabel, initialQuery, isPlain, lastKnownRows, listTexts, mergeLive, mergeRows, MODES, NO_MATCH, order, orderLabel,
  refill, rowLines, SEGMENTS, LIST_MENU_MODES, SEARCH_SETTLE_MS, folderLabel, startLoad, type ListState } from '../../../src/renderer/history/browse.ts';

const at = (d: number) => new Date(2026, 10, d, 12).getTime();
const session = (id: number, extra: Partial<SessionRow> = {}): SessionRow => ({ id, agent: 'claude', entrypoint: null, origin: null, interactive: null, model: 'Model unavailable',
  cwd: null, title: null, lastActivity: at(id), drift: false, compressed: false, quarantined: 0, live: null, contextPct: null, costUsd: null,
  costCoverage: 'unavailable', tokens: null, tokensComplete: false, ...extra });
const hrow = (id: number, extra: Partial<HistoryRow> = {}): HistoryRow => ({ ...session(id), project: null, folder: null, pinned: false, archivedAt: null,
  trashedAt: null, trashPurgeAt: null, keep: false, purgeAt: null, ...extra });

test('modes: All sessions, Live, Archived, Trash in design §6.4 order', () => {
  assert.deepEqual(MODES.map((m) => m.label), ['All sessions', 'Live', 'Archived', 'Trash', 'Suppressed']); // XAIBO-PROD-536: D-P5-09
  assert.equal(initialQuery.mode, 'all');
});

// XAIBO-PROD-693 (V1A-T12b2; design §6.4 DD5): the segmented group holds All sessions, Live, Archived; Trash and Suppressed move under the
// list's More actions; search settles after 300 ms
test('XAIBO-PROD-693: segmented modes, list-menu modes and the search settle time', () => {
  assert.deepEqual(SEGMENTS.map((m) => m.label), ['All sessions', 'Live', 'Archived']);
  assert.deepEqual(LIST_MENU_MODES.map((m) => m.label), ['Trash', 'Suppressed']);
  assert.equal(SEARCH_SETTLE_MS, 300);
});

// XAIBO-PROD-693 (DD5-04): a row shows its folder's last segment (the full path is in Details); never a blank label; no cwd says so
// security review LOW-1: focus stays in the search field, so a held Enter (key auto-repeat) must not re-run the search each repeat
test('XAIBO-PROD-693: a held Enter in search does not re-submit', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../../../src/renderer/history/SessionBrowser.tsx', import.meta.url), 'utf8');
  assert.match(src, /if \(e\.key === 'Enter' && e\.repeat\) e\.preventDefault\(\);/);
});

test('XAIBO-PROD-693: folderLabel', () => {
  assert.equal(folderLabel('/tmp/xaibo-fixture/atlas'), 'atlas');
  assert.equal(folderLabel('/tmp/xaibo-fixture/atlas/'), 'atlas');
  assert.equal(folderLabel('/'), '/');
  assert.equal(folderLabel(null), 'Cwd unavailable');
});

test('XAIBO-PROD-693: filterSummary names the active filters and the project or folder, empty when none', () => {
  const none = { agent: null, cwd: null, from: null, to: null, state: null, model: null, group: null };
  assert.equal(filterSummary(none), '');
  assert.equal(filterSummary({ ...none, agent: 'Codex', group: 'scratch', state: 'kept' }), 'Codex · scratch · Kept');
});

test('filterOf: the service filter for a query; Live pages nothing (it shows the live set)', () => {
  assert.deepEqual(filterOf(initialQuery), { mode: 'all', agent: null, project: null, folder: null });
  assert.deepEqual(filterOf({ ...initialQuery, mode: 'trash', agent: 'codex' }), { mode: 'trash', agent: 'codex', project: null, folder: null });
  const group = { project: null, at: { repo: '/r/atlas', worktree: null } };
  assert.deepEqual(filterOf({ ...initialQuery, mode: 'archived', group }), { mode: 'archived', agent: null, project: null, folder: null, group });
  assert.equal(filterOf({ ...initialQuery, mode: 'live' }), null);
  assert.equal(filterOf({ ...initialQuery, mode: 'suppressed' }), null, 'XAIBO-PROD-536: Suppressed pages suppression metadata, not history');
});

test('isPlain: only the unfiltered All view takes new and reordered sessions from live updates', () => {
  assert.equal(isPlain(initialQuery), true);
  assert.equal(isPlain({ ...initialQuery, search: 'x' }), false);
  assert.equal(isPlain({ ...initialQuery, agent: 'codex' }), false);
  assert.equal(isPlain({ ...initialQuery, mode: 'archived' }), false);
  assert.equal(isPlain({ ...initialQuery, group: { project: 3, at: null } }), false);
});

test('order: pinned first, then last activity descending (unknown last), then id ascending (the service ORDER BY; review M1)', () => {
  const rows = [hrow(1), hrow(2, { lastActivity: null }), hrow(3, { pinned: true, lastActivity: at(1) }), hrow(4), hrow(5, { lastActivity: at(4) })];
  assert.deepEqual([...rows].sort(order).map((r) => r.id), [3, 4, 5, 1, 2]);
  const ties = [hrow(9, { lastActivity: null }), hrow(1, { lastActivity: null }), hrow(5, { lastActivity: null })];
  assert.deepEqual([...ties].sort(order).map((r) => r.id), [1, 5, 9], 'a trimmed tie group continues by id > cursor');
});

test('review L6: a session inserted from a live update has unknown history fields and shows no overlay lines', () => {
  const merged = mergeRows([hrow(5)], [session(9, { lastActivity: at(20), native: { available: false, archived: false } })], true);
  const added = merged.find((r) => r.id === 9)!;
  assert.equal(added.historyUnknown, true);
  assert.deepEqual(rowLines(added), [{ text: 'native deleted', tone: 'warning' }], 'only what the session row itself says');
});

test('review L4/L5/L7: list texts; Live says loading or unavailable, never a guessed empty; search applies only outside Live', () => {
  const ok = { loaded: true, failed: false, more: false };
  assert.deepEqual(listTexts(initialQuery, ok), { title: 'All sessions', empty: 'No sessions yet.', order: null, searching: false });
  assert.deepEqual(listTexts({ ...initialQuery, search: 'x' }, ok), { title: 'Matches', empty: NO_MATCH, order: 'Search relevance', searching: true });
  const live = { ...initialQuery, mode: 'live' as const, search: 'x' };
  assert.deepEqual(listTexts(live, ok), { title: 'Live', empty: 'No live sessions.', order: null, searching: false });
  assert.equal(listTexts(live, { ...ok, loaded: false }).empty, 'Loading live sessions…');
  assert.equal(listTexts(live, { ...ok, failed: true }).empty, 'Live sessions are unavailable.');
  assert.equal(listTexts({ ...initialQuery, mode: 'trash', agent: 'codex' }, ok).empty, 'No sessions match these filters.', 'filters before the mode');
  assert.equal(listTexts({ ...initialQuery, mode: 'trash' }, ok).empty, 'Trash is empty.');
  assert.equal(listTexts({ ...initialQuery, mode: 'archived' }, ok).empty, 'No archived sessions.');
});

test('review L9: refill reloads the loaded window page by page; a later failure keeps the pages already fetched', async () => {
  const calls: [number | null, number][] = [];
  const fetch = async (cursor: number | null, limit: number) => {
    calls.push([cursor, limit]);
    const from = cursor ?? 0;
    if (from >= 200) throw new Error('down');
    return { rows: Array.from({ length: limit }, (_, i) => from + i), next: from + limit < 130 ? from + limit : null };
  };
  const r = await refill(120, 50, fetch);
  assert.deepEqual(calls, [[null, 50], [50, 50], [100, 20]]);
  assert.equal(r.rows.length, 120);
  assert.equal(r.next, 120, 'the cursor continues after the reloaded window');
  calls.length = 0;
  const short = await refill(10, 50, fetch);
  assert.deepEqual(calls, [[null, 50]], 'at least one page');
  assert.equal(short.rows.length, 50);
  const failing = async (cursor: number | null, limit: number) => { if (cursor) throw new Error('down'); return { rows: [1, 2], next: 2 }; };
  assert.deepEqual(await refill(4, 2, failing), { rows: [1, 2], next: 2 });
  await assert.rejects(refill(4, 2, async () => { throw new Error('down'); }));
});

test('mergeRows: updates keep history fields; the plain view inserts new sessions and reorders; other views only update', () => {
  const rows = [hrow(5, { pinned: true }), hrow(4, { keep: true }), hrow(3)];
  const live = { kind: 'busy' } as unknown as SessionRow['live'];
  const updates = [session(3, { lastActivity: at(30), live }), session(9, { lastActivity: at(20) })];
  const plain = mergeRows(rows, updates, true);
  assert.deepEqual(plain.map((r) => r.id), [5, 3, 9, 4], 'pinned stays first; updated and new rows by activity');
  assert.equal(plain.find((r) => r.id === 3)!.live, live);
  assert.equal(plain.find((r) => r.id === 4)!.keep, true, 'history fields kept');
  assert.deepEqual(plain.find((r) => r.id === 9)!.pinned, false, 'a new session has default history fields');
  const filtered = mergeRows(rows, updates, false);
  assert.deepEqual(filtered.map((r) => r.id), [5, 4, 3], 'search relevance or filtered order is kept; no insertion');
  assert.equal(filtered.find((r) => r.id === 3)!.live, live);
  assert.equal(mergeRows(rows, [], true), rows, 'no updates: the same array');
});

test('E2E-found: with more pages to load, a new session older than the last loaded row arrives with Load more, not as an update', () => {
  const rows = [hrow(8), hrow(6), hrow(4)];
  const updates = [session(7), session(2), session(9)];
  assert.deepEqual(mergeRows(rows, updates, true, true).map((r) => r.id), [9, 8, 7, 6, 4], 'only rows before the last loaded one');
  assert.deepEqual(mergeRows(rows, updates, true, false).map((r) => r.id), [9, 8, 7, 6, 4, 2], 'everything loaded: all new rows');
  assert.deepEqual(mergeRows([], [session(3)], true, true).map((r) => r.id), [3], 'an empty first page takes the row');
});

test('E2E-found: capped at the loaded window; trimming moves the cursor back so Load more brings the rest', () => {
  const rows = [hrow(9, { pinned: true }), hrow(8), hrow(7), hrow(6)];
  assert.deepEqual(capped(rows, 4), { rows, next: undefined }, 'within the window: unchanged, cursor kept');
  const c = capped(rows, 3);
  assert.deepEqual(c.rows.map((r) => r.id), [9, 8, 7]);
  assert.deepEqual(c.next, { pinned: false, lastActivity: at(7), id: 7 }, 'the keyset cursor of the last kept row');
});

// XAIBO-PROD-693 (design §6.4 DD5-04): normal retention (Keep, the scheduled purge) lives in Details, not on rows
test('rowLines: Archived, Trash dates and the native marker; no normal retention; nothing guessed', () => {
  assert.deepEqual(rowLines(hrow(1)), []);
  assert.deepEqual(rowLines(hrow(1, { keep: true })), []);
  assert.deepEqual(rowLines(hrow(1, { purgeAt: at(30) })), []);
  assert.deepEqual(rowLines(hrow(1, { archivedAt: at(2), purgeAt: at(25), keep: true })), [{ text: 'Archived', tone: null }]);
  assert.deepEqual(rowLines(hrow(1, { trashedAt: at(17), trashPurgeAt: at(47) })),
    [{ text: 'Trashed 2026-11-17', tone: null }, { text: 'Auto-empty 2026-12-17', tone: null }]);
  assert.deepEqual(rowLines(hrow(1, { native: { available: false, archived: false } })), [{ text: 'native deleted', tone: 'warning' }]);
  assert.deepEqual(rowLines(hrow(1, { native: { available: true, archived: true } })), [{ text: 'native archived', tone: null }]);
  assert.deepEqual(rowLines(session(1) as HistoryRow), [], 'a live-set row without history fields');
});

test('emphasis: search terms emphasized case-insensitively as text runs; no pattern injection; never HTML', () => {
  assert.deepEqual(emphasis('add a Rate limiter to the rate path', 'rate limiter'),
    [{ text: 'add a ', hit: false }, { text: 'Rate', hit: true }, { text: ' ', hit: false }, { text: 'limiter', hit: true }, { text: ' to the ', hit: false },
      { text: 'rate', hit: true }, { text: ' path', hit: false }]);
  assert.deepEqual(emphasis('a (b) [c]', '(b) .*'), [{ text: 'a ', hit: false }, { text: '(b)', hit: true }, { text: ' [c]', hit: false }]);
  assert.deepEqual(emphasis('<b>x</b>', 'x'), [{ text: '<b>', hit: false }, { text: 'x', hit: true }, { text: '</b>', hit: false }]);
  assert.deepEqual(emphasis('plain', ''), [{ text: 'plain', hit: false }]);
  assert.deepEqual(emphasis('"quoted" words', '"quoted"'), [{ text: '"', hit: false }, { text: 'quoted', hit: true }, { text: '" words', hit: false }]);
  // review L8: case folding that changes length never shifts the emphasis; only the service's first 16 terms count
  assert.deepEqual(emphasis('İstanbul rate limiter', 'rate'), [{ text: 'İstanbul ', hit: false }, { text: 'rate', hit: true }, { text: ' limiter', hit: false }]);
  const terms = Array.from({ length: 17 }, (_, i) => `t${String.fromCharCode(97 + i)}`).join(' ');
  assert.deepEqual(emphasis('tq', terms), [{ text: 'tq', hit: false }], 'the 17th term is not searched');
  assert.deepEqual(emphasis('tp', terms), [{ text: 'tp', hit: true }]);
});

const node = (group: MapNode['group'], extra: Partial<MapNode> = {}): MapNode => ({ group, project: null, reasons: [], sessions: 3, live: 0, agents: ['claude'], ...extra });

test('groupLabel: project name, repository and worktree base names, cwd groups say grouping is unavailable', () => {
  assert.deepEqual(groupLabel(node({ project: 7, at: null }, { project: { id: 7, name: 'Atlas' } })), { label: 'Atlas', note: null, kind: 'project' });
  assert.deepEqual(groupLabel(node({ project: null, at: { repo: '/w/atlas-api', worktree: null } })), { label: 'atlas-api', note: null, kind: 'repo' });
  assert.deepEqual(groupLabel(node({ project: null, at: { repo: '/w/atlas-api', worktree: '/w/atlas-api-feat' } })), { label: 'atlas-api-feat', note: null, kind: 'worktree' });
  assert.deepEqual(groupLabel(node({ project: null, at: { cwd: '/tmp/scratch' } })), { label: 'scratch', note: 'Repository grouping unavailable', kind: 'folder' });
  assert.deepEqual(groupLabel(node({ project: null, at: { cwd: null } })), { label: 'Cwd unavailable', note: null, kind: 'folder' });
  assert.deepEqual(groupLabel(node({ project: 7, at: null })), { label: 'Unknown project', note: null, kind: 'project' });
});

test('XAIBO-PROD-540: a repository key is the common git directory, so the label is the repository name, never ".git"', () => {
  assert.deepEqual(groupLabel(node({ project: null, at: { repo: '/w/atlas-api/.git', worktree: null } })), { label: 'atlas-api', note: null, kind: 'repo' });
  assert.deepEqual(groupLabel(node({ project: null, at: { repo: '/srv/atlas.git', worktree: null } })), { label: 'atlas', note: null, kind: 'repo' });
  assert.deepEqual(groupLabel(node({ project: null, at: { repo: '/w/atlas-api/.git', worktree: '/w/atlas-api' } })), { label: 'atlas-api', note: null, kind: 'worktree' });
  // review L2: a trailing slash and a submodule's common directory; review L1: never a blank label
  assert.equal(groupLabel(node({ project: null, at: { repo: '/w/atlas-api/.git/', worktree: null } })).label, 'atlas-api');
  assert.equal(groupLabel(node({ project: null, at: { repo: '/w/atlas-api/.git/modules/vendor', worktree: null } })).label, 'vendor');
  assert.equal(groupLabel(node({ project: null, at: { repo: '/.git', worktree: null } })).label, 'Repository label unavailable');
});

test('XAIBO-PROD-541 (design §6.13 B4): after collector loss, plain All sessions with nothing loaded shows the last-known live rows', () => {
  const failed = (rows: HistoryRow[] = []): ListState<number> => ({ rows, snippets: new Map(), next: null, status: 'failed', capacity: 2, failed: 'new' });
  const live = [session(3), session(1)];
  assert.deepEqual(lastKnownRows(initialQuery, failed(), live, true), live);
  // D-P4-09: during the gap the first request waits on the dead port, so the list is still loading
  assert.deepEqual(lastKnownRows(initialQuery, { ...failed(), status: 'loading', failed: null }, live, true), live);
  // not lost, a page already shown, nothing in memory, or a list that loaded: no fallback
  assert.equal(lastKnownRows(initialQuery, failed(), live, false), null);
  assert.equal(lastKnownRows(initialQuery, failed([hrow(8)]), live, true), null);
  assert.equal(lastKnownRows(initialQuery, failed(), [], true), null);
  assert.equal(lastKnownRows(initialQuery, { ...failed(), status: 'ready', failed: null }, live, true), null);
  // live rows cannot answer a search, a filter, a group or another mode
  assert.equal(lastKnownRows({ ...initialQuery, search: 'x' }, failed(), live, true), null);
  assert.equal(lastKnownRows({ ...initialQuery, agent: 'codex' }, failed(), live, true), null);
  assert.equal(lastKnownRows({ ...initialQuery, group: { project: 7, at: null } }, failed(), live, true), null);
  assert.equal(lastKnownRows({ ...initialQuery, mode: 'archived' }, failed(), live, true), null);
});

test('E2E-found: only search results carry an order label (design §6.4 "Search relevance"); the header stays one line', () => {
  assert.equal(orderLabel({ ...initialQuery, search: 'x' }), 'Search relevance');
  assert.equal(orderLabel(initialQuery), null);
  assert.equal(orderLabel({ ...initialQuery, mode: 'live' }), null);
});

// re-review N1-N3: the list's load transitions
const base = (extra: Partial<ListState<number>> = {}): ListState<number> => ({ rows: [hrow(8), hrow(6)], snippets: new Map(), next: 6, status: 'ready', capacity: 2, failed: null, ...extra });

test('re-review N1: a resync keeps the cursor (no false end of records); a new query starts empty; Load more keeps rows', () => {
  const r = startLoad(base(), 'resync');
  assert.equal(r.next, 6);
  assert.equal(r.status, 'loading');
  assert.equal(r.rows.length, 2);
  assert.deepEqual(startLoad(base(), 'new'), { rows: [], snippets: new Map(), next: null, status: 'loading', capacity: 50, failed: null });
  assert.equal(startLoad(base(), 'more').status, 'more');
});

test('re-review N2: Load more runs when ready, and again after its own failure; the failure note names what failed', () => {
  assert.equal(canLoadMore(base()), true);
  assert.equal(canLoadMore(base({ status: 'loading' })), false);
  assert.equal(canLoadMore(base({ next: null })), false);
  assert.equal(canLoadMore(base({ status: 'failed', failed: 'more' })), true);
  assert.equal(canLoadMore(base({ status: 'failed', failed: 'resync' })), false);
  assert.equal(failureNote(base({ status: 'failed', failed: 'more' })), 'More records could not be loaded.');
  assert.equal(failureNote(base({ status: 'failed', failed: 'resync' })), 'The list could not be refreshed.');
  assert.equal(failureNote(base({ status: 'failed', failed: 'new', rows: [] })), 'The list could not be loaded.');
  assert.equal(failureNote(base()), null);
});

test('re-review N3: while a first page or resync loads (updates held), updates only change rows already shown', () => {
  const empty = startLoad(base(), 'new');
  assert.deepEqual(mergeLive(empty, [session(9)], true, true).rows, [], 'held: no insert into the loading list');
  const shown = mergeLive(base({ status: 'loading' }), [session(8, { lastActivity: at(30) }), session(9)], true, true);
  assert.deepEqual(shown.rows.map((r) => r.id), [8, 6], 'held: updates by id only');
  const idle = mergeLive(base({ next: null }), [session(9, { lastActivity: at(20) })], true, false);
  assert.deepEqual(idle.rows.map((r) => r.id), [9, 8], 'not held: the plain view inserts within the window (capacity 2)');
  assert.deepEqual(idle.next, { pinned: false, lastActivity: at(8), id: 8 }, 'the trimmed tail comes back with Load more');
});

test('fixed texts (design §6.4)', () => {
  assert.equal(NO_MATCH, 'No matches. Change filters or clear search.');
  // Gate 5 G5c-3 (PRD §5.7): the note also states the per-item index bound (the service's SEARCH_ITEM_LIMIT)
  assert.equal(COVERAGE, 'Search covers retained indexed content; incomplete sources may have gaps. Only the first 64 KiB of each item is searchable.');
});

test('listTexts (XAIBO-PROD-536): Suppressed has its own title and empty text; search and filters never apply there', () => {
  const ok = { loaded: true, failed: false, more: false };
  assert.deepEqual(listTexts({ ...initialQuery, mode: 'suppressed', search: 'x', agent: 'codex' }, ok),
    { title: 'Suppressed', empty: 'No suppressed sessions.', order: null, searching: false });
});

// Gate 5 round 2 security review (MEDIUM): a reload during a search refilled capped pages up to the old row count, so
// one resync could run ~26 capped scans. The refill stops at the first capped page and keeps its cursor (Load more
// continues); the page's capped flag is returned.
test('round 2 review: refill stops at the first capped page and keeps its cursor', async () => {
  const calls: (number | null)[] = [];
  const fetch = async (cursor: number | null, limit: number) => {
    calls.push(cursor);
    const from = cursor ?? 0;
    return { rows: Array.from({ length: from === 0 ? 3 : limit }, (_, i) => from + i), next: from + 50, capped: from === 0 };
  };
  const r = await refill(200, 50, fetch) as { rows: number[]; next: number | null; capped?: boolean };
  assert.deepEqual(calls, [null], 'no further scan after a capped page');
  assert.deepEqual([r.rows, r.next, r.capped], [[0, 1, 2], 50, true]);
});

// Gate 5 round 2 security review (LOW): the "results may be incomplete" state follows the reply that is applied: a new
// query or a reload sets it from its own pages, Load more can only add to it.
test('round 2 review: incompleteAfter: a new query or reload takes its own capped state; Load more keeps an earlier one', async () => {
  const b = await import('../../../src/renderer/history/browse.ts') as Record<string, unknown>;
  assert.equal(typeof b.incompleteAfter, 'function', 'incompleteAfter exported');
  const f = b.incompleteAfter as (prev: boolean, kind: 'new' | 'resync' | 'more', capped: boolean) => boolean;
  assert.equal(f(true, 'new', false), false);
  assert.equal(f(true, 'resync', false), false, 'a reload resets it');
  assert.equal(f(false, 'resync', true), true);
  assert.equal(f(true, 'more', false), true, 'Load more keeps an earlier capped page');
  assert.equal(f(false, 'more', true), true);
  assert.equal(f(false, 'more', false), false);
});

// Gate 5 round 3 G5Ss1-2 (design review 3002): a search page can come back empty yet capped with a `next` (every match it
// read was hidden); the list then offers Load more instead of the "no matches" note, which shows only once nothing is left.
test('G5Ss1-2: an empty capped search page with a next offers Load more, not the empty note', async () => {
  const b = await import('../../../src/renderer/history/browse.ts') as Record<string, unknown>;
  assert.equal(typeof b.emptyShown, 'function', 'emptyShown exported');
  const emptyShown = b.emptyShown as (rows: number, next: unknown) => boolean;
  assert.equal(emptyShown(0, { rank: -1, session: 0, event: 7 }), false, 'more to load: Load more, no empty note');
  assert.equal(emptyShown(0, null), true, 'nothing left: the empty note');
  assert.equal(emptyShown(3, null), false);
});

// Gate 5 round 3 review L3: a capped final page (next null) has no Load more, so its note must not promise one
test('round 3 L3: the incomplete note names Load more only when there is more to load', async () => {
  const b = await import('../../../src/renderer/history/browse.ts') as Record<string, unknown>;
  assert.equal(typeof b.incompleteNote, 'function', 'incompleteNote exported');
  const note = b.incompleteNote as (next: unknown) => string;
  assert.match(note({ rank: -1, session: 0, event: 7 }), /Load more continues it/);
  assert.doesNotMatch(note(null), /Load more/);
  assert.match(note(null), /incomplete/);
});

// Gate 5 second review L4: a capped page earlier in the paging does not mean the last page stopped at the scan limit
test('Gate 5 review L4: the last-page incomplete note does not claim the scan stopped', async () => {
  const b = await import('../../../src/renderer/history/browse.ts') as Record<string, unknown>;
  const note = b.incompleteNote as (next: unknown) => string;
  assert.doesNotMatch(note(null), /stopped|Load more/);
  assert.match(note(null), /may be incomplete/);
});

// Gate 5 round 3 G5St-2 / second review L5: a Load more whose reply unmounts the list leaves focus on the body; the
// results heading takes it (design §5.4)
test('G5St-2: focus left on the body (or nowhere) after a Load more is lost; elsewhere it is kept', async () => {
  const b = await import('../../../src/renderer/history/browse.ts') as Record<string, unknown>;
  assert.equal(typeof b.focusLost, 'function', 'focusLost exported');
  // review 4: only when the element focused at Load more left the page (a click on empty space also leaves the body)
  const lost = b.focusLost as (active: object | null, body: object | null, from: { isConnected: boolean } | null) => boolean;
  const body = {}, button = {}, gone = { isConnected: false }, kept = { isConnected: true };
  assert.equal(lost(null, body, gone), true);
  assert.equal(lost(body, body, gone), true);
  assert.equal(lost(button, body, gone), false, 'focus moved on');
  assert.equal(lost(body, body, kept), false, 'the Load more control is still there: the user put focus on the body');
  assert.equal(lost(body, body, null), false, 'nothing was focused at Load more');
});
