// XAIBO-PROD-625 (P7-T06; design §3.2, §6.9, C27): the ownership badge's view model over the ownership classifier
// (service/status/ownership.ts). The MVP has no authoritative control or detached evidence, so every session is Observed
// externally, a session Xaibo launched in Terminal included; health Detached never becomes ownership. A provisional launch row
// is Ownership unavailable (it is not yet a session).
import { ownership, OWNERSHIP_TEXT, type Ownership } from '../../service/status/ownership.ts';
import type { SessionRow } from '../../shared/ipc.ts';
import type { IconId } from './icons.ts';
import type { PtyInfo } from '../terminal/terminal-model.ts';
import { ownedFor, type OwnedEntry } from '../owned/owned-model.ts';

/** XAIBO-PROD-705 review M1 (design §6.15.2): control-lost is a session whose held control was lost with the service: "Ownership
 *  unavailable", never the provisional row's "awaiting session evidence" (it is a session). */
export type OwnershipView = Ownership | 'control-lost';
export const OWNERSHIP_VIEW_TEXT: Record<OwnershipView, string> = { ...OWNERSHIP_TEXT, 'control-lost': 'Ownership unavailable' };
export const OWNERSHIP_ICON: Record<OwnershipView, IconId> = { 'observed-externally': 'external', 'controlled-here': 'control', detached: 'unlink', unavailable: 'unknown', 'control-lost': 'unknown' };
/** 625 a11y review: read as the Ownership field (design C27); hidden where the visible words do not say it already. */
export const spokenPrefix = (o: OwnershipView) => (o === 'observed-externally' || o === 'controlled-here' ? 'Ownership: ' : '');
/** XAIBO-PROD-705 (V1A-T07): a running embedded terminal bound to this session is live local control (Controlled here); after a service
 *  loss it is Ownership unavailable; anything else is observation. ponytail: no authoritative detach evidence yet (T05/T06 add it). */
/** XAIBO-PROD-709 (V1A-T05b review M5): an owned Codex app-server channel matched by agent, profile and native id: controlled = Controlled
 *  here, running without control or exited (code review L2: lost) = Ownership unavailable, our own channel's notLoaded = Detached;
 *  starting changes nothing. */
export function ownershipOf(row: Pick<SessionRow, 'id'> & Partial<Pick<SessionRow, 'agent' | 'profileId' | 'nativeId'>>, terms: readonly PtyInfo[] = [], owned: readonly OwnedEntry[] = []): OwnershipView {
  const t = terms.find((x) => x.session === row.id && x.running && !x.exit && x.authority !== 'unbound');
  if (ownership({ control: t ? { holder: 'this-xaibo', live: true, fresh: t.authority === 'controlled' } : null }) === 'controlled-here') return 'controlled-here';
  const o = ownedFor(row, owned)?.state;
  if (o === 'controlled') return 'controlled-here';
  if (o === 'detached') return 'detached';
  return t?.authority === 'lost' || o === 'unavailable' || o === 'exited' ? 'control-lost' : 'observed-externally';
}
