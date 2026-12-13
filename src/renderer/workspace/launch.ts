// XAIBO-PROD-624 (P7-T04 slice E; design §6.7, mock approved 2026-11-27): the renderer's launch model. Main builds and checks
// every command (P7-T02/T03); the renderer only asks (options, preview, launch) through the preload bridge and shows main's
// parsed replies: anything unparsed or a missing bridge is "unavailable". The cwd defaults only from folders sessions were
// evidenced in (never guessed from a title or content) and stays editable.
import { BASE_ENV, parseLaunchOptionsReply, parseLaunchPreviewReply, parseLaunchReply, parseResumeOptionsReply, parseVsCodeReply, type LaunchDestination, type LaunchOptionsReply, type LaunchPreviewReply, type LaunchRefusal, type LaunchReply, type LiveStatus,
  type ResumeOptionsReply, type SessionRow, type VsCodeReply } from '../../shared/ipc.ts';
import { terminalWords } from '../../shared/terminal-words.ts';

/** XAIBO-PROD-796 (V1D, L05c-F4): the renderer has no process.platform; Chromium's user agent names Linux there. */
export const linuxUA = (ua: string) => /\bLinux\b/.test(ua);
export const TERM = terminalWords(typeof navigator !== 'undefined' && linuxUA(navigator.userAgent));
/** XAIBO-PROD-796: the command region; a refusal's reason shows once, in the dialog's status line, except a folder refusal, which the
 *  status line holds back until the field is left (review 1). */
export const previewText = (p: LaunchPreviewReply | null): string =>
  (p?.status === 'ok' ? p.command : p?.status === 'refused' && p.code === 'cwd' ? REFUSAL_TEXT.cwd : 'No command yet.');

export interface LaunchApi {
  options(): Promise<LaunchOptionsReply>;
  preview(ask: { agent: string; profileId: string; cwd: string; destination: LaunchDestination }): Promise<LaunchPreviewReply>;
  launch(previewId: string): Promise<LaunchReply>;
  /** XAIBO-PROD-627: Resume, Fork, Open in VS Code for one stored session. */
  resumeOptions(session: number): Promise<ResumeOptionsReply>;
  resumePreview(session: number, mode: 'resume' | 'fork', confirmed: boolean, destination: LaunchDestination): Promise<LaunchPreviewReply>;
  /** XAIBO-PROD-710 (V1A-T06b): Agent protocol Load, Resume (agy ACP, Codex app-server) or Fork (Codex) of one stored session. */
  protocolPreview(session: number, mode: 'load' | 'resume' | 'fork'): Promise<LaunchPreviewReply>;
  vscode(session: number): Promise<VsCodeReply>;
  /** XAIBO-PROD-702/703: one New worktree ask (main parses it and mints every id); the reply is shown, never trusted for authority. */
  worktree?(ask: Record<string, unknown>): Promise<Record<string, unknown> & { status?: string; code?: string }>;
}
const UNAVAILABLE = { status: 'refused', code: 'unavailable' } as const;
export function launchApi(invoke: ((request: unknown) => Promise<unknown>) | undefined, worktree?: (request: unknown) => Promise<unknown>): LaunchApi {
  const ask = <T>(request: unknown, parse: (x: unknown) => T | null): Promise<T> =>
    invoke ? invoke(request).then((r) => parse(r) ?? (UNAVAILABLE as T), () => UNAVAILABLE as T) : Promise.resolve(UNAVAILABLE as T);
  return {
    options: () => ask({ op: 'options' }, parseLaunchOptionsReply),
    preview: (a) => ask({ op: 'preview', agent: a.agent, profileId: a.profileId, cwd: a.cwd, destination: a.destination }, parseLaunchPreviewReply),
    launch: (previewId) => ask({ op: 'launch', previewId }, parseLaunchReply),
    resumeOptions: (session) => ask({ op: 'resumeOptions', session }, parseResumeOptionsReply),
    resumePreview: (session, mode, confirmed, destination) => ask({ op: 'resumePreview', session, mode, confirmed, destination }, parseLaunchPreviewReply),
    vscode: (session) => ask({ op: 'vscode', session }, parseVsCodeReply),
    protocolPreview: (session, mode) => ask({ op: 'protocolPreview', session, mode }, parseLaunchPreviewReply),
    ...(worktree ? { worktree: (a: Record<string, unknown>) => worktree(a).then((r) => (r && typeof r === 'object' ? r as Record<string, unknown> : UNAVAILABLE), () => UNAVAILABLE) } : {}),
  };
}

export const REFUSAL_TEXT: Record<LaunchRefusal, string> = {
  invalid: 'Xaibo could not read this launch request.',
  unavailable: 'Launch is unavailable right now. Try again in a moment.',
  // XAIBO-PROD-791 (V1D-T04b, decision C): Linux without a usable x-terminal-emulator
  'no-terminal': 'Unavailable: no terminal found. Xaibo opens external launches with x-terminal-emulator; install a terminal that provides it, or use the embedded terminal.',
  busy: 'Another launch just ran. Wait a moment, then try again.',
  disabled: 'This agent cannot be launched from Xaibo.',
  'not-detected': 'This agent was not detected.',
  profile: 'Launch from this profile is not supported yet.',
  executable: "The agent's executable could not be checked.",
  interpreter: 'The executable is a shell or interpreter, which Xaibo never launches.',
  name: "The executable's name is not one this agent uses.",
  cwd: 'Choose an existing folder.',
  id: 'The session ID could not be prepared.',
  placeholder: 'The launch template is not supported.',
  text: 'The launch contains text Xaibo cannot pass safely.',
  env: 'The environment grant is not valid.',
  expired: 'The preview expired. Check the command again.',
  changed: 'The agent changed since the preview. Check the command again.',
  grant: 'The launch grant no longer matches the agent. Launch again to renew it.',
  concurrent: 'This session may still be running elsewhere. Confirm the concurrency warning first.',
  capacity: 'Embedded terminal limit reached. End an embedded terminal first.',
  controlled: 'Controlled here: this session is already controlled in Xaibo.',
  closed: 'Xaibo is quitting. Nothing was started.',
  embedded: 'Embedded needs a session ID Xaibo can match. Use External terminal.',
  worktree: 'Worktree may be partial. Review or remove it before launching here.',
  appserver: 'Codex app-server did not start. Nothing is running.', // XAIBO-PROD-709 (T05b review L2)
  'protocol-capacity': 'Agent protocol limit reached. End an owned channel first.',
};
export const FAILED_TEXT = { write: 'Xaibo could not write the launch script.', open: `${TERM.Name} did not open the launch script.`, spawn: 'The embedded terminal could not start the agent.' } as const;
export const CANCELLED_TEXT = 'Launch grant not given. Nothing was started.';
/** 627 review: main refused a resume as concurrent (the session became live since the options were read): show the warning. */

const CHOICES_MAX = 12;
const base = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p;
/** Evidenced session folders: the chosen agent's first, then the rest; most recent first; distinct; absolute only. */
export function cwdChoices(rows: readonly SessionRow[], agent: string | null): { label: string; cwd: string }[] {
  const order = [...rows].filter((r) => typeof r.cwd === 'string' && r.cwd.startsWith('/'))
    .sort((a, b) => Number(b.agent === agent) - Number(a.agent === agent) || (b.lastActivity ?? 0) - (a.lastActivity ?? 0));
  const cwds = [...new Set(order.map((r) => r.cwd as string))].slice(0, CHOICES_MAX);
  const names = cwds.map(base);
  return cwds.map((cwd, i) => ({ cwd, label: names.indexOf(names[i]!) !== names.lastIndexOf(names[i]!) ? `${names[i]} (${cwd})` : names[i]! }));
}

/** The preview's environment line: the fixed set, plus a profile variable read in Terminal when one is passed through. */
export function envHint(env: readonly string[]): string {
  const extra = env.filter((k) => !(BASE_ENV as readonly string[]).includes(k));
  return `Environment: ${env.join(', ')} (${extra.length ? `${extra.join(', ')} as set in ${TERM.name}'s environment` : 'no granted keys'})`;
}
/** A coarse elapsed label for list rows (an accessible name that changes once a minute, not every second). */
export function minutes(ms: number): string { const m = Math.floor(Math.max(0, ms) / 60_000); return m < 1 ? 'under 1 min' : `${m} min`; }
const LIFE: Record<LiveStatus['lifecycle'], string> = { idle: 'Idle', busy: 'Busy', 'waiting-for-permission': 'Waiting for permission', 'needs-input': 'Needs input', error: 'Error', ended: 'Ended', unknown: 'Unknown' };
/** XAIBO-PROD-627 (design §6.8): the concurrency warning's last known state, confidence, health and time; never a safety claim. */
export function lastKnownLine(s: Pick<LiveStatus, 'lifecycle' | 'confidence' | 'health'> | null, agoMs: number | null): string {
  if (!s) return 'Last known: no status evidence';
  const m = agoMs === null ? null : Math.floor(Math.max(0, agoMs) / 60_000);
  return `Last known: ${LIFE[s.lifecycle]} · ${s.confidence} · Health: ${s.health}${m === null ? '' : m < 1 ? ' · under 1 min ago' : ` · ${m} min ago`}`;
}
/** m:ss, or h:mm:ss from an hour. */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}
