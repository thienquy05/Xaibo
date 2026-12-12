// XAIBO-PROD-688 (V1A-T03a; FR-24, EC-69 main part; plan v1-A setup record; design §6.15.2; S2; reviews): the main-process PTY host.
// Main owns spawn authority and the PTYs; callers hold only opaque handles (pid and tty never leave this module). No shell: the granted
// argv is spawned directly, and only with an environment ptyEnv built (never main's own environment or the trusted environment). Bounded
// everywhere: live PTYs (reserved before spawn), dims, write size, pending input bytes (unknown backlog = busy), the replay ring (memory
// only, whole chunks), per-subscriber output credit and exited records. Input is gated by main (default deny until T04 binds the
// session). Membership (pid + start of every process on the PTY's tty and below its shell) is refreshed by one host timer and only
// while the shell is anchored; an exited PTY with processes left stays listed so Quit still covers it. Exit is a process fact reported
// after the final data. No Electron import (index.ts wires it).
import pty from 'node-pty';
import { childArgv, run } from '../../service/spawn.ts';
import { isPtyEnv } from './env.ts';
import { PROBE_REPLY } from './osc7501.ts';
import { parsePs, rounds, teardown, type Anchor, type Snapshot, type TeardownResult } from './teardown.ts';

export interface PtyLike {
  readonly pid: number;
  readonly ptsName?: string;
  onData(f: (d: string) => void): unknown;
  onExit(f: (e: { exitCode: number; signal?: number }) => void): unknown;
  write(d: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}
export type Message = { handle: string; seq: number; data: string } | { handle: string; exit: { code: number; signal: number | null } } | { handle: string; behind: true };
/** answerProbe: main's launch decision (XAIBO-PROD-706, D-A-15), never a renderer value. */
export interface StartRequest { file: string; args: readonly string[]; cwd: string; env: Record<string, string> | undefined; cols: number; rows: number; answerProbe?: boolean }
export type StartResult = { ok: true; handle: string } | { ok: false; reason: 'closed' | 'env' | 'dims' | 'capacity' | 'spawn-failed' };
export interface HostDeps {
  spawn(file: string, args: string[], o: { cwd: string; env: Record<string, string>; cols: number; rows: number }): PtyLike;
  ps(): Snapshot | null | Promise<Snapshot | null>;
  kill(pid: number, signal: 'SIGHUP' | 'SIGKILL'): boolean;
  uuid(): string;
  sleep(ms: number): Promise<void>;
  /** Main-side input authority for a handle (review M4); T04 feeds it from session binding. */
  inputAllowed(handle: string): boolean;
  /** Input characters node-pty has queued but not yet written to the PTY; NaN when unknown. */
  pending(p: PtyLike): number;
  /** A repeating timer; returns its cancel. Defaults to an unref'd setInterval. */
  every?(fn: () => void, ms: number): () => void;
  limits?: { live: number; ringChars: number; credit: number; exited: number };
  /** XAIBO-PROD-704 (V1A-T11): terminal program status: a record at spawn, original output before the ring push (never a replay), null at exit.
   *  XAIBO-PROD-706: open gets main's answer decision; ingress gets whether the host can write the reply now and returns how many probes
   *  to answer (the host writes at most one). */
  term?: { open(handle: string, answer?: boolean): void; ingress(handle: string, chunk: string | null, can?: boolean): number | void };
}

const DEFAULTS = { live: 8, ringChars: 1 << 19, credit: 1 << 18, exited: 8 }; // ring: 512 Ki UTF-16 characters, about 1 MiB
const MAX_WRITE = 64 * 1024; // characters
const INPUT_BUDGET = 256 * 1024;
const REFRESH_MS = 5_000;
const dimsOk = (c: unknown, r: unknown) => Number.isInteger(c) && Number.isInteger(r) && (c as number) >= 1 && (c as number) <= 500 && (r as number) >= 1 && (r as number) <= 200;
const defaultEvery = (fn: () => void, ms: number) => { const t = setInterval(fn, ms); t.unref?.(); return () => clearInterval(t); };

interface Rec { p: PtyLike; answer: boolean; cwd: string; anchor: Anchor; members: Map<number, string>; running: boolean; chunks: string[]; chars: number; seq: number; truncated: boolean; exit: { code: number; signal: number | null } | null }
interface Sub { fn: (m: Message) => void; used: Map<string, number>; behind: Set<string> }

export function createPtyHost(d: HostDeps) {
  const L = { ...DEFAULTS, ...d.limits };
  const every = d.every ?? defaultEvery;
  const recs = new Map<string, Rec>();
  const subs = new Set<Sub>();
  let reserved = 0;
  let open = true;
  let stopTimer: (() => void) | null = null;
  let refreshing: Promise<void> | null = null;
  const running = () => [...recs.values()].filter((r) => r.running).length;
  const watched = () => [...recs.values()].some((r) => r.running || r.members.size > 0);
  const ingress = (h: string, data: string | null, can = false): number => { try { const n = d.term?.ingress(h, data, can); return typeof n === 'number' ? n : 0; } catch { return 0; /* never breaks output */ } };

  function publish(handle: string, m: Message, data?: string) {
    for (const s of subs) {
      if (data === undefined) { s.fn(m); continue; }
      if (s.behind.has(handle)) continue;
      const used = s.used.get(handle) ?? 0;
      if (used >= L.credit) { s.behind.add(handle); s.fn({ handle, behind: true }); continue; }
      s.used.set(handle, used + data.length);
      s.fn(m);
    }
  }
  function record(r: Rec, s: Snapshot) {
    // GA-1 a1: a member whose pid now has another start is gone (pid reused) on every refresh, before any descendant is added
    for (const [pid, start] of r.members) if (s.get(pid)?.start !== start) r.members.delete(pid);
    if (!r.running) return;
    if (r.anchor.start === null) { const me = s.get(r.anchor.pid); if (me && me.tty === r.anchor.tty) r.anchor.start = me.start; }
    if (r.anchor.start === null || s.get(r.anchor.pid)?.start !== r.anchor.start) return; // membership only while anchored (review H2)
    for (const [pid, p] of s) if (p.tty === r.anchor.tty) r.members.set(pid, p.start);
    for (let grew = true; grew;) { grew = false; for (const [pid, p] of s) if (!r.members.has(pid) && r.members.has(p.ppid)) { r.members.set(pid, p.start); grew = true; } }
  }
  function dropExited() {
    const exited = [...recs.entries()].filter(([, r]) => !r.running); // oldest first
    let over = exited.length - L.exited;
    // never drop a record with processes left (review L-c) ...
    for (const [h, r] of exited) { if (over <= 0) break; if (!r.members.size) { recs.delete(h); over--; } }
    // ... beyond the cap such a record keeps its membership but not its replay (fix re-review M-1)
    // (round-3 re-review: only records still kept that have a ring count, so the newest L.exited keep theirs)
    const rings = exited.filter(([h, r]) => recs.has(h) && r.chunks.length);
    for (let i = 0, extra = rings.length - L.exited; i < rings.length && extra > 0; i++, extra--) { const r = rings[i]![1]; r.chunks = []; r.chars = 0; r.truncated = true; }
  }
  function timer() {
    if (watched() && !stopTimer) stopTimer = every(() => { void refresh(); }, REFRESH_MS);
    else if (!watched() && stopTimer) { stopTimer(); stopTimer = null; }
  }
  /** One shared snapshot for every PTY (code review M-c, M-d); concurrent calls share the run in flight. */
  function refresh(): Promise<void> {
    refreshing ??= (async () => {
      try {
        const s = await d.ps();
        if (s) for (const r of recs.values()) record(r, s);
        dropExited();
        timer();
      } finally { refreshing = null; }
    })();
    return refreshing;
  }

  async function end(handle: string): Promise<TeardownResult | null> {
    const r = recs.get(handle);
    if (!r) return null;
    // fix re-review M-2: a shell whose identity was never recorded cannot be proven ours: fail visibly, never report clean
    if (r.running && r.anchor.start === null) { const s = await d.ps(); if (s) record(r, s); }
    if (r.running && r.anchor.start === null) return { targets: 0, hupSurvivors: 0, killed: 0, failed: true };
    // no direct signal to the shell pid here: teardown signals it only when pid + start still match (code review L-a)
    const res = await teardown({ anchor: r.anchor, known: r.members, ps: d.ps, kill: d.kill, sleep: d.sleep });
    if (!res.failed) r.members.clear();
    timer();
    return res;
  }

  return {
    admission(o: boolean) { open = o; },
    /** XAIBO-PROD-702 (V1A-T09 review H1): the cwd of every PTY still running or with processes left. ponytail (security review
     *  L-2): the start cwd only; a shell that later changes into a worktree is not seen (a residual beside L9, interactive.ts). */
    cwds: () => [...recs.values()].filter((r) => r.running || r.members.size).map((r) => r.cwd),
    /** Running PTYs, spawn reservations and exited PTYs with recorded processes left (Quit covers all three). */
    pending: () => running() + reserved + [...recs.values()].filter((r) => !r.running && r.members.size).length,
    start(q: StartRequest): StartResult {
      if (!open) return { ok: false, reason: 'closed' };
      if (!isPtyEnv(q.env)) return { ok: false, reason: 'env' };
      if (!dimsOk(q.cols, q.rows)) return { ok: false, reason: 'dims' };
      if (running() + reserved >= L.live) return { ok: false, reason: 'capacity' };
      reserved++;
      let p: PtyLike;
      try { p = d.spawn(q.file, [...q.args], { cwd: q.cwd, env: q.env, cols: q.cols, rows: q.rows }); } catch { reserved--; return { ok: false, reason: 'spawn-failed' }; }
      reserved--;
      const handle = d.uuid();
      const r: Rec = { p, answer: q.answerProbe === true, cwd: q.cwd, anchor: { pid: p.pid, start: null, tty: (p.ptsName ?? '').replace(/^\/dev\//, '') }, members: new Map(), running: true, chunks: [], chars: 0, seq: 0, truncated: false, exit: null };
      recs.set(handle, r);
      d.term?.open(handle, r.answer);
      p.onData((data) => {
        // XAIBO-PROD-706 (D-A-15, review A-H1): the one probe answer, a main constant written past inputAllowed on purpose (that gate is
        // the renderer's input authority; the probe comes at start, before binding), but never to an exited PTY or an unknown or
        // over-budget input queue. Only original output reaches here: attach() replays never answer.
        // Code review L1: the term counts a probe answered only when the host can write now; L3: a throwing queue check or write never
        // loses this chunk nor escapes into node-pty.
        let can = false;
        try { can = r.answer && r.running && d.pending(r.p) <= INPUT_BUDGET; } catch { /* unknown queue: no answer */ }
        if (ingress(handle, data, can) > 0 && can) {
          r.answer = false;
          try { r.p.write(PROBE_REPLY); } catch { /* no answer; output still flows */ }
        }
        r.seq++; r.chunks.push(data); r.chars += data.length;
        while (r.chars > L.ringChars && r.chunks.length > 1) { r.chars -= r.chunks.shift()!.length; r.truncated = true; }
        publish(handle, { handle, seq: r.seq, data }, data);
      });
      p.onExit(({ exitCode, signal }) => {
        r.running = false;
        // node-pty can deliver data after exit: report the exit after it (review L4)
        setTimeout(() => {
          void (async () => {
            r.members.delete(r.anchor.pid);
            const s = await d.ps();
            if (s) record(r, s);
            r.exit = { code: exitCode, signal: signal ? signal : null }; // fix re-review L-5: set together with its publish
            ingress(handle, null); // after the final data (L4 ordering): the terminal status clears and forgets the handle
            publish(handle, { handle, exit: r.exit });
            dropExited();
            timer();
          })();
        }, 0);
      });
      timer();
      void refresh();
      return { ok: true, handle };
    },
    write(handle: string, data: string): 'ok' | 'unknown' | 'exited' | 'denied' | 'too-large' | 'busy' {
      const r = recs.get(handle);
      if (!r) return 'unknown';
      if (!r.running) return 'exited';
      if (!d.inputAllowed(handle)) return 'denied';
      if (typeof data !== 'string' || data.length > MAX_WRITE) return 'too-large';
      if (!(d.pending(r.p) <= INPUT_BUDGET)) return 'busy'; // an unknown backlog (NaN) fails closed (code review M-a)
      r.p.write(data);
      r.answer = false; // XAIBO-PROD-706 review A-H1: the first owner input ends the probe answer window
      return 'ok';
    },
    resize(handle: string, cols: number, rows: number): 'ok' | 'unknown' | 'exited' | 'denied' | 'dims' {
      const r = recs.get(handle);
      if (!r) return 'unknown';
      if (!r.running) return 'exited';
      if (!d.inputAllowed(handle)) return 'denied';
      if (!dimsOk(cols, rows)) return 'dims';
      r.p.resize(cols, rows);
      return 'ok';
    },
    /** Replay for a (re)opened view: the retained chunks up to and including `seq`. Display only. */
    attach(handle: string) {
      const r = recs.get(handle);
      return r ? { seq: r.seq, data: r.chunks.join(''), truncated: r.truncated, exit: r.exit } : null;
    },
    subscribe(fn: (m: Message) => void) {
      const s: Sub = { fn, used: new Map(), behind: new Set() };
      subs.add(s);
      return {
        /** The view consumed n characters: credit returns. */
        ack(handle: string, n: number) { s.used.set(handle, Math.max(0, (s.used.get(handle) ?? 0) - Math.max(0, n))); },
        /** After re-attaching from the ring: live data resumes. */
        resume(handle: string) { s.used.delete(handle); s.behind.delete(handle); },
        close() { subs.delete(s); },
      };
    },
    live: () => [...recs.entries()].map(([handle, r]) => ({ handle, running: r.running, remaining: r.members.size })),
    refresh,
    end,
    /** Every PTY and every exited record with processes left, in parallel (code review M-d). GA-1 a3: left names the handles whose
     *  teardown failed (main maps them to terminal titles for the Quit failure sheet). */
    async endAll(): Promise<{ failed: boolean; left: string[] }> {
      // fix re-review L-1: the last round decides; end() null (nothing to end) is not failed
      const left = await rounds(() => [...recs.entries()].filter(([, r]) => r.running || r.members.size).map(([h]) => h), async (h) => (await end(h))?.failed ?? null);
      return { failed: left.length > 0, left };
    },
  };
}
export type PtyHost = ReturnType<typeof createPtyHost>;

/** XAIBO-PROD-792 (L01-F2): on Linux the PTY child runs behind the descriptor-closing wrapper (same pid: the program is exec'd);
 *  a refused wrapper throws, which start() reports as spawn-failed. */
export const nodePtySpawn: HostDeps['spawn'] = (file, args, o) => {
  const argv = childArgv(file, args);
  if (!argv) throw new Error('spawn-failed');
  return pty.spawn(argv[0], argv[1], { name: 'xterm-256color', cols: o.cols, rows: o.rows, cwd: o.cwd, env: o.env });
};

/** One process snapshot (asynchronous: never blocks main), or null when ps is unavailable (teardown then fails and signals nothing). */
export async function psSnapshot(): Promise<Snapshot | null> {
  const r = await run('/bin/ps', ['-A', '-o', 'pid=,ppid=,tty=,lstart='], { timeoutMs: 2_000, maxBytes: 8 << 20, env: { LC_ALL: 'C' } });
  return r.code === 0 && !r.overflow && !r.timedOut ? parsePs(r.stdout.toString('utf8')) : null;
}

// ponytail: reads node-pty 1.1.0's private write queue (UnixTerminal._writeStream._writeQueue) because the public API exposes no
// backlog; NaN when it is missing, which the host treats as busy (fail closed). test/integration/pty-host.test.ts pins the field.
// Upgrade when node-pty exposes a pending-bytes API.
export function queuedBytes(p: PtyLike): number {
  const q = (p as unknown as { _writeStream?: { _writeQueue?: { buffer: { length: number }; offset: number }[] } })._writeStream?._writeQueue;
  if (!Array.isArray(q)) return Number.NaN;
  return q.reduce((n, t) => n + t.buffer.length - t.offset, 0);
}
