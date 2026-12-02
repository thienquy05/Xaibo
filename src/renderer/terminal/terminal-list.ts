// XAIBO-PROD-705 (V1A-T07 follow-up; T07 review H1): main's terminal list for the whole window, without xterm, so badges in long lists
// (Session list, browser, Agent Map) read it per row without a call each, and unit tests that render those rows load it. One shared
// subscription; ponytail: the listener lives as long as the window, which is the renderer's lifetime anyway.
import { useSyncExternalStore } from 'react';
import { parsePtyList, parsePtyMessage, type PtyInfo, type PtyMessage } from './terminal-model.ts';

export type Reply = { ok?: boolean; replay?: unknown; terminals?: unknown; result?: unknown } | null;
/** One typed op to main (opaque handles only); null when there is no bridge or it failed. */
export const call = async (request: object): Promise<Reply> => { try { return (await window.xaibo?.pty?.(request) ?? null) as Reply; } catch { return null; } };
/** Main's terminal messages, validated; returns the unsubscribe. */
export const listen = (fn: (m: PtyMessage) => void) => globalThis.window?.xaibo?.onPty?.((raw) => { const m = parsePtyMessage(raw); if (m) fn(m); }) ?? (() => {});

let shared: PtyInfo[] = [];
const subs = new Set<() => void>();
let on = false, gen = 0;
// 705 review L1: only the newest reply lands (an older running/controlled list never overwrites a later exit or loss)
const read = async () => { const g = ++gen; const r = await call({ op: 'list' }); if (g !== gen) return; shared = parsePtyList(r?.ok ? r.terminals : null); for (const f of subs) f(); };
// 705 review L2: started from the first subscription (render stays pure); the server snapshot is the empty list
const subscribe = (f: () => void) => {
  subs.add(f);
  if (!on) { on = true; listen((m) => { if ('changed' in m) void read(); }); void read(); }
  return () => { subs.delete(f); };
};
const snapshot = () => shared;
export const useTerminalList = (): PtyInfo[] => useSyncExternalStore(subscribe, snapshot, snapshot);
