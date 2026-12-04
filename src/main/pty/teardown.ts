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
  if (!targets.size) return { targets: 0, hupSurvivors: 0, killed: 0, failed: false };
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
