// XAIBO-PROD-688 (V1A-T03a; plan v1-A setup B24; S2 finding 4; review H2, M1, M2, L1): which processes a PTY teardown may signal and how.
// The tty and the process group count only while the shell (pid + start) still holds that tty in the same snapshot (a tty name and a
// pid can both be reused once the shell is gone); otherwise only identities recorded earlier (pid + start) and their descendants.
// HUP first, then KILL after the grace period only to processes whose pid and start still match. Each tick re-snapshots and adds
// descendants of known targets, so a HUP-ignoring process that keeps forking is still collected. A process that daemonized itself
// (setsid + reparented to launchd, no tty) before its identity was recorded escapes this: a documented limit (plan v1-A).
export type Snapshot = Map<number, { ppid: number; tty: string; start: string }>;
export interface Anchor { pid: number; start: string | null; tty: string }

const ROW = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S.*?)\s*$/;
/** Parses `ps -A -o pid=,ppid=,tty=,lstart=`; lstart keeps its original spacing (it is compared, never interpreted). */
export function parsePs(text: string): Snapshot {
  const s: Snapshot = new Map();
  for (const line of text.split('\n')) {
    const m = ROW.exec(line);
    if (m) s.set(Number(m[1]), { ppid: Number(m[2]), tty: m[3]!, start: m[4]! });
  }
  return s;
}

export const anchored = (s: Snapshot, a: Anchor) => a.start !== null && s.get(a.pid)?.start === a.start && s.get(a.pid)?.tty === a.tty;

/** The PTY's processes in this snapshot, by pid -> start. */
export function collect(s: Snapshot, a: Anchor, known: ReadonlyMap<number, string>): Map<number, string> {
  const out = new Map<number, string>();
  if (anchored(s, a)) {
    out.set(a.pid, a.start!);
    for (const [pid, p] of s) if (p.tty === a.tty) out.set(pid, p.start);
  }
  for (const [pid, start] of known) if (s.get(pid)?.start === start) out.set(pid, start);
  // descendants of everything collected so far (one pass per generation; bounded by the snapshot size)
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, p] of s) if (!out.has(pid) && out.has(p.ppid)) { out.set(pid, p.start); grew = true; }
  }
  return out;
}

/** XAIBO-PROD-718 #12: a protocol channel's processes (main/acp.ts, appserver/control.ts). */
export interface Member { pid: number; running: boolean; recorded: boolean; members: Map<number, string> }
/** The child's pid + start once while it runs (never a reused pid), then start-matched members plus descendants, in place. */
export function recordMembers(c: Member, s: Snapshot) {
  if (c.running && !c.recorded) { const me = s.get(c.pid); if (me) { c.members.set(c.pid, me.start); c.recorded = true; } }
  const next = collect(s, { pid: c.pid, start: null, tty: '' }, c.members);
  c.members.clear();
  for (const [pid, start] of next) c.members.set(pid, start);
}
/** XAIBO-PROD-718 #12: records the channels record() picks; refreshes every ms while watch() holds for any. */
export function refresher<C extends Member>(o: { ps(): Snapshot | null | Promise<Snapshot | null>; channels(): Iterable<C>; record(c: C): boolean; watch(c: C): boolean; ms: number }) {
  let timer: ReturnType<typeof setInterval> | null = null;
  const refresh = async () => {
    const s = await o.ps();
    if (s) for (const c of o.channels()) if (o.record(c)) recordMembers(c, s);
    const watched = [...o.channels()].some((c) => o.watch(c));
    if (watched && !timer) { timer = setInterval(() => { void refresh(); }, o.ms); timer.unref?.(); }
    else if (!watched && timer) { clearInterval(timer); timer = null; }
  };
  return refresh;
}
/** XAIBO-PROD-718 #18: at most three rounds; the last round run decides (GA-1 a3). stop: true = failed; false or null = not. */
export async function rounds<T>(todo: () => T[], stop: (x: T) => Promise<boolean | null>): Promise<T[]> {
  let failed: T[] = [];
  for (let round = 0; round < 3; round++) {
    const xs = todo();
    if (!xs.length) break;
    const r = await Promise.all(xs.map(stop));
    failed = xs.filter((_, i) => r[i] === true);
  }
  return failed;
}

export interface TeardownDeps {
  anchor: Anchor;
  known: ReadonlyMap<number, string>;
  ps(): Snapshot | null | Promise<Snapshot | null>;
  kill(pid: number, signal: 'SIGHUP' | 'SIGKILL'): boolean;
  sleep(ms: number): Promise<void>;
  graceMs?: number;
  tickMs?: number;
}
export interface TeardownResult { targets: number; hupSurvivors: number; killed: number; failed: boolean }

export async function teardown(d: TeardownDeps): Promise<TeardownResult> {
  const grace = d.graceMs ?? 2000, tick = d.tickMs ?? 50;
  const first = await d.ps();
  if (!first) return { targets: 0, hupSurvivors: 0, killed: 0, failed: true };
  let targets = collect(first, d.anchor, d.known);
  if (!targets.size) {
    // XAIBO-PROD-790 (V1D-T04a; design review L5): the shell pid still on its tty with another start (procps lstart moved with a clock
    // step, or a reused pid on a reused tty name) is unprovable: no signal, and a failure, never "stopped"
    const me = first.get(d.anchor.pid);
    return { targets: 0, hupSurvivors: 0, killed: 0, failed: d.anchor.start !== null && me?.tty === d.anchor.tty && me.start !== d.anchor.start };
  }
  const total = new Set(targets.keys());
  if (anchored(first, d.anchor)) d.kill(-d.anchor.pid, 'SIGHUP');
  for (const pid of targets.keys()) d.kill(pid, 'SIGHUP');
  let failed = false;
  for (let waited = 0; waited < grace && targets.size; waited += tick) {
    await d.sleep(tick);
    const s = await d.ps();
    if (!s) { failed = true; break; }
    const next = collect(s, d.anchor, targets);
    for (const [pid] of next) if (!targets.has(pid)) { total.add(pid); d.kill(pid, 'SIGHUP'); }
    targets = next;
  }
  const last = await d.ps();
  if (!last) return { targets: total.size, hupSurvivors: targets.size, killed: 0, failed: true };
  const survivors = collect(last, d.anchor, targets);
  let killed = 0;
  for (const [pid, start] of survivors) if (last.get(pid)?.start === start && d.kill(pid, 'SIGKILL')) killed++;
  // GA-1 a2: an accepted KILL is not a stop: a survivor still there (same pid and start) one tick later is a failure. ponytail: one
  // tick; a zombie its parent has not reaped by then reads as failed (fail closed); poll longer if live checks show false failures.
  let stuck = false;
  if (survivors.size) {
    await d.sleep(tick);
    const after = await d.ps();
    stuck = !after || [...survivors].some(([pid, start]) => after.get(pid)?.start === start);
  }
  // code review M-b: a survivor that could not be killed is a failure, never reported as stopped
  return { targets: total.size, hupSurvivors: survivors.size, killed, failed: failed || stuck || killed < survivors.size };
}
