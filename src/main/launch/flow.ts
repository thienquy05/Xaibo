// XAIBO-PROD-623 (P7-T04 slice D; design §6.7, EC-76, EC-84, EC-85; OQ-P7-1): main's launch flow behind the renderer's launch
// asks. Options come from the service's launch info: an agent without a template, or not detected, stays listed with its
// reason; only the default profile launches (the Terminal script passes no profile directory: a profile root reaches an agent
// only through its environment, which the launch never carries). A preview builds the exact command here (P7-T02), with a
// pre-allocated UUID where the template has {id}; the renderer shows the quoted tokens and never assembles a command. Launch
// takes the preview once (it expires), re-reads the launch info (any change is refused), asks for a launch grant or its renewal
// in a native warning dialog (Cancel first and default; a click within CLICK_MS of opening counts as Cancel; the executable
// path, a short hash, the bound interpreter, the template, the fixed environment and the not-a-sandbox sentence), then opens
// Terminal (terminal.ts revalidates the grant immediately before). The provisional row is registered with the service, and
// acknowledged, before Terminal opens (G7-3: evidence can never precede it); a failed open marks it failed, a refusal removes it.
// A resume re-reads its target before execution and again after a grant dialog: a pending Xaibo resume of the session (G7-1, the
// service reports it disabled) or a liveness change that needs the unconfirmed concurrency warning (G7-2) refuses. One launch at a time. No Electron import (index.ts wires it).
import { realpathSync } from 'node:fs';
import { basename } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { SANDBOX, q, type GrantDialog } from '../grants.ts';
import { BASE_ENV, HEADLESS, type LaunchDestination } from '../../shared/ipc.ts';
import { expiring, PREVIEW_MS, PREVIEWS_MAX } from '../../shared/expiring.ts';
import type { EmbedRequest, EmbedResult } from './embed.ts';
import type { AcpOperation, AcpStart } from '../acp.ts';
/** XAIBO-PROD-719: defined here, not in acp.ts (which imports this module), so neither import is a load-order cycle. */
export const NO_VERIFIED = 'No verified agent protocol support';
import type { LaunchAgentInfo, LaunchOptionsReply, LaunchPreviewReply, LaunchRefusal, LaunchReply, ProvisionalRow, ResumeOptionsReply, ResumeTarget, VsCodeReply } from '../../shared/ipc.ts';
import { buildCommand, quote } from './command.ts';
import { fingerprint, grantLaunch, revalidate, type Check, type Field, type Fingerprint } from './grants.ts';
import { launchInTerminal, type Spawner } from './terminal.ts';
import { terminalWords } from '../../shared/terminal-words.ts';
import { openInVsCode } from './vscode.ts';
import { esc, GRANT_KEY, TEMPLATE } from '../appserver/control.ts';

export type LaunchDialog = GrantDialog;
/** D-A-15 C-M3: a stored session's native thread, as an app-server channel holds it. */
export interface NativeThread { agent: string; profile: string; thread: string }
const native = (t: ResumeTarget): NativeThread => ({ agent: t.agent, profile: t.profileId, thread: t.nativeId });
/** XAIBO-PROD-710 (C-L4, D-A-16): the stored Codex thread an app-server Resume or Fork starts from, built here from the target only. */
export type From = { op: 'resume' | 'fork'; session: number; thread: string };
export interface LaunchFlowDeps {
  dataDir: string;
  /** The service's launch info; null when it did not answer. */
  info(): Promise<LaunchAgentInfo[] | null>;
  uuid(): string;
  /** Wall clock (ms) for the provisional row and the grant. */
  now(): number;
  /** Monotonic clock (ms) for expiry and the click delay. */
  mono(): number;
  /** The native message box; true only for the grant button. */
  confirm(d: LaunchDialog): Promise<boolean>;
  spawner: Spawner;
  /** Registers (or updates, same key) the provisional row; true once the service acknowledged it. */
  register(row: ProvisionalRow): Promise<boolean>;
  /** Removes a row registered for a launch that was refused before Terminal opened; spawned false (GA-3 d4): main proved nothing
   *  spawned, so the service settles its durable launch record too. */
  remove(key: string, spawned?: false): void;
  /** XAIBO-PROD-626: the service's resume target for a stored session; null when it did not answer or the session is gone. */
  target(session: number): Promise<ResumeTarget | null>;
  /** shell.openExternal (SEC1: called only with an allowlisted URL). */
  openExternal(url: string): Promise<void>;
  /** XAIBO-PROD-699 (V1A-T07): starts the granted argv in a main-owned PTY (embed.ts) and registers its terminal unbound under the
   *  provisional row's key; absent: no embedded destination. */
  /** GA-6 R-m6 (§6.15.2): title and detail (the End sheet's text: agent, profile, folder, then the cwd) are escaped for display. */
  embed?(r: EmbedRequest & { key: string; title: string; detail: string; profileId: string }): Promise<EmbedResult>;
  /** XAIBO-PROD-699 (EC-20): a running embedded terminal of this stored session holds live local control here (a real lock).
   *  D-A-15 C-M2/C-M3: index.ts passes the one lock shared with ACP and app-server (and this flow's reserved()); native lets an
   *  app-server channel match its thread by id. */
  controlled?(session: number, native?: NativeThread): boolean;
  /** XAIBO-PROD-701 (V1A-T06): why an Agent protocol operation is not offered for an agent (null: offered); absent: none listed. */
  protocol?(agent: string, op: 'start' | 'load' | 'resume' | 'fork'): string | null;
  /** XAIBO-PROD-702 (V1A-T09 review M9): true when the cwd is inside a pending (outcome unknown), partial or removing worktree. */
  worktreeBlocked?(cwd: string): Promise<boolean>;
  /** XAIBO-PROD-708 (D-A-15 Part B): main's Agent protocol registry: the bundled declaration's arguments (for the preview) and its
   *  start, which runs only from launch(); absent: no protocol destination. */
  acp?: { args(agent: string): readonly string[] | null; start(q: { agent: string; profileId: string; cwd: string; op: AcpOperation; session?: number; exe: string }): Promise<AcpStart> };
  /** XAIBO-PROD-709 (V1A-T05b; review H1, M1, L5): main's Codex app-server start (owned control), called in process only from launch()
   *  after the grant; index.ts issues the single-use token for its own window. absent: no Codex Agent protocol destination. */
  appserver?: { start(q: { profileId: string; profileLabel: string; cwd: string; envKeys: string[]; profileRoot: string | null; loginPath: string | null; from?: From }): Promise<{ ok: true; handle: string } | { ok: false; reason: string }> };
}

const NOT_DETECTED = 'Not detected';
const PROFILE_UNSUPPORTED = 'Launch from this profile is not supported yet';
// XAIBO-PROD-624: a profile chosen by a login environment variable launches with that one name passed through (its value is
// read in Terminal, from the same login environment Xaibo detected it in); a manually added profile cannot launch yet.
// 624 security review: only a known profile-directory variable, never one a compromised service names (NODE_OPTIONS, DYLD_*…)
const PROFILE_ENV = new Set(['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME']);
export const launchable = (p: { default: boolean; envKey: string | null }) => p.default || (p.envKey !== null && PROFILE_ENV.has(p.envKey));
export const CLICK_MS = 750;
// 623 security review (MEDIUM/LOW): launches at least GAP_MS apart and none within COOLDOWN_MS of a cancelled grant, so a
// compromised renderer can neither flood Terminal nor reopen the grant sheet at once. ponytail: per-launch confirmation stays the
// in-app dialog (design §6.7); a native one per launch is recorded as a residual (D-P7-08).
export const GAP_MS = 2_000, COOLDOWN_MS = 5_000;
const WORSE = { 'not-live': 0, uncertain: 1, live: 2 } as const; // G7-2, review M2: a warning confirmed at one liveness covers no worse one
const CONTROLLED = 'Controlled here: this session is already controlled in Xaibo'; // 710 code review L5: any holder (terminal, ACP, app-server)
// XAIBO-PROD-710 (T06b review M3): why a stored session cannot take an Agent protocol Load, Resume or Fork
const FOLDER = 'Original folder unknown; resume disabled';
const NOT_ACP = 'Not started with agent protocol in Xaibo', NOT_APPSERVER = 'Agent protocol not available for this session';
const RUNNING = 'Session may be running; agent protocol resume needs it stopped';
// XAIBO-PROD-708: the registry's refusals as launch replies. ponytail: any other reason (an agent's sign-in hint, a protocol error
// after spawn) is 'unavailable' here; give it its own words when an owner needs them.
const ACP_REFUSAL: Record<string, LaunchRefusal> = { capacity: 'capacity', controlled: 'controlled', concurrent: 'concurrent', busy: 'busy', closed: 'closed',
  'grant required': 'grant', 'renewal required': 'grant', cwd: 'cwd', profile: 'profile', unavailable: 'changed', invalid: 'invalid', [NO_VERIFIED]: 'disabled' };
// XAIBO-PROD-709 (T05b review L2): the owned control's start refusals as launch replies; anything else is unavailable
const APPSERVER_REFUSAL: Record<string, LaunchRefusal> = { capacity: 'protocol-capacity', version: 'changed', token: 'expired', handshake: 'appserver', 'spawn-failed': 'appserver',
  grant: 'grant', closed: 'closed', worktree: 'worktree', controlled: 'controlled', target: 'changed', concurrent: 'concurrent' }; // XAIBO-PROD-710 review L1
const CHANGED: Record<Field, string> = { exe: 'the executable path', 'exe-hash': "the executable's contents", entry: 'its interpreter', template: 'the argument template', env: 'the environment keys' };

/** The native grant (or renewal) confirmation; the executable as fingerprinted before the dialog opens. */
export function launchDialog(name: string, agent: string, fp: Fingerprint, args: readonly string[], check: Check, cwd: string, envKeys: readonly string[] = [], embedded: boolean | 'protocol' = false,
  linux = process.platform === 'linux'): LaunchDialog {
  const t = terminalWords(linux); // XAIBO-PROD-796 (L05c-F4): Linux opens x-terminal-emulator, not Terminal
  // XAIBO-PROD-709 (T05b review L4): the Agent protocol (Codex app-server) wording
  const where = embedded === 'protocol' ? 'for Owned controls' : embedded ? 'in an embedded terminal' : t.in;
  const renew = !check.ok && check.blocked === 'renewal required' ? check.field : null;
  const detail = [
    `Agent: ${q(name)} (${agent})`,
    `Executable: ${q(fp.exeReal)}`,
    `SHA-256: ${fp.exeSha256.slice(0, 12)}…`,
    `Interpreter: ${fp.entry ? q(fp.entry.path) : 'none bound (a native program, or one found through PATH when it runs)'}`,
    `Template: [${args.map(q).join(',')}]`,
    `Environment: ${[...BASE_ENV, ...envKeys].join(', ')} only`,
    `In: ${q(cwd)}`, // 623 security review: the working directory of this launch
    ...(renew ? [`Changed: ${CHANGED[renew]}`] : []),
    '', embedded === 'protocol' ? 'Starts Codex app-server for Owned controls in Xaibo. Xaibo holds the connection; it is not a sandbox.'
      : embedded ? 'Starts the interactive CLI in an embedded terminal in Xaibo. Xaibo holds the terminal; it is not a sandbox.' : `Starts the interactive CLI ${t.in}. Xaibo observes the session; ${t.name} keeps control.`, '', SANDBOX,
  ].join('\n');
  return renew
    ? { type: 'warning', title: 'Renew launch grant', message: `This agent's launch changed since you granted it. Allow launching it as shown?\n\n${SANDBOX}`, detail, buttons: ['Cancel', 'Renew grant'], defaultId: 0, cancelId: 0, noLink: true }
    : { type: 'warning', title: 'Grant launch', message: `Allow Xaibo to start this agent ${where}?\n\n${SANDBOX}`, detail, buttons: ['Cancel', 'Grant launch'], defaultId: 0, cancelId: 0, noLink: true };
}

interface Preview {
  agent: string; profileId: string; cwd: string; nativeId: string | undefined; exe: string; args: string[]; names: string[]; envKeys: string[];
  /** XAIBO-PROD-626: the grant this kind binds (the agent for Launch, <agent>-resume / <agent>-fork), the provisional row's id
   *  (Launch: the pre-allocated one; Resume: the session's; Fork: none) and the re-read before execution (the agent's entry when
   *  nothing changed). */
  grantKey: string; rowNativeId: string | null; recheck: () => Promise<LaunchAgentInfo | null | 'concurrent' | 'controlled'>;
  /** XAIBO-PROD-699 (V1A-T07): where it runs; lock: the resumed session (its embedded terminal locks it from spawn, review H1). */
  destination: LaunchDestination; lock: number | null; native?: NativeThread;
  /** G7R-1: liveness only, after the acknowledged registration (the launch's own reservation disables the resume template, so
   *  recheck cannot run there); null when it may open. */
  safe: () => Promise<null | 'concurrent' | 'changed' | 'controlled'>;
  /** XAIBO-PROD-708: an Agent protocol start, Load or Resume (lock: the stored session); launch() calls acp.start, nothing else. */
  acpOp?: AcpOperation;
  /** XAIBO-PROD-709: a Codex app-server start; launch() asks the grant, then calls appserver.start, nothing else. */
  appserver?: true;
  /** XAIBO-PROD-710: a Codex app-server Resume or Fork of this stored thread. */
  from?: From;
}
const sameAgent = (a: LaunchAgentInfo | undefined, p: Pick<Preview, 'exe' | 'names' | 'profileId' | 'envKeys'>) => !!a && a.executable === p.exe && a.names.join('\0') === p.names.join('\0')
  && a.profiles.some((x) => x.id === p.profileId && launchable(x) && (x.envKey === null ? [] : [x.envKey]).join('\0') === p.envKeys.join('\0'));

export function launchFlow(d: LaunchFlowDeps) {
  const previews = expiring<Preview>({ ttlMs: PREVIEW_MS, max: PREVIEWS_MAX, now: () => d.mono() });
  let busy = false, lastLaunch = -Infinity, cooldownUntil = -Infinity, lastVsCode = -Infinity;
  const reserving = new Set<number>(); // D-A-15 C-M2: an embedded resume's session from its last lock check until the PTY is registered
  const refused = <T>(code: Extract<LaunchReply, { status: 'refused' }>['code']) => ({ status: 'refused', code }) as T;
  const hold = (p: Preview, argv: string[]): LaunchPreviewReply => {
    const previewId = d.uuid();
    previews.keep(previewId, p);
    return { status: 'ok', previewId, command: argv.map(quote).join(' '), cwd: p.cwd, env: [...BASE_ENV, ...p.envKeys] };
  };
  /** The agent and profile a launch of any kind needs: detected, launchable profile, its pass-through variable. */
  const agentFor = (info: LaunchAgentInfo[], agent: string, profileId: string) => {
    const a = info.find((x) => x.agent === agent);
    if (!a) return 'invalid' as const;
    if (a.executable === null) return 'not-detected' as const;
    const prof = a.profiles.find((p) => p.id === profileId);
    if (!prof) return 'invalid' as const;
    if (!launchable(prof)) return 'profile' as const;
    return { a, exe: a.executable, envKeys: prof.default || prof.envKey === null ? [] : [prof.envKey] };
  };
  const reasonText = { invalid: 'This agent is not in the catalog', 'not-detected': NOT_DETECTED, profile: PROFILE_UNSUPPORTED } as const;
  /** XAIBO-PROD-708 (D-A-15 Part B, review B-M1): an Agent protocol preview; the registry asks its own <agent>-acp grant at start.
   *  Code review M1: launch() re-reads the launch info and refuses unless the executable, names, profile variable and arguments are
   *  the ones this preview showed (target: the stored session's own re-read, Load and Resume). */
  const protocolHold = async (info: LaunchAgentInfo[], agent: string, profileId: string, cwdAsked: string, op: AcpOperation, lock: number | null,
    target?: () => Promise<'controlled' | 'concurrent' | 'changed' | null>): Promise<LaunchPreviewReply> => {
    const args = d.acp?.args(agent);
    if (!args || !d.protocol || d.protocol(agent, op) !== null) return refused('disabled');
    const f = agentFor(info, agent, profileId);
    if (typeof f === 'string') return refused(f);
    const { exe, envKeys } = f, names = [...f.a.names];
    const b = buildCommand({ agent, executable: exe, args, cwd: cwdAsked, names, envKeys });
    if (!b.ok) return refused(b.reason);
    let cwd: string;
    try { cwd = realpathSync.native(cwdAsked); } catch { return refused('cwd'); }
    if (await d.worktreeBlocked?.(cwd)) return refused('worktree'); // review B-L1: a stored folder too
    const recheck = async () => {
      const x = await target?.();
      if (x === 'controlled' || x === 'concurrent') return x;
      if (x === 'changed') return null;
      const y = (await d.info())?.find((a) => a.agent === agent);
      return y && sameAgent(y, { exe, names, profileId, envKeys }) && isDeepStrictEqual(d.acp?.args(agent), args) ? y : null;
    };
    return hold({ agent, profileId, cwd, nativeId: undefined, exe, args: [...args], names, envKeys, grantKey: `${agent}-acp`, rowNativeId: null, destination: 'protocol',
      lock, acpOp: op, safe: async () => null, recheck }, b.argv);
  };
  /** XAIBO-PROD-709 (V1A-T05b; review L4): Codex's Agent protocol preview: the exact <codex> app-server command under GRANT_KEY; the
   *  re-read compares the agent and profile and that the protocol is still offered (never ACP arguments). */
  // XAIBO-PROD-710 (scope 6, C-L4): from (Resume, Fork) and target (the stored session's own re-read) come only from protocolPreview
  const appserverHold = async (info: LaunchAgentInfo[], profileId: string, cwdAsked: string, mode: 'start' | 'resume' | 'fork' = 'start', from?: From,
    target?: () => Promise<'controlled' | 'concurrent' | 'changed' | null>): Promise<LaunchPreviewReply> => {
    if (!d.appserver || !d.protocol || d.protocol('codex', mode) !== null) return refused('disabled');
    const f = agentFor(info, 'codex', profileId);
    if (typeof f === 'string') return refused(f);
    const { exe, envKeys } = f, names = [...f.a.names], args = [...TEMPLATE];
    const b = buildCommand({ agent: 'codex', executable: exe, args, cwd: cwdAsked, names, envKeys });
    if (!b.ok) return refused(b.reason);
    let cwd: string;
    try { cwd = realpathSync.native(cwdAsked); } catch { return refused('cwd'); }
    if (await d.worktreeBlocked?.(cwd)) return refused('worktree');
    const recheck = async () => {
      const x = await target?.();
      if (x === 'controlled' || x === 'concurrent') return x;
      if (x === 'changed') return null;
      const y = (await d.info())?.find((a) => a.agent === 'codex');
      return y && sameAgent(y, { exe, names, profileId, envKeys }) && d.protocol?.('codex', mode) === null ? y : null; // review L2: this mode
    };
    return hold({ agent: 'codex', profileId, cwd, nativeId: undefined, exe, args, names, envKeys, grantKey: GRANT_KEY, rowNativeId: null, destination: 'protocol',
      lock: null, appserver: true, ...(from ? { from } : {}), safe: async () => null, recheck }, b.argv);
  };
  return {
    /** D-A-15 C-M2: true while an embedded resume of this stored session is between its last lock check and its registration. */
    reserved: (session: number) => reserving.has(session),
    async options(): Promise<LaunchOptionsReply> {
      const info = await d.info();
      if (!info) return refused('unavailable');
      return { status: 'ok', agents: info.map((a) => ({
        agent: a.agent, name: a.name, version: a.version,
        disabled: 'disabled' in a.launch ? a.launch.disabled : a.executable === null ? NOT_DETECTED : null,
        preallocatedId: 'args' in a.launch && a.launch.preallocatedId,
        profiles: a.profiles.map((p) => ({ id: p.id, label: p.label, disabled: launchable(p) ? null : PROFILE_UNSUPPORTED })),
        ...(d.protocol ? { protocol: d.protocol(a.agent, 'start') } : {}),
      })) };
    },
    async preview(ask: { agent: string; profileId: string; cwd: string; destination?: LaunchDestination }): Promise<LaunchPreviewReply> {
      const info = await d.info();
      if (!info) return refused('unavailable');
      if (ask.destination === 'protocol') { // XAIBO-PROD-708: the terminal template and its disabled reason do not apply
        if (ask.agent === 'codex' && d.appserver) return appserverHold(info, ask.profileId, ask.cwd); // XAIBO-PROD-709: main's own app-server route
        return protocolHold(info, ask.agent, ask.profileId, ask.cwd, 'start', null);
      }
      if ((ask.destination ?? 'external') === 'external' && d.spawner.available?.() === false) return refused('no-terminal'); // XAIBO-PROD-791: before any dialog
      const a0 = info.find((x) => x.agent === ask.agent);
      if (a0 && !('args' in a0.launch)) return refused('disabled');
      const f = agentFor(info, ask.agent, ask.profileId);
      if (typeof f === 'string') return refused(f);
      const { a, exe, envKeys } = f;
      if (!('args' in a.launch)) return refused('disabled');
      const args = [...a.launch.args];
      // T07 review M2: control needs a session-id binding; without a pre-allocated id a launch binds by folder, so Embedded is refused
      if (ask.destination === 'embedded' && !a.launch.preallocatedId) return refused('embedded');
      const nativeId = a.launch.preallocatedId ? d.uuid() : undefined;
      const b = buildCommand({ agent: a.agent, executable: exe, args, ...(nativeId ? { nativeId } : {}), cwd: ask.cwd, names: a.names, envKeys });
      if (!b.ok) return refused(b.reason);
      let cwd: string;
      try { cwd = realpathSync.native(ask.cwd); } catch { return refused('cwd'); }
      if (await d.worktreeBlocked?.(cwd)) return refused('worktree');
      const names = [...a.names], profileId = ask.profileId;
      return hold({ agent: a.agent, profileId, cwd, nativeId, exe, args, names, envKeys, grantKey: a.agent, rowNativeId: nativeId ?? null, safe: async () => null, destination: ask.destination ?? 'external', lock: null,
        recheck: async () => { const x = (await d.info())?.find((y) => y.agent === a.agent); return x && 'args' in x.launch && isDeepStrictEqual(x.launch.args, args) && sameAgent(x, { exe, names, profileId, envKeys }) ? x : null; } }, b.argv);
    },
    /** XAIBO-PROD-626 (P7-T05, P7-T09): what one stored session offers; each null is available, a string says why not. */
    async resumeOptions(session: number): Promise<ResumeOptionsReply> {
      const [t, info] = await Promise.all([d.target(session), d.info()]);
      if (!t || !info) return refused('unavailable');
      const f = agentFor(info, t.agent, t.profileId);
      const base = typeof f === 'string' ? reasonText[f] : 'disabled' in f.a.launch ? f.a.launch.disabled : t.cwd === null ? FOLDER : null;
      const of = (x: ResumeTarget['resume']) => ('disabled' in x ? x.disabled : base);
      // XAIBO-PROD-699 (EC-20): a session Controlled here is locked against a second resume (Fork writes a new session)
      const locked = !!d.controlled?.(session, native(t));
      // XAIBO-PROD-710 (review M3): the agent's offer, then this session's own checks, as protocolPreview applies them (fork: no lock, any liveness)
      const proto = (mode: 'load' | 'resume' | 'fork') => d.protocol?.(t.agent, mode) ?? (typeof f === 'string' ? reasonText[f]
        : t.agent === 'codex' ? (t.appserver ? null : NOT_APPSERVER) : t.acp ? null : NOT_ACP)
        ?? (mode !== 'fork' && locked ? CONTROLLED : mode !== 'fork' && t.liveness !== 'not-live' ? RUNNING : t.cwd === null ? FOLDER : null);
      return { status: 'ok', resume: locked ? CONTROLLED : of(t.resume), fork: of(t.fork), vscode: t.vscode, liveness: t.liveness,
        // XAIBO-PROD-719 (DL-A12): no protocol line when the agent has no verified support for any of the three
        ...(d.protocol && (['load', 'resume', 'fork'] as const).some((m) => d.protocol?.(t.agent, m) !== NO_VERIFIED) ? { protocol: { load: proto('load'), resume: proto('resume'), fork: proto('fork') } } : {}) };
    },
    /** Resume runs in the session's original folder with the catalog's resume template; Fork with the fork template (FR-21). */
    async resumePreview(session: number, mode: 'resume' | 'fork', confirmed = false, destination: LaunchDestination = 'external'): Promise<LaunchPreviewReply> {
      if (destination === 'protocol') return refused('invalid'); // code review L1: Agent protocol has its own protocolPreview
      if (destination === 'external' && d.spawner.available?.() === false) return refused('no-terminal'); // XAIBO-PROD-791: before any dialog
      const [t, info] = await Promise.all([d.target(session), d.info()]);
      if (!t || !info) return refused('unavailable');
      if (mode === 'resume' && d.controlled?.(session, native(t))) return refused('controlled'); // XAIBO-PROD-699 (EC-20): the warning cannot override it
      if (mode === 'fork' && destination === 'embedded') return refused('embedded'); // T07 review M2: a fork binds by folder, never by id
      const tpl = t[mode];
      // 626 reviews: never headless (checked again here), only agents with a bundled enabled launch template (an imported catalog's
      // resume template never runs), and a resume of a session not proven idle only after the concurrency warning (EC-20)
      if ('disabled' in tpl || tpl.args.some((x) => HEADLESS.test(x))) return refused('disabled');
      if (mode === 'resume' && t.liveness !== 'not-live' && !confirmed) return refused('concurrent');
      const f = agentFor(info, t.agent, t.profileId);
      if (typeof f === 'string') return refused(f);
      if (!('args' in f.a.launch)) return refused('disabled');
      if (t.cwd === null) return refused('cwd');
      const { a, exe, envKeys } = f, args = [...tpl.args], nativeId = t.nativeId;
      const b = buildCommand({ agent: a.agent, executable: exe, args, nativeId, cwd: t.cwd, names: a.names, envKeys });
      if (!b.ok) return refused(b.reason);
      let cwd: string;
      try { cwd = realpathSync.native(t.cwd); } catch { return refused('cwd'); }
      if (await d.worktreeBlocked?.(cwd)) return refused('worktree');
      const names = [...a.names], profileId = t.profileId;
      // ponytail: confirmed comes from the renderer, so the warning is a UX guard, not a main-process control (like D-P7-08)
      const warnedAt = mode === 'resume' && confirmed ? t.liveness : 'not-live';
      return hold({ agent: a.agent, profileId, cwd, nativeId, exe, args, names, envKeys, grantKey: `${a.agent}-${mode}`, rowNativeId: mode === 'resume' ? nativeId : null, destination, lock: mode === 'resume' ? session : null, native: native(t),
        safe: async () => {
          if (mode !== 'resume') return null;
          if (d.controlled?.(session, native(t))) return 'controlled';
          const t3 = await d.target(session);
          return !t3 ? 'changed' : WORSE[t3.liveness] > WORSE[warnedAt] ? 'concurrent' : null;
        },
        recheck: async () => {
          if (mode === 'resume' && d.controlled?.(session, native(t))) return 'controlled'; // an embedded resume bound meanwhile
          const [t2, i2] = await Promise.all([d.target(session), d.info()]);
          if (mode === 'resume' && t2 && WORSE[t2.liveness] > WORSE[warnedAt]) return 'concurrent'; // G7-2: the warning is needed (again) now
          const x = i2?.find((y) => y.agent === a.agent), tpl2 = t2?.[mode];
          return x && t2 && tpl2 && 'args' in tpl2 && isDeepStrictEqual(tpl2.args, args) && t2.nativeId === nativeId && sameAgent(x, { exe, names, profileId, envKeys }) ? x : null;
        } }, b.argv);
    },
    /** XAIBO-PROD-708 (D-A-15 Part B; review B-M1, B-M2, B-L1): Agent protocol Load or Resume of a stored session an Agent protocol
     *  channel of this Xaibo recorded, only while it is not live anywhere (no warning override, as app-server resume), never under the
     *  EC-20 lock, in its stored folder; a preview launch() takes once. XAIBO-PROD-710 (D-A-16): for Codex, app-server Resume or Fork
     *  of a session started over app-server (Resume under the same lock and liveness rules; Fork at any liveness, never locked). */
    async protocolPreview(session: number, mode: 'load' | 'resume' | 'fork'): Promise<LaunchPreviewReply> {
      const [t, info] = await Promise.all([d.target(session), d.info()]);
      if (!t || !info) return refused('unavailable');
      if (!d.protocol || d.protocol(t.agent, mode) !== null) return refused('disabled'); // review L2: Codex load, agy fork never reach a dialog
      if (t.agent === 'codex' && mode !== 'load') { // XAIBO-PROD-710 (scope 6, D-A-16): app-server Resume or Fork; before the t.acp check
        if (!t.appserver) return refused('unavailable');
        if (mode === 'resume' && d.controlled?.(session, native(t))) return refused('controlled'); // the shared EC-20 lock, no override
        if (mode === 'resume' && t.liveness !== 'not-live') return refused('concurrent'); // a fork writes a new thread: any liveness
        if (t.cwd === null) return refused('cwd');
        const { profileId, nativeId, cwd } = t;
        return appserverHold(info, profileId, cwd, mode, { op: mode, session, thread: nativeId }, async () => {
          if (mode === 'resume' && d.controlled?.(session, native(t))) return 'controlled';
          const t2 = await d.target(session);
          if (mode === 'resume' && t2 && t2.liveness !== 'not-live') return 'concurrent';
          return !t2 || t2.agent !== 'codex' || !t2.appserver || t2.profileId !== profileId || t2.nativeId !== nativeId || t2.cwd !== cwd ? 'changed' : null;
        });
      }
      if (!d.acp || mode === 'fork') return refused('disabled');
      if (!t.acp) return refused('unavailable');
      if (d.controlled?.(session, native(t))) return refused('controlled');
      if (t.liveness !== 'not-live') return refused('concurrent');
      if (t.cwd === null) return refused('cwd');
      const { agent, profileId, nativeId, cwd } = t;
      return protocolHold(info, agent, profileId, cwd, mode, session, async () => {
        if (d.controlled?.(session, native(t))) return 'controlled';
        const t2 = await d.target(session);
        if (t2 && t2.liveness !== 'not-live') return 'concurrent';
        return !t2 || !t2.acp || t2.agent !== agent || t2.profileId !== profileId || t2.nativeId !== nativeId || t2.cwd !== cwd ? 'changed' : null;
      });
    },
    /** Open in VS Code (FR-22, SEC1): only for a session whose handoff is verified, only the allowlisted URL. */
    async openVsCode(session: number): Promise<VsCodeReply> {
      if (d.mono() - lastVsCode < GAP_MS) return refused('busy'); // 626 security review: spaced like launches
      const t = await d.target(session);
      if (!t) return refused('unavailable');
      if (t.vscode !== null) return refused('disabled');
      const r = await openInVsCode(t.nativeId, d.openExternal); // openInVsCode opens only the SEC1-allowlisted URL
      if (r === 'opened') lastVsCode = d.mono();
      return r === 'opened' ? { status: 'opened' } : r === 'failed' ? { status: 'failed' } : refused('id');
    },
    async launch(previewId: string): Promise<LaunchReply> {
      const t = d.mono();
      if (busy || t - lastLaunch < GAP_MS || t < cooldownUntil) return refused('busy'); // the preview is kept
      const p = previews.take(previewId); // single use
      if (!p) return refused('expired');
      busy = true;
      try {
        const a = await p.recheck();
        if (a === 'concurrent' || a === 'controlled') return refused(a);
        if (!a) return refused('changed');
        if (await d.worktreeBlocked?.(p.cwd)) return refused('worktree'); // M9: checked again at launch
        if (p.acpOp) { // XAIBO-PROD-708: the registry checks the lock, liveness and its grant again and reserves before spawn
          if (!d.acp) return refused('disabled');
          const r = await d.acp.start({ agent: p.agent, profileId: p.profileId, cwd: p.cwd, op: p.acpOp, exe: p.exe, ...(p.lock !== null ? { session: p.lock } : {}) });
          lastLaunch = d.mono(); // it may have spawned
          if (r.ok) return { status: 'started', key: r.handle };
          if (r.reason === 'cancelled') { cooldownUntil = d.mono() + COOLDOWN_MS; return { status: 'cancelled' }; }
          return refused(ACP_REFUSAL[r.reason] ?? 'unavailable');
        }
        const spec = { exe: p.exe, template: p.args, envKeys: p.envKeys };
        const check = await revalidate(d.dataDir, p.grantKey, spec);
        if (!check.ok) {
          const fp = await fingerprint(p.exe); // taken before the dialog opens: the grant binds what it showed
          if (!fp) return refused('executable');
          const opened = d.mono();
          const yes = await d.confirm(launchDialog(a.name, p.agent, fp, p.args, check, p.cwd, p.envKeys, p.appserver ? 'protocol' : p.destination === 'embedded'));
          if (!yes || d.mono() - opened < CLICK_MS) { cooldownUntil = d.mono() + COOLDOWN_MS; return { status: 'cancelled' }; }
          try { await grantLaunch(d.dataDir, p.grantKey, spec, 'bundled', fp, d.now()); } catch { return refused('changed'); }
          const b = await p.recheck(); // G7-2: the dialog took time; liveness or the target may have changed
          if (b === 'concurrent' || b === 'controlled') return refused(b);
          if (!b) return refused('changed');
        }
        if (p.appserver) { // XAIBO-PROD-709 (review H1, M1): granted; one in-process start, no provisional row, Terminal, PTY or ACP
          if (!d.appserver) return refused('disabled');
          const prof = a.profiles.find((x) => x.id === p.profileId);
          const profileRoot = p.envKeys.length ? prof?.root ?? null : null;
          if (!prof || (p.envKeys.length && profileRoot === null)) return refused('profile'); // never the default home by omission
          const r = await d.appserver.start({ profileId: p.profileId, profileLabel: prof.label, cwd: p.cwd, envKeys: [...p.envKeys], profileRoot, loginPath: a.loginPath ?? null, ...(p.from ? { from: p.from } : {}) });
          lastLaunch = d.mono(); // it may have spawned
          return r.ok ? { status: 'started', key: r.handle } : refused(APPSERVER_REFUSAL[r.reason] ?? 'unavailable');
        }
        const key = d.uuid();
        const row: ProvisionalRow = { key, agent: p.agent, profileId: p.profileId, cwd: p.cwd, nativeId: p.rowNativeId, startedAt: d.now(), state: 'starting', reason: null };
        if (!(await d.register(row))) { d.remove(key, false); return refused('unavailable'); } // G7-3: no acknowledged row, no Terminal (reviews M1: nor an orphan)
        // G7R-1: the acknowledgement can take seconds; liveness may have changed meanwhile (a failing read refuses). ponytail: the
        // milliseconds between this read and the spawn stay unchecked (terminal.ts revalidates the grant there, not liveness)
        const late = await p.safe().catch(() => 'changed' as const);
        if (late) { d.remove(key, false); return refused(late); }
        if (p.destination === 'embedded') { // XAIBO-PROD-699 (V1A-T07): the PTY sink instead of Terminal; same grant, argv and row
          if (!d.embed) { d.remove(key, false); return refused('disabled'); }
          let e: EmbedResult;
          try {
            if (p.lock !== null && d.controlled?.(p.lock, p.native)) { d.remove(key, false); return refused('controlled'); } // review L1: right before the spawn
            if (p.lock !== null) reserving.add(p.lock); // C-M2: no await since the check; held through the version read until registered
            const prof = a.profiles.find((x) => x.id === p.profileId), profileRoot = prof?.root ?? null, folder = esc(basename(p.cwd));
            e = await d.embed({ agent: p.agent, profileId: p.profileId, grantKey: p.grantKey, executable: p.exe, args: p.args, ...(p.nativeId ? { nativeId: p.nativeId } : {}), cwd: p.cwd, names: p.names, envKeys: p.envKeys,
              dataDir: d.dataDir, key, title: `${a.name} · ${folder}`, detail: `${esc(a.name)} · ${esc(prof?.label ?? p.profileId)} · ${folder}\nIn: ${q(p.cwd)}`, loginPath: a.loginPath ?? null, profileRoot, lock: p.lock });
          } catch (err) { d.remove(key); throw err; } finally { if (p.lock !== null) reserving.delete(p.lock); }
          if (e.status === 'blocked') { d.remove(key, false); return refused('grant'); }
          if (e.status === 'refused') { d.remove(key, false); return refused(e.reason); }
          lastLaunch = d.mono();
          if (e.status === 'started') return { status: 'started', key };
          if (!(await d.register({ ...row, state: 'failed', reason: 'spawn' }))) d.remove(key); // never a Starting… row that keeps a lock
          return { status: 'failed', key, reason: 'spawn' };
        }
        let r: Awaited<ReturnType<typeof launchInTerminal>>;
        try { r = await launchInTerminal({ agent: p.agent, grantKey: p.grantKey, executable: p.exe, args: p.args, ...(p.nativeId ? { nativeId: p.nativeId } : {}), cwd: p.cwd, names: p.names, envKeys: p.envKeys, dataDir: d.dataDir,
          profileRoot: a.profiles.find((x) => x.id === p.profileId)?.root ?? null, loginPath: a.loginPath ?? null }, d.spawner, d.now()); } // XAIBO-PROD-791 review M1, L2
        catch (e) { d.remove(key); throw e; }
        if (r.status === 'blocked') { d.remove(key, false); return refused('grant'); }
        if (r.status === 'refused') { d.remove(key, false); return refused(r.reason); }
        lastLaunch = d.mono();
        if (r.status === 'started') return { status: 'started', key };
        if (!(await d.register({ ...row, state: 'failed', reason: r.reason }))) d.remove(key); // never a Starting… row that keeps a lock
        return { status: 'failed', key, reason: r.reason };
      } finally { busy = false; }
    },
  };
}
