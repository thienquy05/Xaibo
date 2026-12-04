// XAIBO-PROD-709 (V1A-T05b): main's Owned controls channel list for the whole window, one shared subscription like terminal-list.ts, so
// badges in long lists (Session list, browser, Agent Map) and the open session read it without a call each. ponytail: the listener lives
// as long as the window, which is the renderer's lifetime anyway.
import { useSyncExternalStore } from 'react';
import { parseOwnedList, parseOwnedReply, type OwnedEntry, type OwnedReply } from './owned-model.ts';

/** One op to main (opaque handles only; main refuses start from here); null when there is no bridge, it failed or the reply is unreadable. */
export const callOwned = async (request: object): Promise<OwnedReply | null> => { try { return parseOwnedReply(await window.xaibo?.owned?.(request) ?? null); } catch { return null; } };

let shared: OwnedEntry[] = [];
/** GA-6 R-R5: when this window first saw each listed card, so "requested hh:mm" survives a remount; pruned to cards main still lists. */
export const seenAt = new Map<string, number>();
const subs = new Set<() => void>();
let on = false, gen = 0, last = '[]';
// code review L9: a list equal to the current one (item/started and the like change no entry) notifies nobody, so no row re-renders
const set = (list: OwnedEntry[]) => {
  const k = JSON.stringify(list); if (k === last) return; last = k; shared = list;
  const cards = new Set(list.flatMap((e) => e.requests.map((c) => c.card)));
  for (const c of seenAt.keys()) if (!cards.has(c)) seenAt.delete(c);
  for (const f of subs) f();
};
// only the newest answer lands: a push (main's list as it changed) supersedes any list read still in flight
const read = async () => { const g = ++gen; const r = await callOwned({ op: 'list' }); if (g === gen) set(r?.status === 'list' ? r.channels : []); };
const subscribe = (f: () => void) => {
  subs.add(f);
  if (!on) { on = true; globalThis.window?.xaibo?.onOwned?.((raw) => { gen++; set(parseOwnedList(raw)); }); void read(); }
  return () => { subs.delete(f); };
};
const snapshot = () => shared;
export const useOwnedList = (): OwnedEntry[] => useSyncExternalStore(subscribe, snapshot, snapshot);
