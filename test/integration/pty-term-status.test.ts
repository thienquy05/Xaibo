// V1A-T11 (S-40, FR-55, EC-112, US-24; design .handoff v1a-t11 incl. review fixes H2, M1, M2, L6): terminal program status end to
// end in one process: the real node-pty host scans output into the per-handle terminal status, whose messages are parsed as service
// commands and applied to the service facets. /bin/sh -c printf is the synthetic program (synthetic sequences only); one named case
// per EC-112 item. node-pty spawning and /bin/ps are denied inside the macOS command sandbox and node-pty has no Linux prebuild, so
// these skip there with the reason. Real-agent checks are S15 (owner-started), out of scope.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pty from 'node-pty';
import { createPtyHost, nodePtySpawn, psSnapshot, queuedBytes } from '../../src/main/pty/host.ts';
import { ptyEnv } from '../../src/main/pty/env.ts';
import { createTermStatus, PROBE_REPLY } from '../../src/main/pty/osc7501.ts';
import { createTerminalFacets, terminalAllowed, terminalEvidence, withTerminal } from '../../src/service/status/terminal.ts';
import { parseServiceCommand, type LiveStatus, type ServiceCommand } from '../../src/shared/ipc.ts';
import { openStore } from '../../src/service/store/db.ts';
import { createEngine } from '../../src/service/status/engine.ts';
import { hookObs, SID, T0 } from '../helpers/status.ts';
import { tempDir } from '../helpers/tmp.ts';

function available(): string | false {
  if (process.platform !== 'darwin') return 'node-pty 1.1.0 ships no Linux prebuild';
  try { const p = pty.spawn('/usr/bin/true', [], { cols: 20, rows: 5, env: { PATH: '/usr/bin:/bin' } }); p.kill(); } catch { return 'PTY spawn denied here (command sandbox)'; }
  try { execFileSync('/bin/ps', ['-p', String(process.pid)], { stdio: 'ignore' }); } catch { return '/bin/ps denied here (command sandbox)'; }
  return false;
}
const skip = available();
const home = skip ? '' : tempDir('xaibo-term-home-');
const env = () => { const r = ptyEnv({ trusted: { PATH: '/usr/bin:/bin', HOME: home, LANG: 'en_US.UTF-8' }, envKeys: [], profile: { default: true } }); if (!r.ok) throw new Error('env'); return r.env; };
type Cmd = Extract<ServiceCommand, { type: 'terminalStatus' }>;
const KA = { agent: 'claude', profile: 'p1', sid: SID };
const KB = { agent: 'claude', profile: 'p1', sid: '00000000-0000-4000-8000-0000000f1301' };
/** A printf of one OSC 7501 report for sh (octal escapes). */
const rep = (body: string) => `printf '\\033]7501;${body}\\007'`;
const RIS = "printf '\\033c'";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(f: () => boolean, what: string, ms = 10_000) { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timeout: ' + what); await sleep(25); } }

function rig() {
  const sent: Cmd[] = [];
  const facets = createTerminalFacets();
  const term = createTermStatus({
    send: (m) => { const c = parseServiceCommand(m); assert.ok(c && c.type === 'terminalStatus', 'main sends only well-formed commands'); sent.push(c); facets.apply(c); },
    now: Date.now,
    mono: () => performance.now(),
  });
  const host = createPtyHost({ spawn: nodePtySpawn, ps: psSnapshot, kill: (p, s) => { try { process.kill(p, s); return true; } catch { return false; } }, uuid: () => crypto.randomUUID(),
    sleep, inputAllowed: () => true, pending: queuedBytes, term });
  const run = (script: string, key: typeof KA | null = KA, answerProbe = false) => {
    const r = host.start({ file: '/bin/sh', args: ['-c', script], cwd: home, env: env(), cols: 80, rows: 24, ...(answerProbe ? { answerProbe } : {}) });
    if (!r.ok) throw new Error('start ' + r.reason);
    let exited = false;
    host.subscribe((m) => { if (m.handle === r.handle && 'exit' in m) exited = true; });
    if (key) assert.equal(term.bind(r.handle, key), true);
    return { handle: r.handle, exited: () => exited };
  };
  const get = (k: typeof KA) => facets.get(k.agent, k.profile, k.sid);
  return { host, term, facets, sent, run, get };
}
const derive = (f: ReturnType<ReturnType<typeof rig>['get']>) => withTerminal(null, f, { evidence: false, allowed: true });

test('EC-112 oversized and malformed reports are dropped; the next valid report still lands', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  r.run([rep('state=working:x=' + 'a'.repeat(5000)), `printf '\\033]7501;state=wo\\001rking\\007'`, rep('state=idle'), 'sleep 1'].join('; '));
  await until(() => r.get(KA)?.state === 'idle', 'valid report');
  assert.equal(r.sent.some((m) => m.state === 'working'), false, 'neither dropped sequence reached the service');
  const c = r.term.counters();
  assert.ok(c.osc7501Dropped.oversize >= 1 && c.osc7501Dropped.malformed >= 1);
  await r.host.endAll();
});

test('EC-112 a descendant of the PTY program reports: heuristic and unattributable, never a lifecycle by default (review H2)', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  r.run(`/bin/sh -c "${rep('state=blocked:kind=permission')}"; sleep 1`);
  await until(() => r.get(KA)?.state === 'blocked', 'descendant report');
  const f = r.get(KA);
  assert.equal(withTerminal(null, f, { evidence: false, allowed: terminalAllowed('claude', null) }), null, 'allowlist empty: facet only');
  assert.equal(derive(f)!.confidence, 'heuristic', 'allowlisted: still only heuristic');
  await r.host.endAll();
});

test('EC-112 a report in an unbound PTY and in another PTY never reaches a bound session', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  r.run(`${rep('state=working')}; sleep 2`);
  const b = r.run(`${rep('state=blocked:kind=permission')}; sleep 2`, null);
  await until(() => r.get(KA)?.state === 'working', 'A bound');
  await sleep(600);
  assert.equal(r.sent.every((m) => m.sid === KA.sid), true, 'unbound PTY B sent nothing');
  assert.equal(r.get(KA)!.state, 'working', 'B never bled into A');
  assert.equal(r.term.bind(b.handle, KB), true);
  await until(() => r.get(KB)?.state === 'blocked', 'B once bound to its own session');
  assert.equal(r.get(KA)!.state, 'working');
  await r.host.endAll();
});

test('EC-112 hook disagreement: a stored hook lifecycle stands; the report is a facet', { skip, timeout: 20_000 }, async () => {
  const dir = tempDir('xaibo-term-store-');
  const { db } = await openStore({ file: join(dir, 'xaibo.db'), backupDir: join(dir, 'b') });
  let now = T0;
  const e = createEngine({ db, now: () => now, settleMs: 4000, log: () => {} });
  e.ingest(hookObs('claude', { hook_event_name: 'UserPromptSubmit', prompt: 'p' }, { at: 0 }));
  e.ingest(hookObs('claude', { hook_event_name: 'Stop' }, { at: 100 }));
  now = T0 + 10_000;
  const s = e.status('claude', 'p1', SID)!;
  const live = { lifecycle: s.lifecycle, confidence: s.confidence, health: s.health, reason: s.reason, outcome: s.outcome, findings: s.findings, since: s.since } as LiveStatus;
  const r = rig();
  r.run(`${rep('state=working')}; sleep 1`);
  await until(() => r.get(KA)?.state === 'working', 'report');
  const out = withTerminal(live, r.get(KA), { evidence: terminalEvidence(db, KA), allowed: true })!;
  assert.deepEqual([out.lifecycle, out.confidence], ['idle', 'confirmed']);
  assert.equal(out.terminal!.state, 'working');
  e.close();
  await r.host.endAll();
});

test('EC-112 silent completed turn: working then silence stays busy·heuristic with the observed time unchanged', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  r.run(`${rep('state=working')}; sleep 3`);
  await until(() => r.get(KA)?.state === 'working', 'report');
  const at = r.get(KA)!.at;
  await sleep(1500);
  assert.equal(r.get(KA)!.at, at, 'silence never refreshes or ends the claim');
  assert.deepEqual([derive(r.get(KA))!.lifecycle, derive(r.get(KA))!.confidence], ['busy', 'heuristic']);
  await r.host.endAll();
});

test('EC-112 unresolved permission wait: waiting·heuristic, no notification, cleared at exit (review M2)', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  const t = r.run(`${rep('state=blocked:kind=permission')}; sleep 1`);
  await until(() => r.get(KA)?.state === 'blocked', 'report');
  const d = derive(r.get(KA))!;
  assert.deepEqual([d.lifecycle, d.confidence, d.since], ['waiting-for-permission', 'heuristic', r.get(KA)!.at]);
  await until(t.exited, 'exit');
  await until(() => r.get(KA) === null, 'cleared at exit');
  await r.host.endAll();
});

test('EC-112 delayed or replayed: attach and re-attach send nothing; a resent old seq is dropped', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  const t = r.run(`${rep('state=working')}; sleep 0.5; ${rep('state=idle')}; sleep 2`);
  await until(() => r.get(KA)?.state === 'idle', 'second report');
  const n = r.sent.length;
  r.host.attach(t.handle);
  r.host.attach(t.handle);
  await sleep(600);
  assert.equal(r.sent.length, n, 'replay is display only');
  assert.equal(r.facets.apply(r.sent[0]!), false, 'a replayed earlier message is stale');
  assert.equal(r.get(KA)!.state, 'idle');
  await r.host.endAll();
});

test('EC-112 exit without done clears the facet', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  const t = r.run(`${rep('state=working')}; sleep 1; exit 0`);
  await until(() => r.get(KA)?.state === 'working', 'report');
  await until(t.exited, 'exit');
  await until(() => r.get(KA) === null, 'cleared');
  await r.host.endAll();
});

test('EC-112 terminal reset (RIS in the same write) clears the facet', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  r.run(`printf '\\033]7501;state=working\\007\\033c'; sleep 1`);
  await until(() => r.term.counters().osc7501Reports >= 1, 'the report was parsed (code review L-6)');
  await sleep(300);
  assert.equal(r.get(KA), null);
  await r.host.endAll();
});

test('review L6: RIS in a separate write from the report clears the facet', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  r.run(`${rep('state=working')}; sleep 0.6; ${RIS}; sleep 2`);
  await until(() => r.get(KA)?.state === 'working', 'report');
  await until(() => r.get(KA) === null, 'reset');
  await r.host.endAll();
});

test('EC-112 a report split across two writes with a pause still parses', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  r.run(`printf '\\033]7501;sta'; sleep 0.4; printf 'te=blocked:kind=question\\007'; sleep 1`);
  await until(() => r.get(KA)?.state === 'blocked', 'joined report');
  assert.equal(r.get(KA)!.kind, 'question');
  await r.host.endAll();
});

test('review L6, M1: a descendant that outlives the PTY program reports after exit: nothing is sent', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  const marker = join(home, `outlived-${crypto.randomUUID()}`);
  const t = r.run(`trap '' HUP; (sleep 1; ${rep('state=working')}; : > '${marker}') & exit 0`); // the child inherits the ignored hangup at fork: no race with the exit
  await until(t.exited, 'exit');
  await until(() => existsSync(marker), 'the descendant ran its report (code review L-6: positive control)');
  await sleep(500);
  assert.equal(r.sent.some((m) => m.state === 'working'), false);
  assert.equal(r.get(KA), null);
  await r.host.endAll();
});

// XAIBO-PROD-706 (V1A D-A-15 Part A; design .handoff/v1a-d15-design.md Part A with its review adoption A-H1): the probe answer through
// a real PTY. The child puts its tty in raw mode (VTIME 0.5 s), prints probes, reads whatever comes back until 0.5 s of silence and
// writes it as hex to a marker file. answerProbe stands for main's launch decision (embed.test.ts covers how it is made).
const REPLY_HEX = Buffer.from(PROBE_REPLY).toString('hex');
const asker = (out: string, o: { echo?: boolean; probes?: number } = {}) =>
  `stty raw ${o.echo ? 'echo -echoctl' : '-echo'} min 0 time 5; i=0; while [ $i -lt ${o.probes ?? 1} ]; do printf '\\033]7501;?\\033\\\\'; i=$((i+1)); done; `
  + `dd bs=1 count=256 2>/dev/null | od -An -tx1 | tr -d ' \\n' > '${out}.tmp'; mv '${out}.tmp' '${out}'`;
const marker = () => join(home, `reply-${crypto.randomUUID()}`);

test('D-A-15 an answering PTY: the child reads back exactly the reply, then its report flows as today', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  const out = marker();
  const t = r.run(`${asker(out)}; ${rep('state=idle')}; sleep 2`, null, true);
  await until(() => existsSync(out), 'the child read what came back');
  assert.equal(readFileSync(out, 'utf8'), REPLY_HEX);
  assert.equal(r.term.bind(t.handle, KA), true);
  await until(() => r.get(KA)?.state === 'idle', 'the report after the answer');
  await r.host.endAll();
});

test('D-A-15 a PTY started without answerProbe (a plain shell) gets no reply within 500 ms', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  const out = marker();
  r.run(`${asker(out)}; sleep 1`, null);
  await until(() => existsSync(out), 'the child read what came back');
  assert.equal(readFileSync(out, 'utf8'), '');
  await r.host.endAll();
});

test('D-A-15 review A-H1: a child that echoes its input gets exactly one reply (the echo is never answered)', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  const out = marker();
  const t = r.run(`${asker(out, { echo: true })}; sleep 1`, null, true);
  await until(() => existsSync(out), 'the child read what came back');
  assert.equal(readFileSync(out, 'utf8'), REPLY_HEX);
  assert.ok(r.host.attach(t.handle)!.data.split(PROBE_REPLY).length - 1 >= 2, 'positive control: the echo reached the scanner as a probe');
  await r.host.endAll();
});

test('D-A-15 review A-H1: a flood of 10 probes gets exactly one reply', { skip, timeout: 20_000 }, async () => {
  const r = rig();
  const out = marker();
  r.run(`${asker(out, { probes: 10 })}; sleep 1`, null, true);
  await until(() => existsSync(out), 'the child read what came back');
  assert.equal(readFileSync(out, 'utf8'), REPLY_HEX);
  await r.host.endAll();
});
