// XAIBO-PROD-670 (V1M-T17c2, owner split D-M-36; plan GM-M6, S part): the M6 attempt audit for the mission processes. Three layers:
//   symbols: the production launcher and containment probe (scripts/build-mission-exec.sh) import no resolver or socket call, except
//     the probe's socket/connect (its one loopback connect to 127.0.0.1 port 9, an agent-side containment control run under the check profile);
//   seatbelt: every unit and integration test file that imports the mission or worktree code (scheduler, dispatch, supervisor, launcher
//     test build over synthetic trees, authority and the M20 harness, loop, verifier and reviewer legs, check runner, worktree engine and
//     git template, integration, report) under test/e2e/audit.sb, which SIGKILLs any process on its first non-loopback or DNS attempt: the
//     run must pass with no failed test and no skip other than the declared nesting limit;
//   channel: the same files under the log-only copy of the profile with scripts/net-recorder.ts preloaded through NODE_OPTIONS into the
//     test-file processes and the Node children that inherit the environment (children spawned with an explicit env, such as the hook
//     shim, do not record; the seatbelt layer still covers them): any HTTP request or a socket that is neither a Unix socket nor loopback
//     counts. A positive control per layer must fire (a node --test file that connects to TEST-NET-1: killed under the profile, recorded
//     and passing under the log-only copy).
// The packaged app with mission state is the other half: node scripts/gate-audit.ts --missions.
// Limits: files whose tests apply the agent-side check profile with a real sandbox-exec skip here (Seatbelt does not nest); they are
// agent containment controls (M21), not Xaibo-process traffic. A killed non-Node grandchild (git, the launcher test build) shows only
// as the failing test that ran it. Real principals and live agents are T17d/T17e.
// Run unsandboxed:   node scripts/mission-audit.ts   (prints aggregates, keeps them under .cache/mission-audit/, exits 1 on any finding)
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '..');
const PROFILE = path.join(REPO, 'test', 'e2e', 'audit.sb');
const RECORDER = path.join(REPO, 'scripts', 'net-recorder.ts');
const scratch = path.join(REPO, '.cache', 'mission-audit');
mkdirSync(scratch, { recursive: true });
const logOnly = path.join(scratch, 'audit-log-only.sb');
writeFileSync(logOnly, readFileSync(PROFILE, 'utf8').replaceAll(' (with send-signal SIGKILL)', ''));
const control = path.join(scratch, 'control.test.ts');
writeFileSync(control, [
  "import { test } from 'node:test';",
  'import { attempt } from ' + JSON.stringify(path.join(REPO, 'spikes', 's10', 'control.ts')) + ';',
  "import { writeFileSync } from 'node:fs';",
  "test('positive control: one TEST-NET-1 connect', async () => { attempt('tcp'); await new Promise((r) => setTimeout(r, 1000)); writeFileSync(process.env['XAIBO_CONTROL_MARK']!, 'survived'); });", ''].join('\n'));
const mark = path.join(scratch, 'control-survived');
// review 1: chosen by what they import, not by name
const FILES = ['unit', 'integration'].flatMap((d) => (readdirSync(path.join(REPO, 'test', d), { recursive: true }) as string[]).filter((f) => f.endsWith('.test.ts'))
  .map((f) => path.join('test', d, f)).filter((f) => /src\/(main|service)\/(missions|worktrees)\//.test(readFileSync(path.join(REPO, f), 'utf8')))).sort();
const NESTING = 'sandbox-exec cannot nest here'; // the one declared skip reason (agent-side containment controls, M21)

// 1. symbols
const FORBIDDEN = /^_(socket|connectx?|getaddrinfo|getnameinfo|gethostbyname2?|gethostbyaddr|sendto|sendmsg|res_\w+|dns_\w+|nw_\w+|CFSocket\w*|CFStream\w*|SCNetwork\w*|NSURL\w*)$/;
execFileSync('/bin/sh', [path.join(REPO, 'scripts', 'build-mission-exec.sh')], { cwd: REPO, stdio: 'ignore' });
const symbols = Object.fromEntries((['mission-exec', 'mission-probe'] as const).map((b) => {
  const imported = execFileSync('/usr/bin/nm', ['-u', path.join(REPO, '.cache', 'mission-exec', b)], { encoding: 'utf8' }).split('\n').map((s) => s.trim()).filter(Boolean);
  const allowed = b === 'mission-probe' ? ['_socket', '_connect'] : [];
  return [b, { imported: imported.length, network: imported.filter((s) => FORBIDDEN.test(s) && !allowed.includes(s)), allowedSeen: imported.filter((s) => allowed.includes(s)) }];
}));
// the probe's connect target is loopback in source, and it is its only address
const probeSrc = readFileSync(path.join(REPO, 'src', 'native', 'mission-probe.c'), 'utf8');
const probeAddresses = [...probeSrc.matchAll(/inet_pton\([^,]+,\s*"([^"]+)"/g)].map((m) => m[1]);
const probeLoopbackOnly = probeAddresses.length === 1 && probeAddresses[0] === '127.0.0.1' && (probeSrc.match(/\bconnect\(/g) ?? []).length === 1 && !/getaddrinfo|gethostbyname|s_addr\s*=/.test(probeSrc);

// 2./3. test runs
interface Run { code: number | null; signal: string | null; out: string }
function run(profile: string, files: string[], record: string): Promise<Run> {
  rmSync(record, { force: true }); // a stale line from an earlier run must not satisfy a control or count as an attempt
  rmSync(mark, { force: true });
  return new Promise((resolve, reject) => {
    const c = spawn('/usr/bin/sandbox-exec', ['-f', profile, process.execPath, '--import', './test/helpers/tmp-root.ts', '--test', ...files], {
      cwd: REPO, env: { ...process.env, NODE_OPTIONS: '--import ' + RECORDER, XAIBO_NET_RECORD: record, XAIBO_CONTROL_MARK: mark }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d: Buffer) => { out += d; });
    c.stderr.on('data', (d: Buffer) => { out += d; });
    c.on('error', reject);
    c.on('close', (code, signal) => resolve({ code, signal, out }));
  });
}
/** Recorder lines that are attempts (as scripts/helper-audit.ts): any HTTP request, or a socket that is neither Unix nor loopback. */
function attempts(file: string): object[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { ch: string; kind?: string; host?: string | null })
    .filter((r) => r.ch !== 'net.client.socket' || (r.kind !== 'Pipe' && !/^(localhost|127\.\d+\.\d+\.\d+|::1)$/.test(r.host ?? '')));
}
const tally = (out: string) => Object.fromEntries(['tests', 'pass', 'fail', 'cancelled', 'skipped'].map((k) => [k, Number(new RegExp('^ℹ ' + k + ' (\\d+)$', 'm').exec(out)?.[1] ?? NaN)]));
const skippedLines = (out: string) => out.split('\n').filter((l) => /^\s*﹣ /.test(l));
const skippedNames = (out: string) => skippedLines(out).map((l) => l.replace(/^\s*﹣ /, '').replace(/ \([\d.]+ms\).*$/, '').slice(0, 120));

// review 5: the kill must show (the control's process never reaches its marker write), and the same file passes, writes it and records
// under the log-only copy
const controls = {
  seatbelt: await (async () => { const r = await run(PROFILE, [control], path.join(scratch, 'control-kill.jsonl')); return r.code !== 0 && !existsSync(mark); })(),
  channel: await (async () => { const rec = path.join(scratch, 'control-net.jsonl'); const r = await run(logOnly, [control], rec); return r.code === 0 && existsSync(mark) && attempts(rec).length > 0; })(),
};
const layers: Record<string, unknown> = {};
const fails: string[] = [];
for (const [name, profile] of [['seatbelt', PROFILE], ['channel', logOnly]] as const) {
  const rec = path.join(scratch, name + '-net.jsonl');
  const r = await run(profile, FILES, rec);
  const t = tally(r.out);
  const found = attempts(rec).length; // the seatbelt layer can record too, when an attempt's line lands before its kill
  layers[name] = { exit: r.code, signal: r.signal, ...t, attempts: found, skippedTests: skippedNames(r.out) };
  if (r.code !== 0 || r.signal || t['fail'] !== 0 || t['cancelled'] !== 0 || !(t['pass']! > 0)) fails.push(name + ': exit ' + r.code + ' signal ' + r.signal + ' fail ' + t['fail'] + ' cancelled ' + t['cancelled']);
  if (found) fails.push(name + ': ' + found + ' recorded attempts');
  const undeclared = skippedLines(r.out).filter((l) => !l.includes(NESTING)).length; // review 2: a skipped path is not an audited path
  if (undeclared) fails.push(name + ': ' + undeclared + ' skips other than the nesting limit');
  writeFileSync(path.join(scratch, name + '-output.txt'), r.out);
}
for (const [b, s] of Object.entries(symbols)) if (s.network.length) fails.push(b + ' imports ' + s.network.join(', '));
if (!probeLoopbackOnly) fails.push('mission-probe connects to something other than the IPv4 loopback');
for (const [k, v] of Object.entries(controls)) if (!v) fails.push('control ' + k + ' did not fire');
const summary = { audit: 'mission-attempts', files: FILES.length, symbols, probeAddresses, controls, layers, fails, pass: fails.length === 0 };
writeFileSync(path.join(scratch, 'result-' + Date.now() + '.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
process.exitCode = summary.pass ? 0 : 1;
