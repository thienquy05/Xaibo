// XAIBO V1A-T05 (EC-68, S-22; plan V1A-T05 test first (I); design .handoff/v1a-t05-design.md "Tests" and adopted review fixes):
// Codex app-server control end to end with a scripted fake app-server process (scenarios from the pinned 0.160.0 schema). Main's
// control spawns the granted `codex` (the fake) with hold(), records its identity with ps, drives the handshake and the owner's
// actions; its service commands feed the T04 engine and control registry as the service does. Temp HOME, cwd and data dir only;
// the fake records what it received in its own temp cwd.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createOwnedControl } from '../../../src/main/appserver/control.ts';
import { fingerprint, grantLaunch } from '../../../src/main/launch/grants.ts';
import { exactVersion } from '../../../src/main/launch/version.ts';
import { psSnapshot } from '../../../src/main/pty/host.ts';
import { ALLOWED_METHODS } from '../../../src/service/adapters/codex/appserver/rpc.ts';
import { hold } from '../../../src/service/spawn.ts';
import { openStore } from '../../../src/service/store/db.ts';
import { createControl } from '../../../src/service/status/control.ts';
import { createEngine } from '../../../src/service/status/engine.ts';
import { applyOwned } from '../../../src/service/status/owned.ts';
import { IPC_VERSION, parseServiceCommand, type ResumeTarget } from '../../../src/shared/ipc.ts';
import { FORK, loadScenario, writeFakeCodex } from '../../fixtures/fake-codex-appserver.ts';
import { canaries } from '../../helpers/canary.ts';
import { tempDir } from '../../helpers/tmp.ts';

type Any = Record<string, any>; // untyped until the modules land: these tests are their spec
const TID = '00000000-0000-4000-8000-0000000a5e01';
const VISIBILITY = 'Codex Desktop / VS Code visibility not verified for this thread';
const C = canaries();
const kill = (pid: number, signal: 'SIGHUP' | 'SIGKILL') => { try { process.kill(pid, signal); return true; } catch { return false; } };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(f: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error('condition not reached'); await new Promise((r) => setTimeout(r, 10)); }
}

/** The service side: what it does with main's owned and control commands (T04 engine and control registry, a temp store). */
async function service() {
  const dir = tempDir('xaibo-appserver-svc-');
  const { db } = await openStore({ file: join(dir, 'xaibo.db'), backupDir: join(dir, 'b') });
  let skew = 0, e!: ReturnType<typeof createEngine>;
  const now = () => Date.now() + skew;
  const control = createControl({ onEnd: (gen, k) => e.ingest({ source: 'owned', agent: k.agent, profile: k.profile, sessionId: k.sessionId, gen, seq: Number.MAX_SAFE_INTEGER, evs: [{ k: 'channel.lost', gen }], receivedTs: now() }) });
  e = createEngine({ db, now, settleMs: 4000, log: () => {}, control });
  const commands: Any[] = [], seen: string[] = [];
  const publish = (cmd: Any) => {
    commands.push(structuredClone(cmd));
    const parsed = parseServiceCommand(JSON.parse(JSON.stringify(cmd)));
    if (!parsed) return false;
    const r = applyOwned(parsed, { control, engine: e, now });
    const s = e.status('codex', 'p1', TID);
    if (s) seen.push(s.reason ?? s.lifecycle);
    return r !== false;
  };
  return { db, publish, commands, seen, control, status: () => e.status('codex', 'p1', TID), skip: (ms: number) => { skew += ms; } };
}

/** D-A-15 C: the stored session main re-reads before a resume or fork (session 7 = TID, a Codex cli session, not live). */
const SESSION = 7;
const stored = (cwd: string): ResumeTarget => ({ agent: 'codex', profileId: 'p1', nativeId: TID, cwd, resume: { args: ['resume', '{id}'] }, fork: { disabled: 'Fork not verified for this agent' },
  vscode: 'Open in VS Code is available for Claude Code sessions only', liveness: 'not-live', appserver: true, acp: false });

/** exact: what the fake's own bytes print for --version (C-M1: read by the real exactVersion with the launch environment). */
async function world(scenario: string, o: { subst?: Record<string, string>; version?: string; limits?: Record<string, number>; exact?: string } = {}) {
  const base = realpathSync.native(tempDir('xaibo-appserver-it-'));
  const bin = join(base, 'bin'), cwd = join(base, 'work'), home = join(base, 'home'), dataDir = join(base, 'data');
  for (const d of [bin, cwd, home]) mkdirSync(d);
  const exe = writeFakeCodex(bin, o.exact);
  writeFileSync(join(cwd, 'scenario.json'), JSON.stringify(loadScenario(scenario, o.subst)));
  await grantLaunch(dataDir, 'codex-appserver', { exe, template: ['app-server'], envKeys: [] }, 'bundled', await fingerprint(exe), Date.now());
  const svc = await service();
  const logs: unknown[] = [], pushes: unknown[] = [];
  const c = createOwnedControl({
    dataDir,
    trusted: { PATH: '/usr/bin:/bin', HOME: home, LANG: 'C', OPENAI_API_KEY: C['secret-generic']!, ANTHROPIC_API_KEY: C['secret-anthropic']!, XAIBO_EGRESS_CANARY: C['secret-github']!,
      NODE_OPTIONS: '--require /tmp/xaibo-fixture/x.js', CODEX_HOME: '/tmp/xaibo-fixture/not-passed' },
    codex: () => ({ executable: exe, version: o.version ?? '0.160.0', names: ['codex'] }),
    spawn: hold,
    ps: psSnapshot,
    kill,
    sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
    uuid: randomUUID,
    now: () => performance.now(),
    publish: svc.publish,
    push: (list: unknown) => { pushes.push(structuredClone(list)); },
    log: (event: string, fields?: unknown) => { logs.push([event, fields]); },
    confirm: async () => true,
    ...(o.limits ? { limits: o.limits } : {}),
    exactVersion,
    target: async (session: number) => (session === SESSION ? stored(cwd) : null),
    locked: (session: number, native?: Any) => c.controlled(session, native as never),
    worktreeBlocked: async () => false,
  });
  const file = (f: string) => { try { return readFileSync(join(cwd, f), 'utf8'); } catch { return ''; } };
  const received = (): Any[] => file('fake-appserver.log').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Any);
  const token = (from?: Any) => c.issue({ window: 1, profile: 'p1', profileLabel: 'Default', cwd, envKeys: [], ...(from ? { from: from as never } : {}) });
  const entry = (h: string): Any | undefined => c.list().find((x: Any) => x.handle === h);
  return { c, svc, cwd, logs, pushes, received, file, token, entry };
}
type World = Awaited<ReturnType<typeof world>>;
async function started(w: World): Promise<string> {
  const r: Any = await w.c.op(1, { op: 'start', launchToken: w.token() });
  assert.equal(r.status, 'started', JSON.stringify(r));
  await until(() => w.entry(r.handle)?.state === 'controlled');
  return r.handle;
}
async function card(w: World, h: string): Promise<Any> {
  await until(() => (w.entry(h)?.requests.filter((x: Any) => !x.outcome).length ?? 0) > 0);
  await new Promise((r) => setTimeout(r, 350)); // review L9: never answered within 300 ms of its push
  return w.entry(h)!.requests.find((x: Any) => !x.outcome);
}
const replyTo = (w: World, id: string | number) => w.received().find((m) => m.id === id && !('method' in m));

test('start a thread; active then waitingOnApproval; the card appears; the owner approves; the fake receives accept; Finishing… settles', { timeout: 30_000 }, async (t) => {
  const w = await world('approval');
  t.after(() => w.c.endAll());
  const h = await started(w);
  assert.deepEqual(await w.c.op(1, { op: 'prompt', handle: h, text: 'Run the listing' }), { status: 'sent' });
  const c = await card(w, h);
  assert.deepEqual([c.action, c.choices.map((x: Any) => x.label)], ['command', ['Allow once', 'Deny']]);
  await until(() => w.svc.status()?.lifecycle === 'waiting-for-permission');
  assert.deepEqual(await w.c.op(1, { op: 'respond', handle: h, card: c.card, choice: 'accept' }), { status: 'sent' });
  await until(() => replyTo(w, 0) !== undefined);
  assert.deepEqual(replyTo(w, 0), { id: 0, result: { decision: 'accept' } });
  await until(() => w.svc.status()?.reason === 'Finishing…' || w.svc.status()?.lifecycle === 'idle');
  const seen = w.svc.seen, busy = seen.indexOf('busy'), waiting = seen.indexOf('waiting-for-permission');
  assert.ok(busy >= 0 && waiting > busy && seen.lastIndexOf('Finishing…') > waiting, JSON.stringify(seen));
  w.svc.skip(5000);
  assert.deepEqual([w.svc.status()!.lifecycle, w.svc.status()!.reason], ['idle', null], 'settled after the turn-settle interval');
  await until(() => w.entry(h)!.requests[0]?.outcome === 'sent');
});

test('EC-68: the Owned controls entry always states the Desktop / VS Code visibility limit', { timeout: 30_000 }, async (t) => {
  const w = await world('approval');
  t.after(() => w.c.endAll());
  const h = await started(w);
  assert.equal(w.entry(h)!.visibility, VISIBILITY);
});

test('EC-68: a Codex version other than 0.160.0 disables Agent protocol with its reason and starts nothing', { timeout: 30_000 }, async () => {
  const w = await world('approval', { version: '0.161.0' });
  assert.equal(w.c.available(), 'Codex app-server not verified for 0.161.0');
  assert.deepEqual(await w.c.op(1, { op: 'start', launchToken: w.token() }), { status: 'refused', reason: 'version' });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(w.file('fake-appserver.argv'), '', 'the fake never ran');
});

test('review M3: every method the fake received is allowlisted; unsupported server requests got -32601, never a result', { timeout: 30_000 }, async (t) => {
  const w = await world('unsupported');
  t.after(() => w.c.endAll());
  const h = await started(w);
  await w.c.op(1, { op: 'prompt', handle: h, text: 'hello' });
  await until(() => [10, 11, 12, 13, 14, 15].every((id) => replyTo(w, id) !== undefined));
  const requests = w.received().filter((m) => typeof m.method === 'string' && m.id !== undefined).map((m) => m.method as string);
  for (const m of requests) assert.equal(ALLOWED_METHODS.has(m), true, m);
  assert.deepEqual(w.received().filter((m) => typeof m.method === 'string' && m.id === undefined).map((m) => m.method), ['initialized']);
  for (const id of [10, 11, 12, 13, 14, 15]) {
    const r = replyTo(w, id)!;
    assert.equal('result' in r, false);
    assert.equal(r.error.code, -32601);
  }
  assert.deepEqual(JSON.parse(w.file('fake-appserver.argv')), ['app-server']);
});

test('an oversized frame is dropped whole: "A request could not be shown (too large)", the channel stays controlled, Interrupt works (review M5)', { timeout: 30_000 }, async (t) => {
  const w = await world('oversize');
  t.after(() => w.c.endAll());
  const h = await started(w);
  await w.c.op(1, { op: 'prompt', handle: h, text: 'hello' });
  await until(() => w.entry(h)?.notice === 'A request could not be shown (too large)');
  assert.deepEqual([w.entry(h)!.state, w.entry(h)!.requests], ['controlled', []]);
  assert.deepEqual(await w.c.op(1, { op: 'interrupt', handle: h }), { status: 'requested' });
  await until(() => w.received().some((m) => m.method === 'turn/interrupt'));
});

test('review M5: a protocol flood tears the channel down, fail closed', { timeout: 30_000 }, async (t) => {
  const w = await world('flood', { limits: { floodBytes: 64 * 1024, floodWindowMs: 10_000 } });
  t.after(() => w.c.endAll());
  const h = await started(w);
  await w.c.op(1, { op: 'prompt', handle: h, text: 'hello' });
  await until(() => w.entry(h)?.state !== 'controlled');
  assert.ok(JSON.stringify(w.entry(h)).includes('protocol flood'));
  assert.equal(w.svc.commands.filter((x) => x.type === 'control').at(-1)!.live, false);
});

test('process exit: pending cards disconnected, control lost, session.end evidence (§6.3 owned process exit)', { timeout: 30_000 }, async (t) => {
  const w = await world('exit');
  t.after(() => w.c.endAll());
  const h = await started(w);
  await w.c.op(1, { op: 'prompt', handle: h, text: 'hello' });
  await until(() => w.entry(h)?.state !== 'controlled');
  await until(() => (w.entry(h)?.requests.length ?? 0) > 0 && w.entry(h)!.requests.every((x: Any) => x.outcome === 'disconnected'));
  assert.equal(w.svc.control.evidence({ agent: 'codex', profile: 'p1', sessionId: TID })?.live ?? false, false, 'control lost');
  assert.ok(w.svc.commands.some((x) => x.type === 'owned' && x.evs.some((e: Any) => e.k === 'session.end')));
  assert.equal(w.svc.status()!.lifecycle, 'ended');
});

test('End: a background child of the fake is gone afterwards', { timeout: 30_000 }, async (t) => {
  const w = await world('child');
  t.after(() => w.c.endAll()); // GA-5 i3
  const h = await started(w);
  await until(() => w.file('fake-appserver.child') !== '');
  const child = Number(w.file('fake-appserver.child'));
  assert.equal(alive(child), true);
  assert.deepEqual(await w.c.op(1, { op: 'end', handle: h }), { status: 'ended' });
  await until(() => !alive(child), 5000);
});

test('the fake\'s environment carries no canary key: no credential, loader or Xaibo variable, no profile root for the default profile', { timeout: 30_000 }, async (t) => {
  const w = await world('approval');
  t.after(() => w.c.endAll());
  await started(w);
  const keys = JSON.parse(w.file('fake-appserver.env')) as string[];
  for (const k of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'XAIBO_EGRESS_CANARY', 'NODE_OPTIONS', 'CODEX_HOME']) assert.equal(keys.includes(k), false, k);
  assert.ok(keys.includes('HOME'));
});

test('H1 e: the permissions reply equals the profile the card displayed, never the raw request', { timeout: 30_000 }, async (t) => {
  const w = await world('permissions');
  t.after(() => w.c.endAll());
  const h = await started(w);
  await w.c.op(1, { op: 'prompt', handle: h, text: 'hello' });
  const c = await card(w, h);
  assert.deepEqual(await w.c.op(1, { op: 'respond', handle: h, card: c.card, choice: 'accept' }), { status: 'sent' });
  await until(() => replyTo(w, 'perm-1') !== undefined);
  assert.deepEqual(replyTo(w, 'perm-1'), { id: 'perm-1', result: { permissions: { network: { enabled: true }, fileSystem: { read: null, write: ['/tmp/xaibo-fixture/appserver/out'] } }, scope: 'turn' } });
});

test('egress canaries from the prompt and request text are absent from logs, status_evidence and service commands', { timeout: 30_000 }, async (t) => {
  const prompt = C['secret-bearer']!, command = C['secret-jwt']!, reason = C['secret-userinfo']!;
  const w = await world('approval', { subst: { COMMAND: command, REASON: reason } });
  t.after(() => w.c.endAll());
  const h = await started(w);
  await w.c.op(1, { op: 'prompt', handle: h, text: prompt });
  const c = await card(w, h);
  assert.ok(JSON.stringify(c).includes(command), 'the owner sees it on the card');
  await w.c.op(1, { op: 'respond', handle: h, card: c.card, choice: 'accept' });
  await until(() => w.svc.status()?.reason === 'Finishing…' || w.svc.status()?.lifecycle === 'idle');
  const evidence = (w.svc.db.prepare('SELECT ev FROM status_evidence').all() as { ev: string }[]).map((r) => r.ev).join('\n');
  for (const [where, text] of [['logs', JSON.stringify(w.logs)], ['status_evidence', evidence], ['service commands', JSON.stringify(w.svc.commands)]] as const)
    for (const s of [prompt, command, reason]) assert.equal(text.includes(s), false, `${where}`);
});

test('review M1: Held.kill signals the direct child through its handle', { timeout: 10_000 }, async () => {
  const done = new Promise<[number | null, string | null]>((resolve) => {
    const held = hold(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env: { ELECTRON_RUN_AS_NODE: '1' }, onLine: () => {}, onExit: (code, signal) => resolve([code, signal]) });
    setTimeout(() => assert.equal(held.kill('SIGTERM'), true), 100);
  });
  assert.deepEqual(await done, [null, 'SIGTERM']);
});


// ---- security review of the T05 change (2026-12-02): L-1 ----

test('review L-1: hold() reports every byte it reads, including those it drops in a line that never ends', { timeout: 20_000 }, async () => {
  const N = 4 * 1024 * 1024;
  let bytes = 0, overflows = 0;
  await new Promise<void>((resolve) => {
    const o: Parameters<typeof hold>[2] & { onBytes(n: number): void } = {
      env: { ELECTRON_RUN_AS_NODE: '1' }, maxLine: 64 * 1024, onLine: () => {}, onOverflow: () => { overflows++; }, onBytes: (n) => { bytes += n; }, onExit: () => resolve(),
    };
    hold(process.execPath, ['-e', `process.stdout.write('x'.repeat(${N}))`], o);
  });
  assert.ok(overflows >= 1);
  assert.equal(bytes, N, 'the flood budget can count what was dropped');
});

test('review L-1: a never-terminated stream larger than the flood budget trips the flood handling', { timeout: 30_000 }, async (t) => {
  const w = await world('stream', { limits: { floodBytes: 4 * 1024 * 1024, floodWindowMs: 60_000 } });
  t.after(() => w.c.endAll());
  const h = await started(w);
  await w.c.op(1, { op: 'prompt', handle: h, text: 'hello' });
  await until(() => JSON.stringify(w.entry(h) ?? {}).includes('protocol flood'), 15_000);
  assert.notEqual(w.entry(h)?.state, 'controlled');
});


// ---- D-A-15 Part C (XAIBO-PROD-707; design .handoff/v1a-d15-design.md Part C, review C-M1, C-L1, C-L2): thread/resume and thread/fork
// against the process fake. Spawning and /bin/ps are denied inside the macOS command sandbox, so these skip there with the reason (as
// test/integration/generic/acp.test.ts); they run unsandboxed on macOS.

function available(): string | false {
  try { execFileSync('/bin/ps', ['-p', String(process.pid)], { stdio: 'ignore' }); } catch { return '/bin/ps denied here (command sandbox)'; }
  return false;
}
const P = { skip: available(), timeout: 30_000 };
const RESUME = { op: 'resume', session: SESSION, thread: TID }, FORK_OF = { op: 'fork', session: SESSION, thread: TID };
const evidence = (w: World, sessionId: string) => w.svc.control.evidence({ agent: 'codex', profile: 'p1', sessionId });

test('D-A-15 C: resume keeps the thread id, sends exactly { threadId, excludeTurns: true } and binds control of that thread', P, async (t) => {
  const w = await world('approval');
  t.after(() => w.c.endAll());
  const r: Any = await w.c.op(1, { op: 'start', launchToken: w.token(RESUME) });
  assert.equal(r.status, 'started', JSON.stringify(r));
  await until(() => w.entry(r.handle)?.state === 'controlled');
  const sent = w.received().filter((m) => typeof m.method === 'string').map((m) => m.method);
  assert.deepEqual(sent, ['initialize', 'initialized', 'thread/resume']);
  assert.deepEqual(w.received().find((m) => m.method === 'thread/resume')!.params, { threadId: TID, excludeTurns: true });
  assert.equal(w.entry(r.handle)!.session, TID);
  assert.equal(evidence(w, TID)?.live, true);
  assert.deepEqual(JSON.parse(w.file('fake-appserver.argv')), ['app-server']);
});

test('D-A-15 C: fork binds the new thread id (forked from the source); the source thread is never bound', P, async (t) => {
  const w = await world('approval');
  t.after(() => w.c.endAll());
  const r: Any = await w.c.op(1, { op: 'start', launchToken: w.token(FORK_OF) });
  assert.equal(r.status, 'started', JSON.stringify(r));
  await until(() => w.entry(r.handle)?.state === 'controlled');
  assert.deepEqual(w.received().find((m) => m.method === 'thread/fork')!.params, { threadId: TID, excludeTurns: true });
  assert.equal(w.entry(r.handle)!.session, FORK);
  assert.equal(evidence(w, FORK)?.live, true);
  assert.equal(evidence(w, TID)?.live ?? false, false);
});

test('D-A-15 C: the service refusing the binding (a second live generation of that thread) tears the resumed process down', P, async (t) => {
  const w = await world('approval');
  t.after(() => w.c.endAll());
  const other = randomUUID();
  assert.equal(w.svc.publish({ v: IPC_VERSION, type: 'control', agent: 'codex', profile: 'p1', session: TID, gen: other, live: true }), true, 'another owner holds the thread');
  assert.deepEqual(await w.c.op(1, { op: 'start', launchToken: w.token(RESUME) }), { status: 'refused', reason: 'controlled' });
  await until(() => w.file('fake-appserver.pid') !== '');
  await until(() => !alive(Number(w.file('fake-appserver.pid'))), 5000);
  assert.deepEqual(w.c.list(), []);
  assert.equal(evidence(w, TID)?.live, true, 'the other generation keeps its control');
});

test('D-A-15 C-M1: the service says 0.160.0 but the granted bytes print 0.161.0: start, resume and fork spawn nothing', P, async (t) => {
  for (const from of [undefined, RESUME, FORK_OF]) {
    const w = await world('approval', { exact: '0.161.0' });
    t.after(() => w.c.endAll());
    assert.deepEqual(await w.c.op(1, { op: 'start', launchToken: w.token(from) }), { status: 'refused', reason: 'version' }, from?.op ?? 'start');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(w.file('fake-appserver.argv'), '', 'the app-server never ran');
  }
});
