// XAIBO-PROD-709 (V1A-T05b): main's Owned controls channel list for the whole window, one shared subscription, so badges in long lists
// (Session list, browser, Agent Map) and the open session read it without a call each. XAIBO-PROD-719 (cleanup B #19): via sharedList.
import { sharedList } from '../shared-list.ts';
import { parseOwnedList, parseOwnedReply, type OwnedEntry } from './owned-model.ts';

const owned = sharedList({ call: (r) => window.xaibo?.owned?.(r), parse: parseOwnedReply, listOf: (r) => (r.status === 'list' ? r.channels : null),
  onPush: (set) => globalThis.window?.xaibo?.onOwned?.((raw) => set(parseOwnedList(raw))), cardsOf: (e: OwnedEntry) => e.requests.map((c) => c.card) });
/** One op to main (opaque handles only; main refuses start from here); null when there is no bridge, it failed or the reply is unreadable. */
export const callOwned = owned.call;
/** GA-6 R-R5: first-seen times per card, outliving a remount. */
export const seenAt = owned.seenAt;
export const useOwnedList = owned.use;
