// V1C-T09b (XAIBO-PROD-763; design §6.17.2 fixed copy DD7-C4/C6/C14; plan V1C-T09 record G section 6): the opt-in sheet's model. The
// Can / Can't box follows the current selection (session scope, usage history, interrupts); the caution and the Details sentences are
// fixed copy; the overhead line leads with the total for the selected definitions; Allow access needs a session scope (at least one
// project) or at least one usage scope. Interrupts need session access (the grant reader refuses control without it).
import type { McpAccessWire, McpProjectWire, McpSaved } from '../../shared/ipc.ts';

export const CAUTION = "Results go to the agent's model provider. Masking is best effort; agents may act on text in results.";
export const MEASURED = 'Measured prompt-token delta unavailable — not qualified';
export const DETAILS = ['4 read tools: sessions, session, search, usage.', 'Allow interrupts adds one tool that only asks for an interrupt; you confirm each one.',
  'Masking is best effort: it does not guarantee that confidential content is removed.', 'Excerpts are pageable: they do not bound what is disclosed over many calls.',
  'Registration grants do not isolate other programs running as your OS user.', 'Xaibo itself makes no model calls or non-loopback connections.',
  'New projects are not included. Project moves change access on the next call.'];
const NO_SCOPE = 'Select session access or a usage scope.';
/** c1: a port request that never answers rejects after WAIT_MS (list pages, previews, proposals and the grant reload). */
export const WAIT_MS = 15_000;
export const within = <T>(p: Promise<T>): Promise<T> => Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error('timeout')), WAIT_MS))]);

export function capability(s: { sessions: boolean; usage: boolean; control: boolean }): { can: string[]; cant: string[] } {
  const can = [...(s.sessions ? ['In the projects you pick:', 'Read session titles, project names and paths',
    'Read short excerpts (up to 500 characters) of prompts, responses, thinking and tool input/output', 'Read usage and cost, agent/profile names, models, times and live status'] : []),
  ...(s.usage ? ['Read selected account usage history across projects'] : []), ...(s.control ? ['Request an interrupt after your confirmation'] : [])];
  const cant = [s.control ? 'Change configuration or grants' : 'Change anything', 'See projects you did not pick',
    s.control ? 'Interrupt without your confirmation or resume a session' : 'Interrupt unless you allow it'];
  return { can, cant };
}

export function overheadText(est: { read: number; control: number } | null, control: boolean): string {
  if (!est) return 'Token overhead unavailable — tool definitions unavailable';
  return control ? `~${est.control} tokens ~est per request (~${est.read} read-only)` : `~${est.read} tokens ~est per request (~${est.control} with interrupts)`;
}

/** readable: the agent/profile pairs whose sessions may be read (Details); absent: the requesting profile only (design §6.17.2). */
export interface Selection { agent: string; profile: string; readable?: { agent: string; profile: string }[]; projects: McpProjectWire[]; usageOn: boolean; usage: string[]; control: boolean }
/** The grant's own bounds (security review T09b 1): a larger selection is refused here with a reason, never sent. */
const MAX_PROFILES = 64, MAX_PROJECTS = 256, MAX_USAGE = 64;
export const TOO_MANY = `Too many selections: at most ${MAX_PROFILES} profiles, ${MAX_PROJECTS} projects and ${MAX_USAGE} usage scopes.`;
const readableOf = (s: Selection) => s.readable ?? [{ agent: s.agent, profile: s.profile }];
const overBounds = (s: Selection) => readableOf(s).length > MAX_PROFILES || s.projects.length > MAX_PROJECTS || (s.usageOn && s.usage.length > MAX_USAGE);
/** Adds x to xs, or removes every item with x's key. */
export const flip = <T>(xs: readonly T[], x: T, key: (v: T) => string): T[] => (xs.some((y) => key(y) === key(x)) ? xs.filter((y) => key(y) !== key(x)) : [...xs, x]);
/** The access sent for the preview, or null when no valid scope is selected or a list is over its bound. */
export function accessOf(s: Selection): McpAccessWire | null {
  if (overBounds(s)) return null;
  const readable = readableOf(s);
  const sessions = s.projects.length && readable.length ? { profiles: readable.map((p) => ({ agent: p.agent, profile: p.profile })), projects: s.projects.map((p) => ({ ...p })) } : null;
  const usage = s.usageOn ? [...s.usage] : [];
  if (!sessions && !usage.length) return null;
  return { sessions, usage, control: !!sessions && s.control };
}
export const allowReason = (s: Selection): string | null => {
  if (accessOf(s)) return null;
  return overBounds(s) ? TOO_MANY : NO_SCOPE;
};
/** A stable key for comparing the access a preview was made for with the current selection. */
export const accessKey = (a: McpAccessWire | null) => JSON.stringify(a);
/** c3 (design §6.17.2): Allow access needs a valid selection and the selected definition estimate, nothing running (a UI gate only:
 *  the service checks again). */
export const canAllow = (o: { access: McpAccessWire | null; busy: boolean; estimates: { read: number; control: number } | null }): boolean =>
  !!o.access && !o.busy && !!o.estimates;
/** Save grants: as Allow access and, after a stale or unknown save, fresh evidence. */
export const canSave = (o: Parameters<typeof canAllow>[0] & { mustReload: boolean }): boolean => canAllow(o) && !o.mustReload;

/** V1C-T09f (XAIBO-PROD-766): the opt-in's debounced configuration preview. run() replaces any pending call; each call gets current(),
 *  false once a newer run() or cancel() happened, so a late reply never lands. Allow access cancels first: the service keeps one preview
 *  per profile, so a late preview would evict the one being applied (preview-invalid). */
export function previewer(ms: number): { run(fn: (current: () => boolean) => void): void; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined, gen = 0;
  const cancel = () => { clearTimeout(timer); timer = undefined; gen++; };
  return { cancel, run(fn) { cancel(); const g = gen; timer = setTimeout(() => { timer = undefined; fn(() => g === gen); }, ms); } };
}
/** A project candidate's identity as the grant holds it. */
export const projectOf = (c: { kind: string; uid?: string; key?: string; path?: string }): McpProjectWire | null =>
  (c.kind === 'project' && c.uid ? { kind: 'project', uid: c.uid } : c.kind === 'repo' && c.key ? { kind: 'repo', key: c.key } : c.kind === 'cwd' && c.path ? { kind: 'cwd', path: c.path } : null);
export const projectKey = (p: McpProjectWire) => `${p.kind}:${p.kind === 'project' ? p.uid : p.kind === 'repo' ? p.key : p.path}`;

/** V1C-T09c (design §6.17.3): the editor's starting selection from the saved grant, exactly (unavailable identities stay selected until
 *  the owner removes them; an addition must be a current candidate, checked by the service). R-c-1: no saved profile (a usage-only
 *  grant) starts from the requesting profile, as a fresh opt-in does. */
export function fromSaved(items: readonly McpSaved[], control: boolean, agent: string, profile: string): Selection {
  const saved = items.flatMap((i) => (i.kind === 'profile' ? [{ agent: i.agent, profile: i.profile }] : []));
  const readable = saved.length ? saved : [{ agent, profile }];
  const projects = items.flatMap((i) => { const p = i.kind === 'usage' || i.kind === 'profile' ? null : projectOf(i); return p ? [p] : []; });
  const usage = items.flatMap((i) => (i.kind === 'usage' ? [i.key] : []));
  return { agent, profile, readable, projects, usageOn: usage.length > 0, usage, control };
}
