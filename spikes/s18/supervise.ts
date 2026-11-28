// S18-T3 (plan v1-M "S18 spike plan", D-M-02; PRD M20): a run's process tree is tracked and stopped within one 5 s budget.
// A process belongs to the run when it carries the run marker in its environment, shares the leader's process group, or its
// parent belongs to the run (seen while polling). Identity is pid + start time, so a reused pid is never signalled. Stop: one
// snapshot, TERM to every tracked identity and the group, poll, KILL the survivors, confirm; a run not confirmed stopped within
// the budget is a stop failure (never silently "stopped"). ponytail: a grandchild that clears its environment, starts a new
// session and detaches between two polls is invisible here; the post-block backstop (a search by a unique argv token) reports it.
// Spike code, never imported by src/.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

export interface Proc { pid: number; ppid: number; pgid: number; start: string; marked: boolean; command: string }
export const key = (p: Pick<Proc, 'pid' | 'start'>) => `${p.pid}@${p.start}`;

/** Every process of this user, with its environment (ps -E) so the run marker is visible. */
export function snapshot(marker: string): Proc[] {
  const r = spawnSync('/bin/ps', ['-axwwE', '-o', 'pid=,ppid=,pgid=,lstart=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('ps failed');
  const out: Proc[] = [];
  for (const line of r.stdout.split('\n')) {
    const t = line.trim().split(/\s+/);
    if (t.length < 9) continue;
    const [pid, ppid, pgid] = t.slice(0, 3).map(Number) as [number, number, number];
    const rest = t.slice(8).join(' ');
    out.push({ pid, ppid, pgid, start: t.slice(3, 8).join(' '), marked: rest.includes(marker), command: rest.slice(0, 200) });
  }
  return out;
}

/** Signal only when the pid still has the tracked start time (no reused pid). */
export const same = (p: Pick<Proc, 'pid' | 'start'>, now: Proc[]) => now.some((q) => q.pid === p.pid && q.start === p.start);

export interface StopResult { stopped: boolean; elapsedMs: number; survivors: number; termOnly: boolean }
export interface Run { leader: ChildProcess; marker: string; tracked: Map<string, Proc>; poll(): void; stop(budgetMs?: number): Promise<StopResult> }

export function startRun(argv: string[], marker: string, env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' }): Run {
  const leader = spawn(argv[0]!, argv.slice(1), { detached: true, stdio: 'ignore', env: { ...env, S18_RUN: marker } });
  const tracked = new Map<string, Proc>();
  const poll = () => {
    const now = snapshot(marker), pids = new Set([...tracked.values()].map((p) => p.pid));
    let grew = true;
    while (grew) { // parents first: a child of a tracked process is tracked in the same pass
      grew = false;
      for (const p of now) if (!tracked.has(key(p)) && (p.marked || p.pgid === leader.pid || p.pid === leader.pid || pids.has(p.ppid))) { tracked.set(key(p), p); pids.add(p.pid); grew = true; }
    }
  };
  const timer = setInterval(() => { try { poll(); } catch { /* the next poll retries */ } }, 25);
  const alive = () => { const now = snapshot(marker); return [...tracked.values()].filter((p) => same(p, now)); };
  const signal = (procs: Proc[], sig: NodeJS.Signals) => { for (const p of procs) { try { process.kill(p.pid, sig); } catch { /* gone */ } } try { process.kill(-leader.pid!, sig); } catch { /* gone */ } };
  const wait = async (until: number) => { for (;;) { const a = alive(); if (!a.length || performance.now() >= until) return a; await new Promise((r) => setTimeout(r, 25)); } };
  return {
    leader, marker, tracked, poll,
    async stop(budgetMs = 5_000) {
      const t0 = performance.now();
      clearInterval(timer);
      poll();
      signal(alive(), 'SIGTERM');
      let left = await wait(t0 + budgetMs * 0.4);
      const termOnly = left.length === 0;
      if (left.length) { poll(); signal(alive(), 'SIGKILL'); left = await wait(t0 + budgetMs * 0.9); }
      const elapsedMs = performance.now() - t0;
      return { stopped: left.length === 0 && elapsedMs <= budgetMs, elapsedMs, survivors: left.length, termOnly };
    },
  };
}

/** The post-block backstop: processes whose argv carries a unique token, whatever their tree or environment. */
export const backstop = (token: string) => snapshot('\0none').filter((p) => p.command.includes(token));
