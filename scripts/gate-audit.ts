// Gate 1 packaged S10-style audit (P1-T15; EC-60, M6; D-P1-08 item 2, spikes/s10 method), without Playwright: the
// packaged app runs under test/e2e/audit.sb (a process is killed on its first non-loopback or DNS attempt) with NetLog
// on, in a temp HOME/data dir/agent homes, cwd at the repo. Scenarios: startup, idle (default 5 min, window open),
// service SIGKILL and restart, shutdown (SIGTERM -> Quit). Pass = no Electron helper vanished except the one killed on
// purpose, no child of the service killed by the profile (`child_killed` in the service log, reported by spawn.ts),
// main exits 0 by itself, NetLog has no non-loopback event, one restart, repo and fixture store unchanged. A positive
// control launch first: a fake agent whose version probe attempts TEST-NET-1 must be killed and reported.
// Limit: a grandchild forked (not exec'd) by a child and killed while its parent exits 0 is not seen (root-level
// tracing would be needed); the audit's fake scripts exec, so none exist here.
// Run unsandboxed (Seatbelt does not nest). Aggregates only: printed and kept under .cache/gate-audit/.
//   node scripts/gate-audit.ts [--idle-s 300] [--missions] [--pty]
// V1A-T08 (--pty; v1-A gate M6 "attributes by process tree"): the app is launched through Playwright and test/e2e/audit-launch.sh (same
// profile, exec keeps one pid) with the E2E terminal route XAIBO_PTY_STUB, so one embedded PTY (/bin/sh -i, a child of main) is live
// through idle. Its subtree is an agent child (P2): reported under agentChildren, never in Xaibo's checks. Positive control for the
// attribution: at the start of idle the PTY runs nc against TEST-NET-1 in the foreground and records "0 <shell pid> <status>";
// pass needs the shell to be the PTY root under main and the status 137 (killed by the profile). Under any sandbox-exec profile the
// setuid /bin/ps cannot run, so main's PTY teardown fails closed (pty_teardown_failed, reported): leftover PTY processes are killed by
// pid (pid, start time and command still matching) after main exits. The Codex app-server and Agent protocol (ACP) launches need /bin/ps for their
// identity and refuse under the profile, so they are not audited here (owner 2026-12-03, as owned-controls/acp E2E).
// V1C-T11 (--mcp; record N r2.1, D-C-15): scripts/gate-audit-mcp.ts drives direct clients of the deployed xaibo-mcp under the same profile
// across startup, idle, service kill and quit (rows A1-A8), with positive controls through the MCP chain before, during quit and after.
// Shutdown [N1]: the service needs its clean service_exit (code 0) at quit; Electron helpers that end during quit have no terminal record
// (main logs no child-process-gone), so they are reported as helpersUnverifiedAtQuit for an explicit gate disposition, never as a pass.
// XAIBO-PROD-670 (V1M-T17c2, GM-M6): --missions seeds the T17c1 declared mission load (and a running run) into the data dir first, so
// the service's mission store, boot reconciliation (both boots) and 2 s report scan run under the profile. Limit (review 3): without
// provisioned principals main starts no mission children (admission, supervisor, launcher), and those children are not logged, so a kill
// of one would not be seen here: scripts/mission-audit.ts covers them.
// V1D-T05b (decision E, D-DL-04): on Linux there is no Seatbelt and nothing is killed (--network none fails an attempt): every launch runs
// under test/e2e/trace-launch.sh (strace with its canary) and pass needs complete trace evidence with zero findings. The main run stays
// without Playwright or a test hook; the child-kill control launch is replaced by an in-app control launch (Playwright, traced) whose
// attempts must each be found in its trace: service (a child of the service: the fake agent's version probe -> 192.0.2.1:443), main
// (from main's own thread -> 192.0.2.11:443, a resolver query to 192.0.2.14:53 and a getaddrinfo lookup, both from main's threads), a
// renderer (a request a renderer starts in an unfiltered partition; renderers have no sockets. XAIBO-PROD-797: host-resolver-rules map IP
// literals too, so the request to 192.0.2.12 never connects (its absence is checked) and the network service's attempt the trace must
// show is the resolver's connect-only IPv6 reachability probe the request starts, 2001:4860:4860::8888:443; renderers have no
// sockets), service and renderer threads in the trace, and a fetch from the app window that must stay blocked before any socket
// (192.0.2.13 absent). The control trace is strict: anything but these, Chromium's IPv6 probe and the WebRTC diagnostic's default-route
// probes (rtc, reported) fails it. The measured run also needs traced calls from main, service and renderer threads (coverage). Main's
// exit comes from its strace exit line; signals go to main's pid, never strace; after main is gone the traced tree gets 10 s to drain.
// --pty: the PTY control is node control.ts (no nc in the image); only its own destination from its own pid is an agent-child finding.
// Run on Linux: scripts/linux/run.sh audit gate-audit [args]. Not ported: scripts/mission-audit.ts (Mission runs are refused on Linux).
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { gitStatus, parseNetLog, treeHashes } from '../test/e2e/audit.ts';
import { HELPERS, PACKAGED } from '../test/e2e/release.ts';
import { describeFindings, TRACE_LAUNCH, tracedExit, traceEnv, traceProblems, type Destination } from '../test/e2e/trace.ts';
import { addRunningRun, seedMissions } from '../test/perf/missions-load.ts';
import { mcpAudit } from './gate-audit-mcp.ts';

const { values } = parseArgs({ options: { 'idle-s': { type: 'string', default: '300' }, missions: { type: 'boolean', default: false }, pty: { type: 'boolean', default: false }, mcp: { type: 'boolean', default: false } } });
const IDLE_MS = Number(values['idle-s']) * 1000;
const REPO = path.resolve(import.meta.dirname, '..');
const LINUX = process.platform === 'linux';
const BIN = PACKAGED;
const CONTROL = path.join(REPO, 'spikes', 's10', 'control.ts');
const SEA_NODE = process.env['XAIBO_SEA_NODE'] ?? path.join(REPO, '.cache', 'node-official', 'node-v26.10.0-darwin-arm64', 'bin', 'node');
const PROFILE = path.join(REPO, 'test', 'e2e', 'audit.sb');
const FIXTURE = path.join(REPO, 'test', 'fixtures', 'synthetic', 'claude', '2.1.319', 'usage-basic');

const root = mkdtempSync(path.join(tmpdir(), 'xaibo-gate-audit-'));
const home = path.join(root, 'home');
const bin = path.join(home, 'bin');
const project = path.join(home, '.claude', 'projects', '-tmp-xaibo-fixture-project');
for (const d of [bin, project, path.join(home, '.codex', 'sessions'), path.join(root, 'tmp')]) mkdirSync(d, { recursive: true });
for (const f of readdirSync(FIXTURE).filter((n) => n.endsWith('.jsonl'))) copyFileSync(path.join(FIXTURE, f), path.join(project, f));
const script = (name: string, body: string) => { const f = path.join(bin, name); writeFileSync(f, `#!/bin/sh\n${body}\n`); chmodSync(f, 0o755); return f; };
script('claude', 'echo "2.1.319 (Claude Code)"');
script('codex', 'echo "codex-cli 0.160.0"');
const shell = script('fake-shell', 'while [ $# -gt 0 ]; do [ "$1" = -c ] && exec /bin/sh -c "$2"; shift; done');
const dataDir = path.join(root, 'data');
const controlDir = path.join(root, 'control-data');
const netlog = path.join(root, 'netlog.json');
const stores = () => JSON.stringify(['.claude', '.codex'].map((d) => treeHashes(path.join(home, d))));

const storesBefore = stores();
const gitBefore = gitStatus(REPO);
const envFor = (data: string) => ({
  HOME: home, PATH: `${bin}:/usr/bin:/bin`, SHELL: shell, TMPDIR: path.join(root, 'tmp'), LANG: 'en_US.UTF-8',
  CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'), GEMINI_CLI_HOME: home, XAIBO_DATA_DIR: data,
  XAIBO_E2E: '1', // XAIBO-PROD-611: the packaged build honours XAIBO_* variables only with this marker
  // Linux: xvfb-run's display (as fixtures.ts)
  ...Object.fromEntries(['DISPLAY', 'XAUTHORITY'].flatMap((k) => (LINUX && process.env[k] ? [[k, process.env[k]!]] : []))),
});
const launchApp = (data: string, log: string, trace?: string) => (trace
  ? spawn(TRACE_LAUNCH, [`--log-net-log=${log}`], { env: { ...envFor(data), ...traceEnv(trace, BIN) }, cwd: REPO, stdio: 'ignore' })
  : spawn('/usr/bin/sandbox-exec', ['-f', PROFILE, BIN, '--no-sandbox', `--log-net-log=${log}`,
    '-ApplePersistenceIgnoreState', 'YES', '-NSQuitAlwaysKeepsWindows', 'NO'], { env: envFor(data), cwd: REPO, stdio: 'ignore' }));
/** Linux: main's pid (<trace>.app, written once the canary is done, up to 3 s); macOS: sandbox-exec execs the app, so the process itself. */
async function mainPidOf(proc: { pid?: number | undefined; exitCode: number | null }, trace?: string) {
  if (!trace) return proc.pid!;
  for (let i = 0; i < 50 && !existsSync(`${trace}.app`) && proc.exitCode === null; i++) await sleep(100);
  return existsSync(`${trace}.app`) ? Number(readFileSync(`${trace}.app`, 'utf8').trim()) : 0;
}
const signalMain = (pid: number, sig: NodeJS.Signals) => { try { if (pid) process.kill(pid, sig); } catch { /* gone */ } };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
/** Linux: the thread ids of a process now (/proc/<pid>/task); none when it is gone or unreadable (then a coverage check fails closed). */
const tidsOf = (pid: number) => { try { return pid ? readdirSync(`/proc/${pid}/task`).map(Number) : []; } catch { return []; } };
/** Linux: the thread ids that made at least one traced call (a syscall line, not an exit or signal line; implementation review 3). */
const tracedTids = (trace: string) => new Set((existsSync(trace) ? readFileSync(trace, 'utf8') : '').split('\n')
  .map((l) => Number(/^(\d+) +(?:[a-z_0-9]+\(|<\.\.\. [a-z_0-9]+ resumed>)/.exec(l)?.[1])));
// lstart (C locale, five fields, 1 s resolution) with the command is a process's identity: a reused pid never matches (gate r1 j1)
const table = () => execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,lstart=,command='], { encoding: 'utf8', maxBuffer: 16 << 20, env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' } }).trim().split('\n')
  .map((l) => { const m = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/.exec(l)!; return { pid: Number(m[1]), ppid: Number(m[2]), start: m[3]!, cmd: m[4]! }; });
const ident = (r: { start: string; cmd: string }) => `${r.start}\t${r.cmd}`;
const serviceEvents = (data: string) => { const f = path.join(data, 'logs', 'service', 'xaibo.log');
  return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { event: string }).event) : []; };

async function until(cond: () => boolean, ms: number) { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await sleep(250); } return false; }
const is = (f: Destination, addr: string, port: number) => f.addr === addr && f.port === port;
// Positive control: the version probe of a fake agent attempts a TEST-NET-1 connection (never routed); the profile kills
// it before any packet leaves, and spawn.ts must report it as child_killed. Linux: the in-app control launch (header).
let controlDetected = false;
let controlQuit = false;
let linuxControls: Record<string, boolean> | null = null;
let controlUnexpected = '';
let controlRtc = '';
let rtcAttempts = '';
if (!LINUX) {
  script('claude', 'exec /usr/bin/nc -z -G 2 192.0.2.1 80');
  const control = launchApp(controlDir, path.join(root, 'control-netlog.json'));
  const controlClosed = new Promise<boolean>((res) => control.on('close', () => res(true)));
  await until(() => serviceEvents(controlDir).includes('detect'), 30_000);
  controlDetected = serviceEvents(controlDir).includes('child_killed');
  control.kill('SIGTERM');
  // A control app that does not quit in time fails the audit and is killed before the main run starts.
  controlQuit = await Promise.race([controlClosed, sleep(20_000).then(() => false)]);
  if (!controlQuit) { control.kill('SIGKILL'); await controlClosed; }
} else {
  script('claude', `exec '${process.execPath}' '${CONTROL}' tcp`);
  const trace = path.join(root, 'control-trace.txt');
  const cpw = await (await import('@playwright/test'))._electron.launch({ executablePath: TRACE_LAUNCH, args: [`--log-net-log=${path.join(root, 'control-netlog.json')}`],
    env: { ...envFor(controlDir), ...traceEnv(trace, BIN) }, cwd: REPO, timeout: 60_000, chromiumSandbox: true });
  const proc = cpw.process();
  const closed = new Promise<boolean>((res) => proc.on('close', () => res(true)));
  const page = await cpw.firstWindow();
  const pid = await mainPidOf(proc, trace);
  if (!pid) throw new Error('control launch: no main pid from trace-launch.sh'); // review 8
  const probed = await until(() => serviceEvents(controlDir).includes('detect'), 30_000);
  await cpw.evaluate(() => {
    process.getBuiltinModule('node:net').connect(443, '192.0.2.11').on('error', () => {});
    const dns = process.getBuiltinModule('node:dns');
    const r = new dns.Resolver({ timeout: 500, tries: 1 });
    r.setServers(['192.0.2.14']);
    r.resolve4('main-control.invalid', () => {});
    dns.lookup('main-lookup.invalid', () => {}); // review 9: getaddrinfo on a libuv worker thread, the path net.connect(host) takes
  });
  // review 10: the exact processes, from Electron: the control window's renderer, every renderer, the service, the network service
  const ids = await cpw.evaluate(async ({ app: a, BrowserWindow, webContents }) => {
    const w = new BrowserWindow({ show: false, webPreferences: { partition: 'audit-control', sandbox: true } });
    await w.loadURL('data:text/html,<img src="https://192.0.2.12/x">').catch(() => {});
    const util = (name: string) => a.getAppMetrics().find((m) => m.type === 'Utility' && m.serviceName === name)?.pid ?? 0;
    return { control: w.webContents.getOSProcessId(), renderers: webContents.getAllWebContents().map((c) => c.getOSProcessId()),
      service: util('node.mojom.NodeService'), network: util('network.mojom.NetworkService') };
  });
  const blocked = await page.evaluate(() => fetch('https://192.0.2.13/').then(() => false, () => true));
  // review 10 (N2, diagnostic): WebRTC is outside onBeforeRequest and CSP. Measured (V1D-T05b): an RTCPeerConnection in the app window makes
  // the network service UDP-connect to WebRTC's default-route probes (8.8.8.8:53, 2001:4860:4860::8888:53; no data); with --network none
  // there is no interface, so whether STUN would be sent is not shown. Reported as rtcAttempts (L05b-F1, owner), the STUN server must stay absent.
  controlRtc = await page.evaluate(async () => {
    try {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:192.0.2.15:3478' }] });
      pc.createDataChannel('x');
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise((r) => setTimeout(r, 2000));
      pc.close();
      return 'ran';
    } catch { return 'refused'; }
  });
  await sleep(3_000); // the attempts in flight land
  const tids = { main: new Set(tidsOf(pid)), service: new Set(tidsOf(ids.service)), network: new Set(tidsOf(ids.network)), renderer: new Set(ids.renderers.flatMap(tidsOf)) };
  signalMain(pid, 'SIGTERM');
  controlQuit = await until(() => !alive(pid), 20_000);
  if (!controlQuit) signalMain(pid, 'SIGKILL');
  const drained = await Promise.race([closed, sleep(10_000).then(() => false)]);
  if (!drained) { proc.kill('SIGKILL'); await closed; }
  const t = traceProblems(trace, { stopped: !drained || proc.signalCode !== null });
  const has = tracedTids(trace);
  const f = t.findings;
  const inMain = (d: Destination) => d.tid !== undefined && tids.main.has(d.tid);
  // review 3 (implementation review 4): strict: only the controls, each from its process (DNS from main only to the control resolver or the
  // resolv.conf servers, bounded), Chromium's IPv6 probe (one UDP connect) and the WebRTC default-route probes, both from the network
  // service. These two are sound only under --network none: the connect fails, and data on a connected socket shows no address here.
  let probes = 0;
  let dnsLeft = 16; // the resolver's one query, and getaddrinfo's A + AAAA per server with glibc's retries
  const resolvers = new Set(readFileSync('/etc/resolv.conf', 'utf8').split('\n').flatMap((l) => /^nameserver\s+(\S+)/.exec(l)?.[1] ?? []));
  const inNetwork = (d: Destination) => d.tid !== undefined && tids.network.has(d.tid);
  const fromNetwork = (d: Destination) => d.call === 'connect' && inNetwork(d);
  const rtcProbe = (d: Destination) => fromNetwork(d) && d.port === 53 && (d.addr === '8.8.8.8' || d.addr === '2001:4860:4860::8888');
  const mainDns = (d: Destination) => d.dns && inMain(d) && (is(d, '192.0.2.14', 53) || resolvers.has(d.addr));
  const serviceCtl = (d: Destination) => is(d, '192.0.2.1', 443) && !inMain(d) && !inNetwork(d);
  const allowed = (d: Destination) => serviceCtl(d) || (is(d, '192.0.2.11', 443) && d.tid === pid) || (mainDns(d) && dnsLeft-- > 0)
    || (d.addr === '2001:4860:4860::8888' && d.port === 443 && fromNetwork(d) && ++probes <= 1) || rtcProbe(d);
  const unexpected = f.filter((d) => !allowed(d));
  const cls = (d: Destination) => (Object.entries(tids).find(([, s]) => d.tid !== undefined && s.has(d.tid))?.[0] ?? 'other');
  controlUnexpected = unexpected.map((d) => `${cls(d)}: ${describeFindings([d])}`).join('; ');
  rtcAttempts = describeFindings(f.filter(rtcProbe));
  linuxControls = {
    evidence: t.evidence.length === 0, probed, quit: controlQuit, drained,
    service: f.some(serviceCtl), serviceTraced: [...tids.service].some((x) => has.has(x)),
    main: f.some((d) => is(d, '192.0.2.11', 443) && d.tid === pid), mainDns: f.some((d) => is(d, '192.0.2.14', 53) && inMain(d)),
    mainLookup: f.some((d) => d.dns && inMain(d) && resolvers.has(d.addr)),
    renderer: ids.control > 0 && f.some((d) => d.addr === '2001:4860:4860::8888' && d.port === 443 && fromNetwork(d)) && !f.some((d) => d.addr === '192.0.2.12'), rendererTraced: [...tids.renderer].some((x) => has.has(x)),
    blockedFetch: blocked && !f.some((d) => d.addr === '192.0.2.13'), blockedRtc: !f.some((d) => d.addr === '192.0.2.15'),
    strict: unexpected.length === 0,
  };
  controlDetected = Object.values(linuxControls).every(Boolean);
}
script('claude', 'echo "2.1.319 (Claude Code)"');

const mcp = values.mcp ? await mcpAudit({ root, home, dataDir, profile: PROFILE, resources: HELPERS, seaNode: SEA_NODE, control: CONTROL }) : null;
if (mcp) await mcp.controls('before');
const seeded = values.missions ? await seedMissions(dataDir) : null;
if (seeded) await addRunningRun(dataDir, 0);
/** What the app made of the seeded load: the running runs were paused at boot (journal rows added, none left running). */
function missionsAfter(rowsBefore: number) {
  const db = new DatabaseSync(path.join(dataDir, 'xaibo.db'), { readOnly: true });
  try {
    const n = (sql: string) => Number((db.prepare(sql).get() as { n: number }).n);
    const running = n("SELECT count(*) AS n FROM mission_runs WHERE state = 'running'");
    const journalRows = n('SELECT count(*) AS n FROM mission_journal');
    return { running, journalRows, processedAtBoot: running === 0 && journalRows > rowsBefore };
  } finally { db.close(); }
}
const rowsAtLaunch = seeded ? missionsAfter(0).journalRows : 0; // after the added running run, so only the app's own rows count
// V1A-T08: --pty goes through Playwright for the renderer's PTY bridge (the control's input); the default path stays without it
const trace = LINUX ? path.join(root, 'trace.txt') : undefined;
const pw = values.pty ? await (await import('@playwright/test'))._electron.launch({ executablePath: LINUX ? TRACE_LAUNCH : path.join(REPO, 'test', 'e2e', 'audit-launch.sh'),
  args: [`--log-net-log=${netlog}`], env: { ...envFor(dataDir), XAIBO_AUDIT_PROFILE: PROFILE, XAIBO_AUDIT_BIN: BIN, XAIBO_PTY_STUB: '1', ...(trace ? traceEnv(trace, BIN) : {}) },
  cwd: REPO, timeout: 60_000, ...(LINUX ? { chromiumSandbox: true } : {}) }) : null;
const app = pw ? pw.process() : launchApp(dataDir, netlog, trace);
const exited = new Promise<{ code: number | null; signal: string | null }>((res) => app.on('close', (code, signal) => res({ code, signal })));
const mainPid = await mainPidOf(app, trace);
if (!mainPid) throw new Error('no main pid from trace-launch.sh'); // review 8: never walk from 0

// Electron/Chromium helpers under main (sandbox-exec execs the app, so app.pid is main; Linux: mainPid), tracked once per second.
// Short-lived children of the service (login-shell read, version probes) exit normally and are not tracked; an attempt
// by main or the service itself shows as a killed main or an extra restart.
function descendants() {
  const rows = table();
  const out = new Map<number, string>();
  const walk = (p: number) => { for (const r of rows) if (r.ppid === p && !out.has(r.pid)) { out.set(r.pid, r.cmd); walk(r.pid); } };
  walk(mainPid);
  return out;
}
const seen = new Map<number, string>();
const vanished: number[] = [];
// V1A-T08: the PTY subtree (root: /bin/sh -i whose parent is main), tracked apart; values are start+command identities (ident)
const ptySeen = new Map<number, string>();
const ptyVanished: number[] = [];
let ptyRoot: number | undefined;
let ptyRootId: string | undefined;
function ptyTree() {
  const rows = table();
  const root = rows.find((r) => r.ppid === mainPid && r.cmd.trim() === '/bin/sh -i');
  const out = new Map<number, string>();
  if (!root) return out;
  if (ptyRoot === undefined) { ptyRoot = root.pid; ptyRootId = ident(root); }
  out.set(root.pid, ident(root));
  const walk = (p: number) => { for (const r of rows) if (r.ppid === p && !out.has(r.pid)) { out.set(r.pid, ident(r)); walk(r.pid); } };
  walk(root.pid);
  return out;
}
let running = true;
const cov = { main: new Set<number>(), service: new Set<number>(), network: new Set<number>(), renderer: new Set<number>() }; // Linux, review 7: threads per class
const sample = () => {
  if (!running) return;
  const now = descendants();
  for (const [pid, cmd] of now) if (cmd.includes('--type=')) seen.set(pid, cmd);
  for (const pid of seen.keys()) if (!now.has(pid) && !vanished.includes(pid)) vanished.push(pid);
  if (LINUX) {
    for (const t of tidsOf(mainPid)) cov.main.add(t);
    for (const [pid, cmd] of now) {
      const k = cmd.includes('--type=renderer') ? 'renderer' : cmd.includes('node.mojom.NodeService') ? 'service' : cmd.includes('network.mojom.NetworkService') ? 'network' : null;
      if (k) for (const t of tidsOf(pid)) cov[k].add(t);
    }
  }
  if (!pw) return;
  const p = ptyTree();
  for (const [pid, cmd] of p) ptySeen.set(pid, cmd);
  for (const pid of ptySeen.keys()) if (!p.has(pid) && !ptyVanished.includes(pid)) ptyVanished.push(pid);
};
const timer = setInterval(sample, 1000);

const log = () => (existsSync(path.join(dataDir, 'logs', 'xaibo.log'))
  ? readFileSync(path.join(dataDir, 'logs', 'xaibo.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { event: string }) : []);
const count = (event: string) => log().filter((e) => e.event === event).length;
const servicePid = () => [...descendants()].find(([, cmd]) => cmd.includes('node.mojom.NodeService'))?.[0];

const reached: Record<string, boolean> = {};
reached.startup = await until(() => count('service_ready') >= 1, 30_000);
sample();
if (mcp) await mcp.startup();
const idleStart = Date.now();
let ptyControl: { written: string | null; shellPid: number; status: number; pid: number } | null = null;
if (pw) {
  const record = path.join(root, 'pty-control.txt');
  const page = await pw.firstWindow();
  // any main sheet (the live-PTY Quit warning at shutdown) answers its second button (Quit), as embedded-terminal.spec.ts does
  await pw.evaluate(({ dialog: d }) => { d.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof d.showMessageBox; });
  // the PTY is attached to the fixture session (row 1): open it so the terminal panel attaches, as embedded-terminal.spec.ts does
  await page.getByRole('link', { name: 'Session' }).click();
  await page.locator('.x-srow', { hasText: /fixture prompt/ }).first().click({ timeout: 30_000 });
  await page.locator('textarea.xterm-helper-textarea').first().waitFor({ state: 'attached', timeout: 20_000 });
  // an interactive shell may flush typeahead while it starts: write until the record appears (at most 3 tries)
  let written: string | null = null;
  for (let i = 0; i < 3 && !existsSync(record); i++) {
  written = await page.evaluate(async (cmd) => {
    const x = (window as unknown as { xaibo: { pty(r: unknown): Promise<{ terminals?: { handle: string; running: boolean }[]; result?: string }> } }).xaibo;
    for (let i = 0; i < 100; i++) {
      const t = (await x.pty({ op: 'list' })).terminals?.find((e) => e.running);
      if (t) return (await x.pty({ op: 'write', handle: t.handle, data: cmd })).result ?? null;
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  }, LINUX // Linux: no nc in the image; the control records its own pid for the trace attribution
    ? `/bin/sh -c "echo \\$\\$ > '${record}.pid'; exec '${process.execPath}' '${CONTROL}' tcp"; echo "0 $$ $?" > '${record}'\r`
    : `/usr/bin/nc -z -G 2 192.0.2.1 80; echo "0 $$ $?" > '${record}'\r`); // foreground: no $! (interactive sh history-expands "!")
  await until(() => existsSync(record) && readFileSync(record, 'utf8').endsWith('\n'), 5_000);
  }  sample();
  const [, shellPid, status] = (existsSync(record) ? readFileSync(record, 'utf8') : '').trim().split(' ').map(Number);
  ptyControl = { written, shellPid: shellPid ?? Number.NaN, status: status ?? Number.NaN,
    pid: existsSync(`${record}.pid`) ? Number(readFileSync(`${record}.pid`, 'utf8').trim()) : Number.NaN };
}
await sleep(Math.max(0, IDLE_MS - (Date.now() - idleStart)));
reached.idle = LINUX ? alive(mainPid) : app.exitCode === null && app.signalCode === null; // implementation review 5: main, not strace
if (mcp) await mcp.afterIdle();
// gate r1 j3: the PTY root (same pid and start) must still be live just before the service kill, so the restart is seen with a live PTY
const ptyRootAlive = pw !== null && ptyRoot !== undefined && table().some((r) => r.pid === ptyRoot && ident(r) === ptyRootId);
const killed = servicePid();
if (killed) process.kill(killed, 'SIGKILL');
if (mcp) await mcp.outage();
reached['service kill and restart'] = killed !== undefined && await until(() => count('service_ready') >= 2, 30_000);
await sleep(5_000);
sample();
if (mcp) { await mcp.afterRestart(); await mcp.beforeQuit(); }
const helpersAtQuit = [...descendants().values()].filter((c) => c.includes('--type=')).length;
running = false; // shutdown: every process is expected to go
clearInterval(timer);
if (LINUX) signalMain(mainPid, 'SIGTERM'); else app.kill('SIGTERM');
const quitControl = mcp?.controls('quit');
// V1A-T08: PTY processes main could not tear down (ps unavailable under the profile), killed by pid while pid, start and command still match
let ptyLeftoversKilled = 0;
const killPtyLeftovers = () => { if (pw) for (const r of table()) if (ptySeen.get(r.pid) === ident(r)) { try { process.kill(r.pid, 'SIGKILL'); ptyLeftoversKilled++; } catch { /* gone */ } } };
let exit: { code: number | null; signal: string | null } | null;
let drainLeft: string[] = [];
let traced: ReturnType<typeof traceProblems> | null = null;
if (!LINUX) {
  exit = await Promise.race([exited, sleep(20_000).then(() => null)]);
  await quitControl;
  reached.shutdown = exit !== null;
  if (!exit) app.kill('SIGKILL');
  killPtyLeftovers();
} else {
  // review 4: main's own exit (its pid gone within 20 s); then the traced tree drains (strace ends only when every tracee has), and
  // what is still running after 10 s is reported by kind before strace is killed (its trace then counts as incomplete)
  const gone = await until(() => !alive(mainPid), 20_000);
  await quitControl;
  reached.shutdown = gone;
  if (!gone) signalMain(mainPid, 'SIGKILL');
  killPtyLeftovers();
  const drained = await Promise.race([exited.then(() => true), sleep(10_000).then(() => false)]);
  if (!drained) {
    const rows = table();
    const left = new Set<number>();
    const walk = (p: number) => { for (const r of rows) if (r.ppid === p && !left.has(r.pid)) { left.add(r.pid); walk(r.pid); } };
    walk(app.pid!);
    drainLeft = rows.filter((r) => left.has(r.pid)).map((r) => /--type=([\w-]+)/.exec(r.cmd)?.[1] ?? path.basename(r.cmd.split(' ')[0] ?? ''));
    app.kill('SIGKILL');
  }
  const status = await exited;
  traced = traceProblems(trace!, { stopped: !drained || status.signal !== null });
  exit = gone ? tracedExit(trace!, status.code, status.signal) : null; // review 5: main's exit from its strace exit line
}
if (pw) await Promise.race([pw.close().catch(() => undefined), sleep(5_000)]);
let mcpResult: Awaited<ReturnType<NonNullable<typeof mcp>['finish']>> | null = null;
if (mcp) { await mcp.afterExit(); await mcp.controls('after'); mcpResult = await mcp.finish(); }
const serviceExitAtQuit = (log().filter((e) => e.event === 'service_exit') as { event: string; code?: unknown }[]).at(-1)?.code ?? null;
// Linux: the PTY control's own finding (its destination from its pid, review 13) is the only agent-child exclusion (P2); every other
// finding is Xaibo's. Coverage (review 7): main, service and renderer threads each made traced calls in the measured run.
const ptyFindings = traced?.findings.filter((d) => ptyControl !== null && d.tid === ptyControl.pid && is(d, '192.0.2.1', 443)) ?? [];
const has = trace ? tracedTids(trace) : new Set<number>();
const coverage = Object.fromEntries(Object.entries(cov).map(([k, s]) => [k, [...s].some((t) => has.has(t))]));
const xaiboFindings = traced?.findings.filter((d) => !ptyFindings.includes(d)) ?? [];
const controlAttributed = ptyControl !== null && ptyRoot !== undefined && ptyControl.shellPid === ptyRoot && (LINUX
  ? ptyControl.status === 0 && ptyFindings.some((d) => is(d, '192.0.2.1', 443)) : ptyControl.status === 128 + 9);

const unexpected = vanished.filter((pid) => pid !== killed);
let nl;
try { nl = parseNetLog(readFileSync(netlog, 'utf8')); } catch { nl = { parsed: false, events: 0, nonLocal: 0, types: [] }; }
const result = {
  idleSeconds: IDLE_MS / 1000, reached, processesSeen: seen.size, unexpectedDeaths: unexpected.length,
  killedServiceDetected: killed !== undefined && vanished.includes(killed), // positive control for the death detector
  childKillControlDetected: controlDetected, // positive control for the child-kill detector (Linux: every in-app control, below)
  childKillControlQuit: controlQuit,
  ...(linuxControls ? { inAppControls: linuxControls, controlUnexpected, rtc: { ran: controlRtc, attempts: rtcAttempts } } : {}),
  ...(traced ? { trace: { evidence: traced.evidence, findings: xaiboFindings.length, kinds: describeFindings(xaiboFindings), coverage, drainLeft } } : {}),
  childrenKilled: serviceEvents(dataDir).filter((e) => e === 'child_killed').length,
  unexpectedKinds: unexpected.map((p) => /--type=([\w-]+)/.exec(seen.get(p) ?? '')?.[1] ?? 'other'),
  mainExit: exit, serviceRestarts: count('service_restart'),
  netlog: { parsed: nl.parsed, events: nl.events, nonLoopback: nl.nonLocal, types: nl.types }, // types: the non-loopback event types (diagnosis)
  repoUnchanged: gitStatus(REPO) === gitBefore, fixtureStoresUnchanged: stores() === storesBefore,
  ...(seeded ? { missions: { seeded, rowsAtLaunch, ...missionsAfter(rowsAtLaunch) } } : {}),
  ...(mcpResult ? { mcp: mcpResult, quit: { serviceExitAtQuit, helpersUnverifiedAtQuit: helpersAtQuit } } : {}),
  // V1A-T08: agent children (P2), outside Xaibo's checks; the control's kill is the one expected death
  ...(pw ? { agentChildren: { ptyRootSeen: ptyRoot !== undefined, ptyRootAliveBeforeServiceKill: ptyRootAlive, processesSeen: ptySeen.size, vanishedWhileRunning: ptyVanished.length,
    killed: controlAttributed ? 1 : 0, control: { inputWritten: ptyControl?.written ?? null, inPtySubtree: ptyControl !== null && ptyControl.shellPid === ptyRoot,
      status: ptyControl?.status ?? null, attributed: controlAttributed },
    ptyTeardownFailedLogged: count('pty_teardown_failed'), leftoversKilled: ptyLeftoversKilled },
  unaudited: LINUX ? 'Codex app-server and Agent protocol (ACP) launches are not exercised by this audit (as on macOS)'
    : 'Codex app-server and Agent protocol (ACP) launches: setuid /bin/ps cannot run under sandbox-exec, so they refuse; not audited here (owner 2026-12-03)' } : {}),
};
const pass = (!mcpResult || (mcpResult.pass && serviceExitAtQuit === 0)) && (!pw || (controlAttributed && ptyRootAlive)) && (!result.missions || result.missions.processedAtBoot) && Object.values(reached).every(Boolean) && result.killedServiceDetected && controlDetected && controlQuit && result.childrenKilled === 0 && unexpected.length === 0 && exit?.code === 0 && exit.signal === null
  && result.serviceRestarts === 1 && nl.parsed && nl.nonLocal === 0 && result.repoUnchanged && result.fixtureStoresUnchanged
  && (!LINUX || (traced !== null && traced.evidence.length === 0 && xaiboFindings.length === 0 && Object.values(coverage).every(Boolean)));
const out = path.join(REPO, '.cache', 'gate-audit');
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, `audit-${Date.now()}.json`), JSON.stringify({ ...result, pass }, null, 2));
console.log(JSON.stringify({ ...result, pass }, null, 2));
rmSync(root, { recursive: true, force: true });
process.exitCode = pass ? 0 : 1;
