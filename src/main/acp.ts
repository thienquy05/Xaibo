// XAIBO-PROD-701 (V1A-T06; design .handoff/v1a-t06-design.md with its adopted review fixes; FR-21, FR-25, EC-20, EC-88, CRED14;
// design §6.15.2-§6.15.4): main's Agent protocol channel registry. Main owns spawn authority: the executable and its arguments come from
// the bundled catalog declaration and the launch grant (key <agent>-acp, revalidated immediately before spawn, argv[0] the bound
// realpath), the version check is bound to the hash that revalidation just proved (review M6), the environment is only one ptyEnv
// built (review L3; no credential or Xaibo key, CRED14) and the cwd is the validated launch folder (or a Load's stored one, review L4).
// At most four live channels, reserved before spawn and released on any failure. Load (and Resume, XAIBO-PROD-708) only for a session
// an Agent protocol channel of the same agent and profile recorded, never under the EC-20 lock, only while not live anywhere (read
// again right before spawn, D-A-15 review B-M2). Teardown signals only recorded pid + start identities and their
// descendants, and never reports stopped without them: the direct child is then killed through its own handle and the failure stays
// counted for Quit (review H2). The renderer reaches channels only by opaque handle and token from the current window, with typed ops;
// answers are the owner's alone, sent once, bound to the current generation. Service loss keeps requests pending at the agent;
// after the rebind (a new generation the service acknowledged) new tokens answer them (review M3). Logs carry fixed codes and counts
// only. No Electron import (index.ts wires it); the agent rows come only from the injected agent() (review L5).
import { realpathSync } from 'node:fs';
import { basename } from 'node:path';
import { createAcpClient, type AcpBatch, type AcpClient, type AcpPending } from '../service/adapters/generic/acp.ts';
import { hold as spawnHold, type Held, type HoldOptions } from '../service/spawn.ts';
import { MAX_FRAME } from '../shared/hook-protocol.ts';
import { ACP_COMMAND_MAX, ACP_EVENTS_MAX, IPC_VERSION, parseAcpOp, type ServiceCommand } from '../shared/ipc.ts';
import type { ReportEvent } from '../shared/report/schema.ts';
import { loadCatalog } from '../service/catalog/validate.ts';
import type { LaunchAgentInfo, ResumeTarget } from '../shared/ipc.ts';
import { esc } from './appserver/control.ts';
import { SANDBOX, q as quoted, type GrantDialog } from './grants.ts';
import { buildCommand } from './launch/command.ts';
import { CLICK_MS, COOLDOWN_MS, launchable, NO_VERIFIED, type NativeThread } from './launch/flow.ts';
import { fingerprint, grantLaunch, readGrants, revalidate, type Check, type Fingerprint } from './launch/grants.ts';
import { isPtyEnv, ptyEnv, type Profile } from './pty/env.ts';
import { recordMembers, refresher, rounds, teardown, type Snapshot } from './pty/teardown.ts';

export const NO_LOAD = 'Agent protocol load unsupported';
export const NO_RESUME = 'Agent protocol resume unsupported';
const BAD_VERSION = 'Agent protocol version unsupported';
const SIGN_IN = 'Sign in to the agent in its own terminal'; // CRED14: Xaibo never sends authenticate
const GAP = 'Status may be incomplete: the service was unavailable';
// ack (review L-2): a generation the service has not acknowledged by then is stale (no control, the agent kept; a rebind restores it)
const DEADLINES = { initialize: 10_000, newSession: 30_000, load: 120_000, ack: 30_000 };
const LIVE = 4; // OQ-2
const STDIN = 1 << 20; // review M5
const CLOSED_KEPT = 8;
const REFRESH_MS = 5_000;

export type AcpOperation = 'start' | 'load' | 'resume';
export interface AcpDeclaration { args: readonly string[]; protocolVersion: number; verified: readonly { version: string; operations: readonly string[]; evidence: string }[] }
/** loginPath (D-A-15 review B-L2): the login environment's PATH the service detected with, as an embedded launch gets it. */
export interface AcpAgent { displayName: string; exe: string; names: readonly string[]; acp?: AcpDeclaration | null; loginPath?: string | null }
/** A stored session: acp when an Agent protocol channel of this Xaibo recorded its identity (never an observed one); liveness
 *  (D-A-15 review B-M2) as the service classifies it (silence is uncertain). */
export interface AcpStored { agent: string; profile: string; nativeId: string; cwd: string | null; acp: boolean; liveness: 'live' | 'uncertain' | 'not-live' }

// XAIBO-PROD-708 (D-A-15 Part B, OQ-B1, review B-L3): main reads the declarations from the bundled catalog itself (the same file
// and schema the service validates), never from the service's launch info, so a compromised service cannot widen them. Any load
// failure = none (every agent disabled).
export function bundledAcp(): Map<string, AcpDeclaration> {
  try { return new Map(loadCatalog().agents.flatMap((a) => (a.acp ? [[a.id, a.acp] as const] : []))); } catch { return new Map(); }
}
/** The registry row: the bundled declaration with the executable, names and login PATH the launch info detected; null otherwise. */
export function acpAgent(id: string, decls: ReadonlyMap<string, AcpDeclaration>, info: readonly LaunchAgentInfo[] | null): AcpAgent | null {
  const decl = decls.get(id), a = info?.find((x) => x.agent === id);
  if (!decl || !a || a.executable === null) return null;
  return { displayName: a.name, exe: a.executable, names: [...a.names], loginPath: a.loginPath ?? null, acp: decl };
}
/** The service's resume target as the registry reads a stored session (index.ts stored); null (gone, or no answer in time) stays null. */
export function acpStored(t: ResumeTarget | null): AcpStored | null {
  return t ? { agent: t.agent, profile: t.profileId, nativeId: t.nativeId, cwd: t.cwd, acp: t.acp, liveness: t.liveness } : null;
}
/** The profile as the launch flow resolves it: the default, or a known profile-directory variable with its detected root. */
export function acpProfile(info: readonly LaunchAgentInfo[] | null, agent: string, profileId: string): Profile | null {
  const p = info?.find((x) => x.agent === agent)?.profiles.find((x) => x.id === profileId);
  if (!p || !launchable(p)) return null;
  return p.default || p.envKey === null ? { default: true } : { key: p.envKey, root: p.root ?? null };
}
export interface AcpRegistryDeps {
  dataDir: string;
  trusted: Record<string, string | undefined>;
  /** The bundled catalog row with its detected executable; null when unknown or not detected. */
  agent(id: string): AcpAgent | null;
  /** The exact release of exactly this executable (realpath and sha256 the grant check just proved), read with the launch's own
   *  environment (version.ts exactVersion, review A-L2); null when unknown. */
  version(exeReal: string, sha256: string, env: Record<string, string>): Promise<string | null>;
  profile(profileId: string, agent: string): Profile | null;
  /** GA-2 f5: the profile's display label as the launch info names it (the region's identity); null when unknown. */
  profileLabel?(profileId: string, agent: string): string | null;
  /** Monotonic clock (ms) for the grant dialog's click delay and cooldown (flow.ts CLICK_MS, COOLDOWN_MS); default performance.now. */
  mono?(): number;
  /** GA-6 R-M2: the signal closes the sheet when Quit closes admission (aborted = Cancel). */
  confirmGrant(d: GrantDialog, signal: AbortSignal): Promise<boolean>;
  /** detail (GA-6 R-m6, §6.15.2): agent, profile and folder, then the cwd, escaped. */
  confirmEnd(detail: string, signal: AbortSignal): Promise<boolean>;
  stored(session: number): AcpStored | null | Promise<AcpStored | null>;
  /** EC-20: another Xaibo control (an embedded terminal) holds this stored session (native: its thread, for controls keyed by it). */
  locked(session: number, native?: NativeThread): boolean;
  send(c: ServiceCommand): void;
  /** The channel of a bound generation ended (lost: not by End); index.ts sends the service its acpEnd. */
  ended?(generation: string, lost: boolean): void;
  log(event: string, fields?: Record<string, string | number | boolean>): void;
  ps(): Snapshot | null | Promise<Snapshot | null>;
  kill(pid: number, signal: 'SIGHUP' | 'SIGKILL'): boolean;
  sleep(ms: number): Promise<unknown>;
  uuid(): string;
  hold?(file: string, args: readonly string[], o: HoldOptions): Held;
  limits?: { deadlines?: Partial<typeof DEADLINES> };
  /** XAIBO-PROD-710 (T06b review M4): the channel list after any change, coalesced per tick; index.ts sends it to our window. */
  push?(list: AcpView[]): void;
}
type Authority = 'pending' | 'controlled' | 'stale' | 'lost' | 'unavailable';
interface Channel {
  handle: string; title: string; /** GA-6 R-m6: the End sheet's text */ detail: string; /** GA-6 R-M1: the generation whose ack timer runs */ armed: string | null; session: number | null; agent: string; profile: string; profileLabel: string | null; gen: string;
  /** XAIBO-PROD-708 review L3: the agent's session id once session/new, load or resume answered (the EC-20 lock matches it). */
  nativeId: string | null;
  held: Held; client: AcpClient; pid: number; members: Map<number, string>; recorded: boolean;
  /** GA-3 d1: the real spawn cwd (the worktree in-use check) */
  cwd: string;
  running: boolean; ready: boolean; authority: Authority; permission: boolean; failed: boolean; gap: boolean;
}
export type AcpStart = { ok: true; handle: string } | { ok: false; reason: string };
/** XAIBO-PROD-710 (T06b scope 1, review M1, L4): agent, profile and native id let a row match; active: a prompt is in flight;
 *  permission: the agent's requests can be answered here. */
export type AcpView = { handle: string; title: string; session: number | null; agent: string; profile: string; profileLabel: string | null; nativeId: string | null; authority: Authority;
  active: boolean; permission: boolean; pending: AcpPending[]; coverage: string[] };
export type AcpReply = { ok: false; code: 'invalid' | 'unknown' } | { ok: true; result: string } | { ok: true; channels: AcpView[] };

/** The native grant confirmation (Cancel first and default): the executable as fingerprinted, its arguments, the fixed
 *  environment and the not-a-sandbox sentence. */
function grantDialog(name: string, agent: string, fp: Fingerprint, args: readonly string[], check: Check, cwd: string): GrantDialog {
  const renew = !check.ok && check.blocked === 'renewal required';
  const detail = [
    `Agent: ${quoted(name)} (${agent})`, `Executable: ${quoted(fp.exeReal)}`, `SHA-256: ${fp.exeSha256.slice(0, 12)}…`,
    `Interpreter: ${fp.entry ? quoted(fp.entry.path) : 'none bound (a native program, or one found through PATH when it runs)'}`,
    `Arguments: [${args.map(quoted).join(',')}]`, 'Environment: a fixed set only (no credentials)', `In: ${quoted(cwd)}`, '',
    'Starts the agent over the Agent protocol, held by Xaibo. Permission requests wait for your answer.', '', SANDBOX,
  ].join('\n');
  return { type: 'warning', title: renew ? 'Renew agent protocol grant' : 'Grant agent protocol launch',
    message: `${renew ? "This agent's launch changed since you granted it. Allow starting it as shown?" : 'Allow Xaibo to start this agent over the Agent protocol?'}\n\n${SANDBOX}`,
    detail, buttons: ['Cancel', renew ? 'Renew grant' : 'Grant launch'], defaultId: 0, cancelId: 0, noLink: true };
}

export function createAcpRegistry(d: AcpRegistryDeps) {
  const hold = d.hold ?? spawnHold;
  const mono = d.mono ?? (() => performance.now());
  let cooldownUntil = -Infinity; // D-A-15 Part B: no grant dialog within COOLDOWN_MS of a cancelled or declined one
  const deadlines = { ...DEADLINES, ...d.limits?.deadlines };
  const channels = new Map<string, Channel>();
  let reserved = 0, admission = true, current: number | null = null;
  let ending: AbortController | null = null;
  const granting = new Set<AbortController>(); // GA-6 R-M2: open grant sheets; Quit closes them
  const launching = new Set<Promise<AcpStart>>(); // review M-2: Quit waits for launches in flight
  const loading = new Set<number>(); // review L-4: stored sessions a Load reserved (EC-20 from reservation, not from spawn)
  // XAIBO-PROD-708 review L3: a channel holds its session while any of its processes may live (running, members left or a failed
  // teardown), matched by stored session or, for a start channel (no stored number), by (agent, profile, session id)
  const controlled = (session: number, native?: NativeThread) => loading.has(session) || [...channels.values()].some((c) => busyProcs(c)
    && (c.session === session || (!!native && c.nativeId !== null && c.agent === native.agent && c.profile === native.profile && c.nativeId === native.thread)));
  // XAIBO-PROD-710 (T06b review M4): one batched push for every state change (pushes coalesced per tick, as control.ts); none before
  // a window is current (tokens answer only that window)
  let scheduled = false;
  const changed = () => {
    if (!d.push || scheduled) return;
    scheduled = true;
    setImmediate(() => { scheduled = false; if (current !== null) d.push?.([...channels.values()].map(view)); });
  };
  // GA-6 R-M1: armed once per generation, at its first batch sent (a slow session/new is not stale before it was ever sent)
  const armAck = (c: Channel) => {
    if (c.armed === c.gen) return;
    const gen = c.armed = c.gen;
    const t = setTimeout(() => { if (c.gen === gen && c.authority === 'pending') { c.authority = 'stale'; d.log('acp_ack_timeout'); changed(); } }, deadlines.ack);
    t.unref?.();
  };
  const no = (reason: string): AcpStart => ({ ok: false, reason });
  const live = () => [...channels.values()].filter((c) => c.running).length;
  const busyProcs = (c: Channel) => c.running || c.members.size > 0 || c.failed;
  const verified = (decl: AcpDeclaration | null | undefined, op: string) => !!decl && decl.protocolVersion === 1 && decl.verified.some((v) => v.operations.includes(op));

  // every channel recorded; the timer runs while any channel's processes may live
  const refresh = refresher({ ps: () => d.ps(), channels: () => channels.values(), record: () => true, watch: busyProcs, ms: REFRESH_MS });
  /** Ends the channel and tears its processes down; true when that cannot be proven (review H2: never reported stopped). */
  async function stop(c: Channel): Promise<boolean> {
    // descendants are recorded before anything can end the child (an agent may exit on stdin EOF and orphan them); review H2:
    // this snapshot is also the retry for an identity the spawn did not record
    const s = await d.ps();
    if (s) recordMembers(c, s);
    c.held.end(); // review L-1: stdin ends only after that snapshot (the client's own close never ends it)
    if (c.running && !c.recorded) { c.client.close('end'); c.held.kill?.('SIGKILL'); c.failed = true; d.log('acp_teardown_unrecorded'); return true; }
    const r = await teardown({ anchor: { pid: c.pid, start: null, tty: '-' }, known: c.members, ps: d.ps, kill: d.kill, sleep: async (ms) => { await d.sleep(ms); } });
    c.client.close('end');
    if (r.failed && c.running) c.held.kill?.('SIGKILL');
    c.failed = r.failed;
    if (!r.failed) c.members.clear();
    void refresh();
    return r.failed;
  }
  function prune() {
    const idle = [...channels.values()].filter((c) => c.client.closed() && !busyProcs(c));
    for (const c of idle.slice(0, Math.max(0, idle.length - CLOSED_KEPT))) channels.delete(c.handle);
  }
  /** Main -> service: within the command bounds (review M5); an event too large alone is dropped as a coverage gap.
   *  ponytail: no per-channel unacknowledged backlog cap (the parent port acknowledges only a generation's binding); add one with
   *  per-command acknowledgements if a live agent can outpace the service. */
  function forward(c: Channel, b: AcpBatch) {
    if (c.authority === 'stale') { c.gap = true; return; } // evidence while the service is down is dropped, the gap shown
    if (c.authority === 'lost' || c.authority === 'unavailable' || !b.events.length) return;
    const session = b.events[0]!.session_id;
    let batch: ReportEvent[] = [], size = 1024;
    const flush = () => { if (batch.length) { armAck(c); d.send({ v: IPC_VERSION, type: 'acp', agent: c.agent, profile: c.profile, session, generation: c.gen, history: b.history, events: batch }); } batch = []; size = 1024; };
    for (const e of b.events) {
      const n = JSON.stringify(e).length;
      if (n + 1024 > ACP_COMMAND_MAX) { c.gap = true; continue; }
      if (batch.length >= ACP_EVENTS_MAX || size + n + 1 > ACP_COMMAND_MAX) flush();
      batch.push(e);
      size += n + 1;
    }
    flush();
  }
  function closed(c: Channel, reason: string) {
    const bound = c.authority === 'pending' || c.authority === 'controlled' || c.authority === 'stale';
    if (c.authority !== 'unavailable') c.authority = 'lost';
    if (bound) d.ended?.(c.gen, reason !== 'end');
    d.log('acp_closed', { reason, ...c.client.counters() });
    if (c.ready && reason !== 'exit' && reason !== 'end') void stop(c); // protocol error, deadline: fail closed
    prune();
    changed();
  }
  const within = <T>(p: Promise<T>, ms: number) => {
    let t: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([p, new Promise<{ ok: false; reason: 'deadline' }>((r) => { t = setTimeout(() => r({ ok: false, reason: 'deadline' }), ms); })]).finally(() => clearTimeout(t));
  };

  async function launch(q: { agent: string; profileId: string; op: AcpOperation }, a: AcpAgent, decl: AcpDeclaration, cwd: string, session: number | null, nativeId: string | null, profile: Profile): Promise<AcpStart> {
    const key = `${q.agent}-acp`, spec = { exe: a.exe, template: [...decl.args], envKeys: [] };
    let check = await revalidate(d.dataDir, key, spec);
    if (!check.ok) {
      if (mono() < cooldownUntil) return no('busy');
      const fp = await fingerprint(a.exe); // taken before the dialog opens: the grant binds what it showed
      if (!fp) return no('renewal required');
      // D-A-15 Part B: the launch flow's guards: a click within CLICK_MS of opening counts as Cancel; then COOLDOWN_MS
      if (!admission) return no('closed'); // GA-6 R-M2: never a sheet once Quit started
      const opened = mono(), ac = new AbortController();
      granting.add(ac);
      let yes: boolean;
      try { yes = (await d.confirmGrant(grantDialog(a.displayName, q.agent, fp, decl.args, check, cwd), ac.signal)) && !ac.signal.aborted; } finally { granting.delete(ac); }
      if (!yes || mono() - opened < CLICK_MS) { cooldownUntil = mono() + COOLDOWN_MS; return no(yes ? 'cancelled' : check.blocked); }
      try { await grantLaunch(d.dataDir, key, spec, 'bundled', fp); } catch { return no('renewal required'); }
      check = await revalidate(d.dataDir, key, spec);
      if (!check.ok) return no(check.blocked);
    }
    const b = buildCommand({ agent: q.agent, executable: a.exe, args: decl.args, cwd, names: a.names, envKeys: [] });
    if (!b.ok) return no(b.reason);
    if (b.argv[0] !== check.exeReal) return no('renewal required'); // not what was granted
    // review L3: never another environment; D-A-15 B-L2: PATH from the login environment, as the embedded launch
    const env = ptyEnv({ trusted: d.trusted, envKeys: [], profile, loginPath: a.loginPath ?? null });
    if (!env.ok || !isPtyEnv(env.env)) return no('profile');
    // review M6: the release of exactly the bytes the grant check just proved (D-A-15 A-L2: read with this launch's environment)
    const version = await d.version(check.exeReal, check.exeSha256, env.env).catch(() => null);
    const row = version === null ? undefined : decl.verified.find((v) => v.version === version);
    if (!row?.operations.includes(q.op)) return no(NO_VERIFIED);
    let dir: string;
    try { dir = realpathSync.native(cwd); } catch { return no('cwd'); }
    if (session !== null) { // D-A-15 review B-M2: read again after the probe (no override); code review L2: before the last revalidate
      const again = await d.stored(session);
      if (!again || again.agent !== q.agent || again.profile !== q.profileId || again.nativeId !== nativeId || again.cwd !== cwd || !again.acp) return no('unavailable');
      if (again.liveness !== 'not-live') return no('concurrent');
    }
    // review L-3: revalidated last, after the version probe, immediately before spawn; the probe's hash must still be the grant's
    const last = await revalidate(d.dataDir, key, spec);
    if (!last.ok) return no(last.blocked);
    // XAIBO-PROD-718 #17: the grant as stored now must still be the one the probe was bound to (a rewrite or a revocation during it refuses)
    const now = readGrants(d.dataDir), g = Object.hasOwn(now, key) ? now[key] : undefined;
    if (last.exeReal !== check.exeReal || last.exeSha256 !== check.exeSha256 || !g || g.exeReal !== check.exeReal || g.exeSha256 !== check.exeSha256) return no('renewal required');
    if (!admission) return no('closed'); // review M-2: Quit may have started while this launch was in flight
    let c: Channel | null = null;
    const held = hold(check.exeReal, b.argv.slice(1), {
      env: env.env, cwd: dir, maxLine: MAX_FRAME, maxStdin: STDIN,
      onLine: (l) => c?.client.onLine(l), onOverflow: () => c?.client.onOverflow(), onInvalidUtf8: () => c?.client.onOverflow(),
      onExit: (code, signal) => { if (!c) return; c.running = false; c.members.delete(c.pid); c.client.onExit(code, signal); void refresh(); },
    });
    if (held.pid === undefined) return no('spawn-failed');
    const handle = d.uuid(), gen = d.uuid(), profileLabel = d.profileLabel?.(q.profileId, q.agent) ?? null;
    const ch: Channel = c = {
      handle, cwd: dir, title: `${a.displayName} · ${basename(dir)}`, armed: null, session, nativeId: null, agent: q.agent, profile: q.profileId, profileLabel, gen,
      detail: `${esc(a.displayName)} · ${esc(profileLabel ?? q.profileId)} · ${esc(basename(dir))}\nIn: ${quoted(dir)}`, held, pid: held.pid, members: new Map(), recorded: false,
      running: true, ready: false, authority: 'pending', permission: row.operations.includes('permission'), failed: false, gap: false,
      client: createAcpClient({
        // review L-1: stdin ends in stop(), after the processes are recorded, never on the client's close
        transport: { write: (s) => held.write(s), end: () => {} }, generation: gen, now: Date.now, ids: () => d.uuid(),
        onEvents: (x) => forward(ch, x), onChange: changed, onClose: (reason) => closed(ch, reason),
      }),
    };
    channels.set(handle, ch);
    changed();
    const s = await d.ps();
    if (s) recordMembers(ch, s);
    if (!ch.recorded) { const s2 = await d.ps(); if (s2) recordMembers(ch, s2); } // review H2: retried once; still none = End fails visibly
    void refresh();
    const fail = async (reason: string) => {
      const failed = await stop(ch); // descendants recorded before stdin ends
      d.log('acp_start_failed', { reason }); // a fixed code or Xaibo copy, never agent text
      if (!failed) channels.delete(handle);
      changed();
      return no(reason);
    };
    const init = await within(ch.client.initialize(), deadlines.initialize);
    if (!init.ok) return fail(init.reason === 'version' ? BAD_VERSION : init.reason);
    if (q.op === 'load' && !init.load) return fail(NO_LOAD);
    if (q.op === 'resume' && !init.resume) return fail(NO_RESUME); // camelCase sessionCapabilities.resume only
    const r = q.op === 'load' ? await within(ch.client.loadSession(nativeId!, dir), deadlines.load)
      : q.op === 'resume' ? await within(ch.client.resumeSession(nativeId!, dir), deadlines.load)
      : await within(ch.client.newSession(dir), deadlines.newSession);
    if (!r.ok) return fail(r.reason === 'error' ? ('code' in r && r.code === -32000 ? SIGN_IN : 'Agent protocol error') : r.reason);
    ch.nativeId = r.sessionId;
    ch.ready = true;
    changed();
    d.log('acp_started');
    return { ok: true, handle };
  }

  // review M2: a closed channel's requests stay listed with their outcome (disconnected)
  /** V1C-T08b: a channel MCP control may act on: running, controlled by this Xaibo, its client open. */
  const mcpLive = (c: Channel) => c.running && c.authority === 'controlled' && !c.client.closed();
  function view(c: Channel): AcpView {
    return { handle: c.handle, title: c.title, session: c.session, agent: c.agent, profile: c.profile, profileLabel: c.profileLabel, nativeId: c.nativeId, authority: c.authority,
      active: c.client.active(), permission: c.permission, pending: c.client.pending(), coverage: [...c.client.coverage(), ...(c.gap ? [GAP] : [])] };
  }
  const result = (r: string): AcpReply => ({ ok: true, result: r });

  return {
    /** Load, Resume (or a start): the launch flow calls it; every refusal carries its reason. */
    /** exe (code review M1): the executable the launch flow's preview showed; another one now is 'changed'. */
    async start(q: { agent: string; profileId: string; cwd: string; op: AcpOperation; session?: number; exe: string }): Promise<AcpStart> {
      if (!admission) return no('closed');
      if (!['start', 'load', 'resume'].includes(q.op)) return no('invalid');
      const a = d.agent(q.agent), decl = a?.acp;
      if (!a || !decl || !verified(decl, q.op)) return no(NO_VERIFIED);
      if (a.exe !== q.exe) return no('changed');
      let cwd = q.cwd, nativeId: string | null = null, session: number | null = null;
      if (q.op !== 'start') { // Load, Resume (D-A-15 Part B): same stored-session rules
        if (!Number.isSafeInteger(q.session) || q.session! <= 0) return no('invalid');
        session = q.session!;
        const st = await d.stored(session);
        if (!st || !st.acp || st.agent !== q.agent || st.profile !== q.profileId || st.cwd === null) return no('unavailable');
        const native = { agent: q.agent, profile: q.profileId, thread: st.nativeId };
        if (d.locked(session, native) || controlled(session, native)) return no('controlled'); // EC-20 (code review L3: by session id too)
        if (st.liveness !== 'not-live') return no('concurrent'); // D-A-15 review B-M2: live elsewhere or uncertain, no override
        cwd = st.cwd; // review L4: the stored session's folder
        nativeId = st.nativeId;
      }
      const profile = d.profile(q.profileId, q.agent);
      if (!profile) return no('profile');
      if (live() + reserved >= LIVE) return no('capacity');
      reserved++;
      if (session !== null) loading.add(session);
      const p = launch(q, a, decl, cwd, session, nativeId, profile);
      launching.add(p);
      try { return await p; } finally { reserved--; launching.delete(p); if (session !== null) loading.delete(session); }
    },
    /** The service's answer to a generation's first command: bound (Controlled here) or refused (review M4: torn down). */
    acknowledge(gen: string, ok: boolean) {
      const c = [...channels.values()].find((x) => x.gen === gen && x.authority === 'pending');
      if (!c) return;
      changed();
      if (ok) { c.authority = 'controlled'; return; }
      c.authority = 'unavailable';
      d.log('acp_bind_refused');
      void stop(c);
    },
    /** The renderer's window (each page load): every token is reissued, so an old page's tokens answer nothing. */
    window(id: number) { current = id; for (const c of channels.values()) if (!c.client.closed()) c.client.retoken(); changed(); },
    /** Review M3: control is stale; requests stay pending at the agent (nothing answers them for the owner). */
    serviceLost() { for (const c of channels.values()) if (c.authority === 'pending' || c.authority === 'controlled') c.authority = 'stale'; changed(); },
    /** A new service: each stale channel binds again under a new generation; actions return after its acknowledgement. */
    serviceBack() {
      for (const c of channels.values()) {
        if (c.authority !== 'stale' || c.client.closed()) continue;
        c.gen = d.uuid();
        c.authority = 'pending';
        c.client.rebind(c.gen); // its session.start is the generation's first batch (GA-6 R-M1: the ack timer starts there)
      }
      changed();
    },
    controlled,
    /** Why an operation is not offered for this agent (null: offered, checked again at start). */
    reason(agent: string, op: AcpOperation | 'fork'): string | null { // XAIBO-PROD-710 (review L2): fork is never verified for ACP
      return verified(d.agent(agent)?.acp, op) ? null : NO_VERIFIED;
    },
    async handle(request: unknown, from: number): Promise<AcpReply> {
      if (current === null || from !== current) return { ok: false, code: 'unknown' };
      const op = parseAcpOp(request);
      if (!op) return { ok: false, code: 'invalid' };
      if (op.op === 'list') return { ok: true, channels: [...channels.values()].map(view) };
      const c = channels.get(op.handle);
      if (!c) return { ok: false, code: 'unknown' };
      switch (op.op) {
        case 'prompt':
          if (c.authority !== 'controlled' || c.client.closed()) return result('unavailable');
          if (c.client.active() || c.client.busy()) return result('busy'); // XAIBO-PROD-710 (review M1): one turn at a time
          void c.client.prompt(op.text);
          return result('sent');
        case 'cancel':
          return result(c.authority === 'controlled' && c.client.interrupt() ? 'sent' : 'unavailable');
        case 'respond':
          if (c.client.closed()) return result('disconnected');
          if (c.authority !== 'controlled' || !c.permission) return result('unavailable');
          return result(c.client.respond(op.token, op.optionId));
        case 'end': {
          if (ending) return result('busy');
          const ac = new AbortController();
          ending = ac;
          try {
            if (!(await d.confirmEnd(c.detail, ac.signal)) || ac.signal.aborted) return result('cancelled');
            const failed = await stop(c);
            if (!failed) channels.delete(c.handle);
            changed();
            return result(failed ? 'failed' : 'ended');
          } finally { ending = null; }
        }
      }
    },
    refresh,
    /** V1C-T08b (record F r4 section 4): the MCP control adapter. Turns are the in-flight session/prompt rpc ids (client-local) as
     *  strings; interrupt compares and writes in one synchronous step; evidence comes only from the channel's own client. */
    mcp: {
      target(gen: string, k: { agent: string; profile: string; sessionId: string }): { handle: string; turn: string | null } | null {
        const c = [...channels.values()].find((x) => x.gen === gen);
        if (!c || !mcpLive(c) || c.agent !== k.agent || c.profile !== k.profile || c.nativeId !== k.sessionId) return null;
        const t = c.client.turn();
        return { handle: c.handle, turn: t === null ? null : String(t) };
      },
      controlled: (h: string, gen: string): boolean => { const c = channels.get(h); return !!c && c.gen === gen && mcpLive(c); },
      evidence(h: string, turn: string): 'current' | 'stopped' | 'ended' | 'lost' {
        const c = channels.get(h);
        if (!c || !c.running) return 'ended'; // the process exit was observed (a closed client alone proves nothing: code review 2)
        if (String(c.client.turn()) === turn) return mcpLive(c) ? 'current' : 'lost';
        const s = c.client.settled();
        if (s && String(s.id) === turn) return s.stop === 'cancelled' ? 'stopped' : s.stop === 'closed' ? 'lost' : 'ended'; // closed: settled by the close, not the agent
        return s && s.id > Number(turn) ? 'ended' : 'lost'; // a later prompt settled: prompts run one at a time
      },
      interrupt(h: string, gen: string, turn: string): 'written' | 'changed' | 'refused' | 'uncertain' {
        const c = channels.get(h);
        if (!c || c.gen !== gen || !mcpLive(c) || String(c.client.turn()) !== turn) return 'changed';
        const answered = c.client.pending().length > 0; // interrupt() answers pending requests cancelled before session/cancel (EC-88 order)
        return c.client.interrupt() ? 'written' : answered ? 'uncertain' : 'refused'; // code review 3: answers may have gone out
      },
    },
    /** Live channels, reservations, exited channels with processes left and failed teardowns (Quit covers all of them). */
    pending: () => reserved + [...channels.values()].filter(busyProcs).length,
    /** GA-3 d1: the cwds of channels whose processes may live (a worktree in use) */
    cwds: () => [...channels.values()].filter(busyProcs).map((c) => c.cwd),
    admission(open: boolean) { admission = open; if (!open) { ending?.abort(); for (const ac of granting) ac.abort(); } },
    async endAll(): Promise<{ failed: boolean; unresolved?: string[] }> {
      for (const c of channels.values()) if (!c.ready && !c.client.closed()) c.client.close('end'); // GA-6 R-M2: a pending handshake ends now, not at its deadline
      await Promise.allSettled([...launching]); // review M-2: admission is closed, so they end refused or spawned (and torn down below)
      // GA-1 a3: the last round decides; named on the Quit failure sheet
      const unresolved = (await rounds(() => [...channels.values()].filter(busyProcs), stop)).map((c) => c.title);
      return unresolved.length ? { failed: true, unresolved } : { failed: false };
    },
  };
}
export type AcpRegistry = ReturnType<typeof createAcpRegistry>;
