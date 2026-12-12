// Shared Playwright fixture (P1-T05; EC-60, EC-61, M6). Every launch goes through audit-launch.sh, so the app runs
// under the S10 kill-on-attempt profile with Chromium NetLog on, in an isolated temp HOME, data dir and agent homes
// (fake SHELL, fake agent binaries first on PATH), with cwd at the repo root. After every test: no process killed or
// gone unexpectedly, NetLog without non-loopback hosts, `git status` unchanged, fixture agent stores byte-identical.
// The renderer interception count (`request_blocked` in the app log) is supporting evidence only. P3-T16c: hooks sent through
// the packaged forwarder (`hook()`) run under the same profile, and teardown audits each one.
// XAIBO-PROD-793 (V1D-T05a; decision E, [R1-2]): on Linux there is no Seatbelt: every launch (unaudited and raw ones too), hook and
// audited() helper runs under trace-launch.sh (strace with a TCP/UDP/DNS canary), and teardown fails on missing trace evidence or any
// non-loopback or DNS destination in it (trace.ts); the NetLog, process-death, repo and agent-store audits stay as on macOS.
import { _electron, expect, test as base } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { deployShim } from '../../src/service/adapters/claude/setup.ts';
import { gitStatus, parseNetLog, treeHashes, unexpectedDeaths } from './audit.ts';
import type { Gone, NetLogResult } from './audit.ts';
import { HELPERS, PACKAGED } from './release.ts'; // XAIBO-PROD-792: per OS
import { describeFindings, TRACE_LAUNCH, traceEnv, traceProblems } from './trace.ts';
import type { Destination } from './trace.ts';

export const REPO = path.resolve(import.meta.dirname, '..', '..');
const ELECTRON = createRequire(import.meta.url)('electron') as string;
const WRAPPER = path.join(import.meta.dirname, 'audit-launch.sh');
const PROFILE = path.join(import.meta.dirname, 'audit.sb');
const FIXTURE = path.join(REPO, 'test', 'fixtures', 'synthetic', 'claude', '2.1.319', 'usage-basic');
const STORES = ['.claude', '.codex', '.gemini'];
const MARK = 'xaibo-audit ';
const QUIT_MS = 10_000;
const LINUX = process.platform === 'linux';
/** Linux: xvfb-run's display for the app (linux-sandbox.spec.ts does the same). */
const display = (): Record<string, string> => Object.fromEntries(['DISPLAY', 'XAUTHORITY'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])));
/** Linux: the traced program's pid (trace-launch.sh writes it; strace itself ignores fatal signals). */
const appPid = (trace: string) => { try { return Number(readFileSync(`${trace}.app`, 'utf8').trim()) || 0; } catch { return 0; } };
/** Signals the traced program; its pid appears once the canary is done (up to 3 s), so wait for it a little (review L5). */
async function signal(proc: ChildProcess, trace: string | undefined, sig: NodeJS.Signals) {
  let pid = trace ? appPid(trace) : 0;
  for (let i = 0; trace && !pid && i < 35 && running(proc); i++) { await sleep(100); pid = appPid(trace); }
  if (pid) { try { process.kill(pid, sig); } catch { /* gone */ } } else proc.kill(sig);
}

export interface LaunchOptions {
  dataDir?: string;
  unpackaged?: boolean;
  /** macOS: denied attempts are not killed (the NetLog control needs the process to survive). Linux kills nothing anyway. */
  logOnly?: boolean;
  /** XAIBO-PROD-709 (V1A-T05b; owner 2026-12-03): no sandbox-exec around the app, because any Seatbelt profile blocks the setuid /bin/ps
   *  main needs to record an owned channel's identity (the start fails closed there). NetLog, process-death, repo and agent-store
   *  audits still apply; every other spec keeps the kill-on-attempt profile. Linux has no such limit: the launch is traced like any other. */
  unaudited?: boolean;
  /** The test makes an attempt on purpose: teardown then requires that a detector fired. */
  expectAttempt?: boolean;
  serviceKills?: number;
  /** Extra environment for the app (e.g. XAIBO_PERF_TRACE=1, P3-T10). */
  env?: Record<string, string>;
}
export interface Exit { code: number | null; signal: NodeJS.Signals | null }
export interface Run { proc: ChildProcess; app?: ElectronApplication; dataDir: string; netlog: string; gone: Gone[]; exit: Promise<Exit>; opts: LaunchOptions; helpers: Helper[];
  /** Linux: the strace file of this launch; stopped: teardown had to SIGKILL it (the trace may be cut). */
  trace?: string; stopped?: boolean }
/** One packaged helper run (P3-T16c): its exit and output bytes, audited in teardown. */
export interface Helper { exit: Exit; bytes: number; trace?: string }
export interface Audit { exit: Exit; deaths: number; netlog: NetLogResult; trace: { evidence: string[]; findings: Destination[] } | null }
/** A helper command as the audit runs it: macOS under sandbox-exec with the kill-on-attempt profile, Linux under trace-launch.sh. Merge `env`
 *  into the spawn's environment; `kill` signals the traced program (strace itself ignores fatal signals). */
export interface Audited { file: string; args: string[]; env: Record<string, string>; kill(c: ChildProcess, sig: NodeJS.Signals): void }
export interface Xaibo {
  home: string;
  launch(o?: LaunchOptions): Promise<Run>;
  /** A launch outside Playwright (e.g. a second instance that is expected to exit on its own). */
  launchRaw(o?: LaunchOptions): Run;
  window(run: Run): Promise<Page>;
  quit(run: Run): Promise<Exit>;
  audit(run: Run): Promise<Audit>;
  /** P3-T16c: dispatches one hook through the packaged forwarder, installed into the run's data dir as Connect does,
   *  under the same kill-on-attempt profile; teardown fails on a killed or non-zero helper or any output. */
  hook(run: Run, profileKey: string, payload: object): Promise<Helper>;
  /** XAIBO-PROD-793: `command args` under the audit (see Audited); on Linux teardown checks its trace. */
  audited(command: string, args: string[]): Audited;
  /** The test's own write to a fixture agent store (e.g. a transcript append): the stores must be unchanged before
   *  it, and the post-write state becomes the expected one. */
  touchStore(write: () => void): void;
}

export const alive = (pid?: number) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
const running = (p: ChildProcess) => p.exitCode === null && p.signalCode === null;
// 'close', not 'exit': audit lines may still be in the pipe when the process exits.
const closed = (p: ChildProcess) => new Promise<Exit>((res) => p.once('close', (code, signal) => res({ code, signal })));

export async function servicePid(app: ElectronApplication): Promise<number> {
  let pid: number | undefined;
  // fork's serviceName shows up as `name`; the metric's own `serviceName` is Chromium's internal service id.
  await expect.poll(async () => (pid = await app.evaluate(({ app: a }) => a.getAppMetrics().find((m) => m.name === 'xaibo-service')?.pid))).toBeTruthy();
  return pid!;
}

function makeHome(root: string) {
  const home = path.join(root, 'home');
  const bin = path.join(home, 'bin');
  const project = path.join(home, '.claude', 'projects', '-tmp-xaibo-fixture-project');
  for (const d of [bin, project, path.join(home, '.codex', 'sessions'), path.join(home, '.gemini'), path.join(root, 'tmp')]) mkdirSync(d, { recursive: true });
  for (const f of readdirSync(FIXTURE).filter((n) => n.endsWith('.jsonl'))) copyFileSync(path.join(FIXTURE, f), path.join(project, f));
  const script = (name: string, body: string) => {
    const f = path.join(bin, name);
    writeFileSync(f, `#!/bin/sh\n${body}\n`);
    chmodSync(f, 0o755);
    return f;
  };
  script('claude', 'echo "2.1.319 (Claude Code)"');
  script('codex', 'echo "codex-cli 0.160.0"');
  const shell = script('fake-shell', 'while [ $# -gt 0 ]; do [ "$1" = -c ] && exec /bin/sh -c "$2"; shift; done');
  return { home, bin, shell };
}

export const test = base.extend<{ xaibo: Xaibo }>({
  xaibo: async ({}, use) => {
    const root = mkdtempSync(path.join(tmpdir(), 'xaibo-e2e-'));
    const { home, bin, shell } = makeHome(root);
    const logOnlyProfile = path.join(root, 'audit-log-only.sb');
    writeFileSync(logOnlyProfile, readFileSync(PROFILE, 'utf8').replaceAll(' (with send-signal SIGKILL)', ''));
    const storesOf = () => JSON.stringify(STORES.map((d) => treeHashes(path.join(home, d))));
    let storesBefore = storesOf();
    const problems: string[] = [];
    const gitBefore = gitStatus(REPO);
    const runs: Run[] = [];
    const extraTraces: string[] = []; // audited() runs (Linux)
    let hooks = 0; // trace names of hook() runs, taken before any await (review L4)
    const found = (who: string, f: Destination[]) => { if (f.length) problems.push(`${who}: ${f.length} non-loopback attempts in the trace (${describeFindings(f)})`); };
    const traced = (who: string, trace: string, stopped = false) => {
      const t = traceProblems(trace, { stopped });
      problems.push(...t.evidence.map((e) => `${who}: ${e}`));
      found(who, t.findings);
    };

    const prepare = (o: LaunchOptions) => {
      const dataDir = o.dataDir ?? mkdtempSync(path.join(root, 'data-'));
      const netlog = path.join(root, `netlog-${runs.length}.json`);
      const trace = LINUX ? path.join(root, `trace-${runs.length}.txt`) : undefined;
      const exe = o.unpackaged ? ELECTRON : PACKAGED;
      const env: Record<string, string> = {
        HOME: home, PATH: `${bin}:/usr/bin:/bin`, SHELL: shell, TMPDIR: path.join(root, 'tmp'), LANG: 'en_US.UTF-8',
        CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'), GEMINI_CLI_HOME: home,
        XAIBO_LOGIN_ITEM_STUB: '1', // P6-T10 unit 1: E2E never touches the machine's login items
        XAIBO_E2E: '1', // XAIBO-PROD-611: the packaged build honours XAIBO_* variables only with this marker
        XAIBO_DATA_DIR: dataDir, XAIBO_AUDIT_PROFILE: o.logOnly ? logOnlyProfile : PROFILE, XAIBO_AUDIT_BIN: exe,
        ...(trace ? { ...display(), ...traceEnv(trace, exe) } : {}),
        ...o.env,
      };
      return { dataDir, netlog, env, trace, args: [...(o.unpackaged ? [REPO] : []), `--log-net-log=${netlog}`] };
    };
    const track = (proc: ChildProcess, run: Omit<Run, 'proc' | 'gone' | 'exit' | 'helpers'>): Run => {
      const r: Run = { ...run, proc, gone: [], exit: closed(proc), helpers: [] };
      let buf = '';
      proc.stdout?.on('data', (d: Buffer) => {
        buf += d;
        for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
          const line = buf.slice(0, i);
          if (line.startsWith(MARK)) r.gone.push(JSON.parse(line.slice(MARK.length)) as Gone);
        }
      });
      proc.stderr?.resume();
      runs.push(r);
      return r;
    };

    const x: Xaibo = {
      home,
      async launch(o = {}) {
        const { dataDir, netlog, env, args, trace } = prepare(o);
        const direct = o.unaudited && !LINUX ? { executablePath: o.unpackaged ? ELECTRON : PACKAGED, args: [...args, '-ApplePersistenceIgnoreState', 'YES', '-NSQuitAlwaysKeepsWindows', 'NO'] } : null;
        // Linux: Playwright adds --no-sandbox unless chromiumSandbox is set, and the app refuses to start with it (XAIBO-PROD-792)
        const app = await _electron.launch({ executablePath: direct?.executablePath ?? (LINUX ? TRACE_LAUNCH : WRAPPER), args: direct?.args ?? args, env, cwd: REPO, timeout: 30_000,
          ...(LINUX ? { chromiumSandbox: true } : {}) });
        const r = track(app.process(), { app, dataDir, netlog, opts: o, trace });
        await app.evaluate(({ app: a }, mark) => {
          const say = (type: string, reason: string, name: string) => process.stdout.write(`${mark}${JSON.stringify({ type, reason, name })}\n`);
          a.on('child-process-gone', (_e, d) => say(d.type, d.reason, d.name ?? d.serviceName ?? ''));
          a.on('render-process-gone', (_e, _wc, d) => say('Renderer', d.reason, ''));
        }, MARK);
        return r;
      },
      launchRaw(o = {}) {
        const { dataDir, netlog, env, args, trace } = prepare(o);
        return track(spawn(LINUX ? TRACE_LAUNCH : WRAPPER, args, { env, cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] }), { dataDir, netlog, opts: o, trace });
      },
      async window(run) {
        const page = await run.app!.firstWindow();
        await page.waitForLoadState('domcontentloaded');
        return page;
      },
      async quit(run) {
        if (running(run.proc)) {
          if (run.app) await run.app.evaluate(({ app: a }) => a.quit()).catch(() => {});
          else await signal(run.proc, run.trace, 'SIGTERM');
          const done = await Promise.race([run.exit, sleep(QUIT_MS).then(() => null)]);
          if (!done) {
            await signal(run.proc, run.trace, 'SIGKILL');
            run.proc.kill('SIGKILL'); // Linux: strace (--kill-on-exit ends the rest)
            run.stopped = true;
            throw new Error(`did not quit within ${QUIT_MS} ms`);
          }
        }
        return run.exit;
      },
      async audit(run) {
        const exit = await run.exit;
        let netlog: NetLogResult;
        try { netlog = parseNetLog(readFileSync(run.netlog, 'utf8')); } catch { netlog = { parsed: false, events: 0, nonLocal: 0, types: [] }; }
        return { exit, deaths: unexpectedDeaths(run.gone, { serviceKills: run.opts.serviceKills ?? 0 }), netlog,
          // review M2: the traced root (/bin/sh) always exits normally, so any signal on strace means it was killed and its tail may be lost
          trace: run.trace ? traceProblems(run.trace, { stopped: run.stopped || exit.signal !== null }) : null };
      },
      async hook(run, profileKey, payload) {
        // The installed forwarder is run directly, as the shim would with XAIBO_DATA_DIR: the shim does not exec it and
        // always exits 0, so a kill of the forwarder would be invisible through it (review H1; the shim itself is
        // covered by scripts/helper-audit.ts).
        const forwarder = path.join(run.dataDir, 'integrations', 'bin', 'xaibo-forwarder');
        if (!existsSync(forwarder)) deployShim(run.dataDir, { hook: path.join(HELPERS, 'xaibo-hook'), forwarder: path.join(HELPERS, 'xaibo-forwarder') });
        const trace = LINUX ? path.join(root, `trace-hook-${hooks++}.txt`) : undefined;
        const [file, args, extra] = trace ? [TRACE_LAUNCH, ['hook', 'claude', profileKey], traceEnv(trace, forwarder)]
          : ['/usr/bin/sandbox-exec', ['-f', run.opts.logOnly ? logOnlyProfile : PROFILE, forwarder, 'hook', 'claude', profileKey], {}];
        const c = spawn(file, args, { env: { PATH: '/usr/bin:/bin', XAIBO_DATA_DIR: run.dataDir, ...extra }, stdio: ['pipe', 'pipe', 'pipe'] });
        let bytes = 0;
        c.stdout.on('data', (d: Buffer) => { bytes += d.length; });
        c.stderr.on('data', (d: Buffer) => { bytes += d.length; });
        c.stdin.on('error', () => {});
        c.stdin.end(JSON.stringify(payload));
        const h: Helper = { exit: await closed(c), bytes };
        run.helpers.push({ ...h, ...(trace ? { trace } : {}) }); // the caller's copy stays { exit, bytes } (specs compare it whole)
        return h;
      },
      audited(command, args) {
        if (!LINUX) return { file: '/usr/bin/sandbox-exec', args: ['-f', PROFILE, command, ...args], env: {}, kill: (c, sig) => { c.kill(sig); } };
        const trace = path.join(root, `trace-x-${extraTraces.length}.txt`);
        extraTraces.push(trace);
        return { file: TRACE_LAUNCH, args, env: traceEnv(trace, command), kill: (c, sig) => { void signal(c, trace, sig); } };
      },
      touchStore(write) {
        if (storesOf() !== storesBefore) problems.push('fixture agent stores changed before the test wrote to them');
        write();
        storesBefore = storesOf();
      },
    };

    await use(x);

    for (const [i, r] of runs.entries()) await x.quit(r).catch((e: Error) => problems.push(`run ${i}: ${e.message}`));
    for (const [i, r] of runs.entries()) {
      const a = await x.audit(r);
      for (const e of a.trace?.evidence ?? []) problems.push(`run ${i}: ${e}`); // before expectAttempt: a broken tracer never passes (review r1 6)
      for (const [j, h] of r.helpers.entries()) if (h.trace) traced(`run ${i} helper ${j}`, h.trace, h.exit.signal !== null); // review L6
      const fired = a.exit.signal === 'SIGKILL' || a.deaths > 0 || a.netlog.nonLocal > 0 || (a.trace?.findings.length ?? 0) > 0;
      if (r.opts.expectAttempt) { if (!fired) problems.push(`run ${i}: the deliberate attempt was not detected`); continue; }
      found(`run ${i}`, a.trace?.findings ?? []);
      if (a.exit.signal || a.exit.code !== 0) problems.push(`run ${i}: exit code ${a.exit.code} signal ${a.exit.signal}`);
      if (a.deaths) problems.push(`run ${i}: ${a.deaths} unexpected process deaths ${JSON.stringify(r.gone)}`);
      if (r.app && !a.netlog.parsed) problems.push(`run ${i}: NetLog unreadable`);
      if (a.netlog.nonLocal) problems.push(`run ${i}: ${a.netlog.nonLocal} non-loopback NetLog events (${a.netlog.types.join(', ')})`);
      for (const [j, h] of r.helpers.entries()) {
        if (h.exit.signal || h.exit.code !== 0 || h.bytes) problems.push(`run ${i} helper ${j}: exit ${h.exit.code} signal ${h.exit.signal}, ${h.bytes} output bytes`);
      }
    }
    for (const [j, t] of extraTraces.entries()) traced(`audited ${j}`, t);
    if (gitStatus(REPO) !== gitBefore) problems.push('repo working tree changed during the test');
    if (storesOf() !== storesBefore) problems.push('fixture agent stores changed during the test');
    rmSync(root, { recursive: true, force: true });
    expect(problems, 'E2E audit').toEqual([]);
  },
});

/** P4-T04c: the full session list lives in the Session area; the app opens on the Dashboard (design §6.0). */
export async function openSessions(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Session', exact: true }).click();
}

/** XAIBO-PROD-693 (design §6.4 DD5): a Session list mode: All sessions / Live / Archived in the segmented group, Trash and Suppressed
 *  under the list's More actions. */
export async function listMode(page: Page, name: 'All sessions' | 'Live' | 'Archived' | 'Trash' | 'Suppressed'): Promise<void> {
  if (name === 'Trash' || name === 'Suppressed') {
    await page.getByRole('button', { name: 'More list actions' }).click();
    await page.getByRole('menu', { name: 'More list actions' }).getByRole('menuitemcheckbox', { name }).click();
  } else await page.getByRole('group', { name: 'Session list mode' }).getByRole('button', { name }).click();
}

/** XAIBO_SHOT=<dir>: screenshots for the visual check (off by default). */
export const shot = async (page: Page, name: string) => { if (process.env.XAIBO_SHOT) await page.screenshot({ path: path.join(process.env.XAIBO_SHOT, `${name}.png`) }); };

/** Presses Tab until `target` has focus; fails if it is not reached within `max` presses (keyboard-only access). */
export async function tabTo(page: Page, target: Locator, max = 120) {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement, undefined, { timeout: 2000 })) return; // a locator error fails loudly
    await page.keyboard.press('Tab');
  }
  throw new Error(`not reachable by Tab: ${target.toString()}`);
}

/** The synthetic Codex simple-turn rollout and agy brain fixtures, copied into `home`. */
export function seedCodexAgy(home: string) {
  const codex = path.join(home, '.codex', 'sessions', '2026', '01', '01');
  mkdirSync(codex, { recursive: true });
  const fixture = path.join(REPO, 'test', 'fixtures', 'synthetic', 'codex', '0.160.0', 'simple-turn');
  const name = readdirSync(fixture).find((f) => f.startsWith('rollout-'))!;
  copyFileSync(path.join(fixture, name), path.join(codex, name));
  cpSync(path.join(REPO, 'test', 'fixtures', 'synthetic', 'agy', '1.5.6', 'basic', 'brain'), path.join(home, '.gemini', 'antigravity-cli', 'brain'), { recursive: true });
}

export { expect };
