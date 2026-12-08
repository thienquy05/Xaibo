// XAIBO V1A-T05 (EC-68, S-22; design .handoff/v1a-t05-design.md "IPC contracts", "Threats", "Failure and teardown" and the adopted
// review fixes H1, M1-M5, L1-L9): main's app-server control. Typed renderer ops on main-issued handles; cards bound to the channel
// generation, rpc id and thread, answered once, and only with what the card showed; grant, version and launch-token checks before
// any spawn; identity recorded right after spawn; teardown only of proven processes; nothing automatic while the service is down;
// content never in logs or service commands. Unit level: an in-process fake transport (no process), a fake process table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createOwnedControl, esc, homeOf } from '../../../src/main/appserver/control.ts';
import { fingerprint, grantLaunch } from '../../../src/main/launch/grants.ts';
import { isPtyEnv } from '../../../src/main/pty/env.ts';
import type { Snapshot } from '../../../src/main/pty/teardown.ts';
import { OPT_OUT } from '../../../src/service/adapters/codex/appserver/rpc.ts';
import { catalogIssues, loadCatalog } from '../../../src/service/catalog/validate.ts';
import { openStore } from '../../../src/service/store/db.ts';
import { createControl } from '../../../src/service/status/control.ts';
import { createEngine } from '../../../src/service/status/engine.ts';
import { applyOwned } from '../../../src/service/status/owned.ts';
import { ownership } from '../../../src/service/status/ownership.ts';
import { parseOwnedOp, parseServiceCommand, type ResumeTarget } from '../../../src/shared/ipc.ts';
import { launchFlow } from '../../../src/main/launch/flow.ts';
import { FORK, fakeSpawn, loadScenario, type Scenario } from '../../fixtures/fake-codex-appserver.ts';
import { canaries } from '../../helpers/canary.ts';
import { tempDir } from '../../helpers/tmp.ts';

const U = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const TID = '00000000-0000-4000-8000-0000000a5e01', TURN = '00000000-0000-4000-8000-0000000a5e02';
const VISIBILITY = 'Codex Desktop / VS Code visibility not verified for this thread';
const C = canaries();

type Any = Record<string, any>; // untyped until the modules land: these tests are their spec
interface WorldOpts { scenario?: Scenario | ((i: number) => Scenario); grant?: boolean; template?: string[]; /** T05b: env keys the grant binds */ grantKeys?: string[]; /** T05b code review L7: the sheet itself */ confirmImpl?: (kind: string, detail?: unknown, signal?: AbortSignal) => Promise<boolean>; version?: string | null; bindOk?: boolean;
  write?: () => boolean; stuck?: boolean; /** review round 1 #3: the fake never reports an exit, yet SIGKILL takes its processes out of ps */ hang?: boolean; confirm?: boolean; limits?: Record<string, number>; ps?: (n: number, snap: () => Snapshot) => Snapshot | null;
  /** The service's answer to a published command (the bind result for control live); recorded in published either way. */
  publish?: (cmd: Any) => boolean | Promise<boolean>;
  /** D-A-15 C: exactVersion of the granted bytes (default 0.160.0); the stored session main re-reads (default: session 7 = TID,
   *  not live); the shared EC-20 lock (default: this control's own); a blocked worktree; thread/resume and thread/fork replies. */
  exact?: string | null | ((exe: string, sha: string, env: Record<string, string>) => Promise<string | null>);
  target?: (session: number, cwd: string) => ResumeTarget | null; locked?: (session: number, native?: Any) => boolean; worktree?: boolean | ((dir: string) => boolean);
  reply?: { resume?: (cwd: string) => Any; fork?: (cwd: string) => Any };
  /** GA-1: wraps the fake transport (lines delivered as one stdout chunk, a rewritten reply). */
  wrap?: (spawn: ReturnType<typeof fakeSpawn>['spawn']) => ReturnType<typeof fakeSpawn>['spawn'] }

async function world(o: WorldOpts = {}) {
  const base = realpathSync.native(tempDir('xaibo-owned-'));
  mkdirSync(join(base, 'bin'));
  mkdirSync(join(base, 'work'));
  const exe = join(base, 'bin', 'codex'), cwd = join(base, 'work'), dataDir = join(base, 'data');
  writeFileSync(exe, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  if (o.grant !== false) await grantLaunch(dataDir, 'codex-appserver', { exe, template: o.template ?? ['app-server'], envKeys: o.grantKeys ?? [] }, 'bundled', await fingerprint(exe), 1);
  const replies = (x: Scenario): Scenario => ({ ...x, ...(o.reply?.resume ? { resume: o.reply.resume(cwd) } : {}), ...(o.reply?.fork ? { fork: o.reply.fork(cwd) } : {}) });
  const sc = o.scenario ?? loadScenario('approval');
  const fake = fakeSpawn(typeof sc === 'function' ? (i: number) => replies(sc(i)) : replies(sc), { ...(o.write ? { write: o.write } : {}), ...(o.stuck || o.hang ? { stuck: true } : {}) });
  // every spawned child (pid 4242 + i, no tty) has one descendant; 900 and 901 are unrelated no-tty processes
  const snap = (): Snapshot => {
    const s: Snapshot = new Map([[900, { ppid: 1, tty: '??', start: 'S-900' }], [901, { ppid: 1, tty: '??', start: 'S-901' }]]);
    fake.calls.spawned.forEach((_, i) => { s.set(4242 + i, { ppid: 1, tty: '??', start: `S-${4242 + i}` }); s.set(7000 + i, { ppid: 4242 + i, tty: '??', start: `S-${7000 + i}` }); });
    // GA-1 a2: an accepted SIGKILL stops the process (teardown re-checks), unless the world is stuck
    if (!o.stuck) for (const [pid, sig] of rec.kills) if (sig === 'SIGKILL') s.delete(pid);
    return s;
  };
  let clock = 1_000_000, ids = 0x100, psCalls = 0;
  const rec = { pushes: [] as Any[][], logs: [] as unknown[], published: [] as Any[], kills: [] as [number, string][], order: [] as { t: string; v: unknown }[], confirms: [] as string[], details: [] as unknown[], uuids: [] as string[],
    versions: [] as { exe: string; sha: string; env: Record<string, string> }[], targets: [] as number[], locks: [] as [number, unknown][], worktrees: [] as string[] };
  const c = createOwnedControl({
    dataDir,
    trusted: { PATH: '/usr/bin:/bin', HOME: base, OPENAI_API_KEY: C['secret-generic']!, ANTHROPIC_API_KEY: C['secret-anthropic']!, NODE_OPTIONS: '--require /tmp/xaibo-fixture/x.js',
      XAIBO_CANARY: C['secret-github']!, CODEX_HOME: '/tmp/xaibo-fixture/not-passed' },
    codex: () => ({ executable: exe, version: o.version === undefined ? '0.160.0' : o.version, names: ['codex'] }),
    spawn: o.wrap ? o.wrap(fake.spawn) : fake.spawn,
    ps: () => { psCalls++; return o.ps ? o.ps(psCalls, snap) : snap(); },
    kill: (pid: number, signal: string) => { rec.kills.push([pid, signal]); rec.order.push({ t: 'kill', v: pid }); return true; },
    sleep: () => new Promise((r) => setImmediate(r)), // GA-1 g1: End waits for the exit, which the fake reports on a later turn
    uuid: () => { const u = U(++ids); rec.uuids.push(u); return u; },
    now: () => clock,
    publish: (cmd: Any) => { rec.published.push(structuredClone(cmd)); return o.publish ? o.publish(cmd) : cmd.type === 'control' && cmd.live ? (o.bindOk ?? true) : true; },
    push: (list: Any[]) => { rec.pushes.push(structuredClone(list)); rec.order.push({ t: 'push', v: structuredClone(list) }); },
    log: (event: string, fields?: unknown) => { rec.logs.push([event, fields]); },
    confirm: async (kind: string, detail?: unknown, signal?: AbortSignal) => { rec.confirms.push(kind); rec.details.push(detail); return o.confirmImpl ? o.confirmImpl(kind, detail, signal) : o.confirm ?? true; },
    ...(o.limits ? { limits: o.limits } : {}),
    exactVersion: async (exe: string, sha: string, env: Record<string, string>) => {
      rec.versions.push({ exe, sha, env });
      return typeof o.exact === 'function' ? o.exact(exe, sha, env) : o.exact === undefined ? '0.160.0' : o.exact;
    },
    target: async (session: number) => { rec.targets.push(session); return o.target ? o.target(session, cwd) : session === SESSION ? stored(cwd) : null; },
    locked: (session: number, native?: Any) => { rec.locks.push([session, native]); return o.locked ? o.locked(session, native) : c.controlled(session, native as never); },
    worktreeBlocked: async (dir: string) => { rec.worktrees.push(dir); return typeof o.worktree === 'function' ? o.worktree(dir) : o.worktree ?? false; },
  });
  const token = (window = 1, from?: Any) => c.issue({ window, profile: 'p1', profileLabel: 'Default', cwd, envKeys: [], ...(from ? { from: from as never } : {}) });
  return { c, fake, exe, cwd, dataDir, ...rec, token, advance: (ms: number) => { clock += ms; } };
}
type World = Awaited<ReturnType<typeof world>>;
/** D-A-15 C: the stored session main re-reads before a resume or fork (the service's resume target for session 7). */
const SESSION = 7;
const stored = (cwd: string, o: Partial<ResumeTarget> = {}): ResumeTarget => ({ agent: 'codex', profileId: 'p1', nativeId: TID, cwd, resume: { disabled: 'App-server thread resume in the TUI not verified (S6)' },
  fork: { disabled: 'Fork not verified for this agent' }, vscode: 'Open in VS Code is available for Claude Code sessions only', liveness: 'not-live', appserver: true, acp: false, ...o });
const RESUME = { op: 'resume', session: SESSION, thread: TID }, FORK_OF = { op: 'fork', session: SESSION, thread: TID };
const NATIVE = { agent: 'codex', profile: 'p1', thread: TID };
const startFrom = (w: World, from?: Any, window = 1) => w.c.op(window, { op: 'start', launchToken: w.token(window, from) }) as Promise<Any>;

async function until(f: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error('condition not reached'); await new Promise((r) => setTimeout(r, 2)); }
}
const entry = (w: World, h: string): Any | undefined => w.c.list().find((e: Any) => e.handle === h);
async function started(w: World, window = 1): Promise<string> {
  const r: Any = await w.c.op(window, { op: 'start', launchToken: w.token(window) });
  assert.equal(r.status, 'started', JSON.stringify(r));
  await until(() => entry(w, r.handle)?.state === 'controlled');
  return r.handle;
}
async function prompted(w: World, h: string, text = 'Run the listing') {
  assert.deepEqual(await w.c.op(1, { op: 'prompt', handle: h, text }), { status: 'sent' });
}
/** The newest pending card, once it has been on screen longer than the L9 guard. */
async function pending(w: World, h: string, n = 1): Promise<Any> {
  await until(() => (entry(w, h)?.requests.filter((x: Any) => !x.outcome).length ?? 0) >= n);
  w.advance(1000);
  return entry(w, h)!.requests.filter((x: Any) => !x.outcome).at(-1);
}
const enabled = (card: Any) => card.choices.filter((x: Any) => !x.disabled).map((x: Any) => x.choice).sort();
const allowReason = (card: Any) => card.choices.find((x: Any) => x.choice === 'accept')?.disabled;
const replies = (w: World, id: string | number) => w.fake.server().received.filter((m: Any) => m.id === id && !('method' in m));
const methods = (w: World) => w.fake.server().received.map((m: Any) => m.method).filter(Boolean);
const respond = (w: World, h: string, card: Any, choice: string, answers?: Record<string, string>) =>
  w.c.op(1, { op: 'respond', handle: h, card: card.card, choice, ...(answers ? { answers } : {}) }) as Promise<Any>;
const send = (w: World, m: Any) => w.fake.server().send(m);
const strings = (x: unknown): string[] => (typeof x === 'string' ? [x] : x && typeof x === 'object' ? Object.values(x).flatMap(strings) : []);
const settle = () => new Promise((r) => setTimeout(r, 20));
const cmd = (id: string, command: unknown, extra: Any = {}) => ({ id, method: 'item/commandExecution/requestApproval',
  params: { kind: 'command', threadId: TID, turnId: TURN, itemId: id, startedAtMs: 1, environmentId: null, command, ...extra } });

// ---- op parsing (renderer -> main) ----

test('parseOwnedOp: typed ops on uuid handles only; no executable, env, pid, method or params is ever accepted', () => {
  const h = U(1), k = U(2);
  for (const ok of [{ op: 'list' }, { op: 'start', launchToken: h }, { op: 'prompt', handle: h, text: 'hi' }, { op: 'prompt', handle: h, text: 'x'.repeat(64 * 1024) },
    { op: 'respond', handle: h, card: k, choice: 'accept' }, { op: 'respond', handle: h, card: k, choice: 'decline' }, { op: 'respond', handle: h, card: k, choice: 'answer', answers: { 'q-1': 'x' } },
    { op: 'interrupt', handle: h }, { op: 'end', handle: h }])
    assert.deepEqual(parseOwnedOp(ok), ok, JSON.stringify(ok).slice(0, 60));
  for (const bad of [null, [], 'list', { op: 'steer', handle: h }, { op: 'list', extra: 1 }, { op: 'start', launchToken: 'tok' }, { op: 'start', executable: '/bin/sh' },
    { op: 'start', launchToken: h, cwd: '/tmp/xaibo-fixture/x' }, { op: 'start', launchToken: h, env: { A: '1' } }, { op: 'interrupt', handle: h, pid: 4242 },
    { op: 'prompt', handle: h, text: 'hi', method: 'thread/resume' }, { op: 'prompt', handle: h, text: 'hi', params: {} }, { op: 'prompt', handle: 'h-1', text: 'hi' },
    { op: 'prompt', handle: h, text: 'x'.repeat(64 * 1024 + 1) }, { op: 'prompt', handle: h, text: 'a\x00b' }, { op: 'prompt', handle: h, text: String.fromCharCode(0xd800) }, { op: 'prompt', handle: h, text: 7 },
    { op: 'respond', handle: h, card: k, choice: 'acceptForSession' }, { op: 'respond', handle: h, card: k, choice: 'cancel' }, { op: 'respond', handle: h, card: 'c', choice: 'accept' },
    { op: 'respond', handle: h, card: k, choice: 'answer', answers: ['x'] }, { op: 'respond', handle: h, card: k, choice: 'answer', answers: { q: 1 } },
    { op: 'respond', handle: h, card: k, choice: 'answer', answers: { q: 'x'.repeat(4097) } }])
    assert.equal(parseOwnedOp(bad), null, JSON.stringify(bad)?.slice(0, 80));
});

// ---- start: token, version, grant, capacity, spawn identity, handshake ----

test('start spawns the granted realpath with argv [app-server], the launch cwd and an environment only ptyEnv built (threat 1, 7)', async () => {
  const w = await world();
  await started(w);
  const s = w.fake.calls.spawned[0]!;
  assert.deepEqual([s.file, s.args, s.cwd], [w.exe, ['app-server'], w.cwd]);
  assert.equal(isPtyEnv(s.env), true);
  for (const k of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'NODE_OPTIONS', 'XAIBO_CANARY', 'CODEX_HOME']) assert.equal(k in s.env, false, k);
  assert.equal(s.maxLine, 1024 * 1024, '1 MiB line cap, dropped whole (threat 5)');
});

test('handshake: initialize declares no experimental API or attestation and opts out of every non-allowlisted notification; thread/start sends only cwd (threat 6, review M5)', async () => {
  const w = await world();
  await started(w);
  const recv = w.fake.server().received;
  const init = recv.find((m: Any) => m.method === 'initialize')!.params as Any;
  assert.deepEqual([init.clientInfo.name, init.clientInfo.title, typeof init.clientInfo.version], ['xaibo', 'Xaibo', 'string']);
  assert.deepEqual({ ...init.capabilities, optOutNotificationMethods: [...init.capabilities.optOutNotificationMethods].sort() },
    { experimentalApi: false, requestAttestation: false, optOutNotificationMethods: [...OPT_OUT].sort() });
  assert.ok(recv.findIndex((m: Any) => m.method === 'initialized') > recv.findIndex((m: Any) => m.method === 'initialize'));
  assert.deepEqual(recv.find((m: Any) => m.method === 'thread/start')!.params, { cwd: w.cwd });
});

test('review M4: the launch token is main-issued, single use, bound to its window and short-lived', async () => {
  const w = await world();
  const t = w.token(1);
  assert.equal((await w.c.op(2, { op: 'start', launchToken: t }) as Any).status, 'refused', 'another window');
  const t2 = w.token(1);
  assert.equal((await w.c.op(1, { op: 'start', launchToken: t2 }) as Any).status, 'started');
  assert.deepEqual(await w.c.op(1, { op: 'start', launchToken: t2 }), { status: 'refused', reason: 'token' }, 'replayed');
  assert.deepEqual(await w.c.op(1, { op: 'start', launchToken: U(0xdead) }), { status: 'refused', reason: 'token' }, 'never issued');
  const t3 = w.token(1);
  w.advance(10 * 60_000);
  assert.deepEqual(await w.c.op(1, { op: 'start', launchToken: t3 }), { status: 'refused', reason: 'token' }, 'expired');
  assert.equal(w.fake.calls.spawned.length, 1);
});

test('version gate: only a detected Codex 0.160.0; otherwise Agent protocol is disabled with its reason and nothing spawns (threat 12)', async () => {
  const ok = await world();
  assert.equal(ok.c.available(), null);
  for (const version of ['0.161.0', '0.160.1', null]) {
    const w = await world({ version });
    assert.equal(typeof w.c.available(), 'string');
    if (version) assert.equal(w.c.available(), `Codex app-server not verified for ${version}`);
    assert.deepEqual(await w.c.op(1, { op: 'start', launchToken: w.token() }), { status: 'refused', reason: 'version' });
    assert.equal(w.fake.calls.spawned.length, 0);
  }
});

test('grant: no codex-appserver grant, or a changed template, refuses before spawn', async () => {
  for (const o of [{ grant: false }, { template: ['app-server', '--listen'] }]) {
    const w = await world(o);
    assert.deepEqual(await w.c.op(1, { op: 'start', launchToken: w.token() }), { status: 'refused', reason: 'grant' }, JSON.stringify(o));
    assert.equal(w.fake.calls.spawned.length, 0);
  }
});

test('capacity: at most 4 live channels; an ended channel frees its slot', async () => {
  const w = await world({ scenario: (i) => loadScenario('approval', { THREAD: U(0xa000 + i) }) });
  const hs: string[] = [];
  for (let i = 0; i < 4; i++) hs.push(await started(w));
  assert.deepEqual(await w.c.op(1, { op: 'start', launchToken: w.token() }), { status: 'refused', reason: 'capacity' });
  assert.equal(w.fake.calls.spawned.length, 4);
  assert.equal((await w.c.op(1, { op: 'end', handle: hs[0]! }) as Any).status, 'ended');
  await started(w);
});

test('review M1: no recorded identity right after spawn is a spawn failure: stdin ended, the direct child signalled, slot released', async () => {
  for (const ps of [(n: number, s: () => Snapshot) => (n === 1 ? null : s()), (n: number, s: () => Snapshot) => { const x = s(); if (n === 1) x.delete(4242); return x; }]) {
    const w = await world({ ps, limits: { live: 1 } });
    assert.deepEqual(await w.c.op(1, { op: 'start', launchToken: w.token() }), { status: 'refused', reason: 'spawn-failed' });
    assert.ok(w.fake.calls.ended >= 1, 'stdin ended');
    assert.ok(w.fake.calls.killed.length >= 1, 'Held.kill signalled the direct child');
    assert.deepEqual(w.c.list(), []);
    assert.equal((await w.c.op(1, { op: 'start', launchToken: w.token() }) as Any).status, 'started', 'the slot was released');
  }
});

test('handshake failures refuse and tear down: initialize error, a thread id that is not a uuid (review L6)', async () => {
  const s = loadScenario('approval');
  for (const scenario of [{ ...s, errors: { initialize: { code: -32603, message: C['secret-generic'] } } }, loadScenario('approval', { THREAD: 'not-a-uuid' })]) {
    const w = await world({ scenario });
    assert.deepEqual(await w.c.op(1, { op: 'start', launchToken: w.token() }), { status: 'refused', reason: 'handshake' });
    await until(() => w.fake.exited());
    assert.deepEqual(w.c.list(), []);
    assert.equal(JSON.stringify(w.logs).includes(C['secret-generic']!), false);
  }
});

test('review L6: the service refusing the control binding (another owner of that thread) binds nothing: Control unavailable', async () => {
  const w = await world({ bindOk: false });
  const r: Any = await w.c.op(1, { op: 'start', launchToken: w.token() });
  await until(() => entry(w, r.handle)?.state === 'unavailable');
  assert.equal((await w.c.op(1, { op: 'prompt', handle: r.handle, text: 'x' }) as Any).status, 'refused');
  assert.equal(methods(w).includes('turn/start'), false);
});

test('destination identity, the EC-68 visibility limit and no gen or rpc id in what the renderer sees', async () => {
  const w = await world();
  const h = await started(w);
  const e = entry(w, h)!;
  assert.deepEqual([e.session, e.profileLabel, typeof e.title, e.visibility], [TID, 'Default', 'string', VISIBILITY]);
  send(w, cmd('rpc-hidden-77', 'ls'));
  await pending(w, h);
  const gens = w.published.filter((x) => x.type === 'control').map((x) => x.gen as string);
  assert.ok(gens.length > 0);
  const seen = JSON.stringify([w.pushes, w.c.list()]);
  for (const secret of ['rpc-hidden-77', ...gens]) assert.equal(seen.includes(secret), false, secret);
});

test('review L5: approvals never, a reviewer other than the owner or full access are shown before the first prompt', async () => {
  const s = loadScenario('approval');
  const plain = await world();
  assert.deepEqual(entry(plain, await started(plain))!.warnings, []);
  const w = await world({ scenario: { ...s, threadStart: { ...s.threadStart, approvalPolicy: 'never', approvalsReviewer: 'auto_review', sandbox: { type: 'dangerFullAccess' } } } });
  assert.deepEqual([...entry(w, await started(w))!.warnings].sort(), ['approvals-never', 'full-access', 'reviewer-not-user']);
});

// ---- prompts and interrupt ----

test('prompt sends turn/start with one text input only; refused while the turn is active; interrupt targets the current turn', async () => {
  const w = await world();
  const h = await started(w);
  assert.equal((await w.c.op(1, { op: 'interrupt', handle: h }) as Any).status, 'refused', 'no current turn');
  await prompted(w, h, 'Run the listing');
  const ts = w.fake.server().received.filter((m: Any) => m.method === 'turn/start');
  assert.deepEqual(ts.map((m: Any) => m.params), [{ threadId: TID, input: [{ type: 'text', text: 'Run the listing', text_elements: [] }] }]);
  await until(() => entry(w, h)!.active === true);
  assert.equal((await w.c.op(1, { op: 'prompt', handle: h, text: 'again' }) as Any).status, 'refused');
  assert.deepEqual(await w.c.op(1, { op: 'interrupt', handle: h }), { status: 'requested' });
  await until(() => methods(w).includes('turn/interrupt'));
  assert.deepEqual(w.fake.server().received.find((m: Any) => m.method === 'turn/interrupt')!.params, { threadId: TID, turnId: TURN });
});

// ---- cards: H1 (informed approval), M2 (full text, escapes), binding ----

test('command card: exact command, cwd and reason; Allow once and Deny only; Allow once replies accept for that rpc id (H1 d, threat 3)', async () => {
  const w = await world();
  const h = await started(w);
  await prompted(w, h);
  const card = await pending(w, h);
  assert.deepEqual([card.kind, card.action], ['permission', 'command']);
  for (const s of ['ls -la', '/tmp/xaibo-fixture/appserver', 'List the folder']) assert.ok(strings(card).includes(s), s);
  assert.deepEqual(card.choices.map((x: Any) => [x.choice, x.label]), [['accept', 'Allow once'], ['decline', 'Deny']]);
  assert.deepEqual(await respond(w, h, card, 'accept'), { status: 'sent' });
  await until(() => replies(w, 0).length === 1);
  assert.deepEqual(replies(w, 0)[0], { id: 0, result: { decision: 'accept' } });
});

test('H1 d: a command request without a command, or with a network context, is never a blind approval', async () => {
  const w = await world();
  const h = await started(w);
  send(w, cmd('c-1', null));
  assert.equal(typeof allowReason(await pending(w, h)), 'string', 'no command: Allow once disabled with a reason');
  send(w, cmd('c-2', 'curl -I https://example.org', { networkApprovalContext: { host: 'example.org', protocol: 'https' }, proposedExecpolicyAmendment: ['curl'],
    proposedNetworkPolicyAmendments: [{ host: 'example.org', action: 'allow' }] }));
  const net = await pending(w, h, 2);
  const shown = strings(net); // an array: exact values, not substrings
  assert.ok(shown.some((s) => s === 'example.org') && shown.some((s) => s === 'https'), 'host and protocol shown');
  assert.deepEqual(net.choices.map((x: Any) => x.choice).sort(), ['accept', 'decline'], 'no session scope or policy amendment offered');
});

test('H1 a: a file-change card lists the paths from item/started (no diff); with no path list Allow once is disabled', async () => {
  const w = await world();
  const h = await started(w);
  send(w, { id: 'f-1', method: 'item/fileChange/requestApproval', params: { threadId: TID, turnId: TURN, itemId: 'i-unknown', startedAtMs: 1, reason: 'edit', grantRoot: null } });
  assert.equal(allowReason(await pending(w, h)), 'File list unavailable');
  send(w, { method: 'item/started', params: { threadId: TID, turnId: TURN, startedAtMs: 1, item: { type: 'fileChange', id: 'i-2', status: 'inProgress',
    changes: [{ path: '/tmp/xaibo-fixture/appserver/a.txt', kind: { type: 'update', move_path: null }, diff: C['secret-aws'] }, { path: '/tmp/xaibo-fixture/appserver/b.txt', kind: { type: 'add' }, diff: '+b' }] } } });
  send(w, { id: 'f-2', method: 'item/fileChange/requestApproval', params: { threadId: TID, turnId: TURN, itemId: 'i-2', startedAtMs: 1, reason: 'edit', grantRoot: null } });
  const card = await pending(w, h, 2);
  assert.deepEqual([card.action, enabled(card)], ['fileChange', ['accept', 'decline']]);
  for (const p of ['/tmp/xaibo-fixture/appserver/a.txt', '/tmp/xaibo-fixture/appserver/b.txt']) assert.ok(strings(card).includes(p), p);
  assert.equal(JSON.stringify(card).includes(C['secret-aws']!), false, 'no diff content');
  assert.equal(JSON.stringify(w.published).includes('/tmp/xaibo-fixture/appserver/a.txt'), false, 'paths never reach the service');
});

test('H1 b: a file change asking for grantRoot (session-wide writes, unclear in 0.160.0) offers Deny only', async () => {
  const w = await world();
  const h = await started(w);
  send(w, { method: 'item/started', params: { threadId: TID, turnId: TURN, startedAtMs: 1, item: { type: 'fileChange', id: 'i-3', status: 'inProgress', changes: [{ path: '/tmp/xaibo-fixture/appserver/a.txt', kind: { type: 'add' }, diff: '+a' }] } } });
  send(w, { id: 'f-3', method: 'item/fileChange/requestApproval', params: { threadId: TID, turnId: TURN, itemId: 'i-3', startedAtMs: 1, reason: 'edit', grantRoot: '/tmp/xaibo-fixture/appserver' } });
  const card = await pending(w, h);
  assert.deepEqual(enabled(card), ['decline']);
  assert.ok(strings(card).includes('/tmp/xaibo-fixture/appserver'), 'the requested root is shown');
});

test('H1 c: permissions: Allow once grants exactly the displayed profile for this turn; Deny is the empty profile; an unrecognised field is Deny only', async () => {
  const w = await world({ scenario: loadScenario('permissions') });
  const h = await started(w);
  await prompted(w, h);
  const card = await pending(w, h);
  assert.deepEqual([card.action, enabled(card)], ['permissions', ['accept', 'decline']]);
  assert.ok(strings(card).includes('/tmp/xaibo-fixture/appserver/out'));
  assert.deepEqual(await respond(w, h, card, 'accept'), { status: 'sent' });
  await until(() => replies(w, 'perm-1').length === 1);
  assert.deepEqual(replies(w, 'perm-1')[0], { id: 'perm-1', result: { permissions: { network: { enabled: true }, fileSystem: { read: null, write: ['/tmp/xaibo-fixture/appserver/out'] } }, scope: 'turn' } });

  send(w, { id: 'perm-2', method: 'item/permissions/requestApproval', params: { threadId: TID, turnId: TURN, itemId: 'i-p2', environmentId: null, startedAtMs: 1, cwd: '/tmp/xaibo-fixture/appserver', reason: null,
    permissions: { network: null, fileSystem: { read: null, write: null, entries: [{ path: '/tmp/xaibo-fixture/appserver', access: 'write' }] } } } });
  const odd = await pending(w, h);
  assert.deepEqual(enabled(odd), ['decline']);
  assert.deepEqual(await respond(w, h, odd, 'decline'), { status: 'sent' });
  await until(() => replies(w, 'perm-2').length === 1);
  assert.deepEqual(replies(w, 'perm-2')[0], { id: 'perm-2', result: { permissions: {}, scope: 'turn' } });
});

test('Deny goes through the Cancel-default main sheet: cancelled sends nothing; confirmed replies decline (threat 3)', async () => {
  const no = await world({ confirm: false });
  const h = await started(no);
  await prompted(no, h);
  const card = await pending(no, h);
  assert.deepEqual(await respond(no, h, card, 'decline'), { status: 'cancelled' });
  assert.deepEqual([no.confirms, replies(no, 0)], [['deny'], []]);
  const yes = await world();
  const h2 = await started(yes);
  await prompted(yes, h2);
  assert.deepEqual(await respond(yes, h2, await pending(yes, h2), 'decline'), { status: 'sent' });
  await until(() => replies(yes, 0).length === 1);
  assert.deepEqual(replies(yes, 0)[0], { id: 0, result: { decision: 'decline' } });
});

test('a choice outside the card\'s set is refused and sends nothing', async () => {
  const w = await world();
  const h = await started(w);
  await prompted(w, h);
  const card = await pending(w, h);
  assert.equal((await respond(w, h, card, 'answer', { q: 'x' })).status, 'refused');
  await settle();
  assert.deepEqual(replies(w, 0), []);
});

test('review M2: long text is kept in full up to the bound; beyond it Allow once is disabled; bidi, zero-width and C0/C1 are escaped visibly', async () => {
  const w = await world();
  const h = await started(w);
  const long = `echo ${'a'.repeat(8 * 1024)}`;
  send(w, cmd('m-1', long));
  const kept = await pending(w, h);
  assert.ok(strings(kept).includes(long), 'the whole command, not a truncation');
  assert.deepEqual(enabled(kept), ['accept', 'decline']);
  send(w, cmd('m-2', `echo ${'b'.repeat(512 * 1024)}`));
  assert.equal(allowReason(await pending(w, h, 2)), 'Request too long to show in full');
  send(w, cmd('m-3', 'rm -rf safe\u{202E}eman\u{200B}\x07'));
  const shown = strings(await pending(w, h, 3)).join('\n');
  for (const raw of ['\u{202E}', '\u{200B}', '\x07']) assert.equal(shown.includes(raw), false, `raw U+${raw.codePointAt(0)!.toString(16)}`);
  for (const esc of ['\\' + 'u202E', '\\' + 'u200B', '\\x07']) assert.ok(shown.includes(esc), esc);
});

test('card binding: resolved -> expired, answered twice -> rejected, process gone -> disconnected, failed write -> unknown', async () => {
  const w = await world();
  const h = await started(w);
  send(w, cmd('b-1', 'ls'));
  const late = await pending(w, h);
  send(w, { method: 'serverRequest/resolved', params: { threadId: TID, requestId: 'b-1' } });
  await settle();
  assert.deepEqual(await respond(w, h, late, 'accept'), { status: 'expired' });
  send(w, cmd('b-2', 'ls'));
  const twice = await pending(w, h);
  assert.deepEqual(await respond(w, h, twice, 'accept'), { status: 'sent' });
  assert.deepEqual(await respond(w, h, twice, 'accept'), { status: 'rejected' });
  await settle();
  assert.equal(replies(w, 'b-2').length, 1, 'one response per card');
  assert.deepEqual(replies(w, 'b-1'), []);

  let fail = false;
  const u = await world({ write: () => !fail });
  const hu = await started(u);
  send(u, cmd('b-3', 'ls'));
  const unknown = await pending(u, hu);
  fail = true;
  assert.deepEqual(await respond(u, hu, unknown, 'accept'), { status: 'unknown' });

  const d = await world();
  const hd = await started(d);
  send(d, cmd('b-4', 'ls'));
  const gone = await pending(d, hd);
  d.fake.crash(1);
  await until(() => entry(d, hd)?.requests.every((x: Any) => x.outcome === 'disconnected') === true);
  assert.deepEqual(await respond(d, hd, gone, 'accept'), { status: 'disconnected' });
  assert.equal(d.published.filter((x) => x.type === 'control').at(-1)!.live, false, 'control revoked');
  assert.ok(d.published.some((x) => x.type === 'owned' && x.evs.some((e: Any) => e.k === 'session.end')), 'owned process exit ends the session (§6.3)');
});

test('review L9: a card answered within 300 ms of its push, or one never pushed, is rejected and sends nothing', async () => {
  const w = await world();
  const h = await started(w);
  await prompted(w, h);
  await until(() => entry(w, h)?.requests.length === 1);
  const card = entry(w, h)!.requests[0];
  assert.deepEqual(await respond(w, h, card, 'accept'), { status: 'rejected' });
  assert.deepEqual(await respond(w, h, { card: U(0xbeef) }, 'accept'), { status: 'rejected' });
  await settle();
  assert.deepEqual(replies(w, 0), []);
  w.advance(1000);
  assert.deepEqual(await respond(w, h, card, 'accept'), { status: 'sent' }, 'the owner can still answer it');
});

test('user input: answers validated against the request; secret answers sent once, then absent from logs, pushes and list (review L3)', async () => {
  const secret = C['secret-slack']!;
  const w = await world({ scenario: loadScenario('input') });
  const h = await started(w);
  await prompted(w, h);
  const card = await pending(w, h);
  assert.deepEqual([card.kind, card.action, enabled(card)], ['input', 'input', ['answer']]);
  assert.ok(JSON.stringify(card).includes('"secret":true'), 'protocol-designated masking reaches the renderer');
  for (const answers of [{ 'q-token': secret }, { 'q-token': secret, 'q-mode': 'turbo' }, { 'q-token': secret, 'q-mode': 'fast', 'q-extra': 'x' }] as Record<string, string>[])
    assert.equal((await respond(w, h, card, 'answer', answers)).status, 'refused', JSON.stringify(Object.keys(answers)));
  await settle();
  assert.deepEqual(replies(w, 2), []);
  assert.deepEqual(await respond(w, h, card, 'answer', { 'q-token': secret, 'q-mode': 'fast' }), { status: 'sent' });
  await until(() => replies(w, 2).length === 1);
  assert.deepEqual(replies(w, 2)[0], { id: 2, result: { answers: { 'q-token': { answers: [secret] }, 'q-mode': { answers: ['fast'] } } } });
  await settle();
  assert.equal(JSON.stringify([w.logs, w.pushes, w.c.list(), w.published]).includes(secret), false);
});

// ---- service loss, flood, oversize, teardown, quit ----

test('service down: prompt, respond and interrupt disabled; back: control re-published after thread/loaded/list, nothing sent automatically (threat 13)', async () => {
  const w = await world();
  const h = await started(w);
  await prompted(w, h);
  const card = await pending(w, h);
  await w.c.service(false);
  for (const op of [{ op: 'prompt', handle: h, text: 'x' }, { op: 'interrupt', handle: h }, { op: 'respond', handle: h, card: card.card, choice: 'accept' }])
    assert.equal((await w.c.op(1, op) as Any).status, 'refused', op.op);
  const before = w.fake.server().received.length, binds = w.published.filter((x) => x.type === 'control' && x.live).length;
  await w.c.service(true);
  await until(() => w.published.filter((x) => x.type === 'control' && x.live).length > binds);
  const after = w.fake.server().received.slice(before);
  assert.deepEqual(after.map((m: Any) => m.method ?? `reply:${m.id}`), ['thread/loaded/list'], 'no prompt resend, no approval');
  assert.deepEqual(await respond(w, h, card, 'accept'), { status: 'sent' }, 'the owner acts again only explicitly');
});

test('review M5: a channel over its byte budget is torn down as a protocol flood; cards disconnected', async () => {
  const w = await world({ scenario: loadScenario('flood'), limits: { floodBytes: 64 * 1024, floodWindowMs: 10_000 } });
  const h = await started(w);
  await prompted(w, h);
  await until(() => entry(w, h)?.state !== 'controlled');
  assert.ok(JSON.stringify(entry(w, h)).includes('protocol flood'));
  assert.ok(w.fake.calls.ended + w.fake.calls.killed.length > 0);
  assert.equal(w.published.filter((x) => x.type === 'control').at(-1)!.live, false);
});

test('review M5: an oversized frame is dropped whole and shows "A request could not be shown (too large)"; Interrupt stays available', async () => {
  const w = await world({ scenario: loadScenario('oversize') });
  const h = await started(w);
  await prompted(w, h);
  await until(() => entry(w, h)?.notice === 'A request could not be shown (too large)');
  assert.deepEqual(entry(w, h)!.requests, []);
  assert.deepEqual(await w.c.op(1, { op: 'interrupt', handle: h }), { status: 'requested' });
});

test('End: Cancel-default sheet; teardown signals only the recorded child and its descendants, never other no-tty (??) processes or a group', async () => {
  const no = await world({ confirm: false });
  const hn = await started(no);
  assert.deepEqual(await no.c.op(1, { op: 'end', handle: hn }), { status: 'cancelled' });
  assert.deepEqual([no.kills, no.fake.calls.ended, no.confirms], [[], 0, ['end']]);
  const w = await world();
  const h = await started(w);
  assert.deepEqual(await w.c.op(1, { op: 'end', handle: h }), { status: 'ended' });
  assert.ok(w.fake.calls.ended >= 1, 'stdin ended first');
  assert.ok(w.kills.some(([p]) => p === 4242) && w.kills.some(([p]) => p === 7000), JSON.stringify(w.kills));
  for (const [pid] of w.kills) assert.ok(pid === 4242 || pid === 7000, `signalled ${pid}`);
});

test('review M1: teardown that finds no target while the child has not exited is a failure, never reported as stopped', { timeout: 10_000 }, async () => {
  const w = await world({ stuck: true, ps: (n, s) => { const x = s(); if (n > 1) { x.delete(4242); x.delete(7000); } return x; } });
  const h = await started(w);
  assert.deepEqual(await w.c.op(1, { op: 'end', handle: h }), { status: 'failed' });
  assert.notEqual(entry(w, h)?.state, 'exited');
});

test('review L8: Quit counts channels with an active turn or a pending request; endAll marks pending cards disconnected before any signal', async () => {
  const w = await world();
  const h = await started(w);
  assert.equal(w.c.quitCount(), 0);
  await prompted(w, h);
  await pending(w, h);
  assert.equal(w.c.quitCount(), 1);
  const mark = w.order.length;
  assert.deepEqual(await w.c.endAll(), { failed: false });
  const later = w.order.slice(mark), firstKill = later.findIndex((x) => x.t === 'kill');
  const disconnectedPush = later.findIndex((x) => x.t === 'push' && (x.v as Any[]).some((e) => e.requests?.some((r: Any) => r.outcome === 'disconnected')));
  assert.ok(disconnectedPush >= 0 && (firstKill < 0 || disconnectedPush < firstKill), JSON.stringify(later.map((x) => x.t)));
});

test('logs and service commands hold ids, states and counts only: no prompt, command, reason or unsupported-request content (threat 8, review L3)', async () => {
  const prompt = C['secret-bearer']!, command = C['secret-jwt']!, canary = C['secret-google']!;
  const w = await world({ scenario: loadScenario('unsupported', { CANARY: canary }) });
  const h = await started(w);
  await w.c.op(1, { op: 'prompt', handle: h, text: prompt }); // the fake answers turn/start with an error carrying the canary
  send(w, cmd('l-1', command, { reason: canary }));
  await pending(w, h);
  await settle();
  const out = JSON.stringify([w.logs, w.published]);
  for (const s of [prompt, command, canary]) assert.equal(out.includes(s), false);
  for (const m of ['mcpServer/elicitation/request', 'item/tool/call', 'account/chatgptAuthTokens/refresh', 'attestation/generate', 'applyPatchApproval', 'execCommandApproval'])
    assert.equal(JSON.stringify(w.logs).includes(m), false, `raw method name ${m} logged`);
});

// ---- main -> service contract (M4) ----

test('owned and control service commands parse strictly (bounded ids, uuid session and gen, <= 256 evs, no forged owned marker)', () => {
  const g = U(0xb001), ok = { v: 1, type: 'owned', agent: 'codex', profile: 'p1', session: TID, gen: g, seq: 1, ts: 1_767_225_600_000, evs: [{ k: 'turn.start', typed: true }] };
  const ctl = { v: 1, type: 'control', agent: 'codex', profile: 'p1', session: TID, gen: g, live: true };
  assert.deepEqual(parseServiceCommand(ok), ok);
  assert.deepEqual(parseServiceCommand(ctl), ctl);
  for (const bad of [{ ...ok, extra: 1 }, { ...ok, agent: 'Codex' }, { ...ok, session: 'x' }, { ...ok, gen: 'g'.repeat(300) }, { ...ok, seq: -1 }, { ...ok, seq: 1.5 }, { ...ok, ts: Number.NaN },
    { ...ok, evs: {} }, { ...ok, evs: Array.from({ length: 257 }, () => ({ k: 'activity' })) }, { ...ok, evs: [{ k: 'owned', gen: g }] }, { ...ok, evs: [7] }, { ...ctl, live: 'yes' }, { ...ctl, gen: undefined }])
    assert.equal(parseServiceCommand(bad), null, JSON.stringify(bad).slice(0, 90));
});

test('review M4 (service): control and owned facts keyed by session and gen; a non-current gen or a seq regression is dropped', async () => {
  const dir = tempDir('xaibo-owned-svc-');
  const { db } = await openStore({ file: join(dir, 'xaibo.db'), backupDir: join(dir, 'b') });
  const T0 = Date.parse('2026-01-01T00:00:00.000Z');
  let now = T0;
  const control = createControl(); // applyOwned ingests channel.lost itself when control ends, as the service does
  const e = createEngine({ db, now: () => now, settleMs: 4000, log: () => {}, control });
  const G1 = U(0xb001), G2 = U(0xb002), key = { agent: 'codex', profile: 'p1', sessionId: TID };
  const ctl = (gen: string, live: boolean) => parseServiceCommand({ v: 1, type: 'control', agent: 'codex', profile: 'p1', session: TID, gen, live })!;
  const own = (gen: string, seq: number, evs: unknown[], ms: number) => { now = T0 + ms; return parseServiceCommand({ v: 1, type: 'owned', agent: 'codex', profile: 'p1', session: TID, gen, seq, ts: now, evs })!; };
  const d = { control, engine: e, now: () => now };
  const st = () => e.status('codex', 'p1', TID)!;
  assert.equal(applyOwned(ctl(G1, true), d), true);
  assert.equal(ownership({ control: control.evidence(key) }), 'controlled-here');
  applyOwned(own(G1, 1, [{ k: 'channel.open', gen: G1 }, { k: 'turn.start', typed: true }], 0), d);
  applyOwned(own(G1, 3, [{ k: 'turn.end' }], 100), d);
  assert.equal(st().reason, 'Finishing…');
  applyOwned(own(G1, 2, [{ k: 'request', kind: 'permission', id: 'r' }], 200), d);
  assert.notEqual(st().lifecycle, 'waiting-for-permission', 'seq regression dropped');
  applyOwned(ctl(G1, false), d);
  assert.equal(ownership({ control: control.evidence(key) }), 'observed-externally');
  applyOwned(own(G1, 4, [{ k: 'request', kind: 'permission', id: 'r2' }], 300), d);
  assert.notEqual(st().lifecycle, 'waiting-for-permission', 'a lost generation\'s facts are dropped');
  assert.equal(applyOwned(ctl(G1, true), d), false, 'a spent generation never rebinds');
  assert.equal(applyOwned(ctl(G2, true), d), true);
  applyOwned(own(G2, 1, [{ k: 'channel.open', gen: G2 }, { k: 'request', kind: 'permission', id: 'r3' }], 400), d);
  assert.equal(st().lifecycle, 'waiting-for-permission');
});

// ---- statics: E2E stub gating (L1), grant key namespace (L4), catalog kind (L7) ----

// XAIBO-PROD-709 (V1A-T05b review L9): the E2E stub hook is gone; E2E runs the real path with a fake codex on PATH. Only the test fake is
// barred from src.
test('T05b review L9: no in-process stub in src/main/appserver; never the test fake', () => {
  const dir = new URL('../../../src/main/appserver/', import.meta.url);
  for (const f of readdirSync(dir)) assert.doesNotMatch(readFileSync(new URL(f, dir), 'utf8'), /test\/fixtures|fake-codex|XAIBO_APPSERVER_STUB/, `${f}: never the test fake or an E2E start route`);
});

// ---- XAIBO-PROD-709 (V1A-T05b; design .handoff/v1a-t05b-design.md review H1, M1, M2, M5, L3) ----

test('T05b review H1, M1: the ticket\'s profile and login PATH reach the version read and the spawn', async () => {
  const w = await world();
  const root = join(w.cwd, '..', 'alt-codex-home');
  mkdirSync(root);
  const t = w.c.issue({ window: 1, profile: 'p2', profileLabel: '~/alt-codex-home', cwd: w.cwd, envKeys: ['CODEX_HOME'], home: { key: 'CODEX_HOME', root }, loginPath: '/opt/xaibo-fixture/bin:relative:/usr/bin' });
  assert.equal((await w.c.op(1, { op: 'start', launchToken: t }) as Any).status, 'refused', 'no grant for these env keys yet: refused before any spawn');
  const g = await world({ grantKeys: ['CODEX_HOME'] });
  const t2 = g.c.issue({ window: 1, profile: 'p2', profileLabel: '~/alt-codex-home', cwd: g.cwd, envKeys: ['CODEX_HOME'], home: { key: 'CODEX_HOME', root: g.cwd }, loginPath: '/opt/xaibo-fixture/bin:relative:/usr/bin' });
  const r: Any = await g.c.op(1, { op: 'start', launchToken: t2 });
  assert.equal(r.status, 'started', JSON.stringify(r));
  for (const env of [g.versions[0]!.env, g.fake.calls.spawned[0]!.env]) {
    assert.equal(env.CODEX_HOME, g.cwd, 'the chosen profile, never the default by omission');
    assert.equal(env.PATH, '/opt/xaibo-fixture/bin:/usr/bin', 'the login PATH (absolute entries only), as embedded and ACP');
  }
  assert.equal(entry(g, r.handle)?.profileLabel, '~/alt-codex-home');
  assert.equal(entry(g, r.handle)?.profile, 'p2', 'review M5: the profile id rows are matched by');
});

test('T05b review M2: while the service is down a controlled channel is shown unavailable, authority stale; bound again, controlled', async () => {
  const w = await world();
  const h = await started(w);
  await w.c.service(false);
  assert.deepEqual([entry(w, h)?.state, entry(w, h)?.notice], ['unavailable', 'Control unavailable — authority stale']);
  await w.c.service(true);
  await until(() => entry(w, h)?.state === 'controlled');
  assert.equal(entry(w, h)?.notice, null);
});

test('T05b review L3: the End and Deny sheets name the destination', async () => {
  const w = await world();
  const h = await started(w);
  await prompted(w, h);
  const card = await pending(w, h);
  await respond(w, h, card, 'decline');
  assert.equal((await w.c.op(1, { op: 'end', handle: h }) as Any).status, 'ended');
  assert.deepEqual(w.details, ['Codex · Default · work', 'Codex · Default · work']);
});

test('review L4: an imported catalog agent may not take the codex-appserver grant key', () => {
  const catalog = loadCatalog();
  const imported = { ...catalog, agents: [{ ...catalog.agents.find((a) => a.id === 'agy')!, id: 'codex-appserver', detection: { binaries: [{ id: 'b', names: ['synthetic-cas'], versionArgs: ['--version'] }] },
    profileRoots: [{ id: 'r', base: 'home' as const, relative: '.synthetic-cas' }], hookEvents: undefined, launch: undefined, launchDisabled: undefined }], sessionKinds: [] };
  assert.ok(catalogIssues(imported, catalog).some((i) => i.code === 'shadow' && i.at === '/agents/0/id'), JSON.stringify(catalogIssues(imported, catalog)));
});

test('review L7: the xaibo-appserver session kind is display only: unverified wording, resume disabled, never ownership', () => {
  const kind = loadCatalog().sessionKinds.find((k) => k.agent === 'codex' && k.id === 'xaibo-appserver');
  assert.deepEqual(kind && { match: kind.match, badge: kind.badge, interactive: kind.interactive, resume: kind.resume, resumeDisabled: kind.resumeDisabled },
    { match: { originator: 'xaibo' }, badge: 'Started via app-server', interactive: true, resume: undefined, resumeDisabled: 'App-server thread resume in the TUI not verified (S6)' });
  assert.doesNotMatch(kind!.badge!, /control|owned|xaibo/i);
  assert.equal(ownership({}), 'observed-externally', 'a session kind alone never makes Controlled here');
});


// ---- security review of the T05 change (2026-12-02): M-1, M-2, L-2, L-3, L-4 and the stronger L9 case ----

const KEY = { agent: 'codex', profile: 'p1', sessionId: TID };
/** The service as it handles main's owned and control commands: the real parser, applyOwned, control registry and engine. */
async function serviceSide() {
  const dir = tempDir('xaibo-owned-svc2-');
  const { db } = await openStore({ file: join(dir, 'xaibo.db'), backupDir: join(dir, 'b') });
  const control = createControl(); // applyOwned ingests channel.lost itself, as the service does
  const e = createEngine({ db, now: Date.now, settleMs: 4000, log: () => {}, control });
  const apply = (cmd: Any) => { const c = parseServiceCommand(JSON.parse(JSON.stringify(cmd))); return c ? applyOwned(c, { control, engine: e, now: Date.now }) : false; };
  return { apply, evidence: () => control.evidence(KEY), status: () => e.status('codex', 'p1', TID) };
}
/** A world whose control bindings wait for the test: held (not yet applied by the service) until it applies them and answers. */
async function ackWorld(o: WorldOpts = {}) {
  const s = await serviceSide();
  const held: Any[] = [];
  let answer: (ok: boolean) => void = () => {};
  const w = await world({ ...o, publish: (cmd) => {
    if (cmd.type === 'control' && cmd.live) { held.push(cmd); return new Promise<boolean>((r) => { answer = r; }); }
    s.apply(cmd);
    return true;
  } });
  const start = w.c.op(1, { op: 'start', launchToken: w.token() }) as Promise<Any>;
  await until(() => held.length === 1);
  /** The service binds the held generation (late, as after a slow boot) and main gets `ok` (false: its wait timed out). */
  const ack = async (ok: boolean) => { s.apply(held[0]); answer(ok); await start; await settle(); };
  return { w, s, gen: held[0]!.gen as string, ack, start };
}
const releasedFor = (w: World, gen: string) => w.published.filter((x) => x.type === 'control' && x.gen === gen && x.live === false);

test('review M-1: the process exits while main waits for the bind ack: control live false for that generation; the service holds no live control', async () => {
  const { w, s, gen, ack } = await ackWorld();
  w.fake.crash(1);
  await until(() => w.fake.exited());
  await settle();
  await ack(true);
  assert.equal(releasedFor(w, gen).length, 1, 'main withdraws the generation the service bound');
  assert.notEqual(s.evidence()?.live, true, 'EC-20: no live control for a dead channel');
});

test('review M-1: a protocol flood while main waits for the bind ack: control live false for that generation; the service holds no live control', async () => {
  const { w, s, gen, ack } = await ackWorld({ limits: { floodBytes: 64 * 1024, floodWindowMs: 10_000 } });
  for (let i = 0; i < 3; i++) send(w, { method: 'item/agentMessage/delta', params: { threadId: TID, turnId: TURN, itemId: 'm', delta: 'x'.repeat(40_000) } });
  await until(() => JSON.stringify(w.c.list()).includes('protocol flood'));
  await ack(true);
  assert.equal(releasedFor(w, gen).length, 1);
  assert.notEqual(s.evidence()?.live, true);
  assert.notEqual(w.c.list()[0]?.state, 'controlled', 'a flooded channel never becomes controlled');
});

test('review M-1: the bind ack times out (main sees false) but the service bound later: control live false for that generation', async () => {
  const { w, s, gen, ack } = await ackWorld();
  await ack(false);
  assert.equal(releasedFor(w, gen).length, 1);
  assert.notEqual(s.evidence()?.live, true);
});

test('review M-2: a file change whose item/started lists no paths keeps Allow once disabled', async () => {
  const w = await world();
  const h = await started(w);
  send(w, { method: 'item/started', params: { threadId: TID, turnId: TURN, startedAtMs: 1, item: { type: 'fileChange', id: 'i-empty', status: 'inProgress', changes: [] } } });
  send(w, { id: 'f-e', method: 'item/fileChange/requestApproval', params: { threadId: TID, turnId: TURN, itemId: 'i-empty', startedAtMs: 1, reason: 'edit', grantRoot: null } });
  assert.equal(allowReason(await pending(w, h)), 'File list unavailable');
});

test('review L-2: Interrupt is never reported requested when the client refused the call without writing it (outstanding call cap)', async () => {
  const w = await world();
  const h = await started(w);
  await prompted(w, h);
  await until(() => entry(w, h)!.active === true);
  const swallowed: string[] = [];
  w.fake.server().input = (l: string) => { swallowed.push(l); }; // the agent stops answering
  for (let i = 0; i < 32; i++) await w.c.op(1, { op: 'interrupt', handle: h });
  await settle();
  const written = swallowed.length;
  assert.notEqual((await w.c.op(1, { op: 'interrupt', handle: h }) as Any).status, 'requested');
  await settle();
  assert.equal(swallowed.length, written, 'nothing more was written');
});

test('review L-3: Quit (endAll) during a start whose handshake never answers resolves promptly', { timeout: 30_000 }, async () => {
  let w!: World;
  w = await world({ ps: (n, s) => { if (n === 1) w.fake.server().input = () => {}; return s(); } }); // initialize is never answered
  const start = w.c.op(1, { op: 'start', launchToken: w.token() });
  await settle();
  const r = await Promise.race([w.c.endAll(), new Promise((res) => setTimeout(() => res('stalled'), 3000))]);
  assert.notEqual(r, 'stalled', 'endAll waited for the handshake deadlines');
  await start;
});

test('review L-4: End reaches the service as a release (no control evidence left); a process exit as a loss', async () => {
  const s = await serviceSide();
  const pub = (cmd: Any) => { const r = s.apply(cmd); return cmd.type === 'control' && cmd.live ? r : true; };
  const ended = await world({ publish: pub });
  assert.deepEqual(await ended.c.op(1, { op: 'end', handle: await started(ended) }), { status: 'ended' });
  await settle();
  assert.equal(ended.published.filter((x) => x.type === 'control').at(-1)!.lost, false, 'End: released');
  assert.equal(s.evidence(), null, 'a released generation leaves no control evidence');
  const s2 = await serviceSide();
  const crashed = await world({ publish: (cmd) => { const r = s2.apply(cmd); return cmd.type === 'control' && cmd.live ? r : true; } });
  await started(crashed);
  crashed.fake.crash(1);
  await until(() => crashed.published.some((x) => x.type === 'control' && x.live === false));
  assert.equal(crashed.published.filter((x) => x.type === 'control').at(-1)!.lost, true, 'exit: lost');
  assert.deepEqual(s2.evidence(), { holder: 'this-xaibo', live: false, fresh: false }, 'a lost generation shows control lost');
});

test('review L-4: the control command carries lost only when live is false, as a boolean', () => {
  const ctl = { v: 1, type: 'control', agent: 'codex', profile: 'p1', session: TID, gen: U(0xb001) };
  for (const ok of [{ ...ctl, live: false, lost: false }, { ...ctl, live: false, lost: true }, { ...ctl, live: true }])
    assert.deepEqual(parseServiceCommand(ok), ok, JSON.stringify(ok));
  for (const bad of [{ ...ctl, live: true, lost: false }, { ...ctl, live: false, lost: 'yes' }, { ...ctl, live: false, lost: null }])
    assert.equal(parseServiceCommand(bad), null, JSON.stringify(bad));
});

test('review L9 (stronger): a real card answered before it was ever listed or pushed is rejected; once shown it can be answered', async () => {
  const w = await world();
  const h = await started(w);
  await settle();
  const before = w.uuids.length, pushes = w.pushes.length;
  send(w, cmd('never-shown', 'ls'));
  await new Promise((r) => setImmediate(r)); // after the fake's delivery, before the coalesced push
  assert.equal(w.uuids.length, before + 1, 'the card exists');
  const card = w.uuids.at(-1)!;
  assert.equal(JSON.stringify(w.pushes.slice(pushes)).includes(card), false, 'not pushed yet');
  assert.deepEqual(await respond(w, h, { card }, 'accept'), { status: 'rejected' });
  await settle();
  assert.equal(replies(w, 'never-shown').length, 0);
  assert.ok(JSON.stringify(w.pushes.slice(pushes)).includes(card), 'pushed now');
  w.advance(1000);
  assert.deepEqual(await respond(w, h, { card }, 'accept'), { status: 'sent' }, 'the same card, once shown');
});


// ---- D-A-15 Part C (XAIBO-PROD-707; design .handoff/v1a-d15-design.md Part C with review C-M1..C-M3, C-L1..C-L4): thread/resume and
// thread/fork from a main-issued ticket. Params are exactly { threadId, excludeTurns: true }; the reply id is checked (resume: the same
// id and the spawn cwd; fork: a new uuid forked from the source); the pin is the exact version of the granted bytes; resume needs a
// stored session main re-reads right before spawn as not live, under the shared EC-20 lock taken first; fork runs at any liveness.

test('C-M1: the pin is checked against exactVersion of the granted bytes after revalidate, with the launch environment ptyEnv built', async () => {
  const w = await world();
  await started(w);
  assert.equal(w.versions.length, 1, 'one exact-version read per start');
  const v = w.versions[0]!;
  assert.deepEqual([v.exe, v.sha], [w.exe, (await fingerprint(w.exe))!.exeSha256]);
  assert.equal(isPtyEnv(v.env), true);
  for (const k of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'NODE_OPTIONS', 'XAIBO_CANARY', 'CODEX_HOME']) assert.equal(k in v.env, false, k);
  const ungranted = await world({ grant: false });
  assert.deepEqual(await ungranted.c.op(1, { op: 'start', launchToken: ungranted.token() }), { status: 'refused', reason: 'grant' });
  assert.equal(ungranted.versions.length, 0, 'read only for a granted executable (after revalidate)');
});

test('C-M1: the service says 0.160.0 but the granted bytes print another version (or none): refused version, nothing spawned (start, resume, fork)', async () => {
  for (const exact of ['0.161.0', '0.160.0-beta', null])
    for (const from of [undefined, RESUME, FORK_OF]) {
      const w = await world({ exact });
      assert.deepEqual(await startFrom(w, from), { status: 'refused', reason: 'version' }, `${exact} ${from?.op ?? 'start'}`);
      assert.equal(w.fake.calls.spawned.length, 0);
      assert.equal(w.c.controlled(SESSION, NATIVE), false, 'a refused resume releases its reservation');
    }
});

test('C-M1, A-L3: the bytes changed while their version was read: refused grant, nothing spawned', async () => {
  const w = await world({ exact: async (exe) => { writeFileSync(exe, '#!/bin/sh\necho swapped\n'); return '0.160.0'; } });
  assert.deepEqual(await w.c.op(1, { op: 'start', launchToken: w.token() }), { status: 'refused', reason: 'grant' });
  assert.equal(w.fake.calls.spawned.length, 0);
});

test('resume sends exactly { threadId, excludeTurns: true } (C-L1, threat 2) in the stored cwd; the reply keeps the id; control binds that thread', async () => {
  const w = await world();
  const r = await startFrom(w, RESUME);
  assert.equal(r.status, 'started', JSON.stringify(r));
  await until(() => entry(w, r.handle)?.state === 'controlled');
  assert.deepEqual(methods(w), ['initialize', 'initialized', 'thread/resume'], 'never thread/start for a resume');
  assert.deepEqual(w.fake.server().received.find((m: Any) => m.method === 'thread/resume')!.params, { threadId: TID, excludeTurns: true });
  assert.equal(w.fake.calls.spawned[0]!.cwd, w.cwd);
  assert.equal(entry(w, r.handle)!.session, TID);
  assert.ok(w.published.some((x) => x.type === 'control' && x.live === true && x.session === TID));
  assert.deepEqual(w.targets, [SESSION], 'the stored session re-read before spawn');
  assert.deepEqual(w.locks[0], [SESSION, NATIVE], 'the shared lock asked with the session and its thread');
});

test('fork sends exactly { threadId, excludeTurns: true }; control binds the new uuid forked from the source', async () => {
  const w = await world();
  const r = await startFrom(w, FORK_OF);
  assert.equal(r.status, 'started', JSON.stringify(r));
  await until(() => entry(w, r.handle)?.state === 'controlled');
  assert.deepEqual(methods(w), ['initialize', 'initialized', 'thread/fork']);
  assert.deepEqual(w.fake.server().received.find((m: Any) => m.method === 'thread/fork')!.params, { threadId: TID, excludeTurns: true });
  assert.equal(entry(w, r.handle)!.session, FORK);
  assert.ok(w.published.some((x) => x.type === 'control' && x.live === true && x.session === FORK));
  assert.equal(w.published.some((x) => x.type === 'control' && x.session === TID), false, 'the source thread is never bound');
  assert.equal(w.c.controlled(SESSION, NATIVE), false, 'a fork takes no lock on its source');
  assert.equal(w.c.controlled(99, { ...NATIVE, thread: FORK }), true, 'C-M3: the forked thread is locked by its id');
});

test('C-L2: a resume reply with another thread id or another cwd fails the handshake and tears down', async () => {
  const s = loadScenario('approval');
  const replies = [(cwd: string) => ({ thread: { ...s.thread, id: U(0xbad), cwd }, ...s.threadStart, cwd }), (cwd: string) => ({ thread: { ...s.thread, id: TID, cwd }, ...s.threadStart, cwd: '/tmp/xaibo-fixture/elsewhere' }),
    (cwd: string) => ({ thread: { ...s.thread, id: TID, cwd } }), () => ({ thread: null })];
  for (const resume of replies) {
    const w = await world({ reply: { resume } });
    assert.deepEqual(await startFrom(w, RESUME), { status: 'refused', reason: 'handshake' });
    await until(() => w.fake.exited());
    assert.deepEqual(w.c.list(), []);
    assert.equal(w.published.some((x) => x.type === 'control' && x.live === true), false);
    assert.equal(w.c.controlled(SESSION, NATIVE), false);
  }
});

test('C-L2: a fork reply with the source id, a non-uuid id or another forkedFromId fails the handshake and tears down', async () => {
  const s = loadScenario('approval');
  const t = (o: Any) => (cwd: string): Any => ({ thread: { ...s.thread, cwd, ...o }, ...s.threadStart, cwd });
  const elsewhere = (cwd: string): Any => ({ ...t({ id: FORK, forkedFromId: TID })(cwd), cwd: '/tmp/xaibo-fixture/elsewhere' }); // review L1 (707): the fork's sandbox root
  for (const fork of [t({ id: TID, forkedFromId: TID }), t({ id: 'not-a-uuid', forkedFromId: TID }), t({ id: FORK, forkedFromId: null }), t({ id: FORK, forkedFromId: U(0x77) }), elsewhere]) {
    const w = await world({ reply: { fork } });
    assert.deepEqual(await startFrom(w, FORK_OF), { status: 'refused', reason: 'handshake' }, JSON.stringify(fork('/x').thread.id));
    await until(() => w.fake.exited());
    assert.deepEqual(w.c.list(), []);
    assert.equal(w.published.some((x) => x.type === 'control' && x.live === true), false);
  }
});

test('review L5 on resume and fork: approvals never, another reviewer or full access are shown before the first prompt', async () => {
  const s = loadScenario('approval');
  const risky = { approvalPolicy: 'never', approvalsReviewer: 'auto_review', sandbox: { type: 'dangerFullAccess' } };
  const w = await world({ reply: { resume: (cwd) => ({ thread: { ...s.thread, id: TID, cwd }, ...s.threadStart, cwd, ...risky }),
    fork: (cwd) => ({ thread: { ...s.thread, id: FORK, forkedFromId: TID, cwd }, ...s.threadStart, cwd, ...risky }) } });
  for (const from of [RESUME, FORK_OF]) {
    const r = await startFrom(w, from);
    assert.equal(r.status, 'started', JSON.stringify(r));
    assert.deepEqual([...entry(w, r.handle)!.warnings].sort(), ['approvals-never', 'full-access', 'reviewer-not-user'], from.op);
  }
});

test('EC-20, OQ-C2: resume of a session that is live or uncertain is refused with no override; fork runs at any liveness', async () => {
  for (const liveness of ['live', 'uncertain'] as const) {
    const w = await world({ target: (n, cwd) => (n === SESSION ? stored(cwd, { liveness }) : null) });
    assert.deepEqual(await startFrom(w, RESUME), { status: 'refused', reason: 'concurrent' }, liveness);
    assert.equal(w.fake.calls.spawned.length, 0);
    assert.equal(w.c.controlled(SESSION, NATIVE), false, 'released');
    assert.equal((await startFrom(w, FORK_OF)).status, 'started', `fork while ${liveness}`);
  }
});

test('the stored session is re-read right before spawn (after the version read): a liveness change then refuses', async () => {
  let liveness: ResumeTarget['liveness'] = 'not-live';
  const w = await world({ exact: async () => { liveness = 'live'; return '0.160.0'; }, target: (n, cwd) => (n === SESSION ? stored(cwd, { liveness }) : null) });
  assert.deepEqual(await startFrom(w, RESUME), { status: 'refused', reason: 'concurrent' });
  assert.equal(w.fake.calls.spawned.length, 0);
});

test('C-L3, C-L4: the re-read target must be the ticket\'s Codex session (same profile and thread, app-server eligible, its cwd); else refused target', async () => {
  const cases: [string, (cwd: string) => ResumeTarget | null][] = [
    ['gone', () => null], ['another agent', (cwd) => stored(cwd, { agent: 'claude' })], ['another profile', (cwd) => stored(cwd, { profileId: 'p2' })],
    ['another thread', (cwd) => stored(cwd, { nativeId: U(0x99) })], ['not an app-server kind (Desktop, VS Code, plugin)', (cwd) => stored(cwd, { appserver: false })],
    ['cwd unknown', (cwd) => stored(cwd, { cwd: null })], ['another cwd', (cwd) => stored(cwd, { cwd: join(cwd, '..') })],
  ];
  for (const [why, t] of cases)
    for (const from of [RESUME, FORK_OF]) {
      const w = await world({ target: (n, cwd) => (n === SESSION ? t(cwd) : null) });
      assert.deepEqual(await startFrom(w, from), { status: 'refused', reason: 'target' }, `${why} (${from.op})`);
      assert.equal(w.fake.calls.spawned.length, 0);
    }
});

test('C-L4: a ticket\'s from is checked: a non-uuid thread or a bad session number spawns nothing', async () => {
  for (const from of [{ ...RESUME, thread: 'not-a-uuid' }, { ...RESUME, thread: TID.toUpperCase() }, { ...RESUME, session: 0 }, { ...RESUME, session: 1.5 }, { ...FORK_OF, thread: '' }, { ...RESUME, op: 'read' }]) {
    const w = await world();
    assert.equal((await startFrom(w, from)).status, 'refused', JSON.stringify(from));
    assert.equal(w.fake.calls.spawned.length, 0);
  }
});

test('C-L4 (flow M9): a stored cwd inside a blocked worktree refuses resume and fork', async () => {
  for (const from of [RESUME, FORK_OF]) {
    const w = await world({ worktree: true });
    assert.deepEqual(await startFrom(w, from), { status: 'refused', reason: 'worktree' }, from.op);
    assert.deepEqual([w.worktrees, w.fake.calls.spawned.length], [[w.cwd], 0]);
  }
});

test('C-M2: resume while the session is controlled elsewhere (embedded terminal, ACP, a flow reservation) is refused; fork is not locked', async () => {
  const w = await world({ locked: () => true });
  assert.deepEqual(await startFrom(w, RESUME), { status: 'refused', reason: 'controlled' });
  assert.equal(w.fake.calls.spawned.length, 0);
  assert.deepEqual(w.locks, [[SESSION, NATIVE]]);
  assert.equal((await startFrom(w, FORK_OF)).status, 'started');
});

test('C-M2: the resume reserves its session before any await; a second resume is refused while the first starts or runs; End releases it', async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const w = await world({ exact: async () => { await gate; return '0.160.0'; } });
  const first = startFrom(w, RESUME);
  await until(() => w.versions.length === 1);
  assert.equal(w.c.controlled(SESSION), true, 'reserved from the start, before the version read and the spawn');
  assert.deepEqual(await startFrom(w, RESUME), { status: 'refused', reason: 'controlled' });
  open();
  const r = await first;
  assert.equal(r.status, 'started', JSON.stringify(r));
  assert.deepEqual(await startFrom(w, RESUME), { status: 'refused', reason: 'controlled' }, 'running');
  assert.equal(w.fake.calls.spawned.length, 1);
  assert.equal((await w.c.op(1, { op: 'end', handle: r.handle }) as Any).status, 'ended');
  assert.equal(w.c.controlled(SESSION, NATIVE), false);
});

test('C-M3: a thread started here is locked by (profile, thread id) whatever the session number: app-server resume of its stored session refused', async () => {
  const w = await world();
  const h = await started(w);
  assert.equal(w.c.controlled(99, NATIVE), true);
  assert.equal(w.c.controlled(99, { ...NATIVE, profile: 'p2' }), false);
  assert.equal(w.c.controlled(99), false, 'no session number recorded for a started thread');
  assert.deepEqual(await startFrom(w, RESUME), { status: 'refused', reason: 'controlled' }, 'not live, still locked');
  assert.equal((await w.c.op(1, { op: 'end', handle: h }) as Any).status, 'ended');
  assert.equal(w.c.controlled(99, NATIVE), false);
  assert.equal((await startFrom(w, RESUME)).status, 'started');
});

test('the service refusing a resumed thread\'s binding (another live generation) tears the process down: refused controlled', async () => {
  const w = await world({ bindOk: false });
  assert.deepEqual(await startFrom(w, RESUME), { status: 'refused', reason: 'controlled' });
  await until(() => w.fake.exited());
  assert.deepEqual(w.c.list(), []);
  assert.equal(w.c.controlled(SESSION, NATIVE), false);
});

test('C-L4: the renderer can never name a thread, session or op for a start (from is set only by main\'s issue)', () => {
  const t = U(1);
  for (const bad of [{ op: 'start', launchToken: t, from: RESUME }, { op: 'start', launchToken: t, thread: TID }, { op: 'start', launchToken: t, session: 7 },
    { op: 'resume', launchToken: t }, { op: 'fork', launchToken: t, thread: TID }, { op: 'start', launchToken: t, threadId: TID }])
    assert.equal(parseOwnedOp(bad), null, JSON.stringify(bad));
});

// ---- the shared EC-20 lock across the embedded terminal, ACP and app-server (C-M2, C-M3), as index.ts composes it ----

/** main's launch flow over the same data dir, for a Codex embedded resume of session 7 (grant codex-resume, confirmed). */
function codexFlow(w: World, lock: (s: number, n?: Any) => boolean, embed: (r: Any) => Promise<Any>) {
  let mono = 0;
  return launchFlow({
    dataDir: w.dataDir, now: () => 5_000, mono: () => mono, uuid: () => randomUUID(),
    info: async () => [{ agent: 'codex', name: 'Codex', version: '0.160.0', executable: w.exe, names: ['codex'], launch: { args: [], preallocatedId: false },
      profiles: [{ id: 'p1', label: 'Default', default: true, envKey: null }] }],
    confirm: async () => { mono += 1_000; return true; },
    spawner: { open: async () => true }, register: async () => true, remove: () => {}, openExternal: async () => {},
    target: async (s) => (s === SESSION ? stored(w.cwd, { resume: { args: ['resume', '{id}'] } }) : null),
    embed: embed as never,
    controlled: (s: number, n?: Any) => lock(s, n),
  }) as Any;
}

test('C-M2: an embedded resume held in its embed step (version read) reserves the session: an app-server resume of it is refused', async () => {
  let flow: Any, w!: World, release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  const lock = (s: number, n?: Any) => flow.reserved(s) || w.c.controlled(s, n as never);
  w = await world({ locked: lock });
  flow = codexFlow(w, lock, async () => { await held; return { status: 'started', handle: 'h-1' }; });
  const p = await flow.resumePreview(SESSION, 'resume', true, 'embedded');
  assert.equal(p.status, 'ok', JSON.stringify(p));
  const launching = flow.launch(p.previewId);
  await until(() => flow.reserved(SESSION) === true);
  assert.deepEqual(await startFrom(w, RESUME), { status: 'refused', reason: 'controlled' });
  assert.equal(w.fake.calls.spawned.length, 0);
  release();
  assert.equal((await launching).status, 'started');
  assert.equal(flow.reserved(SESSION), false, 'the reservation ends with the embed step (the bridge holds it from then)');
});

test('C-M2: an app-server resume held at its version read reserves the session: the flow\'s embedded resume of it is refused at launch', async () => {
  let flow: Any, w!: World, open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const lock = (s: number, n?: Any) => flow.reserved(s) || w.c.controlled(s, n as never);
  const embeds: Any[] = [];
  w = await world({ locked: lock, exact: async () => { await gate; return '0.160.0'; } });
  flow = codexFlow(w, lock, async (r) => { embeds.push(r); return { status: 'started', handle: 'h-1' }; });
  const p = await flow.resumePreview(SESSION, 'resume', true, 'embedded');
  assert.equal(p.status, 'ok', JSON.stringify(p));
  const owning = startFrom(w, RESUME);
  await until(() => w.versions.length === 1);
  assert.deepEqual(await flow.launch(p.previewId), { status: 'refused', code: 'controlled' });
  assert.equal(embeds.length, 0);
  open();
  assert.equal((await owning).status, 'started');
});

test('C-M3: a running thread/start channel locks its stored session against an embedded or external resume, whatever the liveness', async () => {
  let flow: Any, w!: World;
  const lock = (s: number, n?: Any) => flow.reserved(s) || w.c.controlled(s, n as never);
  w = await world({ locked: lock });
  flow = codexFlow(w, lock, async () => ({ status: 'started', handle: 'h-1' }));
  await started(w);
  for (const destination of ['embedded', 'external'])
    assert.deepEqual(await flow.resumePreview(SESSION, 'resume', true, destination), { status: 'refused', code: 'controlled' }, destination);
});

test('C-M2 wiring: index.ts composes one controlled() over the embedded terminal, ACP, app-server and the flow reservation, used by all three', () => {
  const index = readFileSync(new URL('../../../src/main/index.ts', import.meta.url), 'utf8');
  assert.match(index, /owned\.controlled\(/, 'app-server channels are part of the lock');
  assert.match(index, /launches\.reserved\(/, 'the flow reservation is part of the lock');
  assert.match(index, /acp\.controlled\(/);
  assert.doesNotMatch(index, /locked: \(session\) => bridge\.controlled\(session\)/, 'ACP no longer checks the embedded terminal alone');
  assert.match(index, /exactVersion/);
});

test('catalog: the Codex app-server compatibility row says resumable verified with the V1A-T05 live check; TUI resume of app-server threads stays disabled', () => {
  const row = loadCatalog().agents.find((a) => a.id === 'codex')!.compatibility!.find((r) => r.surface === 'app-server' && r.version === '0.160.0')!;
  assert.equal(row.resumable, 'verified');
  assert.match(row.evidence, /V1A-T05 live check/);
  assert.doesNotMatch(row.note ?? '', /resume not exercised/);
  assert.equal(loadCatalog().sessionKinds.find((k) => k.agent === 'codex' && k.id === 'xaibo-appserver')!.resumeDisabled, 'App-server thread resume in the TUI not verified (S6)');
});


// ---- XAIBO-PROD-707 code review (.handoff/v1a-707-review.md): M1, L2, L3 (M2 in resume-target.test.ts, L1 in the fork-reply test above) ----

test('review M1 (707): the bytes swapped during the worktree check or the stored-session re-read: refused grant, nothing spawned (last revalidate right before spawn)', async () => {
  for (const at of ['worktree', 'target'] as const)
    for (const from of [RESUME, FORK_OF]) {
      let w!: World;
      const swap = () => writeFileSync(w.exe, '#!/bin/sh\necho swapped\n');
      w = await world(at === 'worktree' ? { worktree: () => { swap(); return false; } } : { target: (n, cwd) => { swap(); return n === SESSION ? stored(cwd) : null; } });
      assert.deepEqual(await startFrom(w, from), { status: 'refused', reason: 'grant' }, `${at} (${from.op})`);
      assert.equal(w.fake.calls.spawned.length, 0);
    }
});

test('review L2 (707): a resume reply cwd given through a symlink to the spawn cwd is accepted; another real folder fails the handshake', async () => {
  const s = loadScenario('approval');
  const via = (name: string) => (cwd: string): Any => ({ thread: { ...s.thread, id: TID, cwd: join(cwd, '..', name) }, ...s.threadStart, cwd: join(cwd, '..', name) });
  const ok = await world({ reply: { resume: via('link-to-work') } });
  symlinkSync(ok.cwd, join(ok.cwd, '..', 'link-to-work'));
  const r = await startFrom(ok, RESUME);
  assert.equal(r.status, 'started', JSON.stringify(r));
  assert.equal(entry(ok, r.handle)!.session, TID);
  const bad = await world({ reply: { resume: via('link-to-bin') } });
  symlinkSync(join(bad.cwd, '..', 'bin'), join(bad.cwd, '..', 'link-to-bin'));
  assert.deepEqual(await startFrom(bad, RESUME), { status: 'refused', reason: 'handshake' });
  await until(() => bad.fake.exited());
});

test('review L3 (707): a resumed channel whose control is refused after a service restart is torn down (never two writers)', async () => {
  let binds = 0;
  const w = await world({ publish: (cmd) => (cmd.type === 'control' && cmd.live ? binds++ === 0 : true) });
  const r = await startFrom(w, RESUME);
  assert.equal(r.status, 'started', JSON.stringify(r));
  await until(() => entry(w, r.handle)?.state === 'controlled');
  await w.c.service(false);
  await w.c.service(true);
  assert.equal(binds, 2, 'bound again after the restart, and refused');
  await until(() => w.fake.exited());
  await until(() => !w.c.controlled(SESSION, NATIVE)); // released once the exit is observed
  assert.notEqual(entry(w, r.handle)?.state, 'controlled');
});

// ---- XAIBO-PROD-709 code review (.handoff/v1a-t05b-code-review.md L3-L7, L9) ----

test('T05b code review L4: a renderer op never starts a channel; other renderer ops pass through', async () => {
  const w = await world();
  assert.deepEqual(await w.c.fromRenderer(1, { op: 'start', launchToken: w.token() }), { status: 'refused', reason: 'invalid' });
  assert.equal(w.fake.calls.spawned.length, 0);
  assert.deepEqual(await w.c.fromRenderer(1, { op: 'list' }), { status: 'list', channels: [] });
});

test('T05b code review L5: homeOf turns the chosen profile into the home the app-server runs under', () => {
  assert.deepEqual(homeOf([], null), { default: true });
  assert.deepEqual(homeOf(['CODEX_HOME'], '/tmp/xaibo-fixture/alt'), { key: 'CODEX_HOME', root: '/tmp/xaibo-fixture/alt' });
  assert.deepEqual(homeOf(['CODEX_HOME'], null), { key: 'CODEX_HOME', root: null });
});

test('T05b code review L6: the entry carries main\'s prompt state (idle, sending, unknown)', async () => {
  const w = await world();
  const h = await started(w);
  assert.equal(entry(w, h)?.prompt, 'idle');
  await prompted(w, h);
  assert.ok(w.pushes.some((l) => l.find((e: Any) => e.handle === h)?.prompt === 'sending'), 'pushed while the turn/start call is in flight');
  assert.equal(entry(w, h)?.prompt, 'idle');
});

test('T05b code review L3: authority stale replaces an older notice while the service is down', async () => {
  const w = await world({ scenario: loadScenario('oversize') });
  const h = await started(w);
  await prompted(w, h);
  await until(() => entry(w, h)?.notice === 'A request could not be shown (too large)');
  await w.c.service(false);
  assert.equal(entry(w, h)?.notice, 'Control unavailable — authority stale');
});

test('T05b code review L7: Quit closes an open Deny sheet: nothing is sent', async () => {
  let release: () => void = () => {};
  const w = await world({ confirmImpl: (_k, _d, signal) => new Promise<boolean>((res) => { release = () => res(true); signal?.addEventListener('abort', () => res(false)); }) });
  const h = await started(w);
  await prompted(w, h);
  const card = await pending(w, h);
  const answer = respond(w, h, card, 'decline');
  await settle();
  w.c.admission(false);
  assert.equal((await answer).status, 'cancelled');
  release();
  assert.deepEqual(replies(w, 0), [], 'no decline sent');
});

test('T05b code review L9: Agent protocol is offered only while a channel slot is free (checked before the grant dialog)', async () => {
  const w = await world({ limits: { live: 1 } });
  assert.equal(w.c.available(), null);
  await started(w);
  assert.equal(w.c.available(), 'Agent protocol limit reached. End an owned channel first.');
});

// ---- v1-A gate round 1, fix unit GA-1 (XAIBO-PROD-711) ----

test('GA-1 g1: End of a child that outlives accepted signals (targets found) is failed; the entry stays listed and the EC-20 lock held', { timeout: 10_000 }, async () => {
  const w = await world({ stuck: true });
  const r = await startFrom(w, RESUME);
  assert.equal(r.status, 'started', JSON.stringify(r));
  await until(() => entry(w, r.handle)?.state === 'controlled');
  assert.deepEqual(await w.c.op(1, { op: 'end', handle: r.handle }), { status: 'failed' });
  assert.ok(entry(w, r.handle), 'never deleted while the child may run');
  assert.equal(w.c.controlled(SESSION, NATIVE), true);
});

test('review round 1 #3: SIGKILL takes the found targets out of ps but hold() never reports the exit: End is failed; the entry stays listed', { timeout: 10_000 }, async () => {
  const w = await world({ hang: true });
  const r = await startFrom(w, RESUME);
  assert.equal(r.status, 'started', JSON.stringify(r));
  await until(() => entry(w, r.handle)?.state === 'controlled');
  assert.deepEqual(await w.c.op(1, { op: 'end', handle: r.handle }), { status: 'failed' });
  assert.ok(entry(w, r.handle), 'never deleted while the direct child may run');
  assert.ok(w.fake.calls.killed.includes('SIGKILL'), 'the direct child was killed through its own handle');
});

test('GA-1 b1: a turn/start reply and its turn/completed in one stdout chunk leave no active turn; the next prompt is sent', async () => {
  const done = JSON.stringify({ method: 'turn/completed', params: { threadId: TID, turn: { id: TURN, items: [], itemsView: 'notLoaded', status: 'completed', error: null, startedAt: 1, completedAt: 2, durationMs: 1000 } } });
  // as hold() hands over every line of one chunk before an awaiting prompt() resumes
  const w = await world({ scenario: { ...loadScenario('approval'), steps: {} }, wrap: (spawn) => (file, args, op) => spawn(file, args, { ...op, onLine: (line) => {
    op.onLine(line);
    if ((JSON.parse(line) as Any).result?.turn?.id === TURN) op.onLine(done);
  } }) });
  const h = await started(w);
  await prompted(w, h);
  await settle();
  assert.equal(entry(w, h)!.active, false);
  assert.deepEqual(await w.c.op(1, { op: 'prompt', handle: h, text: 'again' }), { status: 'sent' });
});

test('GA-1 b2: a detached channel (thread not loaded after a service restart, or notLoaded) disconnects its pending cards', async () => {
  const notListed = (spawn: ReturnType<typeof fakeSpawn>['spawn']): ReturnType<typeof fakeSpawn>['spawn'] => (file, args, op) =>
    spawn(file, args, { ...op, onLine: (line) => op.onLine(line.replace(`"data":["${TID}"]`, '"data":[]')) });
  const w = await world({ wrap: notListed });
  const h = await started(w);
  await prompted(w, h);
  const card = await pending(w, h);
  await w.c.service(false);
  await w.c.service(true);
  await until(() => entry(w, h)?.state === 'detached');
  assert.equal(entry(w, h)!.requests.find((x: Any) => x.card === card.card)?.outcome, 'disconnected', 'service restart');
  const n = await world();
  const hn = await started(n);
  await prompted(n, hn);
  const cn = await pending(n, hn);
  send(n, { method: 'thread/status/changed', params: { threadId: TID, status: { type: 'notLoaded' } } });
  await until(() => entry(n, hn)?.state === 'detached');
  assert.equal(entry(n, hn)!.requests.find((x: Any) => x.card === cn.card)?.outcome, 'disconnected', 'notLoaded');
});

test('GA-1 b3: a user-input question whose id is __proto__ is answered as an own key, never lost to the prototype', async () => {
  const w = await world();
  const h = await started(w);
  send(w, { id: 9, method: 'item/tool/requestUserInput', params: { threadId: TID, turnId: TURN, itemId: 'item-input-9',
    questions: [{ id: '__proto__', header: 'Name', question: 'Pick a name', isOther: false, isSecret: false, options: null }], isBlocking: true, autoResolutionMs: null } });
  const card = await pending(w, h);
  assert.deepEqual(await respond(w, h, card, 'answer', JSON.parse('{"__proto__":"x"}')), { status: 'sent' });
  await until(() => replies(w, 9).length === 1);
  assert.equal(JSON.stringify(replies(w, 9)[0]), '{"id":9,"result":{"answers":{"__proto__":{"answers":["x"]}}}}');
});

test('GA-1 d2: a resume sends session.start, so a session ended earlier works again once its resumed turn starts', async () => {
  const s = await serviceSide();
  const a = loadScenario('approval'); // the turn starts; no approval request follows (that would read waiting-for-permission)
  const w = await world({ scenario: { ...a, steps: { 'turn/start': a.steps['turn/start']!.slice(0, 2) } }, publish: (cmd) => { const r = s.apply(cmd); return cmd.type === 'control' && cmd.live ? r : true; } });
  await started(w);
  w.fake.crash(1);
  await until(() => s.status()?.lifecycle === 'ended');
  const r = await startFrom(w, RESUME);
  assert.equal(r.status, 'started', JSON.stringify(r));
  await until(() => entry(w, r.handle)?.state === 'controlled');
  const gen = w.published.filter((x) => x.type === 'control' && x.live).at(-1)!.gen;
  assert.ok(w.published.some((x) => x.type === 'owned' && x.gen === gen && x.evs.some((e: Any) => e.k === 'session.start')), 'session.start for the resumed generation');
  await prompted(w, r.handle);
  await until(() => entry(w, r.handle)!.active === true);
  await settle();
  assert.equal(s.status()!.lifecycle, 'busy');
});

// ---- v1-A gate round 1, GA-3 (.handoff/gateA-r1-triage.md) ----

test('GA-3 d1: a running app-server channel reports its cwd for the worktree in-use check', async () => {
  const w = await world();
  await started(w);
  assert.deepEqual((w.c as unknown as { cwds(): string[] }).cwds(), [realpathSync.native(w.cwd)]);
});

// ---- v1-A gate round 2, GA-6 (.handoff/gateA-r2-triage.md, Main process) ----

test('GA-6 R-m3: a channel whose app-server exits by itself frees its cwd once its processes are proven gone (cwds() empty)', async () => {
  const w = await world();
  await started(w);
  w.fake.crash(1);
  await until(() => w.fake.exited());
  await until(() => w.kills.some(([pid, sig]) => pid === 7000 && sig === 'SIGKILL')); // the exit sweep took the descendant
  await settle();
  assert.deepEqual((w.c as unknown as { cwds(): string[] }).cwds(), [], 'no member left: the worktree is no longer in use');
});

test('GA-6 R-m5: one End sheet at a time across the registry: a second End (same or another channel) is refused busy', async () => {
  let release: () => void = () => {};
  const w = await world({ confirmImpl: (kind) => (kind === 'end' ? new Promise<boolean>((res) => { release = () => res(true); }) : Promise.resolve(true)) });
  const a = await started(w), b = await started(w);
  const first = w.c.op(1, { op: 'end', handle: a }) as Promise<Any>;
  await settle();
  const again = w.c.op(1, { op: 'end', handle: a }) as Promise<Any>, other = w.c.op(1, { op: 'end', handle: b }) as Promise<Any>;
  await settle();
  assert.equal(w.confirms.filter((k) => k === 'end').length, 1, 'one sheet open');
  assert.deepEqual(await again, { status: 'refused', reason: 'busy' });
  assert.deepEqual(await other, { status: 'refused', reason: 'busy' });
  release();
  assert.equal((await first).status, 'ended');
});

test('GA-6 R-m7: esc shows line and paragraph separators, soft hyphen, tag characters, interlinear annotation and Hangul fillers as escapes', () => {
  for (const cp of [0x2028, 0x2029, 0xad, 0xe0041, 0xe0001, 0xe007f, 0xfff9, 0xfffa, 0xfffb, 0x115f, 0x1160, 0x3164, 0xffa0]) {
    const ch = String.fromCodePoint(cp), out = esc(`a${ch}b`);
    assert.equal(out.includes(ch), false, `U+${cp.toString(16).toUpperCase()} left raw: ${JSON.stringify(out)}`);
    assert.match(out, new RegExp(`\\\\u\\{?0*${cp.toString(16)}\\}?`, 'i'), `U+${cp.toString(16).toUpperCase()} shown as an escape`);
  }
});

test('GA-6 minor 3: esc matches grants.ts UNSAFE: private-use, unassigned, unusual spaces and the braille blank are shown as escapes', () => {
  // private use (BMP and plane 15), an unassigned tag-block code point, no-break, em, ideographic spaces and the braille blank
  const chars = ['\u{E000}', '\u{F0000}', '\u{E0002}', '\u{A0}', '\u{2003}', '\u{3000}', '\u{2800}'];
  const raw = chars.filter((ch) => { const cp = ch.codePointAt(0)!, out = esc(`a${ch}b`); return out.includes(ch) || !new RegExp(`\\\\u\\{?0*${cp.toString(16)}\\}?`, 'i').test(out); });
  assert.deepEqual(raw.map((ch) => 'U+' + ch.codePointAt(0)!.toString(16).toUpperCase()), [], 'left raw instead of shown as an escape');
});

test('GA-6 Codex d2: service loss during the resume handshake: session.start is published on the first successful binding after the service is back', async () => {
  let w!: World;
  w = await world({ wrap: (spawn) => (file, args, op) => {
    const h = spawn(file, args, op);
    return { ...h, write: (s: string) => { if (s.includes('"thread/resume"')) void w.c.service(false); return h.write(s); } };
  } });
  const r = await startFrom(w, RESUME);
  assert.equal(r.status, 'started', JSON.stringify(r));
  await w.c.service(true);
  await until(() => entry(w, r.handle)?.state === 'controlled' && w.published.some((x) => x.type === 'control' && x.live));
  await settle();
  const gen = w.published.filter((x) => x.type === 'control' && x.live).at(-1)!.gen;
  assert.ok(w.published.some((x) => x.type === 'owned' && x.gen === gen && x.evs.some((e: Any) => e.k === 'session.start')), 'session.start for the rebound generation');
});

// ---- V1C-T08b (XAIBO-PROD-760; plan V1C-T08 record F r4 section 4): the MCP control adapter ----

test('V1C-T08b: MCP adapter: target by generation with the current turn; compare-and-write on the bound turn only; evidence of the end', async () => {
  const w = await world();
  const h = await started(w);
  const gen = w.published.filter((c: Any) => c.type === 'control' && c.live).at(-1)!.gen as string;
  const key = { agent: 'codex', profile: 'p1', sessionId: TID };
  assert.deepEqual(w.c.mcp.target(gen, key), { handle: h, turn: null });
  assert.equal(w.c.mcp.target('00000000-0000-4000-8000-00000000ffff', key), null, 'another generation');
  assert.equal(w.c.mcp.target(gen, { ...key, profile: 'p9' }), null, 'another profile');
  await prompted(w, h);
  await until(() => entry(w, h)!.active === true);
  assert.deepEqual(w.c.mcp.target(gen, key), { handle: h, turn: TURN });
  assert.equal(w.c.mcp.controlled(h, gen), true);
  assert.equal(w.c.mcp.evidence(h, TURN), 'current');
  assert.equal(w.c.mcp.interrupt(h, gen, 'another-turn'), 'changed');
  assert.equal(w.c.mcp.interrupt(h, 'another-gen', TURN), 'changed');
  assert.equal(methods(w).includes('turn/interrupt'), false, 'nothing written on a mismatch');
  assert.equal(w.c.mcp.interrupt(h, gen, TURN), 'written');
  await until(() => methods(w).includes('turn/interrupt'));
  assert.deepEqual(w.fake.server().received.find((m: Any) => m.method === 'turn/interrupt')!.params, { threadId: TID, turnId: TURN });
  send(w, { method: 'turn/completed', params: { threadId: TID, turn: { id: TURN, items: [], itemsView: 'notLoaded', status: 'interrupted', error: null, startedAt: 1, completedAt: 2, durationMs: 1 } } });
  await until(() => entry(w, h)!.active === false);
  assert.equal(w.c.mcp.evidence(h, TURN), 'stopped');
  assert.equal(w.c.mcp.evidence('00000000-0000-4000-8000-00000000fffe', TURN), 'ended', 'an unknown channel: no turn can run there');
});

test('V1C-T08b code review 1: a detach, an unrelated completion or a malformed one is not evidence the bound turn ended', async () => {
  for (const after of [
    { method: 'thread/status/changed', params: { threadId: TID, status: { type: 'notLoaded' } } },
    { method: 'turn/completed', params: { threadId: TID, turn: { id: 'another-turn', status: 'completed' } } },
    { method: 'turn/completed', params: { threadId: TID, turn: { status: 'completed' } } },
  ]) {
    const w = await world();
    const h = await started(w);
    const gen = w.published.filter((c: Any) => c.type === 'control' && c.live).at(-1)!.gen as string;
    await prompted(w, h);
    await until(() => entry(w, h)!.active === true);
    assert.equal(w.c.mcp.controlled(h, gen), true); // (no interrupt: the fake completes an interrupted turn itself)
    send(w, after);
    await until(() => entry(w, h)!.active === false);
    assert.equal(w.c.mcp.evidence(h, TURN), 'lost', after.method);
  }
});
