// XAIBO-PROD-719 (cleanup B #19): one window-wide list of main's channels (owned-list.ts, acp-list.ts). ponytail: the listener lives as
// long as the window, which is the renderer's lifetime anyway.
import { useSyncExternalStore } from 'react';

export function sharedList<T, R extends object>(o: { call: (request: object) => unknown; parse: (raw: unknown) => R | null;
  listOf: (reply: R) => T[] | null; onPush: (set: (list: T[]) => void) => unknown; cardsOf: (item: T) => string[] }) {
  /** One op to main; null when there is no bridge, it failed or the reply is unreadable. */
  const call = async (request: object): Promise<R | null> => { try { return o.parse(await o.call(request) ?? null); } catch { return null; } };
  let shared: T[] = [];
  /** GA-6 R-R5: when this window first saw each listed card, so "requested hh:mm" survives a remount; pruned to cards main still lists. */
  const seenAt = new Map<string, number>();
  const subs = new Set<() => void>();
  let on = false, gen = 0, last = '[]';
  // code review L9: a list equal to the current one notifies nobody, so no row re-renders
  const set = (list: T[]) => {
    const k = JSON.stringify(list); if (k === last) return; last = k; shared = list;
    const cards = new Set(list.flatMap(o.cardsOf));
    for (const c of seenAt.keys()) if (!cards.has(c)) seenAt.delete(c);
    for (const f of subs) f();
  };
  // only the newest answer lands: a push (main's list as it changed) supersedes any list read still in flight
  const read = async () => { const g = ++gen; const r = await call({ op: 'list' }); if (g === gen) set((r && o.listOf(r)) ?? []); };
  const subscribe = (f: () => void) => {
    subs.add(f);
    if (!on) { on = true; o.onPush((list) => { gen++; set(list); }); void read(); }
    return () => { subs.delete(f); };
  };
  const snapshot = () => shared;
  return { use: (): T[] => useSyncExternalStore(subscribe, snapshot, snapshot), seenAt, call, subscribe }; // subscribe: also the unit-test seam (no DOM)
}
