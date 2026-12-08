// XAIBO V1A-T05 (EC-68, S-22; design .handoff/v1a-t05-design.md with its adopted review fixes H1, M1-M5, L1-L9): main's Codex
// app-server control. One stdio `codex app-server` per owned thread (no shared daemon, proxy or attach: S6/Q3), at most four live.
// Main owns spawn authority: a main-issued launch token (single use, its window, short-lived; review M4), the exact pinned version,
// the launch grant (key codex-appserver) revalidated immediately before spawn with argv[0] its bound realpath, argv [app-server],
// an environment only ptyEnv built (no credential or Xaibo key, CRED14) and the validated launch folder. Identity (pid + start) is
// recorded right after spawn or the start fails (review M1); teardown signals only recorded identities and their descendants and
// never reports stopped without them. The renderer gets opaque handles and cards: a card is bound to its process, rpc id and thread,
// answered once, only with a choice it offered, never within 300 ms of being shown (L9), and only with exactly what it displayed
// (H1); text is shown in full up to a bound or Allow once is disabled, with controls, bidi and zero-width characters escaped (M2).
// The service gets ids and states only (status.ts) under a control generation; while it is down nothing is sent for the owner.
// Logs carry fixed codes and counts only. No Electron import (index.ts wires it).
// XAIBO-PROD-707 (D-A-15 Part C; design .handoff/v1a-d15-design.md Part C with review C-M1..C-M3, C-L1..C-L4): a ticket main issued
// with from (never the renderer) resumes or forks a stored thread: params exactly { threadId, excludeTurns: true }; the reply id is
// checked (resume: the same id in the spawn cwd; fork: a new uuid forked from the source). For every start the pin is the exact
// version of the granted bytes (exactVersion after revalidate, C-M1). Resume takes the shared EC-20 lock (embedded terminal, ACP,
// app-server, flow reservation) before any await, and the stored session, re-read right before spawn, must be the ticket's Codex
// app-server-eligible session in its cwd and not live (no override); fork runs at any liveness and locks nothing on its source.
// controlled() also matches threads started or forked here by thread id (C-M3).
import { realpathSync } from 'node:fs';
import { basename } from 'node:path';
import type { InitializeParams } from '../../service/adapters/codex/appserver/generated/InitializeParams.ts';
import type { RequestId } from '../../service/adapters/codex/appserver/generated/RequestId.ts';
import type { CommandExecutionRequestApprovalResponse } from '../../service/adapters/codex/appserver/generated/v2/CommandExecutionRequestApprovalResponse.ts';
import type { FileChangeRequestApprovalResponse } from '../../service/adapters/codex/appserver/generated/v2/FileChangeRequestApprovalResponse.ts';
import type { GrantedPermissionProfile } from '../../service/adapters/codex/appserver/generated/v2/GrantedPermissionProfile.ts';
import type { ThreadForkParams } from '../../service/adapters/codex/appserver/generated/v2/ThreadForkParams.ts';
import type { ThreadResumeParams } from '../../service/adapters/codex/appserver/generated/v2/ThreadResumeParams.ts';
import type { PermissionsRequestApprovalResponse } from '../../service/adapters/codex/appserver/generated/v2/PermissionsRequestApprovalResponse.ts';
import type { ThreadStartParams } from '../../service/adapters/codex/appserver/generated/v2/ThreadStartParams.ts';
import type { ToolRequestUserInputResponse } from '../../service/adapters/codex/appserver/generated/v2/ToolRequestUserInputResponse.ts';
import type { TurnInterruptParams } from '../../service/adapters/codex/appserver/generated/v2/TurnInterruptParams.ts';
import type { TurnStartParams } from '../../service/adapters/codex/appserver/generated/v2/TurnStartParams.ts';
import { createRpc, OPT_OUT, type Rpc } from '../../service/adapters/codex/appserver/rpc.ts';
import { toEvs } from '../../service/adapters/codex/appserver/status.ts';
import type { Held, HoldOptions } from '../../service/spawn.ts';
import { IPC_VERSION, isObj, parseOwnedOp, uuid, type OwnedEv, type ResumeTarget, type ServiceCommand } from '../../shared/ipc.ts';
import { buildCommand } from '../launch/command.ts';
import type { NativeThread } from '../launch/flow.ts';
import { revalidate } from '../launch/grants.ts';
import { ptyEnv, type Profile } from '../pty/env.ts';
import { recordMembers, refresher, teardown, type Snapshot } from '../pty/teardown.ts';

export const PIN = '0.160.0';
export const VISIBILITY = 'Codex Desktop / VS Code visibility not verified for this thread'; // EC-68: no verified catalog row says otherwise
/** XAIBO-PROD-709 (T05b review L4): the launch flow grants and control.ts revalidates exactly this key and template. */
export const GRANT_KEY = 'codex-appserver', TEMPLATE: readonly string[] = ['app-server'];
const MAX_LINE = 1 << 20; // threat 5: a longer line is dropped whole
const TOKEN_MS = 60_000, TOKENS = 16, SHOWN_MS = 300, GRACE_MS = 2000, TICK_MS = 50, REFRESH_MS = 5000;
const CARDS = 16, DONE_KEPT = 16, CLOSED_KEPT = 8, FIELD_MAX = 64 * 1024, FILE_ITEMS = 64, FILE_CHANGES = 256;
// ponytail: the flood budget is a guess (review M5: ~8 MiB per 10 s); tune it with evidence from the live check
const LIMITS = { live: 4, floodBytes: 8 << 20, floodWindowMs: 10_000 };
const TOO_LARGE = 'A request could not be shown (too large)', TOO_LONG = 'Request too long to show in full';
const LOST = 'Control unavailable — connection lost', FLOOD = 'Control unavailable — protocol flood', REFUSED = 'Control unavailable';
const UNREADABLE = 'Request detail unreadable';
const STALE = 'Control unavailable — authority stale'; // XAIBO-PROD-709 (T05b review M2, §6.15.2)
const CAPACITY = 'Agent protocol limit reached. End an owned channel first.'; // T05b code review L9: the renderer's protocol-capacity words

// review M2 (the renderer's visible() rule, plus zero-width): C0, C1 and DEL as \xHH; GA-6 R-m7: every format character (bidi,
// zero-width, soft hyphen, tags, interlinear annotation), line and paragraph separators and the Hangul fillers as \uHHHH (\u{H…} past the BMP);
// GA-6 minor 3: also private-use, unassigned, the unusual spaces and the braille blank, as grants.ts UNSAFE
const CONTROL = /[\u{0}-\u{1f}\u{7f}-\u{9f}]/gu;
const INVISIBLE = /[\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\u{a0}\u{1680}\u{2000}-\u{200a}\u{202f}\u{205f}\u{3000}\u{115f}\u{1160}\u{3164}\u{ffa0}\u{2800}]/gu;
const hex = (c: string, w: number) => c.codePointAt(0)!.toString(16).toUpperCase().padStart(w, '0');
export const esc = (s: string) => s.replace(CONTROL, (c) => `\\x${hex(c, 2)}`).replace(INVISIBLE, (c) => (c.length > 1 ? `\\u{${hex(c, 4)}}` : `\\u${hex(c, 4)}`));

export type OwnedCommand = Extract<ServiceCommand, { type: 'owned' | 'control' }>;
export type State = 'starting' | 'controlled' | 'unavailable' | 'detached' | 'exited';
export type Outcome = 'sent' | 'expired' | 'disconnected' | 'rejected' | 'unknown';
export type Choice = { choice: 'accept' | 'decline' | 'answer'; label: string; disabled: string | false };
export type Question = { id: string; header: string; question: string; options: string[]; other: boolean; secret: boolean };
export type Card = { card: string; kind: 'permission' | 'input'; action: 'command' | 'fileChange' | 'permissions' | 'input'; choices: Choice[]; outcome: Outcome | null;
  fields: Record<string, string>; paths?: { path: string; change: string }[]; profile?: { network: string; read: string[]; write: string[] }; questions?: Question[] };
export type Entry = { handle: string; session: string | null; title: string; /** XAIBO-PROD-709 (T05b review M5): rows match by it */ profile: string; profileLabel: string; state: State; active: boolean;
  /** XAIBO-PROD-709 (T05b code review L6): a turn/start in flight (sending) or unanswered (unknown); Send stays off, across a remount too */ prompt: 'idle' | 'sending' | 'unknown';
  requests: Card[]; visibility: string; warnings: string[]; notice: string | null; hidden: number };
export type Reply = { status: 'list'; channels: Entry[] } | { status: 'started'; handle: string } | { status: 'refused'; reason: string }
  | { status: 'sent' | 'requested' | 'cancelled' | 'ended' | 'failed' | Exclude<Outcome, 'sent'> };
export interface OwnedDeps {
  dataDir: string;
  trusted: Record<string, string | undefined>;
  /** The detected Codex: executable, exact version (null: unknown) and the catalog's executable names; null when not detected. */
  codex(): { executable: string; version: string | null; names: readonly string[] } | null;
  spawn(file: string, args: readonly string[], o: HoldOptions): Held;
  ps(): Snapshot | null | Promise<Snapshot | null>;
  kill(pid: number, signal: 'SIGHUP' | 'SIGKILL'): boolean;
  sleep(ms: number): Promise<unknown>;
  uuid(): string;
  now(): number;
  /** To the service; for control live, whether it bound (review L6). */
  publish(c: OwnedCommand): boolean | Promise<boolean>;
  push(list: Entry[]): void;
  log(event: string, fields?: Record<string, string | number | boolean>): void;
  /** Main's Cancel-default sheet: Deny a request, End a channel. XAIBO-PROD-709 (T05b review L3): detail names the destination
   *  (Codex · <profile> · <folder>); the signal closes the sheet when Quit closes admission (as ACP's End). */
  confirm(kind: 'deny' | 'end', detail: string, signal: AbortSignal): Promise<boolean>;
  limits?: Partial<typeof LIMITS>;
  version?: string;
  /** C-M1: the exact version of the granted bytes (version.ts exactVersion), read with the launch environment. */
  exactVersion(exeReal: string, sha256: string, env: Record<string, string>): Promise<string | null>;
  /** The service's resume target of a stored session (null: gone or no answer). */
  target(session: number): Promise<ResumeTarget | null>;
  /** C-M2: the shared EC-20 lock (embedded terminal, ACP, app-server, the launch flow's reservation). */
  locked(session: number, native?: NativeThread): boolean;
  /** C-L4 (flow M9): the cwd is inside a pending, partial or removing worktree. */
  worktreeBlocked(cwd: string): Promise<boolean>;
}
interface Pending {
  view: Card; rpcId: RequestId; shownAt: number | null; sending: boolean;
  reply(choice: Choice['choice'], answers?: Record<string, string>): unknown;
}
interface Files { list: { path: string; change: string }[]; cut: boolean; bad: boolean }
interface Channel {
  handle: string; /** GA-3 d1: the real spawn cwd (the worktree in-use check) */ cwd: string; title: string; /** XAIBO-PROD-709: escaped basename of the cwd */ folder: string; profile: string; profileLabel: string; /** the resumed stored session (EC-20 lock) */ session: number | null; held: Held; pid: number; members: Map<number, string>; recorded: boolean;
  running: boolean; stopping: boolean; /** End or Quit asked for it: its control ends released (review L-4) */ ending: boolean; done: boolean; rpc: Rpc; thread: string | null; gen: string; seq: number; bound: boolean; state: State;
  /** GA-6 Codex d2: session.start not yet published (sent with the first successful binding) */ fresh: boolean;
  notice: string | null; warnings: string[]; turn: string | null; /** GA-1 b1: the last completed turn id */ completed: string | null; /** V1C-T08b: its reported status (interrupted: stopped) */ completedStatus: string | null; prompting: boolean; unknown: boolean; cards: Map<string, Pending>; hidden: number;
  files: Map<string, Files>; bytes: number; windowAt: number; flooded: boolean; wrote: boolean;
}
type From = { op: 'resume' | 'fork'; session: number; thread: string };
/** XAIBO-PROD-709 (T05b review H1, M1): home is the chosen profile and loginPath the detected login PATH (as embedded and ACP). */
interface Ticket { window: number; profile: string; profileLabel: string; cwd: string; envKeys: string[]; home: Profile; loginPath: string | null; at: number; from: From | null }
type Obj = Record<string, unknown>;

/** A field as shown: escaped, cut at FIELD_MAX (cut: Allow once disabled). */
const shown = (v: string) => ({ s: esc(v.length > FIELD_MAX ? v.slice(0, FIELD_MAX) : v), cut: v.length > FIELD_MAX });
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
/** XAIBO-PROD-709 (T05b code review L5, H1's last hop): the chosen profile as the home the app-server runs under; no env keys: the default. */
export const homeOf = (envKeys: readonly string[], profileRoot: string | null): Profile => (envKeys.length ? { key: envKeys[0]!, root: profileRoot } : { default: true });

export function createOwnedControl(d: OwnedDeps) {
  const limits = { ...LIMITS, ...d.limits };
  const channels = new Map<string, Channel>();
  const tokens = new Map<string, Ticket>();
  const starting = new Set<Promise<Reply>>();
  const resuming = new Set<number>(); // C-M2: stored sessions a starting resume reserved (from before any await)
  /** EC-20: a resume of this stored session starts or runs here, or (C-M3) a running channel holds that native thread. */
  const controlled = (session: number, n?: NativeThread) => resuming.has(session) || [...channels.values()].some((c) => c.running
    && (c.session === session || (n !== undefined && n.agent === 'codex' && c.profile === n.profile && c.thread === n.thread)));
  let reserved = 0, svc = true, admission = true, scheduled = false, endSheet = false; // GA-6 R-m5: one End sheet registry-wide
  const asking = new Set<AbortController>(); // XAIBO-PROD-709 (T05b review L3): open Deny/End sheets; Quit closes them
  /** XAIBO-PROD-709 (T05b review L3): main's sheet naming the destination; aborted (Quit) is Cancel. */
  const ask = async (kind: 'deny' | 'end', c: Channel) => {
    const ac = new AbortController();
    asking.add(ac);
    try { return (await d.confirm(kind, `Codex · ${esc(c.profileLabel)} · ${c.folder}`, ac.signal).catch(() => false)) && !ac.signal.aborted; } finally { asking.delete(ac); }
  };
  const refused = (reason: string): Reply => ({ status: 'refused', reason });
  const live = () => [...channels.values()].filter((c) => c.running).length;

  // ---- renderer view ----
  const view = (c: Channel): Entry => {
    const now = d.now();
    const requests = [...c.cards.values()].map((p) => { p.shownAt ??= now; return structuredClone(p.view); }); // shown: listed or pushed (L9)
    // XAIBO-PROD-709 (T05b review M2): controlled without a bound live service is shown unavailable (authority stale), never Controlled here
    const stale = c.state === 'controlled' && !(svc && c.bound);
    return { handle: c.handle, session: c.thread, title: c.title, profile: c.profile, profileLabel: c.profileLabel, state: stale ? 'unavailable' : c.state, active: c.turn !== null,
      prompt: c.prompting ? 'sending' : c.unknown ? 'unknown' : 'idle', requests, visibility: VISIBILITY, warnings: [...c.warnings],
      notice: stale ? STALE : c.notice, hidden: c.hidden }; // T05b code review L3: stale wins over an older notice while it lasts
  };
  const list = () => [...channels.values()].map(view);
  const flush = () => { scheduled = false; d.push(list()); };
  const changed = () => { if (!scheduled) { scheduled = true; setImmediate(flush); } }; // threat 5: pushes coalesced per tick

  // ---- service ----
  const sendOwned = (c: Channel, evs: OwnedEv[]) => {
    if (!c.bound || !svc || c.thread === null) return;
    for (let i = 0; i < evs.length; i += 256)
      void d.publish({ v: IPC_VERSION, type: 'owned', agent: 'codex', profile: c.profile, session: c.thread, gen: c.gen, seq: ++c.seq, ts: Math.max(0, d.now()), evs: evs.slice(i, i + 256) });
  };
  /** Control of `gen` ends at the service: released (End, Quit) or lost (exit, flood, detach, abandoned bind); review L-4. */
  const withdraw = (c: Channel, gen: string, lost: boolean) => {
    if (svc && c.thread !== null) void d.publish({ v: IPC_VERSION, type: 'control', agent: 'codex', profile: c.profile, session: c.thread, gen, live: false, lost });
  };
  const unbind = (c: Channel, lost = !c.ending) => {
    if (!c.bound) return;
    c.bound = false;
    withdraw(c, c.gen, lost);
  };
  /** A new control generation (a spent one never rebinds): Controlled here once the service bound it. */
  const bind = async (c: Channel) => {
    const gen = c.gen = d.uuid();
    c.seq = 0;
    const ok = await Promise.resolve(d.publish({ v: IPC_VERSION, type: 'control', agent: 'codex', profile: c.profile, session: c.thread!, gen, live: true })).catch(() => false);
    const eligible = c.running && !c.flooded && !c.stopping && c.gen === gen && (c.state === 'starting' || c.state === 'controlled');
    if (!svc) { if (eligible && c.state === 'starting') c.state = 'controlled'; return; } // that service is gone; bound again once one is back
    // review M-1: exit, flood or End during the wait, or a wait that timed out while the service bound later: withdraw the generation
    if (!ok || !eligible) {
      withdraw(c, gen, c.flooded || !c.ending);
      if (eligible) { c.state = 'unavailable'; c.notice ??= REFUSED; d.log('appserver_bind_refused'); changed(); }
      return;
    }
    c.bound = true;
    c.state = 'controlled';
    sendOwned(c, [{ k: 'channel.open', gen: c.gen }, ...(c.fresh ? [{ k: 'session.start' } as const] : [])]);
    c.fresh = false;
    changed();
  };

  // ---- processes ----
  // running channels only are recorded, and watched
  const refresh = refresher({ ps: () => d.ps(), channels: () => channels.values(), record: (c) => c.running, watch: (c) => c.running, ms: REFRESH_MS });
  const sweep = (c: Channel) => teardown({ anchor: { pid: c.pid, start: null, tty: '' }, known: c.members, ps: d.ps, kill: d.kill, sleep: async (ms) => { await d.sleep(ms); } });
  const exited = async (c: Channel, ms: number) => { for (let t = 0; c.running && t < ms; t += TICK_MS) await d.sleep(TICK_MS); return !c.running; };
  /** Stdin ends after a snapshot recorded the descendants; then the recorded identities go (HUP, then KILL). True: not proven stopped. */
  async function stop(c: Channel): Promise<boolean> {
    c.stopping = true;
    const s = await d.ps();
    if (s) recordMembers(c, s);
    c.held.end();
    // never anchored (start null): a no-tty process would otherwise match every other no-tty (??) process
    const r = await sweep(c);
    let failed = r.failed;
    // review M1, GA-1 g1: hold() has not reported the exit (targets found or not): the direct child through its own handle
    if (!failed && c.running && !(await exited(c, GRACE_MS))) { c.held.kill?.('SIGKILL'); failed = !(await exited(c, GRACE_MS)); }
    if (failed && c.running) c.held.kill?.('SIGKILL');
    if (failed) { c.notice = 'End failed — processes may still be running'; d.log('appserver_teardown_failed'); }
    else c.members.clear();
    c.stopping = false;
    changed();
    return failed;
  }
  const disconnect = (c: Channel) => { for (const p of c.cards.values()) if (!p.view.outcome) p.view.outcome = 'disconnected'; };
  function closed(c: Channel) {
    c.running = false;
    if (c.done) return;
    c.done = true;
    disconnect(c);
    c.rpc.close();
    if (c.bound) { sendOwned(c, [{ k: 'session.end' }]); unbind(c); } // §6.3 owned process exit
    c.state = 'exited';
    c.turn = null;
    c.notice ??= LOST;
    d.log('appserver_closed', c.rpc.stats());
    // descendants left behind by an exit nobody asked for; GA-6 R-m3: once proven gone, the cwd is no longer in use
    if (!c.stopping && c.members.size) void sweep(c).then((r) => { if (!r.failed && !c.stopping) { c.members.clear(); changed(); } });
    const gone = [...channels.values()].filter((x) => x.state === 'exited' && !x.stopping);
    for (const x of gone.slice(0, Math.max(0, gone.length - CLOSED_KEPT))) channels.delete(x.handle);
    void refresh();
    changed();
  }
  function flood(c: Channel) {
    c.flooded = true;
    c.notice = FLOOD;
    c.state = 'unavailable';
    disconnect(c);
    unbind(c, true);
    c.rpc.close();
    d.log('appserver_flood');
    void stop(c);
    changed();
  }
  /** Review M5: bytes per window; over budget the channel is torn down (fail closed). */
  const take = (c: Channel, n: number) => {
    const now = d.now();
    if (now - c.windowAt > limits.floodWindowMs) { c.windowAt = now; c.bytes = 0; }
    c.bytes += n;
    if (c.bytes > limits.floodBytes) { flood(c); return false; }
    return true;
  };

  // ---- cards (review H1, M2) ----
  function decision(action: 'command' | 'fileChange' | 'permissions', fields: Record<string, string>, blind: string | null, cut: boolean,
    reply: (choice: 'accept' | 'decline') => unknown, extra: Partial<Card> = {}): Omit<Pending, 'rpcId' | 'shownAt' | 'sending'> {
    return {
      view: { card: d.uuid(), kind: 'permission', action, outcome: null, fields, ...extra,
        choices: [{ choice: 'accept', label: 'Allow once', disabled: blind ?? (cut ? TOO_LONG : false) }, { choice: 'decline', label: 'Deny', disabled: false }] },
      reply: (choice) => (choice === 'answer' ? null : reply(choice)),
    };
  }
  function cardOf(c: Channel, method: string, p: Obj): Omit<Pending, 'rpcId' | 'shownAt' | 'sending'> | null {
    const fields: Record<string, string> = {};
    let blind: string | null = null, cut = false;
    /** An optional string field (true: present and not empty); anything but a string or null makes the request unreadable. */
    const put = (k: string, v: unknown) => {
      if (v === undefined || v === null) return false;
      if (typeof v !== 'string') { blind ??= UNREADABLE; return false; }
      const t = shown(v);
      fields[k] = t.s;
      cut ||= t.cut;
      return v.length > 0;
    };
    if (method === 'item/commandExecution/requestApproval') {
      if (!put('command', p.command)) blind ??= 'Command unavailable'; // H1 d
      put('cwd', p.cwd);
      put('reason', p.reason);
      if (p.kind === 'writeStdin') fields.kind = 'Input to a running command';
      else if (p.kind !== undefined && p.kind !== 'command') blind ??= UNREADABLE;
      const net = p.networkApprovalContext;
      if (net !== undefined && net !== null) {
        if (isObj(net) && typeof net.host === 'string' && typeof net.protocol === 'string') { put('host', net.host); put('protocol', net.protocol); }
        else blind ??= 'Network detail unavailable';
      }
      const r = (choice: 'accept' | 'decline'): CommandExecutionRequestApprovalResponse => ({ decision: choice });
      return decision('command', fields, blind, cut, r);
    }
    if (method === 'item/fileChange/requestApproval') {
      put('reason', p.reason);
      // review H1 b: the pinned 0.160.0 schema calls grantRoot "[UNSTABLE] ... allow writes under this root for the remainder of the
      // session (unclear if this is honored today)": accept would not be a single change, so Deny only
      if (put('grantRoot', p.grantRoot)) blind ??= 'Asks to allow writes under a folder for the session';
      const files = typeof p.itemId === 'string' ? c.files.get(p.itemId) : undefined;
      if (!files?.list.length) blind ??= 'File list unavailable'; // H1 a (review M-2: an empty list is no list)
      else if (files.bad) blind ??= UNREADABLE;
      cut ||= files?.cut ?? false;
      const r = (choice: 'accept' | 'decline'): FileChangeRequestApprovalResponse => ({ decision: choice });
      return decision('fileChange', fields, blind, cut, r, { paths: files?.list.map((x) => ({ ...x })) ?? [] });
    }
    if (method === 'item/permissions/requestApproval') {
      put('cwd', p.cwd);
      put('reason', p.reason);
      // H1 c: the reply is built only from recognised, displayed fields; anything else in the request is Deny only
      const perm = p.permissions, granted: GrantedPermissionProfile = {};
      const profile = { network: 'unchanged', read: [] as string[], write: [] as string[] };
      const paths = (v: unknown, into: string[]) => {
        if (v === null) return true;
        if (!strs(v)) return false;
        cut ||= v.length > FILE_CHANGES;
        for (const x of v.slice(0, FILE_CHANGES)) { const t = shown(x); into.push(t.s); cut ||= t.cut; }
        return true;
      };
      let known = isObj(perm) && Object.keys(perm).every((k) => k === 'network' || k === 'fileSystem');
      if (known && isObj(perm)) {
        const net = perm.network, fs = perm.fileSystem;
        if (isObj(net) && Object.keys(net).length === 1 && (typeof net.enabled === 'boolean' || net.enabled === null)) {
          granted.network = { enabled: net.enabled };
          profile.network = net.enabled === true ? 'enabled' : net.enabled === false ? 'disabled' : 'unchanged';
        } else if (net !== null && net !== undefined) known = false;
        if (isObj(fs) && Object.keys(fs).every((k) => k === 'read' || k === 'write') && paths(fs.read ?? null, profile.read) && paths(fs.write ?? null, profile.write))
          granted.fileSystem = { read: strs(fs.read) ? [...fs.read] : null, write: strs(fs.write) ? [...fs.write] : null };
        else if (fs !== null && fs !== undefined) known = false;
      }
      if (!known) blind ??= 'Request has fields Xaibo cannot show';
      const r = (choice: 'accept' | 'decline'): PermissionsRequestApprovalResponse => ({ permissions: choice === 'accept' ? structuredClone(granted) : {}, scope: 'turn' });
      return decision('permissions', fields, blind, cut, r, { profile });
    }
    if (method === 'item/tool/requestUserInput') {
      // L3: answers are checked against the request and sent once; nothing keeps them
      const qs = Array.isArray(p.questions) ? p.questions : null;
      const ok = !!qs && qs.length > 0 && qs.length <= 32 && qs.every((q) => isObj(q) && typeof q.id === 'string' && q.id.length > 0 && q.id.length <= 256 && esc(q.id) === q.id
        && typeof q.header === 'string' && typeof q.question === 'string' && typeof q.isOther === 'boolean' && typeof q.isSecret === 'boolean'
        && (q.options === null || (Array.isArray(q.options) && q.options.length <= 64 && q.options.every((o) => isObj(o) && typeof o.label === 'string' && esc(o.label) === o.label && o.label.length <= 4096))));
      const raw = ok ? (qs as Obj[]) : [];
      const questions: Question[] = raw.map((q) => {
        const h = shown(q.header as string), t = shown(q.question as string);
        cut ||= h.cut || t.cut;
        return { id: q.id as string, header: h.s, question: t.s, options: ((q.options ?? []) as Obj[]).map((o) => o.label as string), other: q.isOther as boolean, secret: q.isSecret as boolean };
      });
      const reply = (choice: Choice['choice'], answers?: Record<string, string>): ToolRequestUserInputResponse | null => {
        if (choice !== 'answer' || !answers || Object.keys(answers).length !== questions.length) return null;
        const out: [string, { answers: string[] }][] = [];
        for (const q of questions) {
          if (!Object.hasOwn(answers, q.id)) return null;
          const a = answers[q.id]!;
          if (q.options.length && !q.other && !q.options.includes(a)) return null;
          out.push([q.id, { answers: [a] }]);
        }
        return { answers: Object.fromEntries(out) }; // GA-1 b3: own keys only (a '__proto__' id is never an assignment to the prototype)
      };
      return { view: { card: d.uuid(), kind: 'input', action: 'input', outcome: null, fields, questions,
        choices: [{ choice: 'answer', label: 'Send answers', disabled: !ok ? UNREADABLE : cut ? TOO_LONG : false }] }, reply };
    }
    return null;
  }
  /** item/started of a file change: its bounded path list, main-side only (no diff, never to the service). */
  function keepFiles(c: Channel, item: Obj) {
    if (item.type !== 'fileChange' || typeof item.id !== 'string' || item.id.length > 256) return;
    const changes = Array.isArray(item.changes) ? item.changes : null;
    const f: Files = { list: [], cut: !!changes && changes.length > FILE_CHANGES, bad: !changes };
    for (const ch of changes?.slice(0, FILE_CHANGES) ?? []) {
      const k = isObj(ch) && isObj(ch.kind) ? ch.kind : null;
      if (!isObj(ch) || typeof ch.path !== 'string' || !k || !['add', 'delete', 'update'].includes(k.type as string)) { f.bad = true; continue; }
      const t = shown(ch.path);
      f.cut ||= t.cut;
      const move = k.type === 'update' && typeof k.move_path === 'string' ? shown(k.move_path) : null;
      f.cut ||= move?.cut ?? false;
      f.list.push({ path: t.s, change: move ? `move to ${move.s}` : k.type as string });
    }
    c.files.delete(item.id);
    c.files.set(item.id, f);
    if (c.files.size > FILE_ITEMS) c.files.delete(c.files.keys().next().value!);
  }

  // ---- protocol events ----
  function onNotification(c: Channel, method: string, params: unknown) {
    if (c.thread === null || !isObj(params) || params.threadId !== c.thread) return; // another thread: dropped
    if (method === 'item/started') { if (isObj(params.item)) keepFiles(c, params.item); return; }
    if (method === 'serverRequest/resolved') for (const p of c.cards.values()) if (!p.view.outcome && p.rpcId === params.requestId) p.view.outcome = 'expired';
    if (method === 'turn/started' && isObj(params.turn) && typeof params.turn.id === 'string' && params.turn.id.length <= 256) { c.turn = params.turn.id; c.unknown = false; }
    if (method === 'turn/completed') {
      c.turn = null; c.unknown = false; c.completed = isObj(params.turn) && typeof params.turn.id === 'string' ? params.turn.id : null;
      c.completedStatus = isObj(params.turn) && typeof params.turn.status === 'string' ? params.turn.status.slice(0, 32) : null;
    }
    const out = toEvs({ method, params }, c.thread);
    if (out?.detached) { c.state = 'detached'; c.turn = null; disconnect(c); unbind(c, true); } // GA-1 b2
    else if (out?.evs.length) sendOwned(c, out.evs as OwnedEv[]);
    changed();
  }
  function onRequest(c: Channel, method: string, id: RequestId, params: unknown) {
    if (c.thread === null || !isObj(params) || params.threadId !== c.thread) return;
    const out = toEvs({ method, params, id }, c.thread);
    if (out?.evs.length) sendOwned(c, out.evs as OwnedEv[]);
    if ([...c.cards.values()].filter((p) => !p.view.outcome).length >= CARDS) { c.hidden++; changed(); return; } // threat 5: unanswered, counted
    const made = cardOf(c, method, params);
    if (!made) return;
    c.cards.set(made.view.card, { ...made, rpcId: id, shownAt: null, sending: false });
    const done = [...c.cards.values()].filter((p) => p.view.outcome);
    for (const p of done.slice(0, Math.max(0, done.length - DONE_KEPT))) c.cards.delete(p.view.card);
    changed();
  }

  // ---- start ----
  async function launch(t: Ticket, cx: { executable: string; names: readonly string[] }): Promise<Reply> {
    const f = t.from;
    const spec = { exe: cx.executable, template: TEMPLATE, envKeys: t.envKeys };
    // XAIBO-PROD-709: the launch flow asks the grant (Agent protocol destination) before issuing; no grant here is refused
    const check = await revalidate(d.dataDir, GRANT_KEY, spec);
    if (!check.ok) return refused('grant');
    const b = buildCommand({ agent: 'codex', executable: cx.executable, args: TEMPLATE, cwd: t.cwd, names: cx.names, envKeys: t.envKeys });
    if (!b.ok) return refused('spawn-failed');
    if (b.argv[0] !== check.exeReal) return refused('grant'); // not what was granted
    let cwd: string;
    try { cwd = realpathSync.native(t.cwd); } catch { return refused('spawn-failed'); }
    const env = ptyEnv({ trusted: d.trusted, envKeys: t.envKeys, profile: t.home, loginPath: t.loginPath }); // XAIBO-PROD-709 (T05b review M1)
    if (!env.ok) return refused('spawn-failed');
    if ((await d.exactVersion(check.exeReal, check.exeSha256, env.env).catch(() => null)) !== PIN) return refused('version'); // C-M1
    if (f) {
      if (await d.worktreeBlocked(cwd)) return refused('worktree'); // C-L4
      // re-read right before spawn: the ticket's Codex session, app-server eligible (C-L3), in this cwd; resume only when not live
      // (OQ-C2: no override; a second writer to a live thread is the Q3 attach). ponytail: the milliseconds to the spawn stay
      // unchecked, as for the launch flow (G7R-1); the shared lock covers Xaibo's own controllers, not other clients.
      const tg = await d.target(f.session).catch(() => null);
      let at: string | null = null;
      try { at = tg?.cwd ? realpathSync.native(tg.cwd) : null; } catch { /* gone */ }
      if (!tg || tg.agent !== 'codex' || tg.profileId !== t.profile || tg.nativeId !== f.thread || tg.appserver !== true || at !== cwd) return refused('target');
      if (f.op === 'resume' && tg.liveness !== 'not-live') return refused('concurrent');
    }
    // immediately before spawn, after every await above (T06 review L-3; 707 review M1); A-L3: the bytes exactVersion just read
    const last = await revalidate(d.dataDir, GRANT_KEY, spec);
    if (!last.ok || last.exeReal !== check.exeReal || last.exeSha256 !== check.exeSha256) return refused('grant');
    if (!admission) return refused('closed');
    let c: Channel | null = null, counted = false;
    const held = d.spawn(check.exeReal, b.argv.slice(1), {
      env: env.env, cwd, maxLine: MAX_LINE, maxStdin: MAX_LINE,
      // review L-1: the budget counts every byte read (onBytes); a transport without that hook is counted by line instead
      onBytes: (n) => { counted = true; if (c && !c.flooded) take(c, n); },
      onLine: (l) => { if (c && !c.flooded && (counted || take(c, l.length + 1))) c.rpc.onLine(l); },
      onOverflow: () => { if (c && !c.flooded && (counted || take(c, MAX_LINE))) { c.notice = TOO_LARGE; changed(); } }, // M5: dropped whole; Interrupt stays
      onInvalidUtf8: () => { if (c && !c.flooded) flood(c); },
      onExit: () => { if (c) closed(c); },
    });
    if (held.pid === undefined) return refused('spawn-failed');
    const ch: Channel = c = {
      handle: d.uuid(), cwd, folder: esc(basename(cwd)), title: `Codex · ${esc(basename(cwd))}`, profile: t.profile, profileLabel: t.profileLabel, session: f?.op === 'resume' ? f.session : null, held, pid: held.pid, members: new Map(), recorded: false,
      running: true, stopping: false, ending: false, done: false, thread: null, gen: '', seq: 0, bound: false, fresh: true, state: 'starting', notice: null, warnings: [], turn: null, completed: null, completedStatus: null,
      prompting: false, unknown: false, cards: new Map(), hidden: 0, files: new Map(), bytes: 0, windowAt: d.now(), flooded: false, wrote: true,
      rpc: createRpc({
        write: (s) => (ch.wrote = held.write(s)), now: d.now,
        onNotification: (m, p) => onNotification(ch, m, p), onRequest: (m, id, p) => onRequest(ch, m, id, p),
      }),
    };
    channels.set(ch.handle, ch);
    // review M1: the identity is recorded right after spawn, or the start fails (stdin ended, the direct child signalled)
    const s = await d.ps();
    if (s) recordMembers(ch, s);
    if (!ch.recorded) {
      ch.done = true;
      ch.rpc.close();
      ch.held.end();
      ch.held.kill?.('SIGKILL');
      channels.delete(ch.handle);
      d.log('appserver_start_failed', { reason: 'identity' });
      return refused('spawn-failed');
    }
    void refresh();
    const fail = async (reason: string) => {
      ch.done = true; // nothing to keep on screen
      ch.rpc.close();
      const failed = await stop(ch);
      if (!failed) channels.delete(ch.handle);
      d.log('appserver_start_failed', { reason });
      return refused(reason);
    };
    const init: InitializeParams = { clientInfo: { name: 'xaibo', title: 'Xaibo', version: d.version ?? '0.0.0' },
      capabilities: { experimentalApi: false, requestAttestation: false, optOutNotificationMethods: [...OPT_OUT] } };
    if (!(await ch.rpc.call('initialize', init)).ok || !ch.rpc.notify('initialized')) return fail('handshake');
    // threat 6 (C threat 2): never config, sandbox, approval policy, reviewer, instructions, model, path or history
    const params: ThreadStartParams | ThreadResumeParams | ThreadForkParams = f ? { threadId: f.thread, excludeTurns: true } : { cwd };
    const r = await ch.rpc.call(f ? (f.op === 'resume' ? 'thread/resume' : 'thread/fork') : 'thread/start', params);
    const res = r.ok && isObj(r.result) ? r.result : null;
    const th = res && isObj(res.thread) ? res.thread : null;
    const thread = th?.id;
    if (!res || !th || !uuid(thread)) return fail('handshake'); // review L6
    // threat 3, C-L2; 707 review L1 (fork too), L2 (the reply cwd may be the logical path: compared by real path; unresolvable fails)
    let root: string | null = null;
    try { root = typeof res.cwd === 'string' ? realpathSync.native(res.cwd) : null; } catch { /* fails below */ }
    if (f?.op === 'resume' && (thread !== f.thread || root !== cwd)) return fail('handshake');
    if (f?.op === 'fork' && (thread === f.thread || th.forkedFromId !== f.thread || root !== cwd)) return fail('handshake');
    ch.thread = thread;
    // review L5: shown before the first prompt
    if (res.approvalPolicy === 'never') ch.warnings.push('approvals-never');
    if (res.approvalsReviewer !== 'user') ch.warnings.push('reviewer-not-user');
    if (isObj(res.sandbox) && res.sandbox.type === 'dangerFullAccess') ch.warnings.push('full-access');
    if (svc) await bind(ch); // GA-1 d2: a resume starts the session again too (an earlier session.end left it ended)
    else ch.state = 'controlled'; // bound once the service is back
    if (ch.session !== null && ch.state === 'unavailable') return fail('controlled'); // another live generation holds it: never two writers
    d.log('appserver_started');
    changed();
    return { status: 'started', handle: ch.handle };
  }
  async function start(window: number, token: string): Promise<Reply> {
    const t = tokens.get(token);
    tokens.delete(token); // single use, whatever the outcome
    if (!t || t.window !== window || d.now() - t.at > TOKEN_MS) return refused('token');
    if (!admission) return refused('closed');
    const cx = d.codex();
    if (!cx || cx.version !== PIN) return refused('version');
    if (live() + reserved >= limits.live) return refused('capacity');
    const f = t.from;
    if (f && !((f.op === 'resume' || f.op === 'fork') && Number.isSafeInteger(f.session) && f.session > 0 && uuid(f.thread))) return refused('target');
    const lock = f?.op === 'resume' ? f.session : null; // a fork locks nothing on its source
    if (lock !== null && d.locked(lock, { agent: 'codex', profile: t.profile, thread: f!.thread })) return refused('controlled');
    reserved++;
    if (lock !== null) resuming.add(lock); // C-M2: synchronously after the check, before any await
    const p = launch(t, cx);
    starting.add(p);
    try { return await p; } finally { reserved--; starting.delete(p); if (lock !== null) resuming.delete(lock); }
  }

  // ---- owner actions ----
  const actionable = (c: Channel) => svc && c.bound && c.state === 'controlled' && c.running;
  async function respond(c: Channel, card: string, choice: Choice['choice'], answers?: Record<string, string>): Promise<Reply> {
    const p = c.cards.get(card);
    const settled = (): Reply | null => {
      if (!p || p.sending) return { status: 'rejected' };
      const o = p.view.outcome;
      return o === 'expired' || o === 'disconnected' ? { status: o } : o ? { status: 'rejected' } : null;
    };
    const early = settled();
    if (early || !p) return early ?? { status: 'rejected' };
    if (p.shownAt === null || d.now() - p.shownAt < SHOWN_MS) return { status: 'rejected' }; // L9: never shown, or answered at once
    if (!actionable(c)) return refused('unavailable');
    if (!p.view.choices.some((x) => x.choice === choice && !x.disabled)) return refused('choice');
    const reply = p.reply(choice, answers);
    if (reply === null) return refused('answers');
    if (choice === 'decline') { // threat 3: Deny through main's Cancel-default sheet
      p.sending = true;
      const yes = await ask('deny', c);
      p.sending = false;
      if (!yes) return { status: 'cancelled' };
      const late = settled();
      if (late) return late;
      if (!actionable(c)) return refused('unavailable');
    }
    p.view.outcome = c.rpc.respond(p.rpcId, reply) ? 'sent' : 'unknown';
    changed();
    return { status: p.view.outcome };
  }
  /** Sent once the agent accepted the turn; an unanswered prompt is unknown and Send stays off until a turn event reconciles it. */
  async function prompt(c: Channel, text: string): Promise<Reply> {
    if (!actionable(c) || c.turn !== null || c.prompting || c.unknown) return refused('unavailable');
    const params: TurnStartParams = { threadId: c.thread!, input: [{ type: 'text', text, text_elements: [] }] };
    c.prompting = true;
    changed(); // T05b code review L6: the region shows Sending… from main's list
    const x = await c.rpc.call('turn/start', params);
    c.prompting = false;
    changed();
    if (x.ok) {
      if (isObj(x.result) && isObj(x.result.turn) && typeof x.result.turn.id === 'string' && x.result.turn.id.length <= 256
        && x.result.turn.id !== c.completed) c.turn ??= x.result.turn.id; // GA-1 b1: its turn/completed may have come in the same chunk
      return { status: 'sent' };
    }
    if ('code' in x) return refused('agent'); // the agent refused it (its message is never read)
    if (x.reason === 'timeout') { c.unknown = true; return { status: 'unknown' }; }
    return refused('unavailable');
  }

  async function op(window: number, raw: unknown): Promise<Reply> {
    const op = parseOwnedOp(raw);
    if (!op) return refused('invalid');
    if (op.op === 'list') return { status: 'list', channels: list() };
    if (op.op === 'start') return start(window, op.launchToken);
    const c = channels.get(op.handle);
    if (!c) return refused('unknown');
    switch (op.op) {
      case 'prompt': return prompt(c, op.text);
      case 'interrupt': {
        if (!actionable(c) || c.turn === null) return refused('unavailable');
        const params: TurnInterruptParams = { threadId: c.thread!, turnId: c.turn };
        c.wrote = false; // review L-2: a call refused before writing (capacity, closed) is not requested
        void c.rpc.call('turn/interrupt', params);
        return c.wrote ? { status: 'requested' } : refused('unavailable'); // never "interrupted": status shows the outcome
      }
      case 'respond': return respond(c, op.card, op.choice, op.choice === 'answer' ? op.answers : undefined);
      case 'end': {
        if (c.stopping || endSheet) return refused('busy');
        endSheet = true;
        try {
          if (!(await ask('end', c))) return { status: 'cancelled' };
          disconnect(c);
          c.ending = true;
          const failed = await stop(c);
          if (!failed) channels.delete(c.handle);
          changed();
          return { status: failed ? 'failed' : 'ended' };
        } finally { endSheet = false; }
      }
    }
  }

  return {
    /** Review M4: the launch flow's validated request, as a single-use token for its window. */
    /** from: set only by main's launch flow, from the service's resume target (C-L4; XAIBO-PROD-710: flow.ts protocolPreview builds it
     *  from d.target(session), never a renderer value); start/launch revalidate every field, so a bad from spawns nothing. */
    issue(q: { window: number; profile: string; profileLabel: string; cwd: string; envKeys: readonly string[]; home?: Profile; loginPath?: string | null; from?: From }): string {
      const token = d.uuid();
      tokens.set(token, { window: q.window, profile: q.profile, profileLabel: q.profileLabel, cwd: q.cwd, envKeys: [...q.envKeys], home: q.home ?? { default: true }, loginPath: q.loginPath ?? null, at: d.now(),
        from: q.from ? { op: q.from.op, session: q.from.session, thread: q.from.thread } : null });
      if (tokens.size > TOKENS) tokens.delete(tokens.keys().next().value!);
      return token;
    },
    /** null: offered; otherwise why Agent protocol is disabled for Codex (threat 12; T05b code review L9: no free channel slot, so the
     *  launch preview is refused before the grant dialog; start() checks capacity again). */
    available(): string | null {
      const cx = d.codex();
      if (!cx) return 'Codex not detected';
      if (cx.version !== PIN)
        return cx.version !== null && /^\d+\.\d+\.\d+$/.test(cx.version) ? `Codex app-server not verified for ${cx.version}` : 'Codex app-server not verified for this version';
      return live() + reserved >= limits.live ? CAPACITY : null;
    },
    list,
    controlled,
    /** GA-3 d1: the cwds of channels whose processes may live (a worktree in use) */
    cwds: () => [...channels.values()].filter((c) => c.running || c.members.size > 0).map((c) => c.cwd),
    op,
    /** T05b code review L4 (design L5): the renderer's entry: never a start (the launch flow starts in process with its token). */
    fromRenderer: (window: number, raw: unknown): Promise<Reply> => (isObj(raw) && raw.op === 'start' ? Promise.resolve(refused('invalid')) : op(window, raw)),
    /** V1C-T08b (record F r4 section 4): the MCP control adapter. interrupt compares and writes in one synchronous step on the bound
     *  thread and turn; evidence comes only from that channel (its turn/completed for the bound turn, a newer turn, or its exit). */
    mcp: {
      target(gen: string, k: { agent: string; profile: string; sessionId: string }): { handle: string; turn: string | null } | null {
        const c = [...channels.values()].find((x) => x.gen === gen);
        return c && actionable(c) && k.agent === 'codex' && c.profile === k.profile && c.thread === k.sessionId ? { handle: c.handle, turn: c.turn } : null;
      },
      controlled: (h: string, gen: string): boolean => { const c = channels.get(h); return !!c && c.gen === gen && actionable(c); },
      evidence(h: string, turn: string): 'current' | 'stopped' | 'ended' | 'lost' {
        const c = channels.get(h);
        if (!c || !c.running) return 'ended';
        if (c.turn === turn) return actionable(c) ? 'current' : 'lost';
        if (c.completed === turn) return c.completedStatus === 'interrupted' ? 'stopped' : 'ended';
        // a newer turn started; anything else (detach clears c.turn, an unrelated or malformed completion) proves nothing (code review 1)
        return c.turn !== null ? 'ended' : 'lost';
      },
      interrupt(h: string, gen: string, turn: string): 'written' | 'changed' | 'refused' {
        const c = channels.get(h);
        if (!c || c.gen !== gen || !actionable(c) || c.turn !== turn || c.thread === null) return 'changed';
        const params: TurnInterruptParams = { threadId: c.thread, turnId: turn };
        c.wrote = false;
        void c.rpc.call('turn/interrupt', params);
        return c.wrote ? 'written' : 'refused';
      },
    },
    /** Threat 13: down, nothing is sent for the owner; back, control binds again (a new generation) for threads still loaded. */
    async service(up: boolean) {
      svc = up;
      if (!up) { for (const c of channels.values()) c.bound = false; changed(); return; }
      await Promise.all([...channels.values()].filter((c) => c.running && c.thread !== null && !c.bound && c.state === 'controlled').map(async (c) => {
        const r = await c.rpc.call('thread/loaded/list', {});
        if (!svc || !c.running) return;
        const data = r.ok && isObj(r.result) && Array.isArray(r.result.data) ? r.result.data : [];
        if (data.includes(c.thread)) await bind(c);
        else { c.state = 'detached'; disconnect(c); changed(); } // GA-1 b2
        if (c.session !== null && c.state === 'unavailable' && c.running) await stop(c); // 707 review L3: a resumed thread never keeps two writers
      }));
    },
    /** Review L8: channels with an active turn or a pending request (the one Quit warning counts them). */
    quitCount: () => [...channels.values()].filter((c) => c.running && (c.turn !== null || c.prompting || [...c.cards.values()].some((p) => !p.view.outcome))).length,
    admission(open: boolean) { admission = open; if (!open) for (const ac of asking) ac.abort(); }, // XAIBO-PROD-709 (T05b review L3)
    /** Quit: pending cards are disconnected (and pushed) before any signal; every channel is torn down. */
    async endAll(): Promise<{ failed: boolean; unresolved?: string[] }> {
      for (const c of channels.values()) if (c.state === 'starting') c.rpc.close(); // review L-3: a pending handshake ends now, not at its deadline
      await Promise.allSettled([...starting]);
      for (const c of channels.values()) { disconnect(c); c.ending = true; }
      flush();
      const todo = [...channels.values()].filter((c) => c.running || c.members.size);
      const failed = await Promise.all(todo.map(async (c) => { const f = await stop(c); if (!f) channels.delete(c.handle); return f; }));
      const unresolved = todo.filter((_, i) => failed[i]).map((c) => c.title); // GA-1 a3: named on the Quit failure sheet
      return unresolved.length ? { failed: true, unresolved } : { failed: false };
    },
  };
}
export type OwnedControl = ReturnType<typeof createOwnedControl>;
