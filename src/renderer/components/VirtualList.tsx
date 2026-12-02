// The one list primitive (P4-T03; design §5.1 virtualized record list, §5.2): @tanstack/react-virtual with variable
// heights and overscan 3; a semantic list whose DOM holds the viewport records plus overscan and the tab-stop record;
// one roving tab stop that follows its record by key; Arrow/Home/End within the loaded range; ArrowDown at the loaded
// end fetches once; explicit Load more keeps focus and announces politely; rows changing above the record in view keep
// it in place. Offsets are CSSOM style properties, which the CSP allows (no inline style blocks).
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { anchorShift, createEdgeFetch, focusIndex, layoutSignature, nextFocus, pageAnnouncement, pickAnchor, revealDelta, revealDue, revealPort, scrollerClipped, shouldReveal, startHidden } from './virtual-list-model.ts';

type Key = string | number; // our keys; the library's own key type also allows bigint

export interface VirtualListProps<T> {
  items: readonly T[];
  getKey: (item: T) => string | number;
  /** XAIBO-PROD-578: `tabStop` = this record is the list's one tab stop (its own controls join the Tab order only then). */
  render: (item: T, index: number, tabStop: boolean) => ReactNode;
  label: string;
  /** XAIBO-PROD-437 (design §8.1): each focusable row's short, stable name (never its whole content). */
  itemLabel: (item: T) => string;
  /** XAIBO-PROD-437 review M1: the row that starts as the tab stop (kept mounted, so focus can be restored to it). */
  initialFocusKey?: Key | null;
  estimateSize: number;
  hasMore: boolean;
  loading: boolean;
  onLoadMore: () => void;
  /** XAIBO-PROD-450 (G4d-2; design §6.3): a request to show the first or last item; each new `n` scrolls once, after
   *  the items it came with render (a list mounted with a request applies it once it has items). */
  anchor?: { to: 'start' | 'end'; n: number } | null;
  /** XAIBO-PROD-538 (P5-T18a part 2a; design §6.5.1): an ARIA tree instead of a list. Items take the caller's attributes
   *  (level, expanded, selected, position in its level); the caller's keys replace the list keys (a number = handled, focus that
   *  index; null = not handled); each new `focus.n` moves the tab stop and focus to that key (collapse, eviction). Its
   *  paging items live inside the tree, so no list continuation is shown. */
  tree?: { attrs: (item: T) => Record<string, string | number | boolean | undefined>; onKey: (e: KeyboardEvent<HTMLUListElement>, index: number) => number | null; focus: { key: Key; n: number } | null };
  /** XAIBO-PROD-575: a list's focus request, as the tree's (each new `n` brings that record into view and focuses it). */
  focus?: { key: Key; n: number } | null;
  /** XAIBO-PROD-575 review L2: records before the first loaded one were dropped, so positions and the size are unknown. */
  moreBefore?: boolean;
}

const OVERSCAN = 3;

/** A record outside its scroller's visible part (clipped to the window, below the sticky frame's padding). */
const framePadPx = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--x-frame-pad')) || 8;
function outOfView(el: HTMLElement, scroller: HTMLElement): boolean {
  return revealDelta(el.getBoundingClientRect(), revealPort(scroller.getBoundingClientRect(), innerHeight, framePadPx())) !== 0;
}

/** XAIBO-PROD-530 (D-P5-11): keyboard focus on something in the list whose top is hidden shows it from its start, every
 *  scroller's scroll padding included (a 200 % text record taller than the room below the top band). Synchronous, so the
 *  browser's own nearest-edge focus scroll, before or after it, keeps that start. Mouse focus never scrolls; nor does
 *  the window regaining focus (no related target). */
function showStart(el: Element, from: EventTarget | null) {
  const sc = el.closest('.x-vlist');
  if (!(el instanceof HTMLElement) || !sc || !el.matches(':focus-visible')) return;
  if (startHidden(el.getBoundingClientRect(), revealPort(sc.getBoundingClientRect(), innerHeight, framePadPx()), from !== null)) el.scrollIntoView({ block: 'start' });
}

export function VirtualList<T>({ items, getKey, render, label, itemLabel, initialFocusKey = null, estimateSize, hasMore, loading, onLoadMore, anchor = null, tree, focus = null, moreBefore = false }: VirtualListProps<T>) {
  const focusReq = tree?.focus ?? focus;
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const keys = useMemo(() => items.map(getKey), [items, getKey]);
  const count = items.length;

  // Focus follows its record by key (review M1); a removed record hands focus to its neighbour (L1).
  const [focusedKey, setFocusedKey] = useState<Key | null>(initialFocusKey);
  const pendingFocus = useRef<Key | null>(null);
  const seenFocus = useRef<number | null>(null); // XAIBO-PROD-538: the last tree focus request taken (in the effect below)
  const lastIndex = useRef(-1);
  const focused = focusIndex(keys, focusedKey, lastIndex.current);
  lastIndex.current = focused;
  const listHadFocus = useRef(false);
  const tabStop = focused >= 0 ? focused : count > 0 ? 0 : -1;
  const edge = useMemo(createEdgeFetch, []);

  const rangeExtractor = useCallback((range: Range) => {
    const r = defaultRangeExtractor(range);
    return tabStop >= 0 && !r.includes(tabStop) ? [...r, tabStop].sort((a, b) => a - b) : r; // the tab stop stays mounted (M3)
  }, [tabStop]);
  const getItemKey = useCallback((i: number) => keys[i]!, [keys]); // stable unless keys change (L5)
  const v = useVirtualizer({ count, getScrollElement: () => scrollRef.current, estimateSize: () => estimateSize, overscan: OVERSCAN, getItemKey, rangeExtractor });

  // XAIBO-PROD-439 (design §2.4): rows re-measured with the same records (text spacing, text size, width) can push the
  // focused record out of view; bring it back, but only one that was in view before (review HIGH: never fight the
  // user's scrolling) and never for a change of records (live deltas, paging).
  const total = v.getTotalSize();
  const measuredKeys = useRef(keys);
  const layoutSig = useRef('');
  const revealUntil = useRef(0);
  useLayoutEffect(() => {
    const changed = measuredKeys.current !== keys;
    measuredKeys.current = keys;
    const list = listRef.current;
    if (!list) return;
    const cs = getComputedStyle(list);
    const sig = layoutSignature({ width: list.clientWidth, fontSize: cs.fontSize, lineHeight: cs.lineHeight, letterSpacing: cs.letterSpacing, wordSpacing: cs.wordSpacing });
    const due = revealDue(layoutSig.current, sig, performance.now(), revealUntil.current);
    layoutSig.current = sig;
    revealUntil.current = due.until;
    if (!shouldReveal(focusedKey, due.due, changed)) return;
    const el = document.activeElement as HTMLElement | null;
    const sc = scrollRef.current;
    if (!el || !sc || !listRef.current?.contains(el)) return;
    if (outOfView(el, sc)) el.scrollIntoView({ block: 'nearest' });
  }, [total, keys]);

  // Scroll anchor (M2): the keys in view and measured sizes as of the last render.
  // ponytail: O(loaded rows) per scroll frame (measurementsCache copy); fine while the window is a few pages, revisit
  // with eviction (design §5.2: at most 3 pages kept).
  const prev = useRef<{ keys: readonly Key[]; inView: Key[]; sizes: Map<Key, number> }>({ keys: [], inView: [], sizes: new Map() });
  const record = () => {
    const el = scrollRef.current;
    const top = el?.scrollTop ?? 0;
    const bottom = top + (el?.clientHeight ?? 0);
    const inView = v.getVirtualItems().filter((x) => x.end > top && x.start < bottom).map((x) => x.key as Key);
    prev.current = { keys, inView, sizes: new Map(v.measurementsCache.map((m) => [m.key as Key, m.size])) };
  };
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const p = prev.current;
    if (!el || el.scrollTop <= 0 || p.keys === keys) return;
    const anchor = pickAnchor(p.keys, keys, p.inView);
    if (anchor === null) return;
    const shift = anchorShift(p.keys, keys, anchor, (k) => p.sizes.get(k) ?? estimateSize);
    if (shift) el.scrollTop += shift;
  }, [keys, estimateSize]);
  // XAIBO-PROD-450: after the record-keeping anchor above, so a replaced window lands at its requested edge
  const anchored = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!anchor || anchored.current === anchor.n || count === 0) return;
    anchored.current = anchor.n;
    v.scrollToIndex(anchor.to === 'end' ? count - 1 : 0, { align: anchor.to });
  }, [anchor?.n, count]);
  useLayoutEffect(() => { // XAIBO-PROD-538: a tree's focus request brings its record into view
    const i = focusReq ? keys.indexOf(focusReq.key) : -1;
    if (i >= 0) v.scrollToIndex(i, { align: 'auto' });
  }, [focusReq?.n]);
  useEffect(() => {
    record();
    // XAIBO-PROD-538 review L3: a tree's focus request is taken in a committed render only, ahead of the removed-record
    // neighbour rule (collapse hands focus to the ancestor, not to whatever took the old index)
    if (focusReq && focusReq.n !== seenFocus.current) {
      seenFocus.current = focusReq.n;
      pendingFocus.current = focusReq.key;
      if (focusedKey !== focusReq.key) setFocusedKey(focusReq.key);
    } else if (focusedKey !== null && !keys.includes(focusedKey) && focused >= 0 && listHadFocus.current) { // L1: neighbour
      pendingFocus.current = keys[focused]!;
      setFocusedKey(keys[focused]!);
    }
    if (pendingFocus.current !== null) {
      const i = keys.indexOf(pendingFocus.current);
      const el = i >= 0 ? listRef.current?.querySelector<HTMLElement>(`[data-index="${i}"]`) : null;
      if (el) {
        el.focus({ preventScroll: true });
        pendingFocus.current = null;
        // XAIBO-PROD-439: scrollToIndex moves only this list's scroller; a list inside a scrolling page (the Dashboard)
        // also needs the page moved, or the focused record stays below the window
        // (only when the page clips the scroller: inside a scroller that fits, scrolling here fought scrollToIndex)
        const sc = scrollRef.current;
        if (sc && scrollerClipped(sc.getBoundingClientRect(), innerHeight, framePadPx()) && outOfView(el, sc)) el.scrollIntoView({ block: 'nearest' });
      }
    }
  });

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    // Only the list's own records, unmodified keys (L4): nested controls keep their keys.
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.target as Element).parentElement !== listRef.current) return;
    if (tree) {
      const t = tree.onKey(e, focused);
      if (t === null) return;
      e.preventDefault();
      if (t === focused || t < 0 || t >= count) return; // review L4
      pendingFocus.current = keys[t]!;
      setFocusedKey(keys[t]!);
      v.scrollToIndex(t, { align: 'auto' });
      return;
    }
    const n = nextFocus(focused, e.key, count);
    if (n === null) return;
    e.preventDefault();
    pendingFocus.current = null;
    if (!loading && edge(e.key, focused, count, hasMore, keys[count - 1])) onLoadMore(); // latch only when it fetches (L2)
    if (n < 0 || n === focused) return;
    pendingFocus.current = keys[n]!;
    setFocusedKey(keys[n]!);
    v.scrollToIndex(n, { align: 'auto' });
  };

  // Continuation (M4): Load more stays focusable while loading; a polite status announces; when the last page arrives
  // and the button goes away, focus moves to the first record of that page (XAIBO-PROD-692: no end text) instead of the body.
  const moreFocused = useRef(false);
  const loadStart = useRef<number | null>(null);
  const firstNew = useRef<number | null>(null);
  const [announce, setAnnounce] = useState('');
  useEffect(() => {
    if (loading) { if (loadStart.current === null) { loadStart.current = count; firstNew.current = count; } setAnnounce(pageAnnouncement(count, count, true)); return; }
    if (loadStart.current !== null) { setAnnounce(pageAnnouncement(loadStart.current, count, false)); loadStart.current = null; }
  }, [loading, count]);
  useEffect(() => {
    // XAIBO-PROD-692 (DD5-06): no end sentence to land on; the last loaded record takes the focus Load more had
    if (!hasMore && moreFocused.current) {
      moreFocused.current = false;
      const i = Math.min(firstNew.current ?? keys.length - 1, keys.length - 1);
      if (i >= 0) { pendingFocus.current = keys[i]!; setFocusedKey(keys[i]!); v.scrollToIndex(i, { align: 'auto' }); }
    }
  }, [hasMore]);

  return (
    <>
      <div className="x-vlist" ref={scrollRef} onScroll={record}>
        <ul
          className="x-vlist-items" ref={listRef} role={tree ? 'tree' : undefined} aria-label={label} data-count={count} onKeyDown={onKeyDown}
          onFocus={(e) => { listHadFocus.current = true; showStart(e.target, e.relatedTarget); }} onBlur={(e) => { if (!listRef.current?.contains(e.relatedTarget as Node | null)) listHadFocus.current = false; }}
          style={{ height: `${v.getTotalSize()}px` }}
        >
          {v.getVirtualItems().map((vi) => (
            <li
              key={vi.key} data-index={vi.index} ref={v.measureElement} className="x-vlist-item"
              tabIndex={vi.index === tabStop ? 0 : -1} aria-posinset={moreBefore ? undefined : vi.index + 1} aria-setsize={hasMore || moreBefore ? -1 : count} aria-label={itemLabel(items[vi.index]!)}
              {...(tree ? { role: 'treeitem', 'aria-posinset': undefined, 'aria-setsize': undefined, ...tree.attrs(items[vi.index]!) } : {})}
              onFocus={() => setFocusedKey(keys[vi.index]!)} style={{ transform: `translateY(${vi.start}px)` }}
            >
              {render(items[vi.index]!, vi.index, vi.index === tabStop)}
            </li>
          ))}
        </ul>
      </div>
      {hasMore ? (
        <p className="x-vlist-end">
          More records available{' '}
          <button
            type="button" className="x-button" aria-disabled={loading || undefined}
            onClick={() => { if (!loading) onLoadMore(); }}
            onFocus={() => { moreFocused.current = true; }} onBlur={(e) => { if (e.relatedTarget) moreFocused.current = false; }} // removal blurs with no target
          >{loading ? 'Loading next page' : 'Load more'}</button>
        </p>
      ) : null}{/* XAIBO-PROD-692 (DD5-06): no end-of-list sentence */}
      <p className="x-sr-only" aria-live="polite">{announce}</p>{/* polite, without taking the page's status role (health) */}
    </>
  );
}
