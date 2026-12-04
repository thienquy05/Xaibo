// XAIBO-PROD-709 (V1A-T05b; design .handoff/v1a-t05b-design.md with review fixes M3-M5, L2, L6, L7; §6.15.4, mock D-A-14): the renderer's
// Owned controls model. Main's channel list (appserver/control.ts Entry) is parsed again (defence in depth): an entry with a bad handle,
// state, identity or an extra key is dropped; a card without a readable id, kind, action, outcome or choices is not shown and counted as
// not shown; any other unreadable part makes the card Deny only with no detail (never a partial card that Allow once would grant whole).
// Words are fixed by id here (main's choice labels are ignored). Agent text stays plain: callers render it through visible().
import { OWNED_ANSWER_MAX, isObj, uuid, type SessionRow } from '../../shared/ipc.ts';

export const STATES = ['starting', 'controlled', 'unavailable', 'detached', 'exited'] as const;
const PROMPTS = ['idle', 'sending', 'unknown'] as const;
export const OUTCOMES = ['sent', 'expired', 'disconnected', 'rejected', 'unknown'] as const;
const KINDS = ['permission', 'input'] as const;
const ACTIONS = ['command', 'fileChange', 'permissions', 'input'] as const;
const CHOICES = ['accept', 'decline', 'answer'] as const;
export type OwnedState = (typeof STATES)[number];
export type OwnedOutcome = (typeof OUTCOMES)[number];
export type ChoiceId = (typeof CHOICES)[number];
export type OwnedChoice = { choice: ChoiceId; disabled: string | false };
export type OwnedQuestion = { id: string; header: string; question: string; options: string[]; other: boolean; secret: boolean };
export interface OwnedCard {
  card: string; kind: (typeof KINDS)[number]; action: (typeof ACTIONS)[number]; outcome: OwnedOutcome | null; choices: OwnedChoice[];
  fields: Partial<Record<keyof typeof FIELD_LABEL, string>>; paths?: { path: string; change: string }[];
  profile?: { network: string; read: string[]; write: string[] }; questions?: OwnedQuestion[];
  /** Review M4: some part could not be read: no detail is shown and only Deny is offered. */
  unreadable: boolean;
}
export interface OwnedEntry {
  handle: string; session: string | null; title: string; profile: string; profileLabel: string; state: OwnedState; active: boolean;
  /** Code review L6: main's prompt state (a turn/start in flight or unanswered), so a remounted region still knows. */
  prompt: (typeof PROMPTS)[number]; requests: OwnedCard[]; visibility: string; warnings: (keyof typeof WARNING_TEXT)[]; notice: string | null; hidden: number;
}
export type OwnedReply = { status: 'list'; channels: OwnedEntry[] } | { status: 'started'; handle: string } | { status: 'refused'; reason: string }
  | { status: 'sent' | 'requested' | 'cancelled' | 'ended' | 'failed' | 'expired' | 'disconnected' | 'rejected' | 'unknown' };

/** The only app-server version main starts (control.ts PIN): every listed channel runs it. */
export const APP_SERVER = '0.160.0';
export const UNREADABLE = 'Request detail unreadable';
export const CHOICE_LABEL: Record<ChoiceId, string> = { accept: 'Allow once', decline: 'Deny', answer: 'Send answer' };
export const OUTCOME_TEXT: Record<OwnedOutcome, string> = { sent: 'Response sent', expired: 'Request expired — response not sent', disconnected: 'Request disconnected — response not sent',
  rejected: 'Response rejected — request no longer current', unknown: 'Response outcome unavailable' };
export const ACTION_TEXT = { command: 'Run command', fileChange: 'Edit files', permissions: 'Change permissions' } as const;
export const FIELD_LABEL = { command: 'Command', cwd: 'Working directory', reason: 'Reason', kind: 'Kind', grantRoot: 'Folder for the session', host: 'Host', protocol: 'Protocol' } as const;
export const SCOPE_TEXT = { command: 'Scope: this command only', fileChange: 'Scope: this change only', permissions: 'Scope: this turn' } as const;
export const WARNING_TEXT = { 'approvals-never': 'Codex approves nothing here: approval policy is never', 'reviewer-not-user': 'Approvals are reviewed by Codex, not by you',
  'full-access': 'Sandbox: full access' } as const;

const LIST_MAX = 32, CARDS_MAX = 64, TEXT_MAX = 1 << 18, LINE_MAX = 4096, ITEMS_MAX = 256;
const str = (v: unknown, max = LINE_MAX): v is string => typeof v === 'string' && v.length <= max;
const strs = (v: unknown, max = TEXT_MAX): v is string[] => Array.isArray(v) && v.length <= ITEMS_MAX && v.every((x) => str(x, max));
const only = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every((k) => keys.includes(k));
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

function parseChoices(v: unknown): OwnedChoice[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > 3) return null;
  const out = v.map((c) => (isObj(c) && only(c, ['choice', 'label', 'disabled']) && oneOf(CHOICES, c.choice) && (c.disabled === false || str(c.disabled))
    ? { choice: c.choice, disabled: c.disabled as string | false } : null));
  return out.every((c) => c !== null) && new Set(out.map((c) => c!.choice)).size === out.length ? out as OwnedChoice[] : null;
}
/** The parts beside id, kind, action, outcome and choices; null: unreadable (review M4). */
function parseDetail(c: Record<string, unknown>): Pick<OwnedCard, 'fields' | 'paths' | 'profile' | 'questions'> | null {
  if (!only(c, ['card', 'kind', 'action', 'outcome', 'choices', 'fields', 'paths', 'profile', 'questions'])) return null;
  const f = c.fields;
  if (!isObj(f) || !Object.entries(f).every(([k, v]) => Object.hasOwn(FIELD_LABEL, k) && str(v, TEXT_MAX))) return null;
  const out: Pick<OwnedCard, 'fields' | 'paths' | 'profile' | 'questions'> = { fields: { ...f } as OwnedCard['fields'] };
  if (c.paths !== undefined) {
    const p = c.paths;
    if (!Array.isArray(p) || p.length > ITEMS_MAX || !p.every((x) => isObj(x) && only(x, ['path', 'change']) && str(x.path, TEXT_MAX) && str(x.change, TEXT_MAX))) return null;
    out.paths = p.map((x) => ({ path: x.path as string, change: x.change as string }));
  }
  if (c.profile !== undefined) {
    const p = c.profile;
    if (!isObj(p) || !only(p, ['network', 'read', 'write']) || !str(p.network) || !strs(p.read) || !strs(p.write)) return null;
    out.profile = { network: p.network, read: [...p.read], write: [...p.write] };
  }
  if (c.questions !== undefined) {
    const q = c.questions;
    if (!Array.isArray(q) || q.length > 32 || !q.every((x) => isObj(x) && only(x, ['id', 'header', 'question', 'options', 'other', 'secret']) && str(x.id, 256) && x.id !== ''
      && str(x.header, TEXT_MAX) && str(x.question, TEXT_MAX) && Array.isArray(x.options) && x.options.length <= 64 && x.options.every((o) => str(o, OWNED_ANSWER_MAX))
      && typeof x.other === 'boolean' && typeof x.secret === 'boolean')) return null;
    out.questions = q.map((x) => ({ id: x.id as string, header: x.header as string, question: x.question as string, options: [...x.options as string[]], other: x.other as boolean, secret: x.secret as boolean }));
  }
  if (c.kind === 'input' && !out.questions?.length) return null; // an input card always asks something
  return out;
}
function parseCard(c: unknown): OwnedCard | null {
  if (!isObj(c) || !uuid(c.card) || !oneOf(KINDS, c.kind) || !oneOf(ACTIONS, c.action) || (c.kind === 'input') !== (c.action === 'input')
    || !(c.outcome === null || oneOf(OUTCOMES, c.outcome))) return null;
  const choices = parseChoices(c.choices);
  if (!choices) return null;
  const base = { card: c.card, kind: c.kind, action: c.action, outcome: c.outcome as OwnedOutcome | null };
  const detail = parseDetail(c);
  if (detail) return { ...base, ...detail, choices, unreadable: false };
  return { ...base, fields: {}, paths: [], choices: choices.map((x) => (x.choice === 'decline' ? x : { choice: x.choice, disabled: UNREADABLE })), unreadable: true };
}
function parseEntry(e: unknown): OwnedEntry | null {
  if (!isObj(e) || !only(e, ['handle', 'session', 'title', 'profile', 'profileLabel', 'state', 'active', 'prompt', 'requests', 'visibility', 'warnings', 'notice', 'hidden'])) return null;
  if (!uuid(e.handle) || !(e.session === null || uuid(e.session)) || !str(e.title, 2048) || !str(e.profile, 128) || e.profile === '' || !str(e.profileLabel)
    || !oneOf(STATES, e.state) || typeof e.active !== 'boolean' || !oneOf(PROMPTS, e.prompt) || !Array.isArray(e.requests) || e.requests.length > CARDS_MAX || !str(e.visibility, 1024)
    || !strs(e.warnings, 64) || !(e.notice === null || str(e.notice, 1024)) || !count(e.hidden)) return null;
  const cards = e.requests.map(parseCard);
  const requests = cards.filter((c): c is OwnedCard => c !== null);
  return { handle: e.handle, session: e.session as string | null, title: e.title, profile: e.profile, profileLabel: e.profileLabel, state: e.state, active: e.active, prompt: e.prompt, requests,
    visibility: e.visibility, warnings: e.warnings.filter((w): w is keyof typeof WARNING_TEXT => Object.hasOwn(WARNING_TEXT, w)), notice: e.notice as string | null,
    hidden: e.hidden + cards.length - requests.length };
}
/** Main's channel list; anything but a list is no channels; at most LIST_MAX. */
export function parseOwnedList(x: unknown): OwnedEntry[] {
  if (!Array.isArray(x)) return [];
  return x.slice(0, LIST_MAX).map(parseEntry).filter((e): e is OwnedEntry => e !== null);
}
const PLAIN = ['sent', 'requested', 'cancelled', 'ended', 'failed', 'expired', 'disconnected', 'rejected', 'unknown'] as const;
export function parseOwnedReply(x: unknown): OwnedReply | null {
  if (!isObj(x)) return null;
  if (x.status === 'list') return only(x, ['status', 'channels']) ? { status: 'list', channels: parseOwnedList(x.channels) } : null;
  if (x.status === 'started') return only(x, ['status', 'handle']) && uuid(x.handle) ? { status: 'started', handle: x.handle } : null;
  if (x.status === 'refused') return only(x, ['status', 'reason']) && str(x.reason, 64) ? { status: 'refused', reason: x.reason } : null;
  return oneOf(PLAIN, x.status) && only(x, ['status']) ? { status: x.status } : null;
}

/** Review M5: a row's channel: agent codex, same profile and native id; a running channel wins over an exited one. */
export function ownedFor(row: Partial<Pick<SessionRow, 'agent' | 'profileId' | 'nativeId'>>, owned: readonly OwnedEntry[]): OwnedEntry | null {
  if (row.agent !== 'codex' || !row.nativeId || !row.profileId) return null;
  const all = owned.filter((e) => e.session === row.nativeId && e.profile === row.profileId);
  return all.find((e) => e.state !== 'exited') ?? all[0] ?? null;
}
/** Review L6: Codex · <profile> · <row title or folder>; before a row matches, main's title (already Codex · <folder>) and the profile. */
export function identity(e: OwnedEntry, row: { title: string | null } | null): string {
  if (!row) return `${e.title} · ${e.profileLabel}`;
  return `Codex · ${e.profileLabel} · ${row.title ?? e.title.replace(/^Codex · /, '')}`;
}
const CONTROL_OFF = 'Sending needs current control.';
/** XAIBO-PROD-709 (visual check, mock D-A-14): the one line under the prompt. Lost control says the draft is kept; otherwise the last
 *  note, else why Send is off. */
export function promptLine(note: string, off: string | null, draft: string): string {
  if (off === CONTROL_OFF) return draft ? `Draft kept. ${off}` : off;
  return note || off || '';
}
/** Why Send prompt is off (null: on). Code review L6: main's prompt state, plus this region's own call in flight. */
export function canPrompt(e: OwnedEntry, s: { sending: boolean }): string | null {
  if (e.state !== 'controlled') return 'Sending needs current control.';
  if (e.active) return 'A turn is running. Wait for it or Interrupt.';
  if (s.sending || e.prompt === 'sending') return 'Sending…';
  return e.prompt === 'unknown' ? 'Prompt outcome unavailable' : null;
}
/** Every question answered: an offered option unless free text is allowed (other, or no options); bounded (review L7). */
export function answersReady(card: OwnedCard, answers: Readonly<Record<string, string>>): boolean {
  const qs = card.kind === 'input' ? card.questions ?? [] : [];
  return qs.length > 0 && qs.every((q) => {
    const a = answers[q.id];
    return typeof a === 'string' && a.length > 0 && a.length <= OWNED_ANSWER_MAX && (q.other || q.options.length === 0 || q.options.includes(a));
  });
}
/** Review M3, L9: Deny first, labels by id; off before armed (300 ms after first render), while sending, without control, once resolved,
 *  and Send answer until every answer is there. The card's own reason (from main) stays first. */
export function cardChoices(card: OwnedCard, s: { armed: boolean; sending: boolean; actionable: boolean; answers?: Readonly<Record<string, string>> }) {
  const why = card.outcome ? OUTCOME_TEXT[card.outcome] : !s.actionable ? 'Control unavailable' : s.sending ? 'Sending…' : !s.armed ? 'Just arrived' : null;
  return [...card.choices].sort((a, b) => Number(b.choice === 'decline') - Number(a.choice === 'decline')).map((c) => ({
    choice: c.choice, label: CHOICE_LABEL[c.choice],
    disabled: c.disabled || why || (c.choice === 'answer' && !answersReady(card, s.answers ?? {}) ? 'Answer every question' : false) as string | false,
  }));
}
/** Code review L9: the one hh:mm (24-hour) of the region: "Prompt sent · hh:mm" and the cards' provenance. */
export const hhmm = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const PROMPT_REFUSED: Record<string, string> = { unavailable: 'control unavailable', invalid: 'prompt not accepted', agent: 'refused by Codex' };
const RESPOND_REFUSED: Record<string, string> = { unavailable: 'control unavailable', choice: 'choice not offered', answers: 'answers not accepted' };
/** Review L2, M3: the transient line for a reply ('' = nothing to say). A card's outcome comes only from main's list, never from a reply. */
export function replyNote(kind: 'prompt' | 'interrupt' | 'respond' | 'end', r: OwnedReply | null, now: number): string {
  if (kind === 'prompt') {
    if (r?.status === 'sent') return `Prompt sent · ${hhmm(now)}`;
    if (r?.status === 'unknown') return 'Prompt outcome unavailable';
    return `Prompt not sent — ${r?.status === 'refused' ? PROMPT_REFUSED[r.reason] ?? 'control unavailable' : 'try again'}`;
  }
  if (kind === 'interrupt') return r?.status === 'requested' ? 'Interrupt requested' : 'Interrupt not sent';
  if (kind === 'end') return r?.status === 'failed' ? 'End failed — processes may still be running' : r === null ? 'End not sent — try again' : '';
  return r?.status === 'refused' ? `Response not sent — ${RESPOND_REFUSED[r.reason] ?? 'try again'}` : '';
}
