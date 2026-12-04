// XAIBO-PROD-710 (V1A-T06b; design .handoff/v1a-t06b-design.md with review M1-M4, L3-L5; §6.15.4): the renderer's Agent protocol (ACP)
// model. Main's channel list (acp.ts AcpView) is parsed again (defence in depth): a channel with a bad handle, authority, identity or an
// extra key is dropped; a request that cannot be read is not shown and is counted. Option labels come from the option kind (never
// main's or the agent's text): Deny kinds first, then Allow once, then Allow always (outline) with the agent's own words only as a hint.
// A request's outcome comes only from main's list (review M2); a reply only sets a transient line. Agent text stays plain: callers
// render it through visible().
import { isObj, uuid, type SessionRow } from '../../shared/ipc.ts';
import { hhmm } from './owned-model.ts';

const AUTHORITIES = ['pending', 'controlled', 'stale', 'lost', 'unavailable'] as const;
const OUTCOMES = ['sent', 'expired', 'disconnected'] as const;
const RESULTS = ['sent', 'busy', 'unavailable', 'rejected', 'disconnected', 'cancelled', 'ended', 'failed'] as const;
export type AcpAuthority = (typeof AUTHORITIES)[number];
export type AcpResult = (typeof RESULTS)[number];
export type AcpOption = { id: string; kind: string; name: string; enabled: boolean };
export interface AcpRequest {
  card: string; token: string | null; outcome: (typeof OUTCOMES)[number] | null; kind: 'permission'; title: string; toolKind: string;
  locations: string[]; input: string; incomplete: boolean; options: AcpOption[];
}
export interface AcpChannel {
  handle: string; title: string; session: number | null; agent: string; profile: string; /** GA-2 f5: null when main has none */ profileLabel: string | null;
  nativeId: string | null; authority: AcpAuthority; active: boolean; permission: boolean; pending: AcpRequest[]; coverage: string[]; hidden: number;
}
export type AcpReply = { ok: true; result: AcpResult } | { ok: true; channels: AcpChannel[] } | { ok: false; code: 'invalid' | 'unknown' };

/** Words for a channel's authority (null: controlled, nothing to say). */
export const AUTHORITY_TEXT: Record<AcpAuthority, string | null> = { pending: 'Control pending', controlled: null, stale: 'Control unavailable — authority stale',
  lost: 'Control unavailable — connection lost', unavailable: 'Control unavailable' };
const LABEL: Record<string, string> = { reject_once: 'Deny', reject_always: 'Deny always', allow_once: 'Allow once', allow_always: 'Allow always' };
const RANK: Record<string, number> = { reject_once: 0, reject_always: 1, allow_once: 2, allow_always: 3 };

const LIST_MAX = 32, CARDS_MAX = 64, LINE_MAX = 4096, INPUT_MAX = 64 * 1024;
const str = (v: unknown, max = LINE_MAX): v is string => typeof v === 'string' && v.length <= max;
const strs = (v: unknown, n: number, max = LINE_MAX): v is string[] => Array.isArray(v) && v.length <= n && v.every((x) => str(x, max));
const only = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);

function parseOption(o: unknown): AcpOption | null {
  return isObj(o) && only(o, ['id', 'kind', 'label', 'name', 'enabled']) && str(o.id, 128) && o.id !== '' && str(o.kind, 64) && str(o.label, 256) && str(o.name, 256)
    && typeof o.enabled === 'boolean' ? { id: o.id, kind: o.kind, name: o.name, enabled: o.enabled } : null;
}
function parseRequest(r: unknown): AcpRequest | null {
  if (!isObj(r) || !only(r, ['card', 'token', 'outcome', 'kind', 'title', 'toolKind', 'locations', 'input', 'incomplete', 'options'])) return null;
  const answered = oneOf(OUTCOMES, r.outcome);
  if (!uuid(r.card) || !(r.outcome === null || answered) || !(uuid(r.token) || (r.token === null && answered)) || r.kind !== 'permission' || !str(r.title, 1024)
    || !str(r.toolKind, 64) || !strs(r.locations, 16) || !str(r.input, INPUT_MAX) || typeof r.incomplete !== 'boolean' || !Array.isArray(r.options) || r.options.length < 1 || r.options.length > 8) return null;
  const options = r.options.map(parseOption);
  if (!options.every((o) => o !== null)) return null;
  return { card: r.card, token: r.token as string | null, outcome: r.outcome as AcpRequest['outcome'], kind: 'permission', title: r.title, toolKind: r.toolKind,
    locations: [...r.locations], input: r.input, incomplete: r.incomplete, options: options as AcpOption[] };
}
function parseChannel(c: unknown): AcpChannel | null {
  const keys = ['handle', 'title', 'session', 'agent', 'profile', 'nativeId', 'authority', 'active', 'permission', 'pending', 'coverage'];
  // GA-2 f5: profileLabel is optional (absent = none), a string or null
  if (!isObj(c) || !only(c, Object.hasOwn(c, 'profileLabel') ? [...keys, 'profileLabel'] : keys) || !(c.profileLabel === undefined || c.profileLabel === null || str(c.profileLabel))) return null;
  if (!uuid(c.handle) || !str(c.title, 2048) || !(c.session === null || (Number.isSafeInteger(c.session) && (c.session as number) > 0)) || !str(c.agent, 32) || c.agent === ''
    || !str(c.profile, 128) || c.profile === '' || !(c.nativeId === null || (str(c.nativeId, 256) && c.nativeId !== '')) || !oneOf(AUTHORITIES, c.authority)
    || typeof c.active !== 'boolean' || typeof c.permission !== 'boolean' || !Array.isArray(c.pending) || c.pending.length > CARDS_MAX || !strs(c.coverage, 16, 1024)) return null;
  const all = c.pending.map(parseRequest), pending = all.filter((r): r is AcpRequest => r !== null);
  return { handle: c.handle, title: c.title, session: c.session as number | null, agent: c.agent, profile: c.profile, profileLabel: (c.profileLabel ?? null) as string | null, nativeId: c.nativeId as string | null,
    authority: c.authority, active: c.active, permission: c.permission, pending, coverage: [...c.coverage], hidden: all.length - pending.length };
}
/** Main's channel list; anything but a list is no channels; at most LIST_MAX. */
export function parseAcpList(x: unknown): AcpChannel[] {
  return Array.isArray(x) ? x.slice(0, LIST_MAX).map(parseChannel).filter((c): c is AcpChannel => c !== null) : [];
}
export function parseAcpReply(x: unknown): AcpReply | null {
  if (!isObj(x)) return null;
  if (x.ok === false) return only(x, ['ok', 'code']) && (x.code === 'invalid' || x.code === 'unknown') ? { ok: false, code: x.code } : null;
  if (x.ok !== true) return null;
  if (only(x, ['ok', 'channels'])) return { ok: true, channels: parseAcpList(x.channels) };
  return only(x, ['ok', 'result']) && oneOf(RESULTS, x.result) ? { ok: true, result: x.result } : null;
}

export type AcpChoice = { id: string; label: string; tone: 'danger' | 'allow' | 'outline' | 'off'; disabled: string | false; hint: string | null };
/** Review L3, L4: labels by kind, Deny kinds first, Allow once (filled), Allow always (outline; the agent's words as a hint, never the
 *  label), unknown kinds last and off; main's enabled flag and the channel's permission support honoured. */
export function orderedOptions(req: AcpRequest, permission: boolean): AcpChoice[] {
  return [...req.options].sort((a, b) => (RANK[a.kind] ?? 4) - (RANK[b.kind] ?? 4)).map((o) => {
    const known = Object.hasOwn(LABEL, o.kind);
    const disabled = !permission ? "This agent's requests cannot be answered here" : !known ? 'Unsupported option'
      : !o.enabled || (req.incomplete && o.kind.startsWith('allow')) ? 'Request detail incomplete' : false;
    return { id: o.id, label: known ? LABEL[o.kind]! : 'Unsupported option', tone: !known ? 'off' : o.kind.startsWith('reject') ? 'danger' : o.kind === 'allow_once' ? 'allow' : 'outline',
      disabled, hint: o.kind === 'allow_always' ? o.name : null };
  });
}
/** Why Send prompt is off (null: on); the first words match owned-model's, so promptLine keeps the draft note. */
export function acpCanPrompt(c: AcpChannel, sending: boolean): string | null {
  if (c.authority !== 'controlled') return 'Sending needs current control.';
  if (c.active) return 'A turn is running. Wait for it or Interrupt.';
  return sending ? 'Sending…' : null;
}
/** "sent" means written to the agent (accepted), never that the turn completed. */
export function acpPromptNote(r: string | null, now: number): string {
  if (r === 'sent') return `Prompt sent · ${hhmm(now)}`;
  return r === 'busy' ? 'Prompt not sent — a turn is running' : r === 'unavailable' ? 'Prompt not sent — control unavailable' : 'Prompt not sent — try again';
}
/** Review M2: a card's outcome comes from main's list; a reply says something only when nothing was sent and the card stays open
 *  (710 code review L3: rejected, disconnected or a failed call). */
export const acpRespondNote = (r: string | null): string => (r === 'unavailable' ? 'Response not sent — control unavailable' : r === 'sent' ? '' : 'Response not sent — try again');

/** A row's channel: its stored session (Load, Resume) or agent + profile + native id; review L5, 710 code review L1: a controlled one
 *  wins, then one not lost (pending, stale), else the newest. */
export function acpFor(row: Pick<SessionRow, 'id'> & Partial<Pick<SessionRow, 'agent' | 'profileId' | 'nativeId'>>, list: readonly AcpChannel[]): AcpChannel | null {
  const all = list.filter((c) => c.session === row.id
    || (!!row.agent && !!row.profileId && !!row.nativeId && c.agent === row.agent && c.profile === row.profileId && c.nativeId === row.nativeId));
  return all.find((c) => c.authority === 'controlled') ?? all.find((c) => c.authority === 'pending' || c.authority === 'stale') ?? all.at(-1) ?? null;
}
