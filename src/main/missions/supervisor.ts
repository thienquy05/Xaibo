// XAIBO-PROD-636 (V1M-T05; plan v1-M, owner-approved design .handoff/v1m-t05-design.md §4 and its review fixes, D-M-06; code
// review fixes H1-H5, M2, M3): the main-owned execution supervisor. Main, not the service, holds every watcher, so Stop survives
// a service failure; each watcher (mission-exec watch, run as the leased user through the owner's narrow sudo rule) sweeps the
// whole user when main dies, quits or stops beating. A lease is journaled before its watcher starts and a user is never shared.
// Stop refuses new launches, asks the watcher to sweep, falls back to the launcher's kill (freeze then KILL) when the watcher
// does not answer, waits until every launch has ended, and confirms with the launcher's own process verdicts, an outside ps and
// the persistence probes, all inside M20's 5 s. Anything unconfirmed is a failure that quarantines the user; when containment
// itself failed the owner is told so (setup.ts emergencyStop). Main never signals a pid itself: every signal is sent by the
// launcher as that user, so pid reuse cannot misdirect one. Takeover keeps the user out of the pool while the owner works.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { atomicWrite, fsyncDir, privateDir } from '../../service/fs-private.ts';
import { NAME, ROLES, parseProbe, persistent, survivors, type Principals, type Role, type Runner } from './admission.ts';
import { claimable, MAX_CLAIMS } from './claude.ts';
import type { Held, HoldOptions } from '../../service/spawn.ts';
import { CEILINGS } from '../../service/missions/ceilings.ts';

export type { Held, HoldOptions };
export type LeaseState = 'active' | 'failed' | 'takeover';
export interface Lease { id: string; user: string; role: Role; runId: string; slot: number; state: LeaseState; at: number }
export interface StopResult { stopped: boolean; elapsedMs: number; survivors: string[] }
/** V1M-T11 review N1: one record per lease, non-ok results included, so a run is confirmed only from what really happened. */
export interface LeaseStop { leaseId: string; runId: string; stopped: boolean; survivors: string[]; elapsedMs?: number; code?: string }
/** V1M-T11 review N2: what a spawn is for, so authority loss never abandons an intent whose process already started. */
export interface Flight { kind: 'attempt' | 'review'; id: string }
type R<T> = { ok: true; value: T } | { ok: false; code: string };
export const LEASE_SCHEMA = 1;
const SUDO = '/usr/bin/sudo';
const ID = /^[A-Za-z0-9-]{1,64}$/;
const CONTRACT = /^[A-Za-z0-9._-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONTROL = /[\x00-\x1f\x7f]/;
const CHECK_CMD = /^(m[0-9a-f]{16}|canary-[a-z]{1,16})$/; // XAIBO-PROD-651: mission check ids and the setup canaries
const SNAP_NAME = /^[0-9a-f]{32}$/; // snapshot.ts freeze names

export interface SupervisorOptions {
  dataDir: string; launcher: string; principals: Principals; services: string[];
  hold: (file: string, args: readonly string[], o: HoldOptions) => Held; run: Runner;
  beatMs?: number; budgetMs?: number; readyMs?: number; now?: () => number; newId?: () => string;
  /** contained: false when the user could not be confirmed clean either; the owner then needs the root fallback. */
  onLost?: (lease: Lease, reason: 'silent' | 'watcher-exit', contained: boolean) => void;
}
interface Watch { held: Held; alive: boolean; ready: boolean; lastBeat: number; swept: number | null; timer?: NodeJS.Timeout; waiters: (() => void)[] }
interface Launch { alive: boolean; done: Promise<void> }
interface Look { survivors: string[] | null; persistent: boolean }

const validLease = (x: unknown): x is Lease => {
  const l = x as Lease;
  return typeof l === 'object' && l !== null && typeof l.id === 'string' && ID.test(l.id) && typeof l.user === 'string' && (ROLES as string[]).includes(l.role)
    && NAME[l.role].test(l.user) && typeof l.runId === 'string' && ID.test(l.runId) && Number.isSafeInteger(l.slot) && l.slot >= 0
    && (l.state === 'active' || l.state === 'failed' || l.state === 'takeover') && Number.isFinite(l.at);
};
const parseSwept = (line: string): number | null => { const m = /^swept\t(\d+)\t[a-z]+$/.exec(line); return m ? Number(m[1]) : null; };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));
const within = <T>(p: Promise<T>, ms: number): Promise<T | null> => (ms <= 0 ? Promise.resolve(null) : Promise.race([p, sleep(ms).then(() => null)]));
const clean = (l: Look) => l.survivors !== null && l.survivors.length === 0 && !l.persistent;
const clock = () => performance.now(); // review M2: heartbeats and budgets never follow the wall clock

export function createSupervisor(o: SupervisorOptions) {
  const dir = path.join(o.dataDir, 'missions');
  const file = path.join(dir, 'leases.json');
  const now = o.now ?? Date.now;
  const newId = o.newId ?? randomUUID;
  const beatMs = o.beatMs ?? 1_000;
  const readyMs = o.readyMs ?? 2_000;
  let leases: Lease[] = [];
  let ready = false;
  const watches = new Map<string, Watch>();
  const launches = new Map<string, Launch[]>();
  const stopping = new Set<string>();
  // V1M-T11 review H2: the run gate is main-side and synchronous; acquire() and launch() refuse a blocked run
  const blockedRuns = new Set<string>();
  let blockedAll = false;
  const isBlocked = (runId: string) => blockedAll || blockedRuns.has(runId);
  const flights = new Map<object, { leaseId: string; runId: string; flight: Flight }>();
  const inProgress = new Map<string, { after: 'end' | 'takeover'; p: Promise<R<StopResult>> }>(); // review M1: a second stop awaits the first
  const as = (user: string, ...args: string[]) => ['-n', '-u', user, o.launcher, ...args];

  const persist = (next: Lease[]): boolean => {
    try {
      privateDir(dir);
      atomicWrite(file, JSON.stringify({ schema: LEASE_SCHEMA, leases: next }), 0o600);
      fsyncDir(dir);
      leases = next;
      return true;
    } catch { return false; }
  };
  const busy = (user: string) => leases.some((l) => l.user === user);
  /** The launcher's own view (process verdicts, persistence) and an outside ps; unavailable within the time left is unknown. */
  const look = async (user: string, ms: number): Promise<Look> => {
    const t0 = clock();
    const pr = await within(o.run(SUDO, as(user, 'probe')), ms);
    const p = pr && pr.code === 0 ? parseProbe(pr.stdout) : null;
    if (!p) return { survivors: null, persistent: false };
    const ps = await within(o.run('/bin/ps', ['-U', String(p.uid), '-o', 'pid=,ppid=,comm=']), ms - (clock() - t0));
    return { survivors: survivors(p, ps), persistent: persistent(p, o.services) };
  };
  /** The launcher's kill (freeze the uid, then KILL; no grace) or stop (with TERM grace). Its count, or null. */
  const sweep = async (user: string, sub: 'kill' | 'stop', tag: string, ms: number): Promise<number | null> => {
    const r = await within(o.run(SUDO, as(user, sub, tag)), ms);
    const n = r ? r.stdout.toString('utf8').split('\n').map(parseSwept).filter((x): x is number => x !== null) : [];
    return n.length === 1 ? n[0]! : null;
  };
  const pending = (id: string) => (launches.get(id) ?? []).filter((l) => l.alive);
  const end = (id: string) => { const w = watches.get(id); if (w) { clearInterval(w.timer); w.held.end(); } };

  /** Kill until every launch of the lease has ended and the user looks clean, or the deadline passes (review H1/H2). */
  async function finish(l: Lease, deadline: number, swept: number | null): Promise<Look> {
    if (swept !== 0) await sweep(l.user, 'kill', l.id, deadline - clock());
    for (;;) {
      const p = pending(l.id);
      if (!p.length || clock() >= deadline) break;
      await within(Promise.all(p.map((x) => x.done)), Math.min(100, deadline - clock()));
      if (pending(l.id).length) await sweep(l.user, 'kill', l.id, deadline - clock()); // a launch that started after the sweep
    }
    const w = watches.get(l.id);
    const exitBy = Math.min(clock() + 500, deadline); // M3 / re-review F: wait for the watcher's exit itself, not any line
    while (w?.alive && clock() < exitBy) await within(new Promise<void>((r) => w.waiters.push(r)), exitBy - clock());
    watches.delete(l.id);
    let seen = await look(l.user, deadline - clock());
    if (!clean(seen) && seen.survivors?.length && clock() < deadline) {
      await sweep(l.user, 'kill', l.id, deadline - clock());
      seen = await look(l.user, deadline - clock());
    }
    if (pending(l.id).length) seen = { ...seen, survivors: null };
    return seen;
  }

  /** A lost heartbeat or a dead watcher: kill at once through a fresh launcher run and quarantine the user (review H2). */
  async function lost(l: Lease, reason: 'silent' | 'watcher-exit') {
    if (stopping.has(l.id)) return;
    stopping.add(l.id);
    end(l.id);
    const seen = await finish(l, clock() + (api.budgetMs), null);
    persist(leases.map((x) => (x.id === l.id ? { ...x, state: 'failed' as const } : x)));
    launches.delete(l.id);
    stopping.delete(l.id);
    o.onLost?.(l, reason, clean(seen));
  }

  function startWatch(l: Lease): Promise<boolean> {
    const w: Watch = { held: undefined as unknown as Held, alive: true, ready: false, lastBeat: clock(), swept: null, waiters: [] };
    const wake = () => { const ws = w.waiters.splice(0); for (const f of ws) f(); };
    watches.set(l.id, w);
    w.held = o.hold(SUDO, as(l.user, 'watch', l.id), {
      env: {},
      onLine: (line) => {
        if (line === 'ready') { w.ready = true; w.lastBeat = clock(); }
        else if (line === 'beat') w.lastBeat = clock();
        else { const n = parseSwept(line); if (n !== null) w.swept = n; }
        wake();
      },
      onExit: () => {
        w.alive = false;
        wake();
        if (w.ready && watches.get(l.id) === w && !stopping.has(l.id)) void lost(l, 'watcher-exit');
      },
    });
    return new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), readyMs);
      const check = () => { if (w.ready) { clearTimeout(t); resolve(true); } else if (!w.alive) { clearTimeout(t); resolve(false); } else w.waiters.push(check); };
      check();
    }).then((ok) => {
      if (ok) {
        w.timer = setInterval(() => {
          if (stopping.has(l.id)) return;
          if (clock() - w.lastBeat > 3 * beatMs) { void lost(l, 'silent'); return; }
          w.held.write('B');
        }, beatMs);
        w.timer.unref?.();
      }
      return ok;
    });
  }

  function stopLease(id: string, after: 'end' | 'takeover'): Promise<R<StopResult>> {
    const running = inProgress.get(id);
    // code review M5: a different kind of stop (takeover during an end) never borrows the other's outcome
    if (running) return running.after === after ? running.p : running.p.then((): R<StopResult> => ({ ok: false, code: 'not-active' }));
    const p = stopLeaseOnce(id, after);
    inProgress.set(id, { after, p });
    p.finally(() => inProgress.delete(id)).catch(() => { /* the caller sees the rejection */ }); // code review L6
    return p;
  }

  async function stopLeaseOnce(id: string, after: 'end' | 'takeover'): Promise<R<StopResult>> {
    const l = leases.find((x) => x.id === id);
    if (!l) return { ok: false, code: 'not-found' };
    if (l.state !== 'active' || stopping.has(id)) return { ok: false, code: 'not-active' };
    const t0 = clock();
    const budget = api.budgetMs;
    const deadline = t0 + budget;
    stopping.add(id); // refuses new launches from here on (review H2)
    const w = watches.get(id);
    let swept: number | null = null;
    if (w?.alive) {
      clearInterval(w.timer);
      w.held.write('S');
      const wait = t0 + Math.min(budget * 0.4, 1_500);
      while (w.swept === null && w.alive && clock() < wait) await within(new Promise<void>((r) => w.waiters.push(r)), wait - clock());
      swept = w.swept;
    }
    end(id);
    const seen = await finish(l, deadline, swept);
    const elapsedMs = clock() - t0;
    const confirmed = clean(seen) && elapsedMs <= budget;
    const rest = leases.filter((x) => x.id !== id);
    // one write: an ended lease leaves the journal, a taken-over one stays out of the pool, anything unconfirmed quarantines
    const saved = persist(confirmed ? (after === 'takeover' ? [...rest, { ...l, state: 'takeover', at: now() }] : rest) : leases.map((x) => (x.id === id ? { ...x, state: 'failed' as const } : x)));
    // XAIBO-PROD-667 (V1M-T17b4, D-M-32 item 2): a stop the journal does not record is never 'stopped' (the lease stays active in memory,
    // its user is not reused, the run reads unconfirmed); a later stop retries the write
    const stopped = confirmed && saved;
    launches.delete(id);
    stopping.delete(id);
    return { ok: true, value: { stopped, elapsedMs, survivors: seen.survivors ?? [] } };
  }

  const stopLeases = (ls: Lease[], reason: string): Promise<LeaseStop[]> => Promise.all(ls.map((l) => api.stop(l.id, reason).then((r): LeaseStop => (r.ok
    ? { leaseId: l.id, runId: l.runId, stopped: r.value.stopped, survivors: r.value.survivors, elapsedMs: r.value.elapsedMs }
    : { leaseId: l.id, runId: l.runId, stopped: false, survivors: [], code: r.code }), (): LeaseStop => ({ leaseId: l.id, runId: l.runId, stopped: false, survivors: [], code: 'error' })))); // code review L6

  /** One launch on a lease (XAIBO-PROD-651: shared by launch and launchCheck); id is the lease id, args the launcher subcommand and its arguments. */
  function spawnIn(l: Lease, args: string[], c: { launch?: Flight; onLine: (line: string) => void; onOverflow?: () => void; onPartial?: () => void; onExit: HoldOptions['onExit'] }): R<{ held: Held }> {
    const id = l.id;
    if (isBlocked(l.runId)) return { ok: false, code: 'blocked' };
    const w = watches.get(id);
    if (l.state !== 'active' || stopping.has(id) || !w?.alive) return { ok: false, code: 'not-active' };
    if (pending(id).length) return { ok: false, code: 'busy' }; // V1M-T07 review M2: one live launch per lease
    let resolve!: () => void;
    const entry: Launch = { alive: true, done: new Promise<void>((r) => { resolve = r; }) };
    const list = launches.get(id) ?? [];
    launches.set(id, [...list.filter((x) => x.alive), entry]);
    if (c.launch) flights.set(entry, { leaseId: id, runId: l.runId, flight: { kind: c.launch.kind, id: c.launch.id } }); // same tick as the spawn
    let held: Held;
    try {
      held = o.hold(SUDO, as(l.user, ...args), {
      env: {}, onLine: c.onLine, maxLine: CEILINGS.streamLineChars.max, ...(c.onOverflow ? { onOverflow: c.onOverflow } : {}), ...(c.onPartial ? { onPartial: c.onPartial } : {}),
      onExit: (code, signal) => { entry.alive = false; flights.delete(entry); resolve(); c.onExit(code, signal); },
    });
    } catch (e) { flights.delete(entry); entry.alive = false; resolve(); throw e; } // code review L7: no stale flight
    return { ok: true, value: { held } };
  }

  const api = {
    budgetMs: o.budgetMs ?? 4_000, // V1M-T11 (M20): a 1 s watchdog tick plus a 4 s stop stays within 5 s of authority loss

    /** At start, before any lease: every journaled active lease is killed through the launcher and confirmed (design §4);
     *  stopped: false means containment is unconfirmed and the owner needs setup.ts emergencyStop. */
    async reconcile(): Promise<R<{ id: string; stopped: boolean; user: string; runId: string }[]>> {
      let stored: Lease[];
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as { schema?: unknown; leases?: unknown };
        if (raw?.schema !== LEASE_SCHEMA || !Array.isArray(raw.leases) || !raw.leases.every(validLease)) return { ok: false, code: 'unavailable' };
        stored = raw.leases;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false, code: 'unavailable' };
        stored = [];
      }
      leases = stored;
      const out: { id: string; stopped: boolean; user: string; runId: string }[] = [];
      for (const l of stored.filter((x) => x.state === 'active')) {
        // re-review B: the watcher's own sweep may have been frozen; kill (no grace), look, kill again, like a lost watcher
        const seen = await finish(l, clock() + api.budgetMs, null);
        const stopped = clean(seen);
        out.push({ id: l.id, stopped, user: l.user, runId: l.runId }); // V1M-T11: the principal had an active lease at restart
        if (!persist(stopped ? leases.filter((x) => x.id !== l.id) : leases.map((x) => (x.id === l.id ? { ...x, state: 'failed' as const } : x)))) return { ok: false, code: 'unavailable' };
      }
      ready = true;
      return { ok: true, value: out };
    },

    async acquire(c: { runId: string; slot: number; role: Role }): Promise<{ ok: true; lease: Lease } | { ok: false; code: string }> {
      if (!ready) return { ok: false, code: 'unavailable' };
      if (typeof c?.runId !== 'string' || !ID.test(c.runId) || !Number.isSafeInteger(c.slot) || c.slot < 0 || !(ROLES as string[]).includes(c.role)) return { ok: false, code: 'invalid' };
      if (isBlocked(c.runId)) return { ok: false, code: 'blocked' };
      const user = (o.principals[c.role] ?? []).find((u) => NAME[c.role].test(u) && !busy(u));
      if (!user) return { ok: false, code: 'no-principal' };
      const lease: Lease = { id: newId(), user, role: c.role, runId: c.runId, slot: c.slot, state: 'active', at: now() };
      if (!ID.test(lease.id) || !persist([...leases, lease])) return { ok: false, code: 'journal' };
      if (!(await startWatch(lease))) {
        stopping.add(lease.id);
        end(lease.id);
        await finish(lease, clock() + api.budgetMs, null);
        persist(leases.map((x) => (x.id === lease.id ? { ...x, state: 'failed' as const } : x)));
        launches.delete(lease.id);
        stopping.delete(lease.id);
        return { ok: false, code: 'watcher' };
      }
      return { ok: true, lease };
    },

    /** The launcher builds the argv from the pinned contract (D-M-06 decision 8): main passes only ids, the cwd and a session.
     *  Every launch is tracked until its sudo child exits, so Stop can wait for it (review H2). */
    launch(id: string, c: { contract: string; cwd: string; session?: string; paths?: string[]; launch?: Flight; onLine: (line: string) => void; onOverflow?: () => void; onPartial?: () => void; onExit: HoldOptions['onExit'] }): R<{ held: Held }> {
      if (typeof c?.contract !== 'string' || !CONTRACT.test(c.contract) || typeof c.cwd !== 'string' || !path.isAbsolute(c.cwd) || CONTROL.test(c.cwd)
        || (c.session !== undefined && (typeof c.session !== 'string' || !UUID.test(c.session)))
        || (c.paths !== undefined && !(Array.isArray(c.paths) && c.paths.length <= MAX_CLAIMS && c.paths.every(claimable)))) return { ok: false, code: 'invalid' };
      if (c.launch !== undefined && !((c.launch.kind === 'attempt' || c.launch.kind === 'review') && typeof c.launch.id === 'string' && ID.test(c.launch.id))) return { ok: false, code: 'invalid' };
      const l = leases.find((x) => x.id === id);
      if (!l) return { ok: false, code: 'not-found' };
      if (l.role === 'check') return { ok: false, code: 'role' }; // XAIBO-PROD-651: a check user runs only the launcher's check contract
      return spawnIn(l, ['run', id, c.contract, c.cwd, ...(c.session ? [c.session] : []), ...(c.paths ?? [])], c);
    },

    /** XAIBO-PROD-651 (V1M-T15f): the launcher's check (an owner-installed check-cmd id and a snapshot name; the launcher builds the
     *  argv) or clean, only on a check-role lease, with the same bookkeeping as launch (blocked run, live watcher, one launch at a time). */
    launchCheck(id: string, c: ({ op: 'check'; cmd: string; snapshot: string } | { op: 'clean'; target?: string }) & { onLine: (line: string) => void; onOverflow?: () => void; onExit: HoldOptions['onExit'] }): R<{ held: Held }> {
      // security review M1: clean may name an earlier (timed-out) lease's scratch; the launcher removes only a folder this user owns
      const args = c?.op === 'clean' ? (c.target === undefined ? ['clean', id] : typeof c.target === 'string' && ID.test(c.target) ? ['clean', c.target] : null)
        : c?.op === 'check' && typeof c.cmd === 'string' && CHECK_CMD.test(c.cmd) && typeof c.snapshot === 'string' && SNAP_NAME.test(c.snapshot) ? ['check', id, c.cmd, c.snapshot] : null;
      if (!args) return { ok: false, code: 'invalid' };
      const l = leases.find((x) => x.id === id);
      if (!l) return { ok: false, code: 'not-found' };
      if (l.role !== 'check') return { ok: false, code: 'role' };
      return spawnIn(l, args, c);
    },

    stop: (id: string, _reason: string): Promise<R<StopResult>> => stopLease(id, 'end'),

    /** D-M-06 decision 7: the lease's work is stopped and the user stays out of the pool while the owner's process runs as it. */
    takeover: (id: string): Promise<R<StopResult>> => stopLease(id, 'takeover'),

    /** Owner action: a quarantined or taken-over user returns to the pool only when nothing of it runs (a running takeover is
     *  never swept), and after a launcher kill and a clean confirmation, so a process hidden from the first look is not trusted. */
    async restore(user: string): Promise<R<null>> {
      if (!leases.some((l) => l.user === user && l.state !== 'active')) return { ok: true, value: null };
      const first = await look(user, api.budgetMs);
      if (first.survivors === null) return { ok: false, code: 'unavailable' };
      if (!clean(first)) return { ok: false, code: 'busy' };
      await sweep(user, 'kill', 'restore', api.budgetMs);
      if (!clean(await look(user, api.budgetMs))) return { ok: false, code: 'busy' };
      if (!persist(leases.filter((l) => !(l.user === user && l.state !== 'active')))) return { ok: false, code: 'journal' };
      return { ok: true, value: null };
    },

    leases: (): Lease[] => leases.map((l) => ({ ...l })),

    /** Every active lease, non-ok results included (V1M-T11 review N1). */
    stopAll: (reason: string): Promise<LeaseStop[]> => stopLeases(leases.filter((l) => l.state === 'active'), reason),
    /** V1M-T11: every active lease of one run, in parallel; a stop already in progress is awaited (review M1). */
    stopRun: (runId: string, reason: string): Promise<LeaseStop[]> => stopLeases(leases.filter((l) => l.runId === runId && l.state === 'active'), reason),
    blockRun: (runId: string): void => { blockedRuns.add(runId); },
    unblockRun: (runId: string): void => { blockedRuns.delete(runId); },
    /** Service failure or restart: every run, known or not, until reconcileLaunches completes (review low: clearAll). */
    blockAll: (): void => { blockedAll = true; },
    clearAll: (): void => { blockedAll = false; },
    blocked: (runId: string): boolean => isBlocked(runId),
    inflight: (runId: string): Flight[] => [...flights.values()].filter((f) => f.runId === runId).map((f) => ({ ...f.flight })),
  };
  return api;
}
