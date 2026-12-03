// XAIBO-PROD-710 (V1A-T06b): main's Agent protocol channel list for the whole window, one shared subscription like owned-list.ts.
// ponytail: the listener lives as long as the window, which is the renderer's lifetime anyway.
import { useSyncExternalStore } from 'react';
import { parseAcpList, parseAcpReply, type AcpChannel, type AcpReply } from './acp-model.ts';

/** One op to main (opaque handles and tokens only); null when there is no bridge, it failed or the reply is unreadable. */
export const callAcp = async (request: object): Promise<AcpReply | null> => { try { return parseAcpReply(await window.xaibo?.acp?.(request) ?? null); } catch { return null; } };

let shared: AcpChannel[] = [];
/** GA-6 R-R5: when this window first saw each listed card (as owned-list.ts); pruned to cards main still lists. */
export const seenAt = new Map<string, number>();
const subs = new Set<() => void>();
let on = false, gen = 0, last = '[]';
const set = (list: AcpChannel[]) => {
  const k = JSON.stringify(list); if (k === last) return; last = k; shared = list;
  const cards = new Set(list.flatMap((c) => c.pending.map((p) => p.card)));
  for (const c of seenAt.keys()) if (!cards.has(c)) seenAt.delete(c);
  for (const f of subs) f();
};
// only the newest answer lands: a push supersedes any list read still in flight
const read = async () => { const g = ++gen; const r = await callAcp({ op: 'list' }); if (g === gen) set(r?.ok && 'channels' in r ? r.channels : []); };
const subscribe = (f: () => void) => {
  subs.add(f);
  if (!on) { on = true; globalThis.window?.xaibo?.onAcp?.((raw) => { gen++; set(parseAcpList(raw)); }); void read(); }
  return () => { subs.delete(f); };
};
const snapshot = () => shared;
export const useAcpList = (): AcpChannel[] => useSyncExternalStore(subscribe, snapshot, snapshot);
