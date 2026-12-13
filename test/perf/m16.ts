// P3-T16b (plan §3.5 M16, M4; D-P3-18), packaged helpers and app, synthetic data only.
// M16: the agent dispatches the packaged hook shim as `/bin/sh -c '<shim> hook claude <profile>'` with a payload on stdin;
//   added wait = p95(shim) - p95(`true`) <= 100 ms per mode (S3 method); 0 stdout/stderr bytes and exit 0 in every run.
//   Forwarder own time: the packaged forwarder spawned directly (no shell, no shim), wall time from spawn to exit. This
//   is an upper bound of its own entry -> exit time (it includes exec and SEA startup); the forwarder has no in-process
//   timer output, by design (M7). Modes: up (the packaged app's service), down (no socket), hung (a socket of the right
//   owner and modes that accepts and never acks), enospc (a full 1 MiB volume on spool/, no socket), cap (spool at its
//   50 MiB cap, no socket). Binds a Unix socket and mounts a disk image: run outside the command sandbox.
// M4: the packaged app on the T1 corpus after its import, window closed (hidden, as the close button does), collecting;
//   app.getAppMetrics() every 1 s for 5 min plus `ps` on the app's process tree; `footprint` every 10 s is the memory check.
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, truncateSync, writeFileSync, writeSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { claudeProfile } from '../helpers/hook-socket.ts';
import { close, environment, launch, query, serviceLog, sleep, stats, until, waitForEvent } from './app.ts';
import { installHelpers } from './emitter.ts';
import type { ElectronApplication } from '@playwright/test';
import { addRunningRun, MISSION_LOAD, MISSION_LOAD_NOTES, seedMissions } from './missions-load.ts';

const BOUND_MS = 100;
const SPOOL_CAP = 50 * (1 << 20); // the forwarder's
const MODES = ['up', 'down', 'hung', 'enospc', 'cap'] as const;
type Mode = (typeof MODES)[number];
const PAYLOAD = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: '00000000-0000-4000-8000-0000000f1600', cwd: '/tmp/xaibo-fixture/perf-m16',
  tool_name: 'Bash', tool_input: { command: 'echo synthetic' }, tool_use_id: 'm16' });

interface Run { ms: number; bytes: number; code: number | null }
function run(file: string, args: string[], env: NodeJS.ProcessEnv): Promise<Run> {
  return new Promise((resolve, reject) => {
    const t0 = process.hrtime.bigint();
    const c = spawn(file, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let bytes = 0;
    c.stdout.on('data', (d: Buffer) => { bytes += d.length; });
    c.stderr.on('data', (d: Buffer) => { bytes += d.length; });
    c.stdin.on('error', () => undefined); // EPIPE if it stops reading early
    c.on('error', reject);
    c.on('close', (code) => resolve({ ms: Number(process.hrtime.bigint() - t0) / 1e6, bytes, code }));
    c.stdin.end(PAYLOAD);
  });
}
const sh = (command: string) => run('/bin/sh', ['-c', command], { PATH: '/usr/bin:/bin' });

export const spoolLines = (dataDir: string) => {
  const dir = path.join(dataDir, 'spool');
  if (!existsSync(dir)) return 0;
  return readdirSync(dir).filter((f) => f.endsWith('.jsonl')).reduce((n, f) => n + readFileSync(path.join(dir, f), 'utf8').split('\n').filter((l) => l.endsWith('}')).length, 0);
};
export const overflowLines = (dataDir: string) => {
  const f = path.join(dataDir, 'spool', 'overflow.log');
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).length : 0;
};

/** Appends to `fill.bin` (not *.jsonl, so the cap check does not count it) in shrinking chunks down to 1 byte until each
 *  hits ENOSPC (P3-T16c: 64 KiB chunks alone left room for a small spool record); true when the volume is full. */
export function full(dir: string): boolean {
  const fd = openSync(path.join(dir, 'fill.bin'), 'a');
  try {
    for (const size of [64 * 1024, 4096, 512, 1]) {
      const b = Buffer.alloc(size);
      try { for (;;) writeSync(fd, b); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOSPC') return false; }
    }
    return true;
  } finally { closeSync(fd); }
}

/** The forwarder's spool trust test (forwarder.ts spoolDir): a directory of our own; it fixes the mode itself. */
export const ownSpool = (dataDir: string) => { const st = lstatSync(path.join(dataDir, 'spool')); return st.isDirectory() && st.uid === process.getuid?.(); };

/** A data dir with the packaged helpers installed and the fault of `mode` in place; returns the undo. */
/** The undo; for hung, `connections` counts the connections the never-acking socket accepted (P3-T16c evidence). */
export type Undo = (() => Promise<void>) & { connections?: () => number };
export async function fault(mode: Exclude<Mode, 'up'>, dataDir: string): Promise<Undo> {
  const spool = path.join(dataDir, 'spool');
  if (mode === 'hung') {
    const runDir = path.join(dataDir, 'run');
    mkdirSync(runDir, { mode: 0o700 });
    writeFileSync(path.join(runDir, 'token'), 'synthetic-token', { mode: 0o600 });
    const held = new Set<net.Socket>();
    let accepted = 0;
    const server = net.createServer((s) => { accepted++; held.add(s); s.on('data', () => undefined); s.on('error', () => undefined); s.on('close', () => held.delete(s)); });
    await new Promise<void>((r) => server.listen(path.join(runDir, 'xaibo.sock'), r));
    return Object.assign(async () => { for (const s of held) s.destroy(); await new Promise((r) => server.close(r)); }, { connections: () => accepted });
  }
  if (mode === 'enospc') {
    const img = `${dataDir}-full.dmg`; // beside the data dir, unique per data dir; removed by the undo
    execFileSync('/usr/bin/hdiutil', ['create', '-size', '1m', '-fs', 'HFS+', '-volname', 'xaibo-full', img], { stdio: 'ignore' });
    mkdirSync(spool, { mode: 0o700 });
    execFileSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-mountpoint', spool, img], { stdio: 'ignore' });
    const detach = async () => { try { execFileSync('/usr/bin/hdiutil', ['detach', spool, '-force'], { stdio: 'ignore' }); } finally { rmSync(img, { force: true }); } };
    try {
      if (!full(spool)) throw new Error('could not fill the volume');
    } catch (e) { await detach(); throw e; }
    return detach;
  }
  if (mode === 'cap') {
    mkdirSync(spool, { mode: 0o700 });
    const f = path.join(spool, '2000-01-01.jsonl');
    closeSync(openSync(f, 'w', 0o600));
    truncateSync(f, SPOOL_CAP); // sparse: counted at its size, no disk used
  }
  return async () => undefined;
}

export async function m16Probe(runs: number, o: { missions?: boolean } = {}) {
  const modes: Record<string, unknown> = {};
  let env: Awaited<ReturnType<typeof environment>> | undefined;
  let ok = true;
  let missionLoad: Awaited<ReturnType<typeof seedMissions>> | null = null;
  let missionAfter: { running: number; journalRows: number } | null = null;
  let rowsAtLaunch = 0;
  for (const mode of MODES.filter((m) => !(LINUX && m === 'enospc'))) { // V1D-T05c: enospc mounts an hdiutil volume (macOS)
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'xm16-')));
    let dataDir = path.join(root, 'data');
    let undo = async () => undefined as void;
    let l: Awaited<ReturnType<typeof launch>> | null = null;
    let profile = 'synthetic-profile';
    const claude = path.join(root, 'claude');
    mkdirSync(path.join(claude, 'projects'), { recursive: true });
    try {
      if (mode === 'up') {
        // XAIBO-PROD-671 (V1M-T17c3, GM-M7/M16): with --missions the service holds the T17c1 declared mission load (and reconciles a running run at boot)
        if (o.missions) { missionLoad = await seedMissions(dataDir); await addRunningRun(dataDir, 0); rowsAtLaunch = Number(query<number>(dataDir, 'SELECT count(*) FROM mission_journal')); }
        l = await launch(claude, missionLoad ? { dataDir } : {});
        env = await environment(l.app);
        dataDir = l.dataDir;
        profile = await until(() => claudeProfile(dataDir), 30_000);
        await until(() => existsSync(path.join(dataDir, 'run', 'token')), 30_000);
      } else mkdirSync(dataDir, { mode: 0o700 });
      const shim = installHelpers(dataDir);
      const forwarder = path.join(path.dirname(shim), 'xaibo-forwarder');
      if (mode !== 'up') undo = await fault(mode, dataDir);
      const before = { spooled: spoolLines(dataDir), overflow: overflowLines(dataDir) };
      const base: Run[] = []; // review: a per-mode baseline, interleaved, under the same load as the mode
      const dispatch: Run[] = [];
      const direct: Run[] = [];
      for (let i = 0; i < runs; i++) {
        base.push(await sh('true'));
        dispatch.push(await sh(`'${shim}' hook claude ${profile}`));
        direct.push(await run(forwarder, ['hook', 'claude', profile], { PATH: '/usr/bin:/bin', XAIBO_DATA_DIR: dataDir }));
      }
      const all = [...dispatch, ...direct]; // the shim discards all output and exits 0 itself: bytes/exit bind on the direct runs
      const baseline = stats(base.map((r) => r.ms));
      const wait = stats(dispatch.map((r) => r.ms));
      const own = stats(direct.map((r) => r.ms));
      const spooled = spoolLines(dataDir) - before.spooled;
      const overflow = overflowLines(dataDir) - before.overflow;
      // review: proof the fault path ran, not an early exit: up = every run ingested; enospc = the spool was ours, stayed full, took nothing
      const ingested = l ? Number(query<number>(dataDir, 'SELECT count(*) FROM hook_delivery')) : null;
      if (l && missionLoad) missionAfter = { running: Number(query<number>(dataDir, "SELECT count(*) FROM mission_runs WHERE state = 'running'")), journalRows: Number(query<number>(dataDir, 'SELECT count(*) FROM mission_journal')) };
      const stillFull = mode === 'enospc' ? ownSpool(dataDir) && full(path.join(dataDir, 'spool')) : null;
      const fails = [
        all.some((r) => r.bytes) && 'output bytes',
        all.some((r) => r.code !== 0) && 'non-zero exit',
        wait.p95 - baseline.p95 > BOUND_MS && 'added wait p95',
        own.p95 > BOUND_MS && 'forwarder own time p95 (upper bound)',
        // a deadline miss under load spools instead of acking (EC-11): every run must be ingested or spooled, most ingested
        mode === 'up' && (ingested === null || ingested + spooled !== all.length || ingested < all.length / 2) && 'a run lost, or the ack path not used, with the service up',
        (mode === 'down' || mode === 'hung') && spooled !== all.length && 'not every run spooled',
        mode === 'enospc' && (!stillFull || spooled !== 0) && 'spool not ours, volume not full, or a record was spooled',
        mode === 'cap' && (spooled !== 0 || overflow === 0) && 'spool grew past its cap or no overflow line',
        // review 4 (V1M-T17c3): measured with the mission load only if the service took it (running runs paused, journal rows added at boot)
        mode === 'up' && missionLoad && !(missionAfter && missionAfter.running === 0 && missionAfter.journalRows > rowsAtLaunch) && 'mission load not processed at boot',
      ].filter(Boolean);
      ok &&= fails.length === 0;
      modes[mode] = { baselineTrue: baseline, dispatch: wait, addedWaitP50: wait.p50 - baseline.p50, addedWaitP95: wait.p95 - baseline.p95, forwarderOwnUpperBound: own,
        ownOver100: direct.filter((r) => r.ms > BOUND_MS).length, outputBytes: all.reduce((n, r) => n + r.bytes, 0), nonZeroExit: all.filter((r) => r.code !== 0).length,
        spooled, ingested, overflowLines: overflow, spoolFullAndOwn: stillFull, fails };
    } finally {
      try { await undo(); } finally {
        try { if (l) await close(l); } finally { rmSync(root, { recursive: true, force: true }); }
      }
    }
  }
  return { metric: 'm16', boundMs: BOUND_MS, runs, modes, ...(LINUX ? { notRun: { enospc: 'needs a mounted volume (hdiutil, macOS); none without capabilities in the Linux container' } } : {}),
    ...(missionLoad ? { missionLoad: { declared: MISSION_LOAD, notes: MISSION_LOAD_NOTES, seeded: missionLoad, rowsAtLaunch, afterUp: missionAfter, processedAtBoot: missionAfter?.running === 0 && missionAfter.journalRows > rowsAtLaunch } } : {}),
    notes: 'Added wait = p95(shim via /bin/sh -c) - p95(true via /bin/sh -c), interleaved per mode, serial; the 50-way burst miss is accepted (D-P0-22). '
      + 'Forwarder own time is the direct-spawn wall (exec + SEA startup + run), an upper bound; the in-process deadline is 60 ms after entry. '
      + 'enospc: the spool volume is filled to the byte, and nothing may be spooled. Tee overhead: --only tee --packaged.',
    pass: ok, env };
}


// ---------------------------------------------------------------------------------------------------------------
export const M4_MB = 250;
export const M4_CPU = 1;

/** The pids under `roots` (inclusive) with their RSS (KiB) and %CPU from one `ps` call; `exclude` pids and their subtrees are left out. */
export function psTree(roots: number[], exclude: number[] = []) {
  const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss=,pcpu='], { encoding: 'utf8' }).split('\n').filter(Boolean)
    .map((l) => { const [pid, ppid, rss, cpu] = l.trim().split(/\s+/).map(Number); return { pid: pid!, ppid: ppid!, rss: rss!, cpu: cpu! }; });
  const mine = new Set(roots), out = new Set(exclude);
  for (let grew = true; grew;) { grew = false; for (const r of rows) if (!mine.has(r.pid) && !out.has(r.pid) && mine.has(r.ppid)) { mine.add(r.pid); grew = true; } }
  return rows.filter((r) => mine.has(r.pid));
}

/** Sum over pids of the first `Footprint:` figure `footprint <pid>` prints, in MiB (one pid per call: no total line
 *  to double-count); null if any cannot be read. */
export function footprintMiB(pids: number[]): number | null {
  if (LINUX) return pssMiB(pids);
  const unit = { KB: 1 / 1024, MB: 1, GB: 1024 } as Record<string, number>;
  let sum = 0;
  for (const pid of pids) {
    try {
      // the header line reads "<name> [<pid>]: 64-bit    Footprint: 1760 KB (…)"
      const m = /Footprint:\s+([\d.]+)\s+(KB|MB|GB)/.exec(execFileSync('/usr/bin/footprint', [String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
      if (!m) return null;
      sum += Number(m[1]) * unit[m[2]!]!;
    } catch { return null; }
  }
  return sum;
}

const LINUX = process.platform === 'linux';
/** V1D-T05c: Linux has no phys_footprint; the closest is PSS (private pages plus a proportional share of shared ones), summed from
 *  /proc/<pid>/smaps_rollup; null if any pid cannot be read (sandboxed Chromium children may refuse it): never a partial sum. */
function pssMiB(pids: number[]): number | null {
  let kib = 0;
  for (const pid of pids) {
    try {
      const m = /^Pss:\s+(\d+) kB$/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'));
      if (!m) return null;
      kib += Number(m[1]);
    } catch { return null; }
  }
  return kib / 1024;
}

export const mib = (mb: number) => mb * 1e6 / 2 ** 20; // targets are MB = 10^6 bytes
export const TREE_NOTES = (LINUX ? 'Memory checked as the max of the summed Linux PSS (/proc/<pid>/smaps_rollup; macOS uses phys_footprint) of the app tree every 10 s (MB = 10^6 bytes); summed RSS '
  : 'Memory checked as the max of the summed macOS phys_footprint of the app tree every 10 s (owner 2026-11-13; MB = 10^6 bytes); summed RSS ')
  + 'is reported only (it counts shared framework pages once per process). CPU = mean of the summed getAppMetrics percentCPUUsage (percent of '
  + 'one core); it includes the probe\'s own 1 s app.evaluate polling in main, so it slightly overstates idle CPU.';

/** V1A-T08: the embedded PTY shells (XAIBO_PTY_STUB's `/bin/sh -i`, a direct child of main). Their subtrees are agent children, outside
 *  M4/M5 attribution. */
export function ptyRoots(main: number): number[] {
  return execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n')
    .flatMap((l) => { const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l); return m && Number(m[2]) === main && m[3]!.trim() === '/bin/sh -i' ? [Number(m[1])] : []; });
}

/** P4-T17: samples the app tree every 1 s for `seconds` (RSS, CPU) and its phys_footprint every 10 s (as M4, P3-T16b).
 *  V1A-T08: with `main`, the PTY subtrees under it are excluded from the app figures and reported separately as `pty`. */
export async function sampleTree(app: ElectronApplication, seconds: number, o: { ptyOf?: number } = {}) {
  type Sample = { metricsMiB: number; metricsCpu: number; psRssMiB: number; psCpu: number; processes: number; ptyRssMiB: number; ptyCpu: number; ptyProcesses: number };
  const samples: Sample[] = [];
  const footprints: (number | null)[] = []; // every 10 s (owner 2026-11-13: M4 memory = summed phys_footprint)
  const ptyFootprints: (number | null)[] = [];
  await app.evaluate(({ app: a }) => void a.getAppMetrics()); // starts the percentCPUUsage interval
  for (let i = 0; i < seconds; i++) {
    await sleep(1000);
    const m = await app.evaluate(({ app: a }) => a.getAppMetrics().map((p) => ({ pid: p.pid, kb: p.memory.workingSetSize, cpu: p.cpu.percentCPUUsage })));
    const roots = o.ptyOf === undefined ? [] : ptyRoots(o.ptyOf);
    const tree = psTree(m.map((p) => p.pid), roots);
    const pty = roots.length ? psTree(roots) : [];
    samples.push({ metricsMiB: m.reduce((s, p) => s + p.kb, 0) / 1024, metricsCpu: m.reduce((s, p) => s + p.cpu, 0),
      psRssMiB: tree.reduce((s, p) => s + p.rss, 0) / 1024, psCpu: tree.reduce((s, p) => s + p.cpu, 0), processes: tree.length,
      ptyRssMiB: pty.reduce((s, p) => s + p.rss, 0) / 1024, ptyCpu: pty.reduce((s, p) => s + p.cpu, 0), ptyProcesses: pty.length });
    if (i % 10 === 9) { footprints.push(footprintMiB(tree.map((p) => p.pid))); if (o.ptyOf !== undefined) ptyFootprints.push(footprintMiB(roots)); }
  }
  const s = (k: keyof Sample) => stats(samples.map((x) => x[k]));
  const fp = (xs: (number | null)[]) => (xs.length > 0 && xs.every((x) => x !== null) ? stats(xs as number[]) : null);
  return { footprintMiB: fp(footprints),
    psRssMiB: s('psRssMiB'), psRssMiBPerMinute: Array.from({ length: Math.ceil(samples.length / 60) }, (_, i) => stats(samples.slice(i * 60, i * 60 + 60).map((x) => x.psRssMiB)).mean),
    metricsWorkingSetMiB: s('metricsMiB'), cpuPercent: s('metricsCpu'), psCpuPercent: s('psCpu'), processes: s('processes'),
    // V1A-T08: the PTY shell's footprint only (its short-lived children are in RSS/CPU, not footprint); liveSamples = samples with a PTY root
    ...(o.ptyOf === undefined ? {} : { pty: { liveSamples: samples.filter((x) => x.ptyProcesses > 0).length, samples: samples.length, footprintMiB: fp(ptyFootprints),
      psRssMiB: s('ptyRssMiB'), psCpuPercent: s('ptyCpu'), processes: s('ptyProcesses') } }) };
}

export async function m4Probe(corpus: string, seconds: number) {
  const l = await launch(path.join(corpus, '.claude'));
  try {
    const env = await environment(l.app);
    const done = await waitForEvent(l.dataDir, 'backfill_done', 30 * 60_000);
    if (done === null) throw new Error('import never finished');
    const imported = serviceLog(l.dataDir).find((e) => e.event === 'backfill_done') as { profiles?: number } | undefined;
    if (!imported?.profiles) throw new Error('nothing imported: the corpus profile was not found'); // P3-T16b: a wrong path measured an empty app
    await l.app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.close(); }); // hides (tray app)
    const visible = await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()));
    await sleep(10_000); // the close settles
    const t = await sampleTree(l.app, seconds);
    const checks = { fiveMinutes: seconds >= 300, windowHidden: !visible, footprint: t.footprintMiB !== null && t.footprintMiB.max <= mib(M4_MB), cpu: t.cpuPercent.mean <= M4_CPU };
    const result = { metric: 'm4', seconds, targets: { footprintMB: M4_MB, cpuPercentMean: M4_CPU }, ...t, notes: TREE_NOTES, checks, pass: Object.values(checks).every(Boolean), env };
    const quit = await close(l);
    return { ...result, quitTimedOut: quit.timedOut }; // reported, not a check: the quit path is investigated separately
  } catch (e) {
    await close(l);
    throw e;
  }
}
