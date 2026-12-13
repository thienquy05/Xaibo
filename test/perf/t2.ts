// P4-T11 live load (EC-57; plan §3.5 M1/M2, PRD §6.6 tiers). Owner decision 2026-11-16: run at the personal profile TP
// now (Gate 4); the same scenario runs plan-scale T2 in the deferred scale-up stage (D-P0-24/26/36, A14).
// Packaged app, XAIBO_PERF_TRACE=1, synthetic profiles only: seeded live sessions (Claude and Codex transcripts; Claude
// hooks through the packaged shim) stream records at the profile rate while the T1 mixed corpus backfills, with one
// session's workspace open; the service is killed at mid-run and restarts. Every event is joined to its paint after the
// run (t2-analysis.ts). Checks: M1 p95 <= 250 ms and M2 p95 <= 1 s outside the restart window, writer queue age
// p95 <= 1 s, drain <= 5 s after load, every record and hook stored exactly once. IDs and timings only leave this process.
// G5-N1: session retention is set to Never through Settings at the start (the corpus is dated early 2026; a run 10 min
// after a backfill would purge it mid-run); retention runs that still happen are reported and none may purge a session.
// G5g-1 (--retention, its own run): retention stays at the default 45 days and the first run starts RETENTION_START_MS
// after the backfill (XAIBO_RETENTION_DELAY_MS, perf trace only), so it purges the t1mix sessions while the live load
// runs; no service kill. M1/M2 of the events emitted while a run is under way are checked against the same budgets.
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statfsSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { claudeProfile } from '../helpers/hook-socket.ts';
import { agyRoot, close, environment, launch, retentionNever, retentionRuns, serviceLog, sidOf, sleep, stats, tornLogLines, until, type Launched } from './app.ts';
import { emit, installHelpers, now } from './emitter.ts';
import { analyze, hookLookup, loadQualifies, type Emitted, type TraceLine, type Window } from './t2-analysis.ts';
import { footprintMiB, psTree } from './m16.ts';
import { codexTokenCount, fillVolume, FRAME_MS, frame, installTee, MALFORMED_EVERY, malformed, ORIGINAL, sh, teeMatches, timed, volume, type Timed } from './t2-usage.ts';
import { CATEGORY_EVERY_MS, findPort, otlpChecks, otlpLoop, registerOtlp } from './t2-otlp.ts';

type Profile = { sessions: number; codexShare: number; rate: number; burstRate: number; burstEverySec: number; burstSec: number; seconds: number };
// TP (PRD §6.6): 5 live sessions at ~20 events/s with bursts to 50/s. T2: 50 live sessions at 200 events/s for 10 min.
export const PROFILES: Record<'TP' | 'T2', Profile> = {
  TP: { sessions: 5, codexShare: 0.4, rate: 20, burstRate: 50, burstEverySec: 60, burstSec: 5, seconds: 600 },
  T2: { sessions: 50, codexShare: 0.4, rate: 200, burstRate: 200, burstEverySec: 0, burstSec: 0, seconds: 600 },
};
const HOOK_SHARE = 0.25; // of a Claude session's events (S12 OQ-A9 mix: 75% file / 25% hook)
const RESTART_SETTLE_MS = 5000; // after the restarted service is ready: spool replay and rescan
const IN_FLIGHT_MS = 1000; // before the kill: events still between emit and paint ack
const B = { m1: 250, m2: 1000, queueAge: 1000, drain: 5000, m16: 100, m5MB: 450 };
// P4-T12b (--usage): the disk fills FAULT_AT_MS into the load (the kill stays at half) and stays full this long.
const FULL_HOLD_MS = 20_000;
// Gate 5 round 3: early, while the t1mix backfill still runs (~145-175 s after launch at TP), so the store must grow while
// full. At the old quarter mark the backfill could be done, and the live stream alone fit the store's free pages and WAL
// for the whole hold: no write failed and no banner was due (a 6bf1b7e run). The check requires both conditions.
const FAULT_AT_MS = 60_000;
const VOLUME_GIB = 4; // the data dir's sparse image: room for the t1mix import and the live stream
const TOKEN_EVERY = 5; // a Codex session's every 5th record is a token_count, every 50th of those malformed
const RETENTION_START_MS = 1000; // --retention: the first run this long after the backfill
const RETENTION_MIN = { m1: 20, m2: 100 }; // --retention: samples emitted during the run, at least
const PROHIBITED = /(^|\s)(-p|--print|exec)(\s|$)|\/context|count_tokens/; // FR-44, as the P4-T12a runtime audit
export const CWD = '/tmp/xaibo-fixture/perf-live';

function mulberry32(a: number) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** Declared record sizes: lognormal, median ~1.9 KB, sigma 1.2 (mean ~4 KiB, p99 ~32 KiB), capped at 256 KiB. */
const sizer = (rand: () => number) => () => {
  const z = Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  return Math.min(256 * 1024, Math.max(200, Math.round(1950 * Math.exp(1.2 * z))));
};
const pad = (n: number) => 'synthetic perf text '.repeat(Math.ceil(n / 20)).slice(0, n);
export const claudeLine = (sid: string, uuid: string, bytes: number, n: number) => {
  const base = { parentUuid: null, isSidechain: false, uuid, timestamp: new Date().toISOString(), userType: 'external', entrypoint: 'cli', cwd: `${CWD}-${sid}`,
    sessionId: sid, version: '2.1.319' };
  return `${JSON.stringify(n % 2
    ? { ...base, type: 'assistant', message: { model: 'claude-opus-5-5', id: `msg_live_${uuid}`, type: 'message', role: 'assistant',
      content: [{ type: 'text', text: pad(bytes) }], stop_reason: 'end_turn', stop_sequence: null,
      usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 100, output_tokens: 20, service_tier: 'standard', speed: 'standard' } } }
    : { ...base, type: 'user', message: { role: 'user', content: pad(bytes) } })}\n`;
};
export const codexLine = (bytes: number) => `${JSON.stringify({ timestamp: new Date().toISOString(), type: 'response_item',
  payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: pad(bytes) }] } })}\n`;

/** Seeded live-session files under `home` (Claude first, the last `codexShare` Codex), each with its first record. */
export function seedSessions(home: string, count: number, codexShare: number) {
  const project = path.join(home, '.claude', 'projects', '-tmp-xaibo-fixture-perf-live');
  mkdirSync(project, { recursive: true });
  const codexCount = Math.round(count * codexShare);
  return Array.from({ length: count }, (_, i) => {
    const sid = sidOf(9, i);
    if (i >= count - codexCount) {
      const file = path.join(home, '.codex', 'sessions', '2026', '01', '01', `rollout-2026-01-01T00-00-00-${sid}.jsonl`);
      mkdirSync(path.dirname(file), { recursive: true });
      const meta = JSON.stringify({ timestamp: new Date().toISOString(), type: 'session_meta', payload: { id: sid, timestamp: new Date().toISOString(),
        cwd: `${CWD}-${sid}`, originator: 'codex-tui', cli_version: '0.160.0', source: 'cli' } });
      writeFileSync(file, `${meta}\n${JSON.stringify({ timestamp: new Date().toISOString(), type: 'turn_context', payload: { turn_id: sidOf(10, i), cwd: `${CWD}-${sid}`, model: 'gpt-6.1-sol' } })}\n`);
      return { sid, agent: 'codex' as const, file, identity: createHash('sha256').update(meta).digest('hex').slice(0, 16) };
    }
    const file = path.join(project, `${sid}.jsonl`);
    writeFileSync(file, claudeLine(sid, randomUUID(), 200, 0));
    return { sid, agent: 'claude' as const, file, identity: '' };
  });
}


/** usage: P4-T12b frames and checks; diskFull (with usage): the data dir on its own volume, filled once (off: the
 *  attribution run that tells the volume's write cost from the usage work). */
export async function liveLoad(tier: 'TP' | 'T2', corpus: string, seed: number, seconds?: number, usage = false, withDiskFull = true, withRetention = false, imageOnly = false, otlp = false) {
  const p = { ...PROFILES[tier], ...(seconds ? { seconds } : {}) };
  // review M7: the fault (FAULT_AT_MS or the quarter mark, fill, 20 s hold, <= 15 s clear, 5 s settle) must end before the kill at half
  // V1D-T05c: the disk-full fault mounts an hdiutil image (macOS); the Linux container has no mount without capabilities
  if (usage && withDiskFull && process.platform !== 'darwin') throw new Error('--usage with the disk-full fault needs macOS (hdiutil); pass --no-disk-full on Linux');
  if (usage && withDiskFull && p.seconds < 240) throw new Error('--usage with the disk-full fault needs --seconds >= 240 (or --no-disk-full)');
  if (usage && withRetention) throw new Error('--retention runs on its own (without --usage)');
  const summary = JSON.parse(readFileSync(path.join(corpus, 'summary.json'), 'utf8')) as { case: string };
  if (summary.case !== 't1mix') throw new Error('needs the mixed corpus: node scripts/gen-perf-corpus.ts --case t1mix');
  const rand = mulberry32(seed);
  const size = sizer(rand);
  const root = mkdtempSync(path.join(tmpdir(), 'xaibo-perf-live-'));
  let l: Launched | undefined;
  let db: DatabaseSync | undefined;
  let vol: ReturnType<typeof volume> | undefined;
  // review M6: Ctrl-C must not leave the image mounted (up to 4 GiB of host disk)
  // G4f-1: delete the root only after a successful detach (never through a still-mounted volume); always exit 130
  const onSigint = () => {
    let detached = true;
    try { vol?.detach(); } catch { detached = false; }
    try { if (detached) rmSync(root, { recursive: true, force: true }); } finally { process.exit(130); }
  };
  try {
    const home = path.join(root, 'home');
    // concurrent backfill: the T1 mixed corpus, cloned copy-on-write with its timestamps (as in importProbe, P3-T16d)
    cpSync(path.join(corpus, 'home'), home, { recursive: true, mode: constants.COPYFILE_FICLONE_FORCE, preserveTimestamps: true });
    const claude = path.join(home, '.claude');
    const codex = path.join(home, '.codex');
    const sessions = seedSessions(home, p.sessions, p.codexShare);

    // --usage: the data dir on its own volume, so the disk-full fault fills the store's disk and nothing else
    let ownDataDir: string | undefined;
    if (usage && withDiskFull) { vol = volume(root, VOLUME_GIB); process.once('SIGINT', onSigint); ownDataDir = path.join(vol.mount, 'data'); mkdirSync(ownDataDir, { mode: 0o700 }); }
    // V1B-T11 (--otlp): a generic OTLP registration before launch, so the receiver listens from the start
    if (otlp && !ownDataDir) { ownDataDir = path.join(root, 'data-otlp'); mkdirSync(ownDataDir, { mode: 0o700 }); }
    const otlpToken = otlp ? registerOtlp(ownDataDir!) : null;
    l = await launch(claude, { codex, agy: agyRoot(home), env: { XAIBO_PERF_TRACE: '1', ...(withRetention ? { XAIBO_RETENTION_DELAY_MS: String(RETENTION_START_MS) } : {}),
      ...(process.env.XAIBO_TEMP_STORE ? { XAIBO_TEMP_STORE: process.env.XAIBO_TEMP_STORE } : {}) }, // XAIBO-PROD-553 diagnostic
      ...(ownDataDir ? { dataDir: ownDataDir } : {}) });
    const launched = l;
    const dataDir = launched.dataDir;
    // P4-T12b: renderer health, so a window that stops painting says why (main logs no renderer crash or hang)
    const renderer = { pageCrashed: null as number | null, pageClosed: null as number | null };
    launched.page.on('crash', () => { renderer.pageCrashed ??= Date.now() - launched.created; });
    launched.page.on('close', () => { renderer.pageClosed ??= Date.now() - launched.created; });
    await launched.app.evaluate(({ BrowserWindow }) => {
      const g = globalThis as unknown as { xaiboPerfRenderer?: string[] };
      g.xaiboPerfRenderer = [];
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.on('render-process-gone', (_e, d) => { g.xaiboPerfRenderer!.push(`gone:${d.reason}:${Date.now()}`); });
        w.on('unresponsive', () => { g.xaiboPerfRenderer!.push(`unresponsive:${Date.now()}`); });
        w.on('responsive', () => { g.xaiboPerfRenderer!.push(`responsive:${Date.now()}`); });
      }
    });
    const rendererEvents = () => Promise.race([
      launched.app.evaluate(() => (globalThis as unknown as { xaiboPerfRenderer?: string[] }).xaiboPerfRenderer ?? []),
      sleep(5000).then(() => ['main-unreachable']),
    ]).catch(() => ['main-unreachable']);
    if (!withRetention) await retentionNever(launched);
    const profile = await until(() => claudeProfile(dataDir), 30_000);
    await until(() => existsSync(path.join(dataDir, 'run', 'token')), 30_000);
    const shim = installHelpers(dataDir);
    const teeCmd = usage ? installTee(dataDir, profile) : null;
    db = new DatabaseSync(path.join(dataDir, 'xaibo.db'), { readOnly: true });
    const reader = db;
    // Gate 5 disk-full: each hook resolves to its own delivery by its unique (session, event, tool_use_id) key, so a hook
    // rejected while the disk was full stays unresolved instead of taking a later hook's row (t2-analysis hookLookup).
    const resolve = hookLookup(reader);
    const unresolved: { index: number; sid: string; event: string; tool: string }[] = [];
    let lateResolved = 0;
    const resolveLate = () => {
      for (const u of unresolved) {
        if (emitted[u.index]!.id !== null) continue;
        const id = resolve('claude', u.sid, u.event, u.tool);
        if (id) { emitted[u.index]!.id = id; lateResolved++; }
      }
    };
    const imported = () => serviceLog(dataDir).find((e) => e.event === 'backfill_done');

    const emitted: Emitted[] = [];
    const hookBaseline: { t0: bigint; ms: number }[] = [];
    const tokenLines = { valid: 0, malformed: 0 };
    const sizes: number[] = [];
    const fileIds: string[] = [];
    let hooksSent = 0;
    // DIAG (gate B clone): per hook key, spool sightings, event-loop stalls of this harness, memLoop sample spans
    const hookMeta: { index: number; sid: string; event: string; tool: string; wall: number; stdinMs: number | null; exitMs: number }[] = [];
    const spoolSeen = new Map<string, { firstWall: number; file: string; truncated: boolean; deliveryId: string }>();
    const spoolNoSession: { wall: number; file: string; deliveryId: string; event: string; truncated: boolean; malformed: boolean; receivedTs: number }[] = [];
    const lagStalls: { wall: number; gapMs: number }[] = [];
    const memSpans: { from: number; to: number }[] = [];
    let diagStop = false;
    const spoolWatch = async () => {
      const dir = path.join(dataDir, 'spool');
      while (!diagStop) {
        await sleep(200);
        let names: string[] = [];
        try { names = readdirSync(dir).filter((n) => n.endsWith('.jsonl')); } catch { continue; }
        for (const n of names) {
          let txt = '';
          try { txt = readFileSync(path.join(dir, n), 'utf8'); } catch { continue; }
          for (const line of txt.split('\n')) {
            if (!line) continue;
            let x: { delivery_id?: string; session_id?: string | null; event?: string; truncated?: boolean; malformed?: boolean; received_ts?: number; payload?: { tool_use_id?: string } | null };
            try { x = JSON.parse(line); } catch { continue; }
            if (!x.delivery_id) continue;
            if (x.session_id) { const k = `${x.session_id}|${x.event}|${x.payload?.tool_use_id}`; if (!spoolSeen.has(k)) spoolSeen.set(k, { firstWall: Date.now(), file: n, truncated: !!x.truncated, deliveryId: x.delivery_id }); }
            else if (!spoolNoSession.some((y) => y.deliveryId === x.delivery_id)) spoolNoSession.push({ wall: Date.now(), file: n, deliveryId: x.delivery_id, event: String(x.event), truncated: !!x.truncated, malformed: !!x.malformed, receivedTs: Number(x.received_ts) });
          }
        }
      }
    };
    const lagWatch = async () => { for (let last = Date.now(); !diagStop;) { await sleep(20); const t = Date.now(); if (t - last > 60) lagStalls.push({ wall: last, gapMs: t - last }); last = t; } };
    const spoolWatchP = spoolWatch(), lagWatchP = lagWatch();
    const start = Date.now();
    const startNs = now(); // D-P5-20: the phase windows below (hrtime, as emitted events)
    const hrAtStart = now(); // wall clock (service log) to the hrtime of emits and trace lines
    const hrOf = (wall: number) => hrAtStart + BigInt(Math.round((wall - start) * 1e6));
    const loadEndAt = start + p.seconds * 1000;
    const rateAt = (t: number) => (p.burstEverySec && ((t - start) / 1000) % p.burstEverySec < p.burstSec ? p.burstRate : p.rate);
    const pidOf = () => launched.app.evaluate(({ app: a }) => a.getAppMetrics().find((m) => m.name === 'xaibo-service')?.pid ?? null);
    const readies = () => {
      const f = path.join(dataDir, 'logs', 'xaibo.log');
      return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter((x) => x.includes('"service_ready"')).length : 0;
    };

    // One serial loop per session at rate/sessions (an agent's events are sequential). Behind schedule it does not
    // sleep, but after a stall (a hook waiting out the shim deadline while the service is down) it catches up by at most
    // one slot, never above the profile rate (review M3).
    let stopped = false; // set when the kill step fails, so no loop writes after cleanup (review M4)
    const run = async (s: (typeof sessions)[number], i: number) => {
      let next = start + (i * 1000) / p.rate;
      let tool = 0;
      let tokens = 0;
      for (let n = 1; !stopped && Date.now() < loadEndAt; n++) {
        const interval = (1000 * p.sessions) / rateAt(Date.now());
        next = Math.max(next, Date.now() - interval);
        const wait = next - Date.now();
        if (wait > 0) await sleep(wait);
        next += interval;
        if (s.agent === 'claude' && rand() < HOOK_SHARE) {
          const event = tool % 2 ? 'PostToolUse' : 'PreToolUse';
          const toolUseId = `t${Math.floor(tool / 2)}`; // unique per session and event: the hook's identity in the store
          if (usage && hooksSent % 4 === 0) { const b = await timed('/usr/bin/true', [], '{}'); hookBaseline.push({ t0: b.t0, ms: b.ms }); } // M16 under load: spawn alone
          const e = await emit(shim, 'claude', profile, { hook_event_name: event, session_id: s.sid, cwd: `${CWD}-${s.sid}`, tool_name: 'Bash',
            tool_use_id: toolUseId, tool_input: { command: 'echo 1' }, ...(event === 'PostToolUse' ? { tool_response: { stdout: '1' } } : {}) });
          tool++;
          hooksSent++;
          // none yet: the forwarder gave up at its deadline (the delivery may still land live, or only by the spool replay);
          // resolved again after the load by the same key
          const id = resolve('claude', s.sid, event, toolUseId);
          if (id === null) unresolved.push({ index: emitted.length, sid: s.sid, event, tool: toolUseId });
          hookMeta.push({ index: emitted.length, sid: s.sid, event, tool: toolUseId, wall: Date.now(), stdinMs: e.stdinEnd === null ? null : Number(e.stdinEnd - e.t0) / 1e6, exitMs: Number(e.exit - e.t0) / 1e6 });
          emitted.push({ kind: 'hook', id, t0: e.t0, exit: e.exit });
          continue;
        }
        if (usage && s.agent === 'codex' && n % TOKEN_EVERY === 0) {
          const k = n / TOKEN_EVERY;
          const bad = k % 50 === 0;
          tokens += 120;
          const id = `${s.identity}:${statSync(s.file).size}`;
          const t0 = now();
          appendFileSync(s.file, codexTokenCount(tokens, k, bad));
          fileIds.push(id);
          emitted.push({ kind: 'file', id, t0 });
          tokenLines[bad ? 'malformed' : 'valid']++;
          continue;
        }
        const bytes = size();
        sizes.push(bytes);
        const id = s.agent === 'claude' ? randomUUID() : `${s.identity}:${statSync(s.file).size}`;
        const line = s.agent === 'claude' ? claudeLine(s.sid, id, bytes, n) : codexLine(bytes);
        const t0 = now();
        appendFileSync(s.file, line);
        fileIds.push(id);
        emitted.push({ kind: 'file', id, t0 });
      }
    };

    // --usage: one statusLine frame per Claude session every FRAME_MS through the packaged tee, each paired with the
    // original alone on the same stdin (added wait = tee - original: the foreign runtime is not Xaibo's, M16).
    const frames: { t0: bigint; tee: Timed; original: Timed; kind: 'valid' | 'malformed-kept' | 'malformed' }[] = [];
    const lastValidCost = new Map<string, number>(); // per Claude session: the cost its last valid frame reported
    const frameLoop = async (s: (typeof sessions)[number], i: number) => {
      for (let k = 1, next = start + 137 * i; !stopped && Date.now() < loadEndAt; k++, next += FRAME_MS) {
        const wait = next - Date.now();
        if (wait > 0) await sleep(wait);
        const bad = k % MALFORMED_EVERY === 0 ? malformed(s.sid, k / MALFORMED_EVERY) : null;
        const stdin = bad ? bad.stdin : frame(s.sid, k);
        // review L9: alternate which runs first, so neither always gets the warm caches
        let tee: Timed;
        let original: Timed;
        if (k % 2) { tee = await sh(teeCmd!, stdin); original = await sh(ORIGINAL, stdin); } else { original = await sh(ORIGINAL, stdin); tee = await sh(teeCmd!, stdin); }
        frames.push({ t0: tee.t0, tee, original, kind: bad ? (bad.keepsSession ? 'malformed-kept' : 'malformed') : 'valid' });
        if (!bad) lastValidCost.set(s.sid, (JSON.parse(stdin) as { cost: { total_cost_usd: number } }).cost.total_cost_usd);
      }
    };
    // Disk full at FAULT_AT_MS (while the backfill runs): the volume filled to the byte, held, then freed. The window opens IN_FLIGHT_MS
    // before the fill (as the kill's) and closes RESTART_SETTLE_MS after the free.
    const banner = () => launched.page.getByText('Disk full: collection paused').first().isVisible().catch(() => false);
    let full: Window | null = null;
    let fillAt = 0;
    let fillNs: bigint | null = null, freeNs: bigint | null = null;
    const diskFull = { fillMs: null as number | null, backfillRunning: null as boolean | null, storeFull: null as boolean | null, bannerShown: false, bannerCleared: null as boolean | null, workspaceReopened: null as boolean | null, reopenMs: null as number | null,
      skipped: !vol }; // review L11: --no-disk-full passes diskFullFaulted by skipping it
    const fillFile = vol ? path.join(vol.mount, 'fill.bin') : '';
    const fault = async () => {
      await sleep(Math.min(FAULT_AT_MS, (p.seconds * 1000) / 4));
      if (stopped) return; // review M7: another step failed; do not fill the disk on the way to cleanup
      if (imageOnly) return; // D-P5-20 control: the image without the fill (diskFullFaulted then fails by design)
      const from = now() - BigInt(IN_FLIGHT_MS * 1e6);
      const t = fillAt = Date.now();
      fillNs = now();
      diskFull.backfillRunning = imported() === undefined;
      if (!fillVolume(fillFile)) throw new Error('could not fill the data volume');
      diskFull.fillMs = Date.now() - t;
      // the Coverage banner renders on the Dashboard only (P4-T14 carry-over): shown there while full, then back to Session
      const area = (name: string) => launched.page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name, exact: true }).click({ timeout: 5000 }).catch(() => undefined);
      await area('Dashboard');
      for (const end = Date.now() + FULL_HOLD_MS; Date.now() < end;) { diskFull.bannerShown ||= await banner(); await sleep(500); }
      unlinkSync(fillFile);
      freeNs = now();
      for (const end = Date.now() + 15_000; Date.now() < end && await banner();) await sleep(250);
      diskFull.bannerCleared = !(await banner());
      // the store itself hit the full disk, not only the banner: read after the free (round 3 review M2), since the
      // full:true line is usually lost to ENOSPC; full:false is logged only on leaving a full state (boot.ts onDiskFull)
      diskFull.storeFull = serviceLog(dataDir).some((e) => e.event === 'disk_full' && Date.parse(e.t) >= fillAt);
      // review H1: back in the Session area with the workspace open again before the window can close
      // G4f-4: the fault window ends at the clear plus settle, so a slow reopen is measured, not hidden; the reopen counts
      // only when the open session's section group shows, and it is a diskFullFaulted condition
      full = { from, to: now() + BigInt(RESTART_SETTLE_MS * 1e6) };
      const reopenAt = Date.now();
      await area('Session');
      diskFull.workspaceReopened = await launched.page.getByText(`${path.basename(CWD)}-${sessions[0]!.sid}`).first().click({ timeout: 10_000 })
        .then(() => launched.page.getByRole('group', { name: 'Session section' }).waitFor({ timeout: 10_000 })).then(() => true, () => false);
      diskFull.reopenMs = Date.now() - reopenAt;
    };
    // M5 under load: summed phys_footprint of the app tree every 10 s, window open (as m4Probe measures M4).
    const footprints: (number | null)[] = [];
    // with the volume: its free space every 10 s (does the store itself fill it outside the fault?)
    const volumeFree: { atS: number; freeMiB: number }[] = [];
    // D-P5-22 (Codex plan): each sample also split by Electron process, so the peak's owner is read at the same instant, never
    // summed peaks. Gate 6 F-1: a named process (the xaibo-service utility, Chromium's network and storage services) is its own
    // `type:name` key, never folded into one `Utility`; `rest` = children outside Electron's list (forwarders, tee, agent CLIs)
    const m5Samples: { atS: number; totalMiB: number | null; byType: Record<string, number>; restMiB: number | null }[] = [];
    const memLoop = async () => {
      while (!stopped && Date.now() < loadEndAt) {
        await sleep(10_000);
        const memFrom = Date.now();
        const atS = Math.round((Date.now() - start) / 1000);
        if (vol) { const f = statfsSync(vol.mount); volumeFree.push({ atS, freeMiB: Math.round((f.bavail * f.bsize) / 2 ** 20) }); }
        const procs = await launched.app.evaluate(({ app: a }) => a.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: m.name ?? null })));
        const total = footprintMiB(psTree(procs.map((m) => m.pid)).map((x) => x.pid));
        footprints.push(total);
        const byType: Record<string, number> = {};
        for (const m of procs) { const f = footprintMiB([m.pid]); if (f === null) continue; const k = m.name ? `${m.type}:${m.name}` : m.type; byType[k] = Math.round((byType[k] ?? 0) + f); }
        memSpans.push({ from: memFrom - start, to: Date.now() - start });
        m5Samples.push({ atS, totalMiB: total === null ? null : Math.round(total), byType, restMiB: total === null ? null : Math.round(total - Object.values(byType).reduce((n, x) => n + x, 0)) });
      }
    };

    // The service kill at mid-run; the window ends RESTART_SETTLE_MS after the restarted service is ready.
    let restart: { from: bigint; to: bigint } | null = null;
    const kill = async () => {
      await sleep((p.seconds * 1000) / 2);
      const pid = await pidOf();
      if (!pid) return;
      const before = readies();
      // An event committed in the dying service's last delta window (50 ms) loses its delta and paint ack (it is stored,
      // and shows after the restart's cursor resync), so the window opens IN_FLIGHT_MS before the kill.
      const from = now() - BigInt(IN_FLIGHT_MS * 1e6);
      process.kill(pid, 'SIGKILL');
      await until(() => readies() > before, 60_000);
      restart = { from, to: now() + BigInt(RESTART_SETTLE_MS * 1e6) };
    };

    // One session's workspace open in the Session area while the load runs (best effort: reported, not a check).
    await sleep(2000);
    const workspaceOpen = await launched.page.getByText(`${path.basename(CWD)}-${sessions[0]!.sid}`).first().click({ timeout: 10_000 }) // XAIBO-PROD-693: the folder label
      .then(() => launched.page.getByRole('group', { name: 'Session section' }).waitFor({ timeout: 10_000 })).then(() => true, () => false);

    // V1B-T11 (--otlp): the receiver's port, OTLP batches through the load, and the category job every CATEGORY_EVERY_MS (checked: otlpChecks)
    const otlpPort = otlpToken ? await findPort(otlpToken) : null;
    if (otlpToken && otlpPort === null) throw new Error('--otlp: the receiver did not answer on any candidate port');
    let otlpStats: Awaited<ReturnType<typeof otlpLoop>> | null = null;
    const categoryOkAt: bigint[] = []; // gate B r3 e3: when each composition answered successfully (emitter now() clock)
    const categoryLoop = async () => {
      const section = (name: RegExp) => launched.page.getByRole('group', { name: 'Session section' }).getByRole('button', { name }).first().click({ timeout: 5000 });
      while (!stopped && Date.now() < loadEndAt) {
        await sleep(CATEGORY_EVERY_MS);
        // an open counts once the composition job answered successfully, not on the click (gate B r1 e3): the success-only estimate note
        // (ContextSection status 'ready'); a failed job still renders the category tables (composition not loaded), so they never count (r2)
        try { await section(/^Context/); await launched.page.getByRole('region', { name: 'Context' }).getByText('Estimates are UTF-8 bytes / 4', { exact: false }).waitFor({ timeout: 10_000 });
          categoryOkAt.push(now()); await sleep(3000); await section(/^Conversation/); } catch { /* reported as the count; checked as categoryJobs */ }
      }
    };
    const stopOnFail = (e: unknown) => { stopped = true; throw e; };
    const settled = await Promise.allSettled([...sessions.map(run), ...(withRetention ? [] : [kill().catch(stopOnFail)]),
      ...(usage ? [...sessions.filter((s) => s.agent === 'claude').map(frameLoop), memLoop()] : []), ...(vol ? [fault().catch(stopOnFail)] : []),
      ...(otlpToken && otlpPort !== null ? [otlpLoop(otlpPort, otlpToken, loadEndAt, () => stopped).then((s) => { otlpStats = s; }), categoryLoop()] : [])]);
    const failed = settled.find((x) => x.status === 'rejected');
    if (failed) throw failed.reason; // every loop has stopped: cleanup below never races a writer
    // The end of load is the last emit, not the end of a slow restart (review M5).
    const loadEnd = emitted.reduce((m, e) => (e.t0 > m ? e.t0 : m), 0n);
    // run 179 / G5Su-2: --retention qualifies on purges finished during the load, so they are counted here, before the drain
    // waits: retention markers whose rows are gone (a fresh data dir per probe)
    const purgedDone = withRetention ? Number((reader.prepare("SELECT count(*) AS n FROM suppressions WHERE reason = 'retention' AND purge_phase IS NULL").get() as { n: number }).n) : 0;
    // G5C2s-3: and the purges still in their rows phase at the same moment (pending only falls later, so a later read is laxer)
    const purgePending = withRetention ? Number((reader.prepare('SELECT count(*) AS n FROM suppressions WHERE purge_phase IS NOT NULL').get() as { n: number }).n) : 0;
    const backfillDone = imported();

    // Drain: wait until every event is painted (or 30 s), then judge drain from the trace.
    // P4-T12b: a trace line cut by the full disk is skipped (its events count as misses in the fault window) and counted
    let tornTrace = 0;
    const traceFile = (f: string) => readFileSync(path.join(dataDir, 'logs', f), 'utf8').split('\n').filter((x) => x.endsWith('}'))
      .flatMap((x) => { try { return [JSON.parse(x) as TraceLine]; } catch { tornTrace++; return []; } });
    const faults = () => (full ? [full as Window] : []);
    // D-P5-20 (Codex plan): hop p95s per phase, to see whether commits are slow only while ingestion resumes after the free
    const phases = () => {
      const kill = restart?.from ?? loadEnd, back = restart?.to ?? loadEnd;
      const w = fillNs !== null && freeNs !== null
        ? [{ name: 'preFill', from: startNs, to: fillNs }, { name: 'full', from: fillNs, to: freeNs }, { name: 'postFree', from: freeNs, to: kill }]
        : [{ name: 'preKill', from: startNs, to: kill }];
      // Codex round 2: one p95 over the whole post-free span hides whether it stays degraded; 10 s slices from the free
      const slices: { name: string; from: bigint; to: bigint }[] = [];
      const step = 10_000_000_000n;
      if (freeNs !== null) for (let t = freeNs; t < kill; t += step) slices.push({ name: `pf+${Number((t - freeNs) / 1_000_000_000n)}s`, from: t, to: t + step < kill ? t + step : kill });
      return [...w, ...slices, { name: 'postRestart', from: back, to: loadEnd }];
    };
    const result = () => (tornTrace = 0, analyze({ emitted, service: traceFile('perf-trace-service.jsonl'), main: traceFile('perf-trace-main.jsonl'), restart, faults: faults(), loadEnd, phases: phases() }));
    resolveLate();
    let r = result();
    for (const end = Date.now() + 30_000; r.unpainted.steady + r.unpainted.restart > 0 && Date.now() < end;) { await sleep(1000); resolveLate(); r = result(); }
    // Spooled hooks reach the store by replay: the stored-once counts get the same 30 s.
    const storedOnce = () => {
      const files = reader.prepare('SELECT count(*) AS rows, count(DISTINCT native_id) AS ids FROM events WHERE native_id IN (SELECT value FROM json_each(?))').get(JSON.stringify(fileIds)) as { rows: number; ids: number };
      const sids = JSON.stringify(sessions.map((s) => s.sid));
      const hooks = Number((reader.prepare('SELECT count(*) AS n FROM hook_delivery WHERE native_session_id IN (SELECT value FROM json_each(?))').get(sids) as { n: number }).n);
      // a hook rejected while the disk was full could not spool either (same volume): the service keeps it as a gap (EC-44)
      const gaps = Number((reader.prepare("SELECT coalesce(sum(count), 0) AS n FROM hook_gaps WHERE reason = 'disk-full' AND native_session_id IN (SELECT value FROM json_each(?))").get(sids) as { n: number }).n);
      return { records: { sent: fileIds.length, rows: Number(files.rows), ids: Number(files.ids) }, hooks: { sent: hooksSent, rows: hooks, diskFullGaps: gaps } };
    };
    let stored = storedOnce();
    const hooksAccounted = () => stored.hooks.rows + stored.hooks.diskFullGaps >= stored.hooks.sent;
    for (const end = Date.now() + 30_000; (stored.records.ids < stored.records.sent || !hooksAccounted()) && Date.now() < end;) { await sleep(1000); stored = storedOnce(); }
    diagStop = true; await Promise.all([spoolWatchP, lagWatchP]);
    const diag = (() => {
      resolveLate();
      const misses = hookMeta.filter((m) => emitted[m.index]!.id === null).map((m) => {
        const k = `${m.sid}|${m.event}|${m.tool}`;
        const t0 = emitted[m.index]!.t0;
        const inRestart = !!restart && t0 >= (restart as { from: bigint }).from && t0 <= (restart as { to: bigint }).to;
        const inFull = !!full && t0 >= (full as Window).from && t0 <= (full as Window).to;
        const deliveryRows = (reader.prepare('SELECT delivery_id, event, unattributed, received_ts, committed_ts FROM hook_delivery WHERE native_session_id = ? AND event = ? AND received_ts BETWEEN ? AND ?').all(m.sid, m.event, m.wall - 5000, m.wall + 5000) as Record<string, unknown>[]);
        return { atMs: m.wall - start, sidIndex: sessions.findIndex((s) => s.sid === m.sid), event: m.event, tool: m.tool, stdinMs: m.stdinMs, exitMs: m.exitMs, inRestart, inFull,
          spooled: spoolSeen.get(k) ?? null, deliveryRowsNearSameSession: deliveryRows.length,
          noSessionRowsNear: (reader.prepare("SELECT delivery_id, event, unattributed, received_ts - ? AS atMs, committed_ts - received_ts AS commitLagMs FROM hook_delivery WHERE (native_session_id IS NULL OR unattributed IS NOT NULL OR event = 'unknown') AND received_ts BETWEEN ? AND ?").all(start, m.wall - 10000, m.wall + 10000) as Record<string, unknown>[]),
          memSpansNear: memSpans.filter((x) => x.to >= m.wall - start - 3000 && x.from <= m.wall - start + 3000),
          lagStallsNear: lagStalls.filter((x) => Math.abs(x.wall - m.wall) < 3000).map((x) => ({ atMs: x.wall - start, gapMs: x.gapMs })),
          serviceLog: serviceLog(dataDir).filter((e) => Math.abs(Date.parse(e.t) - m.wall) <= 5000).map((e) => ({ ...e, atMs: Date.parse(e.t) - start })) };
      });
      const noSession = reader.prepare("SELECT event, unattributed, profile_key = ? AS ourProfile, received_ts - ? AS atMs, committed_ts - received_ts AS commitLagMs FROM hook_delivery WHERE native_session_id IS NULL OR unattributed IS NOT NULL OR event = 'unknown' ORDER BY received_ts").all(profile, start) as Record<string, unknown>[];
      const gapsByReason = reader.prepare('SELECT reason, count(*) AS rows, coalesce(sum(count), 0) AS total, sum(native_session_id IS NULL) AS noSessionRows, sum(agent IS NULL) AS noAgentRows FROM hook_gaps GROUP BY reason').all() as Record<string, unknown>[];
      const rejects: Record<string, { lines: number; total: number }> = {};
      for (const e of serviceLog(dataDir) as ({ t: string; event: string; error?: string; dropped?: number })[]) {
        if (e.event !== 'socket_reject') continue;
        const r = rejects[String(e.error)] ??= { lines: 0, total: 0 };
        r.lines++; r.total += 1 + Number(e.dropped ?? 0);
      }
      const replays = (serviceLog(dataDir) as Record<string, unknown>[]).filter((e) => e['event'] === 'spool_replay' || e['event'] === 'spool_replay_failed').map((e) => ({ ...e, atMs: Date.parse(String(e['t'])) - start }));
      const stdinSlow = hookMeta.filter((m) => m.stdinMs === null || m.stdinMs > 20).map((m) => ({ atMs: m.wall - start, stdinMs: m.stdinMs, exitMs: m.exitMs, resolved: emitted[m.index]!.id !== null }));
      const perSession = sessions.filter((s) => s.agent === 'claude').map((s) => ({ sidIndex: sessions.indexOf(s), sent: hookMeta.filter((m) => m.sid === s.sid).length,
        rows: Number((reader.prepare('SELECT count(*) AS n FROM hook_delivery WHERE native_session_id = ?').get(s.sid) as { n: number }).n),
        events: Number((reader.prepare("SELECT count(*) AS n FROM events e JOIN sessions x ON x.id = e.session_id WHERE x.native_session_id = ? AND e.source = 'hook'").get(s.sid) as { n: number }).n) }));
      return { misses, unresolvedTotal: misses.length, noSessionDeliveries: noSession, gapsByReason, socketRejects: rejects, spoolReplays: replays,
        spoolSeenKeys: spoolSeen.size, spoolNoSession: spoolNoSession.map((x) => ({ ...x, atMs: x.wall - start, receivedAtMs: x.receivedTs - start })), stdinSlow: { count: stdinSlow.length, list: stdinSlow.slice(0, 200) },
        lagStalls: { count: lagStalls.length, over500: lagStalls.filter((x) => x.gapMs > 500).length, max: Math.max(0, ...lagStalls.map((x) => x.gapMs)) }, memSpans: memSpans.slice(0, 5), perSession, dataDir };
    })();
    const u = usage ? await usageResult() : null;
    const retention = retentionRuns(dataDir, launched.created).map(({ atS, sessions: n, trash, quota }) => ({ atS, sessions: n, trash, quota }));
    // --retention: each run's window, from RETENTION_START_MS after its service's backfill_done to its retention_run (or the
    // end of load while still running); M1/M2 of the events emitted inside one
    const runs = retentionRuns(dataDir, launched.created);
    const windows = serviceLog(dataDir).filter((e) => e.event === 'backfill_done' && Date.parse(e.t) >= launched.created).map((e) => {
      const from = Date.parse(e.t) + RETENTION_START_MS;
      const end = runs.find((x) => x.at >= from);
      return { from, to: end?.at ?? null, sessions: end?.sessions ?? 0 };
    });
    const during = withRetention ? (() => {
      const inRun = (e: Emitted) => windows.some((w) => e.t0 >= hrOf(w.from) && (w.to === null ? e.t0 <= loadEnd : e.t0 <= hrOf(w.to)));
      const x = analyze({ emitted: emitted.filter(inRun), service: traceFile('perf-trace-service.jsonl'), main: traceFile('perf-trace-main.jsonl'), restart: null, loadEnd });
      // Gate 5 round 3 G5St-1: a purge whose row work failed still counts in retention_run (purgeSession returns purged with
      // the rows owed), so the run qualifies only when no purge but the one running is in its rows phase (purgePending, at load end)
      // run 179: a paced first retention run on t1mix outlasts the load (retention_run is logged at its end), so the run
      // qualifies on purges finished inside the load (purgedDone, counted at load end above)
      // and none failed and was finished later by a resume before this read (round 4 review L5)
      const rowsFailed = serviceLog(dataDir).filter((e) => e.event === 'purge_rows_failed' && Date.parse(e.t) >= launched.created).length;
      return { windows: windows.map((w) => ({ fromS: (w.from - start) / 1000, toS: w.to === null ? null : (w.to - start) / 1000, sessions: w.sessions })),
        purgePending, purgedDone, rowsFailed, m1: x.m1.steady, m2: x.m2.steady, unpainted: x.unpainted.steady };
    })() : null;

    const w = restart as { from: bigint; to: bigint } | null;
    const storedOtlp = otlpToken ? Number(Object.values(reader.prepare('SELECT count(*) FROM otel_records').get() ?? {})[0]) : 0;
    const checks = {
      m1: r.m1.steady.p95 <= B.m1 && r.m1.steady.n >= 100,
      m2: r.m2.steady.p95 <= B.m2 && r.m2.steady.n >= 100,
      queueAge: r.ingestLagMs.n > 0 && r.ingestLagMs.p95 <= B.queueAge, // emit -> commit; the writer's own queue is ~0 by design
      drain: r.drainMs <= B.drain,
      recordsOnce: stored.records.rows === stored.records.sent && stored.records.ids === stored.records.sent,
      // without faults other than the kill every hook is stored once; with the disk-full fault, stored or a disk-full gap
      hooksOnce: usage ? stored.hooks.rows <= stored.hooks.sent && hooksAccounted() : stored.hooks.rows === stored.hooks.sent,
      restarted: withRetention || w !== null, // --retention runs without the kill
      // review M1: the load ran while the T1 corpus was still importing, with one session's workspace open
      backfillDuringLoad: backfillDone !== undefined && Date.parse(backfillDone.t) > start,
      workspaceOpen,
      // G4f-2: a qualifying run is the full profile at its traffic; a shortened --seconds run is a wiring run and fails
      fullProfile: p.seconds === PROFILES[tier].seconds,
      loadRate: loadQualifies(emitted.length, p),
      ...(during ? {
        // the run purged the t1mix sessions while the load ran, and the live events emitted meanwhile met the budgets
        // purges finished during the load, none failed, and at most the one in progress (retention purges one at a time)
        retentionPurged: during.purgedDone > 0 && during.purgePending <= 1 && during.rowsFailed === 0,
        retentionM1: during.m1.n >= RETENTION_MIN.m1 && during.m1.p95 <= B.m1,
        retentionM2: during.m2.n >= RETENTION_MIN.m2 && during.m2.p95 <= B.m2,
      } : { corpusKept: retention.every((x) => x.sessions === 0 && x.trash === 0) }),
      ...(u ? u.checks : {}),
      ...(otlpToken ? otlpChecks(otlpStats as Awaited<ReturnType<typeof otlpLoop>> | null, storedOtlp, w, categoryOkAt, { from: startNs, to: startNs + BigInt(p.seconds) * 1_000_000_000n }) : {}),
    };
    const sorted = [...sizes].sort((a, b) => a - b);
    return {
      metric: 'live-load', profile: tier, profileSpec: p, seed, budgetsMs: B,
      load: { events: emitted.length, hooks: hooksSent, records: fileIds.length, eventsPerSecond: Math.round(emitted.length / p.seconds), seconds: p.seconds },
      recordBytes: { ...stats(sizes), p99: sorted[Math.max(0, Math.ceil(0.99 * sorted.length) - 1)] ?? null },
      diag,
      m1: r.m1, m2: r.m2, m1Hops: r.hops.m1, m2Hops: r.hops.m2, unpainted: r.unpainted, steadyMisses: r.steadyMisses,
      // hooks not stored when their forwarder exited, steady ones only (restart and fault windows kept apart as in M1):
      // seconds late = delivered live after the forwarder gave up; minutes = only by a spool replay
      hooksPastForwarderDeadline: { count: unresolved.length, resolvedAfterLoad: lateResolved,
        emitToPaintMs: analyze({ emitted: unresolved.map((u) => emitted[u.index]!), service: traceFile('perf-trace-service.jsonl'), main: traceFile('perf-trace-main.jsonl'), restart, faults: faults(), loadEnd }).m1.steady },
      ...(full ? { faultWindowS: { from: Number((full as Window).from - (emitted[0]?.t0 ?? 0n)) / 1e9, to: Number((full as Window).to - (emitted[0]?.t0 ?? 0n)) / 1e9 } } : {}),
      killAtMs: w ? Math.round(Number(w.from - (emitted[0]?.t0 ?? w.from)) / 1e6) + IN_FLIGHT_MS : null, drainMs: r.drainMs, ingestLagMs: r.ingestLagMs, writerQueueAgeMs: r.queueAgeMs, deltaResyncs: r.deltaResyncs,
      restart: w ? { windowMs: Number(w.to - w.from) / 1e6 } : null,
      stored, backfill: { corpus: summary.case, doneMs: backfillDone ? Date.parse(backfillDone.t) - launched.created : null }, workspaceOpen,
      retentionRan: retention.length > 0, retentionRuns: retention, ...(during ? { duringRetention: during } : {}),
      notes: 'M1/M2 checks use events emitted outside the restart window (kill to restarted-ready + 5 s); restart-window samples are reported apart. '
        + 'M1 is emit -> the hook\'s own paint, also when its live delivery lands after the forwarder\'s deadline; a miss (never painted by the end of the drain) '
        + 'is timed as Infinity, which JSON prints as null. Hooks are matched to deliveries by (session, event, tool_use_id). Queue age is checked as ingest lag '
        + '(emit -> commit, steady events): file syncs flush the writer right after they enqueue, so the writer\'s own 5 s queue-age peaks stay ~0. Drain counts steady events. '
        + 'Paint ack = flushSync + 2 rAF, an upper bound.',
      ...(u ? { usage: u.report } : {}),
      // V1B-T11 (--otlp): what the producer sent and got, the records stored, and the category job opens
      ...(otlpToken ? { otlp: { port: otlpPort, batches: (otlpStats as { batches: number } | null)?.batches ?? 0, ok: (otlpStats as { ok: number } | null)?.ok ?? 0,
        statuses: (otlpStats as { statuses: Record<string, number> } | null)?.statuses ?? {}, postMs: stats((otlpStats as { ms: number[] } | null)?.ms ?? []),
        storedRecords: storedOtlp, categoryOpens: categoryOkAt.length, categoryOkS: categoryOkAt.map((t) => Math.round(Number(t - startNs) / 1e8) / 10) } } : {}),
      checks, pass: Object.values(checks).every(Boolean), env: await environment(launched.app),
      ...(u ? { m4WindowClosed: await Promise.race([m4Short(), sleep(120_000).then(() => null)]).catch(() => null) } : {}), // null: main unreachable
    };

    /** --usage store checks after the drain, and the figures the report keeps. */
    async function usageResult() {
      const claudeSids = sessions.filter((s) => s.agent === 'claude').map((s) => s.sid);
      const live = JSON.stringify(sessions.map((s) => s.sid));
      const one = (sql: string, ...a: string[]) => Number(Object.values(reader.prepare(sql).get(...a) ?? {})[0] ?? 0);
      // live cost: every usage row of a live session priced (an estimate row, not dirty), polled while slices catch up
      // message scope only: cost.ts prices message rows; Codex session-scope totals are never priced on their own
      const unpriced = () => one(`SELECT count(*) FROM usage u JOIN sessions s ON s.id = u.session_id WHERE s.native_session_id IN (SELECT value FROM json_each(?))
        AND u.scope = 'message' AND NOT EXISTS (SELECT 1 FROM cost_estimates e WHERE e.session_id = u.session_id AND e.covered_scope = 'usage:' || u.source || ':' || u.identity AND e.dirty = 0)`, live);
      let left = unpriced();
      for (const end = Date.now() + 30_000; left > 0 && Date.now() < end;) { await sleep(1000); left = unpriced(); }
      const usageRows = one("SELECT count(*) FROM usage u JOIN sessions s ON s.id = u.session_id WHERE s.native_session_id IN (SELECT value FROM json_each(?)) AND u.scope = 'message'", live);
      const perSession = (table: string) => sessions.map((s) => one(`SELECT count(*) FROM ${table} x JOIN sessions s ON s.id = x.session_id WHERE s.native_session_id = ?`, s.sid));
      const statusline = one(`SELECT count(*) FROM events e JOIN sessions s ON s.id = e.session_id WHERE e.source = 'statusline' AND s.native_session_id IN (SELECT value FROM json_each(?))`, JSON.stringify(claudeSids));
      // review M3: malformed frames (wrong types, a negative cost) never replace a session's reported cost: the stored
      // agent-reported amount is the last valid frame's
      const reportedCost = (sid: string) => (reader.prepare(`SELECT e.amount_usd AS a FROM cost_estimates e JOIN sessions s ON s.id = e.session_id
        WHERE s.native_session_id = ? AND e.covered_scope = 'session:statusline'`).get(sid) as { a: number | null } | undefined)?.a ?? null;
      const costMismatch = claudeSids.filter((sid) => lastValidCost.has(sid) && reportedCost(sid) !== lastValidCost.get(sid)).length;
      const w = [restart as Window | null, full as Window | null].filter((x): x is Window => x !== null);
      const outside = (f: (typeof frames)[number]) => !w.some((x) => f.t0 >= x.from && f.t0 <= x.to);
      const storable = frames.filter((f) => f.kind !== 'malformed');
      const added = frames.map((f) => f.tee.ms - f.original.ms);
      const addedSteady = frames.filter(outside).map((f) => f.tee.ms - f.original.ms);
      // review M4: steady samples only, as the tee figure (fault windows stall the forwarder by design)
      const dispatch = emitted.filter((e) => e.kind === 'hook' && e.exit !== undefined && !w.some((x) => e.t0 >= x.from && e.t0 <= x.to)).map((e) => Number(e.exit! - e.t0) / 1e6);
      const baseline = hookBaseline.filter((b) => !w.some((x) => b.t0 >= x.from && b.t0 <= x.to)).map((b) => b.ms);
      const fp = footprints.every((x) => x !== null) && footprints.length ? stats(footprints as number[]) : null;
      const callsFile = path.join(launched.root, 'agent-calls.log');
      const calls = existsSync(callsFile) ? readFileSync(callsFile, 'utf8').split('\n').filter(Boolean) : [];
      const report = {
        statuslineFrames: { sent: frames.length, valid: frames.filter((f) => f.kind === 'valid').length, malformed: frames.length - frames.filter((f) => f.kind === 'valid').length,
          storableOutsideFaults: storable.filter(outside).length, storable: storable.length, stored: statusline, reportedCostNotLastValid: costMismatch },
        // M16 tee: tee wall - original wall, same stdin, paired; steady = outside the fault windows
        teeAddedWaitMs: { steady: stats(addedSteady), all: stats(added) }, originalMs: stats(frames.map((f) => f.original.ms)),
        // M7: the tee adds 0 bytes (its stdout is byte for byte the original's), writes no stderr, mirrors exit 0 (G4f-3)
        teeOutput: { mismatchedFrames: frames.filter((f) => !teeMatches(f.tee, f.original)).length, stderrBytes: frames.reduce((n, f) => n + f.tee.err.length, 0),
          nonZeroExit: frames.filter((f) => f.tee.code !== 0).length },
        // M16 hooks under load: shim dispatch vs a bare spawn of `true` the same way, interleaved every 4th hook
        hookDispatchMs: stats(dispatch), spawnBaselineMs: stats(baseline), hookAddedWaitP95: stats(dispatch).p95 - stats(baseline).p95,
        codexTokenCount: tokenLines, statuslineQuotaHistory: one("SELECT count(*) FROM usage_history WHERE source = 'statusline'"),
        perSession: { usageSnapshots: perSession('usage_snapshots'), contextSnapshots: perSession('context_snapshots') },
        cost: { usageRows, unpricedAfterDrain: left },
        diskFull: { ...diskFull, windowMs: full ? Number((full as Window).to - (full as Window).from) / 1e6 : null, volumeGiB: VOLUME_GIB, holdMs: FULL_HOLD_MS },
        volume: vol ? { minFreeMiB: Math.min(...volumeFree.map((v) => v.freeMiB)), freeMiBEvery10s: volumeFree.map((v) => `${v.atS}:${v.freeMiB}`),
          storeMiB: Math.round(['xaibo.db', 'xaibo.db-wal'].reduce((n, f) => n + (existsSync(path.join(dataDir, f)) ? statSync(path.join(dataDir, f)).size : 0), 0) / 2 ** 20),
          walMiB: Math.round((existsSync(path.join(dataDir, 'xaibo.db-wal')) ? statSync(path.join(dataDir, 'xaibo.db-wal')).size : 0) / 2 ** 20) } : null,
        // seconds after the load start, full or recovered (lines written while full are lost by design, XAIBO-PROD-430)
        diskFullEvents: serviceLog(dataDir).filter((e) => e.event === 'disk_full').map((e) => `${Math.round((Date.parse(e.t) - start) / 1000)}:${(e as { full?: boolean }).full ? 'full' : 'ok'}`),
        renderer: { ...renderer, mainEvents: (await rendererEvents()).map((x) => x.replace(/:(\d{13})$/, (_m, t: string) => `:${Number(t) - launched.created}`)) },
        m5UnderLoadFootprintMiB: fp, m5AtPeak: m5Samples.reduce<(typeof m5Samples)[number] | null>((p, x) => (x.totalMiB !== null && (p === null || x.totalMiB > (p.totalMiB ?? 0)) ? x : p), null),
        m5Samples, phases: r.phases, imageOnly, serviceStarts: readies(),
        // D-P5-20/22: which storage this run measured (image figures are never internal-SSD figures) and the temp store
        storage: ownDataDir ? `HFS+ sparse image (${VOLUME_GIB} GiB)` : 'internal disk', tempStore: process.env.XAIBO_TEMP_STORE === 'file' ? 'file' : 'memory',
        // XAIBO-PROD-552: the service's content-free perf counters and memory every 5 s (seconds after the load start)
        servicePerf: traceFile('perf-trace-service.jsonl').filter((x) => x.ev === 'perf').map((x) => ({ ...x, t: undefined, atS: Math.round(Number(BigInt(x.t) - startNs) / 1e9) })), tornServiceLogLines: tornLogLines(dataDir), tornTraceLines: tornTrace,
        serviceEvents: Object.entries(serviceLog(dataDir).reduce<Record<string, number>>((m, e) => { m[e.event] = (m[e.event] ?? 0) + 1; return m; }, {})).filter(([k]) => !/^(scan|watch)/.test(k)),
        serviceErrors: serviceLog(dataDir).filter((e) => 'error' in e).map((e) => `${e.event}:${String((e as { error?: unknown }).error)}`).slice(0, 40), agentCalls: { count: calls.length, prohibited: calls.filter((c) => PROHIBITED.test(c)).length },
      };
      const checks = {
        statuslineStored: statusline >= report.statuslineFrames.storableOutsideFaults && statusline <= storable.length,
        malformedNeverReplacesCost: lastValidCost.size > 0 && costMismatch === 0,
        teeM16: addedSteady.length >= 100 && stats(addedSteady).p95 <= B.m16,
        teeM7: report.teeOutput.mismatchedFrames === 0 && report.teeOutput.stderrBytes === 0 && report.teeOutput.nonZeroExit === 0,
        hookM16: baseline.length > 0 && report.hookAddedWaitP95 <= B.m16,
        codexUsage: tokenLines.valid > 0 && sessions.every((s, i) => s.agent !== 'codex' || (report.perSession.usageSnapshots[i]! > 0 && report.perSession.contextSnapshots[i]! > 0)),
        // Claude quota from the tee goes to usage_history (source statusline); context per session
        claudeUsage: report.statuslineQuotaHistory > 0 && sessions.every((s, i) => s.agent !== 'claude' || report.perSession.contextSnapshots[i]! > 0),
        livePriced: usageRows > 0 && left === 0,
        diskFullFaulted: !vol || (full !== null && diskFull.backfillRunning === true && diskFull.storeFull === true && diskFull.bannerShown && diskFull.bannerCleared === true
          && diskFull.workspaceReopened === true),
        // the kill restarts the service once; a disk-full or malformed-snapshot crash would add starts
        noCrash: readies() === 2,
        m5UnderLoad: fp !== null && fp.max <= B.m5MB * 1e6 / 2 ** 20,
        noProhibitedCall: report.agentCalls.prohibited === 0,
      };
      return { report, checks };
    }

    /** M4 reported (the full 5-minute M4 is P4-T17): window closed after the load, 60 s, collecting. */
    async function m4Short() {
      await launched.app.evaluate(({ BrowserWindow }) => { for (const x of BrowserWindow.getAllWindows()) x.close(); });
      await sleep(10_000);
      await launched.app.evaluate(({ app: a }) => void a.getAppMetrics());
      const cpu: number[] = [];
      const fp: (number | null)[] = [];
      for (let i = 0; i < 60; i++) {
        await sleep(1000);
        const m = await launched.app.evaluate(({ app: a }) => a.getAppMetrics().map((x) => ({ pid: x.pid, cpu: x.cpu.percentCPUUsage })));
        cpu.push(m.reduce((n, x) => n + x.cpu, 0));
        if (i % 10 === 9) fp.push(footprintMiB(psTree(m.map((x) => x.pid)).map((x) => x.pid)));
      }
      return { seconds: 60, footprintMiB: fp.every((x) => x !== null) ? stats(fp as number[]) : null, cpuPercent: stats(cpu), targets: { footprintMB: 250, cpuPercentMean: 1 } };
    }
  } finally {
    db?.close();
    if (l) await close(l);
    // DIAG (gate B clone): keep the data dir for inspection (synthetic data only)
    if (l && process.env.XAIBO_PERF_KEEP) { const keep = path.join(import.meta.dirname, '..', '..', '.cache', 'perf', `keep-${Date.now()}`); try { cpSync(l.dataDir, keep, { recursive: true }); console.error(`perf: data dir kept at ${keep}`); } catch (e) { console.error(`perf: keep failed ${String(e)}`); } }
    process.off('SIGINT', onSigint);
    let detached = true;
    try { vol?.detach(); } catch { detached = false; console.error(`perf: could not detach ${vol?.mount ?? ''}; left in place (hdiutil detach -force it)`); }
    if (detached) rmSync(root, { recursive: true, force: true }); // review L8: never delete through a mounted volume
  }
}
