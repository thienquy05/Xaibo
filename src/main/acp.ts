// XAIBO-PROD-701 (V1A-T06; design .handoff/v1a-t06-design.md with its adopted review fixes; FR-21, FR-25, EC-20, EC-88, CRED14;
// design §6.15.2-§6.15.4): main's Agent protocol channel registry. Main owns spawn authority: the executable and its arguments come from
// the bundled catalog declaration and the launch grant (key <agent>-acp, revalidated immediately before spawn, argv[0] the bound
// realpath), the version check is bound to the hash that revalidation just proved (review M6), the environment is only one ptyEnv
// built (review L3; no credential or Xaibo key, CRED14) and the cwd is the validated launch folder (or a Load's stored one, review L4).
// At most four live channels, reserved before spawn and released on any failure. Load only for a session an Agent protocol channel of
// the same agent and profile recorded, never under the EC-20 lock. Teardown signals only recorded pid + start identities and their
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
import { SANDBOX, q as quoted, type GrantDialog } from './grants.ts';
import { buildCommand } from './launch/command.ts';
import { fingerprint, grantLaunch, readGrants, revalidate, type Check, type Fingerprint } from './launch/grants.ts';
import { isPtyEnv, ptyEnv, type Profile } from './pty/env.ts';
import { teardown, type Snapshot } from './pty/teardown.ts';

export const NO_VERIFIED = 'No verified agent protocol support';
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
export interface AcpAgent { displayName: string; exe: string; names: readonly string[]; acp?: AcpDeclaration | null }
/** A stored session: acp when an Agent protocol channel of this Xaibo recorded its identity (never an observed one). */
export interface AcpStored { agent: string; profile: string; nativeId: string; cwd: string | null; acp: boolean }
export interface AcpRegistryDeps {
  dataDir: string;
  trusted: Record<string, string | undefined>;
  /** The bundled catalog row with its detected executable; null when unknown or not detected. */
  agent(id: string): AcpAgent | null;
  /** The exact release of exactly this executable (realpath and sha256 the grant check just proved); null when unknown. */
  version(exeReal: string, sha256: string): Promise<string | null>;
  profile(profileId: string): Profile | null;
  confirmGrant(d: GrantDialog): Promise<boolean>;
  confirmEnd(title: string, signal: AbortSignal): Promise<boolean>;
  stored(session: number): AcpStored | null | Promise<AcpStored | null>;
  /** EC-20: another Xaibo control (an embedded terminal) holds this stored session. */
  locked(session: number): boolean;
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
}
type Authority = 'pending' | 'controlled' | 'stale' | 'lost' | 'unavailable';
interface Channel {
  handle: string; title: string; session: number | null; agent: string; profile: string; gen: string;
  held: Held; client: AcpClient; pid: number; members: Map<number, string>; recorded: boolean;
  running: boolean; ready: boolean; authority: Authority; permission: boolean; failed: boolean; gap: boolean;
}
export type AcpStart = { ok: true; handle: string } | { ok: false; reason: string };
export type AcpReply = { ok: false; code: 'invalid' | 'unknown' } | { ok: true; result: string }
  | { ok: true; channels: { handle: string; title: string; session: number | null; authority: Authority; pending: AcpPending[]; coverage: string[] }[] };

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
  const deadlines = { ...DEADLINES, ...d.limits?.deadlines };
  const channels = new Map<string, Channel>();
  let reserved = 0, admission = true, current: number | null = null;
  let ending: AbortController | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const launching = new Set<Promise<AcpStart>>(); // review M-2: Quit waits for launches in flight
  const loading = new Set<number>(); // review L-4: stored sessions a Load reserved (EC-20 from reservation, not from spawn)
  const controlled = (session: number) => loading.has(session) || [...channels.values()].some((c) => c.running && c.session === session);
  const armAck = (c: Channel) => {
    const gen = c.gen;
    const t = setTimeout(() => { if (c.gen === gen && c.authority === 'pending') { c.authority = 'stale'; d.log('acp_ack_timeout'); } }, deadlines.ack);
    t.unref?.();
  };
  const no = (reason: string): AcpStart => ({ ok: false, reason });
  const live = () => [...channels.values()].filter((c) => c.running).length;
  const busyProcs = (c: Channel) => c.running || c.members.size > 0 || c.failed;
  const verified = (decl: AcpDeclaration | null | undefined, op: string) => !!decl && decl.protocolVersion === 1 && decl.verified.some((v) => v.operations.includes(op));

  /** Records the child's identity (pid + start) and the descendants of every recorded process in one snapshot. */
  function record(c: Channel, s: Snapshot) {
    if (c.running && !c.recorded) { const me = s.get(c.pid); if (me) { c.members.set(c.pid, me.start); c.recorded = true; } }
    for (const [pid, start] of c.members) if (s.get(pid)?.start !== start) c.members.delete(pid);
    for (let grew = true; grew;) { grew = false; for (const [pid, p] of s) if (!c.members.has(pid) && c.members.has(p.ppid)) { c.members.set(pid, p.start); grew = true; } }
  }
  async function refresh() {
    const s = await d.ps();
    if (s) for (const c of channels.values()) record(c, s);
    const watched = [...channels.values()].some(busyProcs);
    if (watched && !timer) { timer = setInterval(() => { void refresh(); }, REFRESH_MS); timer.unref?.(); }
    else if (!watched && timer) { clearInterval(timer); timer = null; }
  }
  /** Ends the channel and tears its processes down; true when that cannot be proven (review H2: never reported stopped). */
  async function stop(c: Channel): Promise<boolean> {
    // descendants are recorded before anything can end the child (an agent may exit on stdin EOF and orphan them); review H2:
    // this snapshot is also the retry for an identity the spawn did not record
    const s = await d.ps();
    if (s) record(c, s);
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
    const flush = () => { if (batch.length) d.send({ v: IPC_VERSION, type: 'acp', agent: c.agent, profile: c.profile, session, generation: c.gen, history: b.history, events: batch }); batch = []; size = 1024; };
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
  }
  const within = <T>(p: Promise<T>, ms: number) => {
    let t: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([p, new Promise<{ ok: false; reason: 'deadline' }>((r) => { t = setTimeout(() => r({ ok: false, reason: 'deadline' }), ms); })]).finally(() => clearTimeout(t));
  };

  async function launch(q: { agent: string; profileId: string; op: AcpOperation }, a: AcpAgent, decl: AcpDeclaration, cwd: string, session: number | null, nativeId: string | null, profile: Profile): Promise<AcpStart> {
    const key = `${q.agent}-acp`, spec = { exe: a.exe, template: [...decl.args], envKeys: [] };
    let check = await revalidate(d.dataDir, key, spec);
    if (!check.ok) {
      const fp = await fingerprint(a.exe); // taken before the dialog opens: the grant binds what it showed
      if (!fp) return no('renewal required');
      // ponytail: no click delay here (the launch flow's CLICK_MS); add it when T07's destination routes Agent protocol launches
      if (!(await d.confirmGrant(grantDialog(a.displayName, q.agent, fp, decl.args, check, cwd)))) return no(check.blocked);
      try { await grantLaunch(d.dataDir, key, spec, 'bundled', fp); } catch { return no('renewal required'); }
      check = await revalidate(d.dataDir, key, spec);
      if (!check.ok) return no(check.blocked);
    }
    const b = buildCommand({ agent: q.agent, executable: a.exe, args: decl.args, cwd, names: a.names, envKeys: [] });
    if (!b.ok) return no(b.reason);
    if (b.argv[0] !== check.exeReal) return no('renewal required'); // not what was granted
    const all = readGrants(d.dataDir), g = Object.hasOwn(all, key) ? all[key] : undefined;
    if (!g || g.exeReal !== check.exeReal) return no('renewal required');
    // review M6: the release of exactly the bytes the grant check just proved
    const version = await d.version(check.exeReal, g.exeSha256).catch(() => null);
    const row = version === null ? undefined : decl.verified.find((v) => v.version === version);
    if (!row?.operations.includes(q.op)) return no(NO_VERIFIED);
    let dir: string;
    try { dir = realpathSync.native(cwd); } catch { return no('cwd'); }
    const env = ptyEnv({ trusted: d.trusted, envKeys: [], profile });
    if (!env.ok || !isPtyEnv(env.env)) return no('profile'); // review L3: never another environment
    // review L-3: revalidated last, after the version probe, immediately before spawn; the probe's hash must still be the grant's
    const last = await revalidate(d.dataDir, key, spec);
    if (!last.ok) return no(last.blocked);
    const now = readGrants(d.dataDir);
    if (last.exeReal !== check.exeReal || !Object.hasOwn(now, key) || now[key]!.exeSha256 !== g.exeSha256) return no('renewal required');
    if (!admission) return no('closed'); // review M-2: Quit may have started while this launch was in flight
    let c: Channel | null = null;
    const held = hold(check.exeReal, b.argv.slice(1), {
      env: env.env, cwd: dir, maxLine: MAX_FRAME, maxStdin: STDIN,
      onLine: (l) => c?.client.onLine(l), onOverflow: () => c?.client.onOverflow(), onInvalidUtf8: () => c?.client.onOverflow(),
      onExit: (code, signal) => { if (!c) return; c.running = false; c.members.delete(c.pid); c.client.onExit(code, signal); void refresh(); },
    });
    if (held.pid === undefined) return no('spawn-failed');
    const handle = d.uuid(), gen = d.uuid();
    const ch: Channel = c = {
      handle, title: `${a.displayName} · ${basename(dir)}`, session, agent: q.agent, profile: q.profileId, gen, held, pid: held.pid, members: new Map(), recorded: false,
      running: true, ready: false, authority: 'pending', permission: row.operations.includes('permission'), failed: false, gap: false,
      client: createAcpClient({
        // review L-1: stdin ends in stop(), after the processes are recorded, never on the client's close
        transport: { write: (s) => held.write(s), end: () => {} }, generation: gen, now: Date.now, ids: () => d.uuid(),
        onEvents: (x) => forward(ch, x), onChange: () => {}, onClose: (reason) => closed(ch, reason),
      }),
    };
    channels.set(handle, ch);
    armAck(ch);
    const s = await d.ps();
    if (s) record(ch, s);
    if (!ch.recorded) { const s2 = await d.ps(); if (s2) record(ch, s2); } // review H2: retried once; still none = End fails visibly
    void refresh();
    const fail = async (reason: string) => {
      const failed = await stop(ch); // descendants recorded before stdin ends
      d.log('acp_start_failed', { reason }); // a fixed code or Xaibo copy, never agent text
      if (!failed) channels.delete(handle);
      return no(reason);
    };
    const init = await within(ch.client.initialize(), deadlines.initialize);
    if (!init.ok) return fail(init.reason === 'version' ? BAD_VERSION : init.reason);
    if (q.op === 'load' && !init.load) return fail(NO_LOAD);
    const r = q.op === 'load' ? await within(ch.client.loadSession(nativeId!, dir), deadlines.load) : await within(ch.client.newSession(dir), deadlines.newSession);
    if (!r.ok) return fail(r.reason === 'error' ? ('code' in r && r.code === -32000 ? SIGN_IN : 'Agent protocol error') : r.reason);
    ch.ready = true;
    d.log('acp_started');
    return { ok: true, handle };
  }

  const view = (c: Channel) => ({
    handle: c.handle, title: c.title, session: c.session, authority: c.authority,
    pending: c.client.closed() ? [] : c.client.pending(), coverage: [...c.client.coverage(), ...(c.gap ? [GAP] : [])],
  });
  const result = (r: string): AcpReply => ({ ok: true, result: r });

  return {
    /** Load, Resume (or a start): the launch flow calls it; every refusal carries its reason. */
    async start(q: { agent: string; profileId: string; cwd: string; op: AcpOperation; session?: number }): Promise<AcpStart> {
      if (!admission) return no('closed');
      if (!['start', 'load', 'resume'].includes(q.op)) return no('invalid');
      const a = d.agent(q.agent), decl = a?.acp;
      if (!a || !decl || !verified(decl, q.op)) return no(NO_VERIFIED);
      if (q.op === 'resume') return no(NO_RESUME); // OQ-4: no resume capability key is recognized yet
      let cwd = q.cwd, nativeId: string | null = null, session: number | null = null;
      if (q.op === 'load') {
        if (!Number.isSafeInteger(q.session) || q.session! <= 0) return no('invalid');
        session = q.session!;
        const st = await d.stored(session);
        if (!st || !st.acp || st.agent !== q.agent || st.profile !== q.profileId || st.cwd === null) return no('unavailable');
        if (d.locked(session) || controlled(session)) return no('controlled'); // EC-20
        cwd = st.cwd; // review L4: the stored session's folder
        nativeId = st.nativeId;
      }
      const profile = d.profile(q.profileId);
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
      if (ok) { c.authority = 'controlled'; return; }
      c.authority = 'unavailable';
      d.log('acp_bind_refused');
      void stop(c);
    },
    /** The renderer's window (each page load): every token is reissued, so an old page's tokens answer nothing. */
    window(id: number) { current = id; for (const c of channels.values()) if (!c.client.closed()) c.client.retoken(); },
    /** Review M3: control is stale; requests stay pending at the agent (nothing answers them for the owner). */
    serviceLost() { for (const c of channels.values()) if (c.authority === 'pending' || c.authority === 'controlled') c.authority = 'stale'; },
    /** A new service: each stale channel binds again under a new generation; actions return after its acknowledgement. */
    serviceBack() {
      for (const c of channels.values()) {
        if (c.authority !== 'stale' || c.client.closed()) continue;
        c.gen = d.uuid();
        c.authority = 'pending';
        armAck(c);
        c.client.rebind(c.gen);
      }
    },
    controlled,
    /** Why an operation is not offered for this agent (null: offered, checked again at start). */
    reason(agent: string, op: AcpOperation): string | null {
      const decl = d.agent(agent)?.acp;
      if (!verified(decl, op)) return NO_VERIFIED;
      return op === 'resume' ? NO_RESUME : null;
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
          if (c.client.busy()) return result('busy');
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
            if (!(await d.confirmEnd(c.title, ac.signal)) || ac.signal.aborted) return result('cancelled');
            const failed = await stop(c);
            if (!failed) channels.delete(c.handle);
            return result(failed ? 'failed' : 'ended');
          } finally { ending = null; }
        }
      }
    },
    refresh,
    /** Live channels, reservations, exited channels with processes left and failed teardowns (Quit covers all of them). */
    pending: () => reserved + [...channels.values()].filter(busyProcs).length,
    admission(open: boolean) { admission = open; if (!open) ending?.abort(); },
    async endAll(): Promise<{ failed: boolean }> {
      await Promise.allSettled([...launching]); // review M-2: admission is closed, so they end refused or spawned (and torn down below)
      let failed = false;
      for (let round = 0; round < 3; round++) {
        const todo = [...channels.values()].filter(busyProcs);
        if (!todo.length) break;
        failed = (await Promise.all(todo.map(stop))).some(Boolean);
      }
      return { failed };
    },
  };
}
export type AcpRegistry = ReturnType<typeof createAcpRegistry>;
