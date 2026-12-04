// XAIBO-PROD-710 (V1A-T06b): main's Agent protocol channel list for the whole window, one shared subscription like owned-list.ts.
// XAIBO-PROD-719 (cleanup B #19): via sharedList.
import { sharedList } from '../shared-list.ts';
import { parseAcpList, parseAcpReply, type AcpChannel } from './acp-model.ts';

const acp = sharedList({ call: (r) => window.xaibo?.acp?.(r), parse: parseAcpReply, listOf: (r) => (r.ok && 'channels' in r ? r.channels : null),
  onPush: (set) => globalThis.window?.xaibo?.onAcp?.((raw) => set(parseAcpList(raw))), cardsOf: (c: AcpChannel) => c.pending.map((p) => p.card) });
/** One op to main (opaque handles and tokens only); null when there is no bridge, it failed or the reply is unreadable. */
export const callAcp = acp.call;
/** GA-6 R-R5: first-seen times per card (as owned-list.ts). */
export const seenAt = acp.seenAt;
export const useAcpList = acp.use;
