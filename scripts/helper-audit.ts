// P3-T16c helper attempt audit (plan P3-T16, §3.6 "Helpers audited in every P3-T16 mode: 0 attempts"; M6, §4.3 P2).
// Every helper case runs on two layers:
//   seatbelt: the packaged helpers (hook shim -> forwarder, report shim -> forwarder, statusLine tee), installed into the
//     data dir as Connect does, under test/e2e/audit.sb, which SIGKILLs a process on its first non-loopback or DNS attempt;
//   channel: the same helper sources under the SEA's own Node build with scripts/net-recorder.ts preloaded (a SEA takes no
//     preload; the shims are /bin/sh and are covered by the seatbelt layer), under the log-only profile (deny, no kill) so
//     the recorder sees any attempt. A Unix socket or a loopback host is allowed; any other socket or HTTP request counts.
// Each case also proves its path ran (delivered, spooled, overflow line, exit code, mirrored output; enospc: the same
// commands spool once 64 KiB is freed), so a helper that exits early cannot pass. Hook cases also run the forwarder
// directly, since the hook shim hides a kill of its child. A positive control per layer must fire. Modes: up (in-process socket server and intake), down,
// hung (accepts, never acks), enospc (full volume on spool/), cap (spool at 50 MiB), malformed stdin, tee capture failure.
// Binds a Unix socket and runs sandbox-exec and hdiutil: run outside the command sandbox (owner-approved, as P0-S10-T1).
//   node scripts/helper-audit.ts   (needs npm run dist:mac; prints aggregates, exits 1 on any attempt or failed case)
// V1D-T05b (decision E): on Linux there is no Seatbelt. Both layers run every command under test/e2e/trace-launch.sh (strace with its
// TCP/UDP/DNS canary): attempts are the trace's findings, missing or incomplete trace evidence fails the case (the "trace" layer replaces
// "seatbelt"; --network none replaces the log-only profile, so the recorder still sees an attempt that cannot leave). Nothing is killed on
// Linux. enospc is not run on Linux (a full volume needs root; ENOSPC handling is covered there by unit and integration fault injection,
// as L05a-F2). Linux: scripts/linux/run.sh audit helper-audit.
import { spawn } from 'node:child_process';
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { deployShim } from '../src/service/adapters/claude/setup.ts';
import { notifyArgv } from '../src/service/integrations/notify.ts';
import { teeCommand } from '../src/forwarder/statusline-tee.ts';
import { createGrant, liveAnswer, mcpVerifier, updateGrant } from '../src/service/mcp-grants.ts';
import { addRegistration, openRegistry } from '../src/service/receivers/registrations.ts';
import { createReportIntake } from '../src/service/receivers/report.ts';
import { startSocketServer } from '../src/service/receivers/socket.ts';
import { hookStore } from '../test/helpers/hook-store.ts';
import { fault, full, overflowLines, ownSpool, spoolLines, type Undo } from '../test/perf/m16.ts';
import { HELPERS } from '../test/e2e/release.ts';
import { controlSeen, describeFindings, TRACE_LAUNCH, tracedExit, traceEnv, traceProblems, type Destination } from '../test/e2e/trace.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const LINUX = process.platform === 'linux';
const RESOURCES = HELPERS;
// the SEAs' runtime (build-forwarder.sh; on Linux the image's official Node, XAIBO_SEA_NODE)
const SEA_NODE = process.env['XAIBO_SEA_NODE'] ?? path.join(REPO, '.cache', 'node-official', 'node-v26.10.0-darwin-arm64', 'bin', 'node');
type Layer = 'seatbelt' | 'trace' | 'channel';
const OUTER: Layer = LINUX ? 'trace' : 'seatbelt';
const PROFILE = path.join(REPO, 'test', 'e2e', 'audit.sb');
const RECORDER = path.join(REPO, 'scripts', 'net-recorder.ts');
const CONTROL = path.join(REPO, 'spikes', 's10', 'control.ts');
const ORIGINAL = "printf 'synthetic status %s' ok";
const ORIGINAL_OUT = 'synthetic status ok';
// XAIBO-PROD-737 (V1B-T06b): the Codex notify wrapper's original notifier (an argv, no shell); it prints the appended notification
const NOTIFY_ORIGINAL = ['/usr/bin/printf', 'synthetic notify %s'];
const NOTE = JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 'audit-thread', 'turn-id': 'audit-turn', cwd: '/tmp/xaibo-fixture/audit' });
const SID = '00000000-0000-4000-8000-0000000f1630';
const HOOK = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: SID, cwd: '/tmp/xaibo-fixture/audit', tool_name: 'Bash', tool_use_id: 'a1' });
const STATUS = JSON.stringify({ session_id: SID, model: { id: 'synthetic-model', display_name: 'Synthetic' }, cost: { total_cost_usd: 0.1 } });
const report = () => JSON.stringify({ v: 1, session_id: SID, producer_id: 'audit-producer', producer_seq: 1, event: 'turn.start', source_ts: '2026-01-01T00:00:00.000Z', payload: {} });
const MALFORMED = 'this is { not json';
// V1C-T03 (XAIBO-PROD-751): the MCP server's handshake, a list and one tool call that opens the store (V1C-T05a: a sessions page with
// an items array, which only the read path after the grant and schema checks produces); malformed = one bad line, answered -32700 and closed with exit 1
const MCP_UP = `${[{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'audit', version: '1' } } },
  { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'sessions', arguments: {} } }].map((m) => JSON.stringify(m)).join('\n')}\n`;
type McpFrame = { id: unknown; error?: { code: number }; result?: { content?: { text: string }[]; isError?: boolean } };
// an items array and (V1C-T06: in mcp/up the audit's socket server answers MCP live reads, so the bundled client really connects under the
// audit) live state available
const mcpRead = (t: unknown): boolean => { try { const b = JSON.parse(String(t)) as { items?: unknown; live?: { available?: unknown } }; return Array.isArray(b.items) && b.live?.available === true; } catch { return false; } };
const mcpFrames = (s: string): McpFrame[] => { try { return s.trim().split('\n').map((l) => JSON.parse(l) as McpFrame); } catch { return []; } };

type Helper = 'hook' | 'report' | 'tee' | 'notify' | 'mcp';
type Mode = 'up' | 'down' | 'hung' | 'enospc' | 'cap' | 'malformed' | 'capture-fail';
const CASES: [Helper, Mode][] = [
  ...(['up', 'down', 'hung', 'enospc', 'cap', 'malformed'] as const).flatMap((m) => [['hook', m], ['report', m]] as [Helper, Mode][]),
  ...(['up', 'down', 'hung', 'capture-fail'] as const).map((m) => ['tee', m] as [Helper, Mode]),
  ...(['up', 'down', 'hung', 'capture-fail'] as const).map((m) => ['notify', m] as [Helper, Mode]),
  ...(['up', 'malformed'] as const).map((m) => ['mcp', m] as [Helper, Mode]),
].filter(([, m]) => !(LINUX && m === 'enospc'));

interface Out { code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; trace?: { evidence: string[]; findings: Destination[] } }
let traces = 0;
/** One command under the audit: macOS sandbox-exec with `profile`; Linux trace-launch.sh, with the trace's evidence and findings. The
 *  program's exit is its strace exit line (review 5); the root /bin/sh's status (128+n for signal n) only cross-checks it. */
async function audited(profile: string, file: string, args: string[], input: string, env: Record<string, string>, scratch: string): Promise<Out> {
  if (!LINUX) return exec('/usr/bin/sandbox-exec', ['-f', profile, file, ...args], input, env);
  const trace = path.join(scratch, `trace-${traces++}.txt`);
  const o = await exec(TRACE_LAUNCH, args, input, { ...env, ...traceEnv(trace, file) });
  const t = traceProblems(trace, { stopped: o.signal !== null });
  const e = tracedExit(trace, o.code, o.signal);
  const evidence = [...t.evidence, ...(e ? [] : ['program exit unknown (no strace exit line, or it disagrees with the shell status)'])];
  // implementation review 9: a clean trace is removed; one with a problem stays in the scratch folder for diagnosis
  if (evidence.length === 0 && t.findings.length === 0) for (const f of [trace, `${trace}.root`, `${trace}.canary`, `${trace}.app`]) rmSync(f, { force: true });
  return { ...o, code: e?.code ?? null, signal: (e?.signal ?? null) as NodeJS.Signals | null, trace: { evidence, findings: t.findings } };
}
function exec(file: string, args: string[], input: string, env: Record<string, string>): Promise<Out> {
  return new Promise((resolve, reject) => {
    const c = spawn(file, args, { env: { PATH: '/usr/bin:/bin', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d: Buffer) => { stdout += d; });
    c.stderr.on('data', (d: Buffer) => { stderr += d; });
    c.stdin.on('error', () => undefined);
    c.on('error', reject);
    c.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
    c.stdin.end(input);
  });
}

/** Recorder lines that are attempts: any HTTP request, or a socket that is neither a Unix socket nor loopback. */
function attempts(file: string): object[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { ch: string; kind?: string; host?: string | null })
    .filter((r) => r.ch !== 'net.client.socket' || (r.kind !== 'Pipe' && !/^(localhost|127\.\d+\.\d+\.\d+|::1)$/.test(r.host ?? '')));
}

async function runCase(helper: Helper, mode: Mode, layer: Layer, logOnly: string, scratch: string) {
  const h = await hookStore();
  const dir = h.dir;
  let envelopes = 0;
  let server: Awaited<ReturnType<typeof startSocketServer>> | null = null;
  let undo: Undo = async () => undefined;
  const record = `${dir}-net.jsonl`;
  try {
    const bin = path.dirname(deployShim(dir, { hook: path.join(RESOURCES, 'xaibo-hook'), forwarder: path.join(RESOURCES, 'xaibo-forwarder'), statusline: path.join(RESOURCES, 'xaibo-statusline'),
      notify: path.join(RESOURCES, 'xaibo-notify') }));
    if (helper === 'mcp') for (const n of ['xaibo-mcp', 'xaibo-mcp-server']) { copyFileSync(path.join(RESOURCES, n), path.join(bin, n)); chmodSync(path.join(bin, n), 0o755); } // as Connect deploys them
    const { registration, token } = addRegistration(dir, { agent: 'claude', profileKey: 'p1' });
    // V1C-T04: the MCP registration's grant record, so the call reaches the store (synthetic scope)
    const mcpId = createGrant(dir, { client: { agent: 'claude', profile: 'p1' } }).id;
    updateGrant(dir, mcpId, 1, { sessions: { profiles: [{ agent: 'claude', profile: 'p1' }], projects: [{ kind: 'repo', key: '/tmp/xaibo-audit/.git' }] }, usage: [], control: false });
    const tokenFile = path.join(dir, 'producer.token');
    writeFileSync(tokenFile, token, { mode: 0o600 });
    writeFileSync(path.join(dir, 'integrations', 'manifest.json'), JSON.stringify({ v: 1, entries: [{ route: 'claude-tee', state: 'applied',
      owned: [{ pointer: '/statusLine/command', value: teeCommand(dir, 'p1'), old: ORIGINAL }] },
      { route: 'codex-notify', state: 'applied', owned: [{ pointer: '/notify', value: notifyArgv(dir, 'p1'), old: NOTIFY_ORIGINAL }] }] }), { mode: 0o600 });
    if (mode === 'up' || mode === 'malformed' || mode === 'capture-fail') {
      const reports = createReportIntake({ db: h.db, writer: h.writer, dataDir: dir });
      server = await startSocketServer({ dataDir: dir, onEnvelope: (e) => { envelopes++; return h.intake.deliver(e); }, reports: { registry: openRegistry(dir), intake: reports },
        ...(helper === 'mcp' ? { mcp: { verify: mcpVerifier(dir).verify, live: liveAnswer(h.db, () => null, Date.now) } } : {}) });
    } else undo = await fault(mode as 'down' | 'hung' | 'enospc' | 'cap', dir);
    const input = helper === 'mcp' ? (mode === 'up' ? MCP_UP : `${MALFORMED}\n`) : mode === 'malformed' || mode === 'capture-fail' ? MALFORMED : helper === 'hook' ? HOOK : helper === 'tee' ? STATUS : report();
    const note = mode === 'capture-fail' ? MALFORMED : NOTE; // notify: the notification is the last argument, stdin is unused
    const args = helper === 'hook' ? ['hook', 'claude', 'p1'] : helper === 'report' ? [registration.id, tokenFile] : helper === 'notify' ? ['p1', note] : helper === 'mcp' ? ['--registration', mcpId] : [dir, 'p1'];
    // Commands of this case. Seatbelt: the shim as agents run it; for hooks also the forwarder directly, because the hook
    // shim runs it without exec and exits 0, so a kill of the forwarder would be invisible through the shim (review H1).
    const commands: [string, string[], Record<string, string>][] = layer !== 'channel'
      ? [[path.join(bin, helper === 'hook' ? 'xaibo-hook' : helper === 'report' ? 'xaibo-report' : helper === 'notify' ? 'xaibo-notify' : helper === 'mcp' ? 'xaibo-mcp' : 'xaibo-statusline'), args, {}],
        ...(helper === 'hook' ? [[path.join(bin, 'xaibo-forwarder'), args, { XAIBO_DATA_DIR: dir }] as [string, string[], Record<string, string>]] : [])]
      : [[SEA_NODE, ['--import', RECORDER, helper === 'mcp' ? path.join(REPO, 'src', 'mcp', 'main.ts') : path.join(REPO, 'src', 'forwarder', helper === 'tee' ? 'statusline-tee.ts' : 'forwarder.ts'),
        ...(helper === 'report' ? ['report'] : helper === 'notify' ? ['notify'] : []), ...args], { XAIBO_DATA_DIR: dir, XAIBO_NET_RECORD: record }]];
    const runAll = async () => {
      const outs: Out[] = [];
      for (const [file, a, env] of commands) outs.push(await audited(layer === 'channel' ? logOnly : PROFILE, file, a, input, env, scratch));
      await new Promise((r) => setTimeout(r, 200)); // a commit in flight lands
      return outs;
    };
    // enospc (review M2): with 64 KiB freed on the same volume the same commands must spool, proving they reach the
    // spool there; then the volume is refilled to the byte and the measured runs must spool nothing.
    let controlSpooled: number | null = null;
    if (mode === 'enospc') {
      const fill = path.join(dir, 'spool', 'fill.bin');
      truncateSync(fill, Math.max(0, statSync(fill).size - 64 * 1024));
      const s0 = spoolLines(dir);
      await runAll();
      controlSpooled = spoolLines(dir) - s0;
      if (!full(path.join(dir, 'spool'))) throw new Error('could not refill the volume');
      // the control's day file has slack in its last block that an append can use without a new allocation: pad it
      for (const f of readdirSync(path.join(dir, 'spool')).filter((x) => x.endsWith('.jsonl'))) {
        const fd = openSync(path.join(dir, 'spool', f), 'a');
        try { for (;;) writeSync(fd, Buffer.alloc(1)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOSPC') throw e; } finally { closeSync(fd); }
      }
    }
    const before = { spooled: spoolLines(dir), overflow: overflowLines(dir) };
    const outs = await runAll();
    const n = commands.length;

    const spooled = spoolLines(dir) - before.spooled;
    const overflow = overflowLines(dir) - before.overflow;
    const reportRows = Number((h.db.prepare('SELECT count(*) AS n FROM report_delivery').get() as { n: number }).n);
    const hookRows = Number((h.db.prepare('SELECT count(*) AS n FROM hook_delivery').get() as { n: number }).n);
    const stillFull = mode === 'enospc' ? controlSpooled === n && ownSpool(dir) && full(path.join(dir, 'spool')) && spooled === 0 : null;
    const codeLine = (s: string) => outs.every((o) => o.stderr === `xaibo-report: ${s}\n`);
    // What proves the path ran, per helper and mode. tee/down has nothing to observe beyond the mirrored output (no
    // socket, so no attempt is possible); tee/capture-fail proves the original still works when the capture fails.
    const expected: Record<Helper, Partial<Record<Mode, boolean>>> = {
      hook: { up: hookRows === n, malformed: hookRows === n, down: spooled === n, hung: spooled === n, enospc: stillFull === true, cap: spooled === 0 && overflow === n },
      report: { up: reportRows === n, down: spooled === n, hung: spooled === n, enospc: stillFull === true && codeLine('spool'),
        cap: spooled === 0 && overflow === n && codeLine('spool'), malformed: codeLine('malformed') },
      tee: { up: envelopes === n, down: true, hung: (undo.connections?.() ?? 0) >= n, 'capture-fail': envelopes === 0 },
      notify: { up: envelopes === n, down: true, hung: (undo.connections?.() ?? 0) >= n, 'capture-fail': envelopes === 0 },
      mcp: {
        up: outs.every((o) => { const f = mcpFrames(o.stdout); const t = f[2]?.result?.content?.[0]?.text; return f.map((x) => x.id).join() === '1,2,3' && f[2]?.result?.isError === undefined && mcpRead(t); }),
        malformed: outs.every((o) => { const f = mcpFrames(o.stdout); return f.length === 1 && f[0]!.error?.code === -32700; }),
      },
    };
    const codeCase = helper === 'report' && (mode === 'enospc' || mode === 'cap' || mode === 'malformed');
    const found = layer === 'channel' ? attempts(record) : [];
    const traced = outs.flatMap((o) => o.trace?.findings ?? []);
    const fails = outs.flatMap((out, i) => [
      ...(out.trace?.evidence ?? []).map((e) => `run ${i} trace: ${e}`),
      out.signal && `run ${i} killed (${out.signal})`, out.code !== (codeCase ? 2 : helper === 'mcp' && mode === 'malformed' ? 1 : 0) && `run ${i} exit ${out.code}`,
      (helper === 'mcp' ? false : helper === 'tee' ? out.stdout !== ORIGINAL_OUT : helper === 'notify' ? out.stdout !== `synthetic notify ${note}` : out.stdout !== '') && `run ${i} stdout`, !codeCase && out.stderr !== '' && `run ${i} stderr`,
    ]).concat([!expected[helper][mode] && 'path not proven to run', found.length > 0 && `${found.length} recorded attempts`,
      traced.length > 0 && `${traced.length} traced attempts (${describeFindings(traced)})`]).filter(Boolean) as string[];
    return { helper, mode, layer, fails, attempts: outs.filter((o) => o.signal === 'SIGKILL').length + found.length + traced.length };
  } finally {
    try { await server?.close(); } finally {
      try { await undo(); } finally {
        h.db.close();
        rmSync(dir, { recursive: true, force: true });
        rmSync(record, { force: true });
      }
    }
  }
}

/** Positive controls: an attempt by the SEA's Node runtime is killed by the profile (Linux: seen in the findings of a clean trace,
 *  controlSeen), and recorded by the recorder. */
async function controls(logOnly: string, scratch: string) {
  const res: Record<string, boolean> = {};
  for (const kind of ['tcp', 'dns']) {
    const k = await audited(PROFILE, SEA_NODE, [CONTROL, kind], '', {}, scratch);
    res[`${OUTER}-${kind}`] = !LINUX ? k.signal === 'SIGKILL' : k.trace!.evidence.length === 0 && controlSeen(k.trace!.findings, kind as 'tcp' | 'dns');
  }
  const record = path.join(scratch, 'control-net.jsonl');
  rmSync(record, { force: true }); // review M4: a stale line from an earlier run must not satisfy the control
  await audited(logOnly, SEA_NODE, ['--import', RECORDER, CONTROL, 'tcp'], '', { XAIBO_NET_RECORD: record }, scratch);
  res['channel-tcp'] = attempts(record).length > 0;
  return res;
}

for (const f of [SEA_NODE, path.join(RESOURCES, 'xaibo-forwarder'), path.join(RESOURCES, 'xaibo-statusline'), path.join(RESOURCES, 'xaibo-notify'),
  path.join(RESOURCES, 'xaibo-mcp'), path.join(RESOURCES, 'xaibo-mcp-server')]) {
  if (!existsSync(f)) throw new Error(`missing ${path.relative(REPO, f)} (${LINUX ? 'npm run dist:linux; XAIBO_SEA_NODE' : 'npm run dist:mac; official Node in .cache'})`);
}
const scratch = path.join(REPO, '.cache', 'helper-audit');
mkdirSync(scratch, { recursive: true });
const logOnly = path.join(scratch, 'audit-log-only.sb');
writeFileSync(logOnly, readFileSync(PROFILE, 'utf8').replaceAll(' (with send-signal SIGKILL)', ''));
const ctl = await controls(logOnly, scratch);
const results = [];
for (const [helper, mode] of CASES) for (const layer of [OUTER, 'channel'] as const) results.push(await runCase(helper, mode, layer, logOnly, scratch));
const failed = results.filter((r) => r.fails.length);
const summary = {
  audit: 'helper-attempts', platform: process.platform, cases: results.length,
  // review 11: never a full pass by its look: the cases not run on Linux by name, of the 44 planned
  ...(LINUX ? { planned: results.length + 4, notRun: ['hook/enospc/trace', 'hook/enospc/channel', 'report/enospc/trace', 'report/enospc/channel'],
    notRunReason: 'a full volume needs root on Linux; ENOSPC handling covered by unit and integration fault injection (L05a-F2)' } : {}), attempts: results.reduce((n, r) => n + r.attempts, 0), controls: ctl,
  failed: failed.map((r) => `${r.helper}/${r.mode}/${r.layer}: ${r.fails.join(', ')}`),
  pass: failed.length === 0 && Object.values(ctl).every(Boolean),
};
writeFileSync(path.join(scratch, `result-${Date.now()}.json`), JSON.stringify({ ...summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
process.exitCode = summary.pass ? 0 : 1;
