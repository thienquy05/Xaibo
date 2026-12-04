// XAIBO V1A-T06 (design .handoff/v1a-t06-design.md with its adopted review fixes, .handoff/v1a-t06-review.md; PRD S-30, FR-21,
// FR-25, §5.5, EC-88, CRED14): the Agent protocol (ACP) client end to end through main's channel registry against the fake agent
// (test/fixtures/acp/fake-agent.ts): a real child spawned through hold() with a real launch grant, a fresh environment built by
// ptyEnv and temp HOME and data folders. The fake agent's catalog row enters only by injection (review L5); the service is a
// stand-in that records main's type:'acp' commands and acknowledges each new generation's binding. Teardown needs /bin/ps,
// which the macOS command sandbox denies, so the file skips there (as test/integration/pty-host.test.ts).
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAcpRegistry } from '../../../src/main/acp.ts';
import { fingerprint, grantLaunch } from '../../../src/main/launch/grants.ts';
import { exactVersion } from '../../../src/main/launch/version.ts';
import { psSnapshot } from '../../../src/main/pty/host.ts';
import { hold } from '../../../src/service/spawn.ts';
import { createAcpIntake, type AcpCommand as IntakeCommand } from '../../../src/service/adapters/generic/acp.ts';
import { loadCatalog } from '../../../src/service/catalog/validate.ts';
import { createControl } from '../../../src/service/status/control.ts';
import { parseReport, type ReportEvent } from '../../../src/shared/report/schema.ts';
import { canaries } from '../../helpers/canary.ts';
import { tempDir } from '../../helpers/tmp.ts';

function available(): string | false {
  try { execFileSync('/bin/ps', ['-p', String(process.pid)], { stdio: 'ignore' }); } catch { return '/bin/ps denied here (command sandbox)'; }
  return false;
}
const skip = available();
const T = { skip, timeout: 30_000 };
// Under test:electron process.execPath is Electron; the fake runs on the Node that npm ran instead (as test/helpers/fake-claude.ts).
const NODE = process.versions['electron'] ? (process.env['npm_node_execpath'] || process.env['NODE'] || process.execPath) : process.execPath;
const FAKE = pathToFileURL(join(import.meta.dirname, '..', '..', 'fixtures', 'acp', 'fake-agent.ts')).href;
const AGENT = 'fakeacp';
const VERSION = '1.0.0';
const ALL = ['start', 'load', 'resume', 'permission'];
const S1 = 'sess-0001';
const CANARY = canaries()['secret-generic']!;
const REPEAT = 'Conversation may repeat: agent history could not be matched';

type AcpCommand = { v: 1; type: 'acp'; agent: string; profile: string; session: string; generation: string; history: boolean; events: ReportEvent[] };
type Option = { id: string; kind: string; label: string; name: string; enabled: boolean };
type Pending = { token: string | null; kind: string; options: Option[] }; // XAIBO-PROD-710 (review M2): an answered request has no token
type Channel = { handle: string; authority: string; pending: Pending[]; coverage: string[] };
type Reply = { ok: boolean; result?: string; code?: string; channels?: Channel[] };
type Logged = { pid?: number; env?: Record<string, string>; argv?: string[]; in?: { id?: string | number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code: number } }; descendant?: number };
/** XAIBO-PROD-708 (D-A-15 Part B): agy is the fake started as agy with the bundled catalog's declaration and main's exact-version read. */
interface WorldOptions { scenario: string; operations?: string[]; data?: Record<string, unknown>; stored?: { nativeId: string }; refuse?: boolean; limits?: Record<string, unknown>; trusted?: Record<string, string>; agy?: boolean }
const BUNDLED_AGY = loadCatalog().agents.find((a) => a.id === 'agy')?.acp ?? null;
const ENABLED = new Set(['initialize', 'session/new', 'session/prompt', 'session/cancel', 'session/load', 'session/resume']);
interface Registry {
  start(q: { agent: string; profileId: string; cwd: string; op: string; session?: number; exe: string }): Promise<{ ok: boolean; handle?: string; reason?: string }>;
  handle(request: unknown, from: number): Promise<Reply>;
  acknowledge(generation: string, ok: boolean): void;
  window(id: number): void;
  serviceLost(): void;
  serviceBack(): void;
  endAll(): Promise<{ failed: boolean }>;
}

const opened: Registry[] = [];
afterEach(async () => { for (const r of opened.splice(0)) await r.endAll(); });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean | Promise<boolean>, what: string, ms = 10_000) {
  const end = Date.now() + ms;
  while (!(await f())) { if (Date.now() > end) throw new Error(`timeout: ${what}`); await sleep(25); }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function world(o: WorldOptions) {
  const dir = realpathSync.native(tempDir('xacp-i-'));
  const home = join(dir, 'home'), work = join(dir, 'work'), bin = join(dir, 'bin'), dataDir = join(dir, 'data');
  for (const d of [home, work, bin]) mkdirSync(d);
  const id = o.agy ? 'agy' : AGENT;
  const exe = join(bin, id);
  writeFileSync(exe, `#!${NODE}\nawait import(${JSON.stringify(FAKE)});\n`, { mode: 0o755 });
  if (o.data || o.agy) writeFileSync(join(work, 'fake-acp.json'), JSON.stringify({ ...o.data, ...(o.agy ? { scenario: o.scenario } : {}) }));
  if (o.agy && !BUNDLED_AGY) throw new Error('the bundled catalog declares no Agent protocol for agy');
  const acp = o.agy ? BUNDLED_AGY! : { args: [o.scenario], protocolVersion: 1 as const, verified: [{ version: VERSION, operations: o.operations ?? ALL, evidence: 'synthetic fake agent' }] };
  await grantLaunch(dataDir, `${id}-acp`, { exe, template: acp.args, envKeys: [] }, 'bundled', await fingerprint(exe));
  const cmds: AcpCommand[] = [], logs: string[] = [];
  // The service stand-in is the real intake and control registry (review: a stand-in that always acknowledges proves nothing):
  // bound or refused is acknowledged as src/service/index.ts does; restart() is a new service process (fresh control, nothing bound).
  const observed = new Set<string>();
  const service = () => createAcpIntake({ control: createControl(), ingest: () => {}, now: Date.now, log: () => {},
    stored: (agent: string, profile: string, sid: string) => (o.refuse || observed.has(`${agent}:${profile}:${sid}`) ? 'observed' : null) });
  let intake = service();
  const reg: Registry = createAcpRegistry({
    dataDir,
    trusted: { PATH: '/usr/bin:/bin', HOME: home, LANG: 'en_US.UTF-8', ...o.trusted },
    agent: (x: string) => (x === id ? { displayName: 'Fake agent', exe, names: [id], acp } : null),
    version: o.agy ? exactVersion : async () => VERSION, // agy: the real --version read of the granted bytes
    profile: () => ({ default: true }),
    confirmGrant: async () => false,
    confirmEnd: async () => true,
    stored: (session: number) => (o.stored && session === 1 ? { agent: id, profile: 'default', nativeId: o.stored.nativeId, cwd: work, acp: true, liveness: 'not-live' as const } : null),
    locked: () => false,
    send: (c: unknown) => {
      const cmd = c as AcpCommand;
      cmds.push(cmd);
      const r = intake.command(cmd as IntakeCommand);
      if (r !== 'accepted') queueMicrotask(() => reg.acknowledge(cmd.generation, r === 'bound'));
    },
    ended: (generation: string, lost: boolean) => intake.end(generation, lost),
    log: (event: string, fields?: unknown) => { logs.push(JSON.stringify([event, fields ?? null])); },
    ps: psSnapshot,
    kill: (pid: number, signal: NodeJS.Signals) => { try { process.kill(pid, signal); return true; } catch { return false; } },
    sleep,
    uuid: () => crypto.randomUUID(),
    ...(o.limits ? { limits: o.limits } : {}),
  });
  reg.window(1);
  opened.push(reg);
  const file = join(work, 'acp-log.jsonl');
  const lines = (): Logged[] => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Logged) : []);
  const op = (request: Record<string, unknown>) => reg.handle(request, 1);
  const channels = async () => (await op({ op: 'list' })).channels ?? [];
  return {
    reg, cmds, logs, work, exe, op, channels, lines,
    /** A new service process; the given sessions (agent:profile:id) are stored there as observed. */
    restart: (observedSessions: string[] = []) => { for (const s of observedSessions) observed.add(s); intake = service(); },
    start: (op: string = 'start', extra: { session?: number; cwd?: string } = {}) => reg.start({ agent: id, profileId: 'default', cwd: work, op, exe, ...extra }), // review M1: the preview's executable
    received: () => lines().flatMap((l) => (l.in ? [l.in] : [])),
    answers: (id: string | number) => lines().flatMap((l) => (l.in && l.in.method === undefined && l.in.id === id ? [l.in] : [])),
    pid: () => lines()[0]?.pid ?? 0,
    events: (history?: boolean) => cmds.filter((c) => history === undefined || c.history === history).flatMap((c) => c.events),
  };
}
type World = Awaited<ReturnType<typeof world>>;

async function started(w: World, op = 'start', extra: { session?: number } = {}) {
  const r = await w.start(op, extra);
  assert.equal(r.ok, true, `start: ${r.reason}`);
  await until(async () => (await w.channels()).some((c) => c.handle === r.handle && c.authority === 'controlled'), 'controlled');
  return r.handle!;
}
const channel = async (w: World, handle: string) => (await w.channels()).find((c) => c.handle === handle)!;
async function pendingOne(w: World, handle: string) {
  assert.deepEqual(await w.op({ op: 'prompt', handle, text: 'please write the file' }), { ok: true, result: 'sent' });
  await until(async () => (await channel(w, handle)).pending.length === 1, 'pending request');
  return (await channel(w, handle)).pending[0]!;
}
const kinds = (evs: ReportEvent[]) => evs.map((e) => e.event);
const projection = (evs: ReportEvent[]) => evs.map((e) => [e.event, e.item_id ?? null, e.payload['revision'] ?? null, e.payload['content'] ?? null]);
async function refused(w: World, op: string, reason: string, extra: { session?: number } = {}) {
  assert.deepEqual(await w.start(op, extra), { ok: false, reason });
}

// ---- EC-88: capability-negotiated, individually verified operations -------------------------------------------------

test('EC-88: no loadSession advertised: Load refused with "Agent protocol load unsupported"; the agent is torn down', T, async () => {
  const w = await world({ scenario: 'no-load', stored: { nativeId: S1 } });
  await refused(w, 'load', 'Agent protocol load unsupported', { session: 1 });
  assert.equal(w.received().some((m) => m.method === 'session/load'), false, 'session/load never sent');
  await until(() => w.pid() > 0 && !alive(w.pid()), 'agent gone');
});

test('EC-88: loadSession advertised but no verified row for load: "No verified agent protocol support"; nothing spawned', T, async () => {
  const w = await world({ scenario: 'basic', operations: ['start'], stored: { nativeId: S1 } });
  await refused(w, 'load', 'No verified agent protocol support', { session: 1 });
  assert.deepEqual(w.lines(), [], 'the agent never started');
});

test('EC-88 (D-A-15 Part B): resume runs only when verified and advertised (sessionCapabilities.resume); session/resume { sessionId, cwd, mcpServers: [] }', T, async () => {
  const unverified = await world({ scenario: 'basic', operations: ['start', 'load'], data: { resume: true }, stored: { nativeId: S1 } });
  await refused(unverified, 'resume', 'No verified agent protocol support', { session: 1 });
  assert.deepEqual(unverified.lines(), [], 'the agent never started');
  const silent = await world({ scenario: 'basic', stored: { nativeId: S1 } });
  await refused(silent, 'resume', 'Agent protocol resume unsupported', { session: 1 });
  assert.equal(silent.received().some((m) => /resume/.test(m.method ?? '')), false, 'not advertised: never sent');
  const verified = await world({ scenario: 'basic', data: { resume: true }, stored: { nativeId: S1 } });
  await started(verified, 'resume', { session: 1 });
  assert.deepEqual(verified.received().filter((m) => m.method === 'session/resume').map((m) => m.params), [{ sessionId: S1, cwd: verified.work, mcpServers: [] }]);
  const start = await world({ scenario: 'basic', operations: ['start'] });
  await started(start);
});

test('EC-88: a permission request stays pending until the owner responds; no auto-answer after a long wait', T, async () => {
  const w = await world({ scenario: 'permission', limits: { deadlines: { initialize: 300, newSession: 300, load: 300 } } });
  const h = await started(w);
  const p = await pendingOne(w, h);
  await sleep(1_500); // longer than every deadline: prompts and requests have none
  assert.equal((await channel(w, h)).pending.length, 1);
  assert.deepEqual(w.answers('perm-1'), [], 'Xaibo answered nothing on its own');
  assert.deepEqual(await w.op({ op: 'respond', handle: h, token: p.token, optionId: 'opt-allow' }), { ok: true, result: 'sent' });
  await until(() => w.answers('perm-1').length === 1, 'answer delivered');
  assert.deepEqual(w.answers('perm-1')[0]!.result, { outcome: { outcome: 'selected', optionId: 'opt-allow' } });
  const gen = w.cmds.at(-1)!.generation;
  const req = w.events(false).find((e) => e.event === 'permission.request');
  assert.match(req?.request_id ?? '', new RegExp(`^acp:${gen}:\\d+$`), 'review L-2: a client ordinal, never the agent id');
  await until(() => w.events(false).some((e) => e.event === 'permission.resolve' && e.request_id === req?.request_id), 'resolve evidence');
});

test('EC-88: respond with a foreign optionId, a stale token or a second time: rejected; the agent gets one answer', T, async () => {
  const w = await world({ scenario: 'permission' });
  const h = await started(w);
  const p = await pendingOne(w, h);
  assert.deepEqual(await w.op({ op: 'respond', handle: h, token: p.token, optionId: 'opt-unknown' }), { ok: true, result: 'rejected' });
  assert.deepEqual(await w.op({ op: 'respond', handle: h, token: crypto.randomUUID(), optionId: 'opt-allow' }), { ok: true, result: 'rejected' });
  assert.deepEqual(await w.op({ op: 'respond', handle: h, token: p.token, optionId: 'opt-deny' }), { ok: true, result: 'sent' });
  assert.deepEqual(await w.op({ op: 'respond', handle: h, token: p.token, optionId: 'opt-allow' }), { ok: true, result: 'rejected' });
  await until(() => w.answers('perm-1').length === 1, 'answer');
  await sleep(200);
  assert.equal(w.answers('perm-1').length, 1);
  assert.deepEqual(w.answers('perm-1')[0]!.result, { outcome: { outcome: 'selected', optionId: 'opt-deny' } });
});

test('EC-88: a disconnect invalidates pending requests (respond: disconnected; control lost)', T, async () => {
  const w = await world({ scenario: 'permission' });
  const h = await started(w);
  const p = await pendingOne(w, h);
  process.kill(w.pid(), 'SIGKILL');
  await until(async () => (await channel(w, h)).authority === 'lost', 'control lost');
  assert.deepEqual(await w.op({ op: 'respond', handle: h, token: p.token, optionId: 'opt-allow' }), { ok: true, result: 'disconnected' });
});

test('EC-88: interrupt answers pending permission requests cancelled (never selected), then sends session/cancel', T, async () => {
  const w = await world({ scenario: 'permission' });
  const h = await started(w);
  await pendingOne(w, h);
  assert.deepEqual(await w.op({ op: 'cancel', handle: h }), { ok: true, result: 'sent' });
  await until(() => w.received().some((m) => m.method === 'session/cancel'), 'session/cancel');
  const order = w.received().flatMap((m, i) => (m.id === 'perm-1' || m.method === 'session/cancel' ? [[i, m]] as const : []));
  assert.equal(order.length, 2);
  assert.deepEqual(order[0]![1].result, { outcome: { outcome: 'cancelled' } }, 'the cancelled answer comes first');
  assert.equal(order[1]![1].method, 'session/cancel');
  await until(() => w.events(false).some((e) => e.event === 'turn.end'), 'turn end');
  assert.equal(w.events(false).find((e) => e.event === 'turn.end')!.payload['outcome'], 'interrupted');
});

// ---- EC-88: idempotent replay and the native-id join ----------------------------------------------------------------

test('EC-88: replaying the same updates twice yields an identical projection', T, async () => {
  const w = await world({ scenario: 'replay', stored: { nativeId: S1 } });
  const runs: unknown[] = [];
  for (let i = 0; i < 2; i++) {
    const before = w.cmds.length;
    const h = await started(w, 'load', { session: 1 });
    runs.push(projection(w.cmds.slice(before).filter((c) => c.history).flatMap((c) => c.events)));
    assert.deepEqual(await w.op({ op: 'end', handle: h }), { ok: true, result: 'ended' });
  }
  assert.ok((runs[0] as unknown[]).length > 0);
  assert.deepEqual(runs[1], runs[0]);
});

test('EC-88: a tool call joins by toolCallId across live and replay', T, async () => {
  const w = await world({ scenario: 'replay', stored: { nativeId: S1 } });
  const live = await started(w);
  assert.deepEqual(await w.op({ op: 'prompt', handle: live, text: 'go' }), { ok: true, result: 'sent' });
  await until(() => w.events(false).some((e) => e.event === 'turn.end'), 'live turn');
  assert.ok(w.events(false).some((e) => e.item_id === 'T-1'), 'live evidence keyed by the native id');
  await w.op({ op: 'end', handle: live });
  await started(w, 'load', { session: 1 });
  assert.ok(w.events(true).some((e) => e.item_id === 'T-1'), 'the replayed copy has the same key');
});

test('EC-88: id-less chunks in live and replay stay separate, and the session carries the coverage warning', T, async () => {
  const w = await world({ scenario: 'replay', stored: { nativeId: S1 } });
  const live = await started(w);
  await w.op({ op: 'prompt', handle: live, text: 'go' });
  await until(() => w.events(false).some((e) => e.event === 'turn.end'), 'live turn');
  await w.op({ op: 'end', handle: live });
  const loaded = await started(w, 'load', { session: 1 });
  const ids = (evs: ReportEvent[]) => evs.filter((e) => e.event === 'content.upsert' && e.payload['content'] === 'Hello').map((e) => e.item_id!);
  const [l, r] = [ids(w.events(false)), ids(w.events(true))];
  assert.ok(l.length > 0 && l.every((id) => /^live:/.test(id)), String(l));
  assert.ok(r.length > 0 && r.every((id) => /^replay:\d+$/.test(id)), String(r));
  assert.equal(l.some((id) => r.includes(id)), false, 'never merged');
  assert.ok((await channel(w, loaded)).coverage.includes(REPEAT));
});

test('EC-88: load replay emits no lifecycle evidence, and a request during replay is answered with an error, never listed', T, async () => {
  const w = await world({ scenario: 'replay', stored: { nativeId: S1 }, data: { replayPermission: true } });
  const h = await started(w, 'load', { session: 1 });
  const history = w.events(true);
  assert.ok(history.length > 0);
  assert.deepEqual([...new Set(kinds(history))], ['content.upsert'], 'content only');
  assert.equal((await channel(w, h)).pending.length, 0);
  await until(() => w.answers('replay-perm').length === 1, 'error reply');
  assert.ok(w.answers('replay-perm')[0]!.error, 'answered with an error (review L2)');
  for (const e of w.events()) assert.equal(parseReport(e).ok, true, e.event);
});

// ---- Fail closed ----------------------------------------------------------------------------------------------------

test('fail closed: an oversized frame closes the channel before parsing (the padded answer would otherwise be valid)', T, async () => {
  const w = await world({ scenario: 'oversize' });
  await refused(w, 'start', 'protocol-error');
  await until(() => !alive(w.pid()), 'agent gone');
});

test('fail closed: malformed JSON or a wrong jsonrpc version closes the channel', T, async () => {
  for (const scenario of ['bad-json', 'wrong-jsonrpc']) {
    const w = await world({ scenario });
    await refused(w, 'start', 'protocol-error');
    await until(() => !alive(w.pid()), `${scenario}: agent gone`);
  }
});

test('review L1: invalid UTF-8 in a frame closes the channel (strict decoding, never U+FFFD)', T, async () => {
  const w = await world({ scenario: 'bad-utf8' });
  await refused(w, 'start', 'protocol-error');
});

test('fail closed: fs/read_text_file and terminal/create get -32601 and the canary file is never opened or a process started', T, async () => {
  const dir = realpathSync.native(tempDir('xacp-host-'));
  const canaryFile = join(dir, 'canary.txt'), marker = join(dir, 'marker');
  writeFileSync(canaryFile, CANARY);
  const w = await world({ scenario: 'host-requests', data: { canaryFile, marker } });
  const h = await started(w);
  await w.op({ op: 'prompt', handle: h, text: 'go' });
  await until(() => w.answers('fs-1').length === 1 && w.answers('term-1').length === 1, 'answers');
  for (const id of ['fs-1', 'term-1']) assert.equal(w.answers(id)[0]!.error?.code, -32601, id);
  assert.equal(JSON.stringify(w.received()).includes(CANARY), false, 'the canary content never reached the agent');
  assert.equal(existsSync(marker), false, 'no process was started');
  for (const id of ['fs-1', 'term-1']) assert.equal('result' in w.answers(id)[0]!, false, `${id}: an error only, never a result`);
  // An atime check is unreliable (noatime, relatime), so the proof is structural: the client module can reach no file or process
  // API (no static or dynamic import, require or binding), and the only main module on the path never serves fs/ or terminal/.
  const src = readFileSync(join(import.meta.dirname, '..', '..', '..', 'src', 'service', 'adapters', 'generic', 'acp.ts'), 'utf8');
  assert.equal(/from ['"](node:)?(fs|fs\/promises|child_process)['"]/.test(src), false, 'the client has no fs or child_process code path');
  assert.equal(/\bimport\s*\(|\brequire\s*\(|process\.binding|readFile|openSync|createReadStream|spawn\(|execFile/.test(src), false, 'no dynamic import, require or file/process call');
  const main = readFileSync(join(import.meta.dirname, '..', '..', '..', 'src', 'main', 'acp.ts'), 'utf8');
  assert.equal(/['"](fs|terminal)\//.test(main), false, 'main never routes an fs/ or terminal/ method');
});

test('fail closed: an unknown agent request gets -32601', T, async () => {
  const w = await world({ scenario: 'host-requests', data: { canaryFile: 'none', marker: 'none' } });
  const h = await started(w);
  await w.op({ op: 'prompt', handle: h, text: 'go' });
  await until(() => w.answers('x-1').length === 1, 'answer');
  assert.equal(w.answers('x-1')[0]!.error?.code, -32601);
});

test('fail closed: unknown and duplicate response ids are ignored; the channel stays usable', T, async () => {
  const w = await world({ scenario: 'stray-responses' });
  const h = await started(w);
  assert.deepEqual(await w.op({ op: 'prompt', handle: h, text: 'go' }), { ok: true, result: 'sent' });
  await until(() => w.events(false).some((e) => e.event === 'turn.end'), 'turn end');
});

test('fail closed: a duplicate agent request id while the first is pending is refused with an error; one request listed', T, async () => {
  const w = await world({ scenario: 'dup-request' });
  const h = await started(w);
  await w.op({ op: 'prompt', handle: h, text: 'go' });
  await until(() => w.answers(7).length === 1, 'error reply to the duplicate');
  assert.ok(w.answers(7)[0]!.error);
  assert.equal((await channel(w, h)).pending.length, 1);
});

test('fail closed: protocolVersion 2 is refused ("Agent protocol version unsupported") and the agent torn down', T, async () => {
  const w = await world({ scenario: 'proto2' });
  await refused(w, 'start', 'Agent protocol version unsupported');
  await until(() => !alive(w.pid()), 'agent gone');
});

test('fail closed: the initialize deadline tears the agent down', T, async () => {
  const w = await world({ scenario: 'silent-init', limits: { deadlines: { initialize: 300, newSession: 300, load: 300 } } });
  await refused(w, 'start', 'deadline');
  await until(() => !alive(w.pid()), 'agent gone');
});

test('fail closed: an update or request naming a foreign sessionId is dropped (the request still answered with an error)', T, async () => {
  const w = await world({ scenario: 'foreign' });
  const h = await started(w);
  await w.op({ op: 'prompt', handle: h, text: 'go' });
  await until(() => w.events(false).some((e) => e.event === 'turn.end'), 'turn end');
  assert.equal(JSON.stringify(w.cmds).includes('FOREIGN-TEXT'), false);
  assert.ok(w.answers('f-1')[0]?.error, 'review L2: answered, never silently dropped');
  assert.equal((await channel(w, h)).pending.length, 0);
});

test('CRED14: authMethods advertised: authenticate is never sent', T, async () => {
  const w = await world({ scenario: 'auth' });
  const h = await started(w);
  await w.op({ op: 'prompt', handle: h, text: 'go' });
  await until(() => w.events(false).some((e) => e.event === 'turn.end'), 'turn end');
  assert.equal(w.received().some((m) => m.method === 'authenticate'), false);
});

test('mcpServers is always [] and the client advertises no fs or terminal capability', T, async () => {
  const w = await world({ scenario: 'basic', stored: { nativeId: S1 } });
  await w.op({ op: 'end', handle: await started(w) });
  await started(w, 'load', { session: 1 });
  const init = w.received().find((m) => m.method === 'initialize')!;
  assert.equal(init.params!['protocolVersion'], 1);
  assert.deepEqual(init.params!['clientCapabilities'], { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
  for (const method of ['session/new', 'session/load']) {
    const m = w.received().find((x) => x.method === method)!;
    assert.deepEqual(m.params!['mcpServers'], [], method);
  }
});

// ---- Review fixes end to end ----------------------------------------------------------------------------------------

test('review M3: service loss keeps requests pending at the agent; after the rebind (generation + 1) new tokens answer them', T, async () => {
  const w = await world({ scenario: 'permission' });
  const h = await started(w);
  const t1 = (await pendingOne(w, h)).token;
  w.reg.serviceLost();
  w.restart(); // the new service process knows no binding
  const stale = await channel(w, h);
  assert.equal(stale.authority, 'stale');
  assert.equal(stale.pending.length, 1, 'still pending: the owner still answers');
  assert.deepEqual(await w.op({ op: 'respond', handle: h, token: t1, optionId: 'opt-allow' }), { ok: true, result: 'unavailable' });
  await sleep(300);
  assert.deepEqual(w.answers('perm-1'), [], 'no Xaibo-chosen cancelled (or any) answer');
  const gens = new Set(w.cmds.map((c) => c.generation));
  w.reg.serviceBack();
  await until(async () => (await channel(w, h)).authority === 'controlled', 'rebound');
  assert.ok(w.cmds.some((c) => !gens.has(c.generation)), 'registered again under a new generation');
  const t2 = (await channel(w, h)).pending[0]!.token;
  assert.notEqual(t2, t1);
  assert.deepEqual(await w.op({ op: 'respond', handle: h, token: t1, optionId: 'opt-allow' }), { ok: true, result: 'disconnected' });
  assert.deepEqual(await w.op({ op: 'respond', handle: h, token: t2, optionId: 'opt-allow' }), { ok: true, result: 'sent' });
  await until(() => w.answers('perm-1').length === 1, 'answer');
  assert.deepEqual(w.answers('perm-1')[0]!.result, { outcome: { outcome: 'selected', optionId: 'opt-allow' } });
});

test('review M3: a restarted service that refuses the rebind (the session is observed there): never controlled, no Xaibo answer, torn down', T, async () => {
  const w = await world({ scenario: 'permission' });
  const h = await started(w);
  await pendingOne(w, h);
  w.reg.serviceLost();
  w.restart([`${AGENT}:default:${S1}`]);
  w.reg.serviceBack();
  await until(async () => (await channel(w, h))?.authority === 'unavailable', 'unavailable');
  assert.deepEqual(w.answers('perm-1'), [], 'no Xaibo-chosen answer');
  await until(() => !alive(w.pid()), 'agent gone');
});

test('review M4: a binding the service refuses (the session id collides with an observed session): never controlled, torn down', T, async () => {
  const w = await world({ scenario: 'basic', refuse: true });
  const r = await w.start();
  assert.equal(r.ok, true);
  await until(async () => (await channel(w, r.handle!))?.authority === 'unavailable', 'unavailable');
  assert.deepEqual(await w.op({ op: 'prompt', handle: r.handle, text: 'go' }), { ok: true, result: 'unavailable' });
  await until(() => !alive(w.pid()), 'agent gone');
});

test('review M5: hold() caps unread child stdin (write returns false past 1 MiB); nothing blocks', T, async () => {
  let exited = false;
  const h = hold('/bin/sleep', ['5'], { env: { PATH: '/usr/bin:/bin' }, maxStdin: 1 << 20, onLine: () => {}, onExit: () => { exited = true; } });
  const chunk = 'x'.repeat(64 * 1024);
  let written = 0;
  while (h.write(chunk) && written <= 4 << 20) written += chunk.length;
  assert.ok(written <= (1 << 20) + 128 * 1024, `refused near the cap (wrote ${written})`);
  h.kill?.('SIGKILL');
  await until(() => exited, 'exit');
});

test('review: a window reload or another window: old tokens rejected, list returns new ones', T, async () => {
  const w = await world({ scenario: 'permission' });
  const h = await started(w);
  const t0 = (await pendingOne(w, h)).token;
  w.reg.window(1); // a reload of the same window (same webContents id): its old tokens answer nothing
  const t1 = (await channel(w, h)).pending[0]!.token;
  assert.notEqual(t1, t0);
  assert.deepEqual(await w.reg.handle({ op: 'respond', handle: h, token: t0, optionId: 'opt-allow' }, 1), { ok: true, result: 'rejected' });
  w.reg.window(2);
  assert.deepEqual(await w.reg.handle({ op: 'list' }, 1), { ok: false, code: 'unknown' }, 'a non-current window reaches nothing');
  const t2 = (await w.reg.handle({ op: 'list' }, 2)).channels![0]!.pending[0]!.token;
  assert.notEqual(t2, t1);
  assert.deepEqual(await w.reg.handle({ op: 'respond', handle: h, token: t1, optionId: 'opt-allow' }, 2), { ok: true, result: 'rejected' });
  assert.deepEqual(await w.reg.handle({ op: 'respond', handle: h, token: t2, optionId: 'opt-allow' }, 2), { ok: true, result: 'sent' });
});

test('privacy canary: prompt, update, permission, error message, stderr and unknown method name never reach logs', T, async () => {
  const w = await world({ scenario: 'privacy', data: { canary: CANARY } });
  const h = await started(w);
  await w.op({ op: 'prompt', handle: h, text: `prompt ${CANARY}` });
  await until(() => w.events(false).some((e) => e.event === 'turn.error'), 'turn error');
  await until(() => w.answers('u-1').length === 1, 'unknown method answered');
  assert.ok(w.logs.length > 0, 'something was logged (counters)');
  assert.equal(w.logs.join('\n').includes(CANARY), false);
  assert.equal(JSON.stringify(w.events().filter((e) => e.event !== 'content.upsert' && e.event !== 'permission.request')).includes(CANARY), false, 'the error message is never read');
});

// ---- Process facts --------------------------------------------------------------------------------------------------

test('exit mid-turn: no session.end, control lost (a process exit is not a lifecycle claim, EC-01)', T, async () => {
  const w = await world({ scenario: 'exit-mid-turn' });
  const h = await started(w);
  await w.op({ op: 'prompt', handle: h, text: 'go' });
  await until(async () => (await channel(w, h)).authority === 'lost', 'control lost');
  assert.equal(kinds(w.events()).includes('session.end'), false);
  assert.deepEqual(await w.op({ op: 'prompt', handle: h, text: 'again' }), { ok: true, result: 'unavailable' });
});

test('end tears down the agent and a forked descendant', T, async () => {
  const w = await world({ scenario: 'fork' });
  const h = await started(w);
  await until(() => w.lines().some((l) => l.descendant), 'descendant');
  const pids = [w.pid(), w.lines().find((l) => l.descendant)!.descendant!];
  assert.ok(pids.every(alive));
  assert.deepEqual(await w.op({ op: 'end', handle: h }), { ok: true, result: 'ended' });
  await until(() => !pids.some(alive), 'all gone', 5_000);
});

test('CRED14: the agent environment is built fresh: no credential, loader or Xaibo key, never the canary', T, async () => {
  const w = await world({ scenario: 'basic', trusted: { ANTHROPIC_API_KEY: CANARY, OPENAI_API_KEY: CANARY, XAIBO_DATA_DIR: CANARY, NODE_OPTIONS: CANARY, GITHUB_TOKEN: CANARY } });
  await started(w);
  const env = w.lines()[0]!.env!;
  assert.equal(JSON.stringify(env).includes(CANARY), false);
  assert.deepEqual(Object.keys(env).filter((k) => /^(ANTHROPIC_|OPENAI_|XAIBO_|NODE_OPTIONS|DYLD_|ELECTRON_)|_TOKEN$/.test(k)), []);
});

// ---- XAIBO-PROD-708 (D-A-15 Part B): agy 1.5.6 end to end --------------------------------------------------------------
// The fake started as agy: the bundled catalog's declaration (argv ["acp"]), main's exact-version read of the granted bytes
// (--version -> 1.5.6), agy's capability shape (snake_case duplicates, _meta, sessionCapabilities), the evidence of ACP 2.4b.
const onlyEnabled = (w: World) => {
  const methods = new Set(w.received().flatMap((m) => (m.method ? [m.method] : [])));
  assert.deepEqual([...methods].filter((m) => !ENABLED.has(m)), [], 'never session/list, session/close, authenticate or anything else');
};

test('D-A-15 Part B: agy 1.5.6 through the bundled declaration: start, prompt and a permission answered Deny by the owner', T, async () => {
  const w = await world({ scenario: 'permission', agy: true });
  const h = await started(w);
  assert.deepEqual(w.lines()[0]!.argv, ['acp'], 'the bundled declaration arguments');
  const p = await pendingOne(w, h);
  assert.deepEqual(p.options.map((o) => [o.kind, o.enabled]), [['allow_once', true], ['reject_once', true]]);
  assert.deepEqual(await w.op({ op: 'respond', handle: h, token: p.token, optionId: 'opt-deny' }), { ok: true, result: 'sent' });
  await until(() => w.answers('perm-1').length === 1, 'answer');
  assert.deepEqual(w.answers('perm-1')[0]!.result, { outcome: { outcome: 'selected', optionId: 'opt-deny' } });
  await until(() => w.events(false).some((e) => e.event === 'turn.end'), 'turn end');
  onlyEnabled(w);
});

test('D-A-15 Part B: agy Load replays history (tool_call without its update) as content only; Resume replays nothing and takes prompts', T, async () => {
  const w = await world({ scenario: 'basic', agy: true, stored: { nativeId: S1 } });
  const l = await started(w, 'load', { session: 1 });
  const history = w.events(true);
  assert.ok(history.some((e) => e.item_id === 'T-1'), 'the replayed tool call keeps its native id');
  assert.deepEqual([...new Set(kinds(history))], ['content.upsert'], 'content only');
  assert.equal(w.events().some((e) => e.event === 'tool.start' || e.event === 'tool.end'), false, 'no tool lifecycle synthesized');
  assert.ok((await channel(w, l)).coverage.includes(REPEAT));
  assert.deepEqual(await w.op({ op: 'end', handle: l }), { ok: true, result: 'ended' });
  const before = w.cmds.length;
  const r = await started(w, 'resume', { session: 1 });
  assert.deepEqual(w.cmds.slice(before).filter((c) => c.history), [], 'resume replays nothing');
  assert.deepEqual(w.received().filter((m) => m.method === 'session/resume').map((m) => m.params), [{ sessionId: S1, cwd: w.work, mcpServers: [] }]);
  assert.deepEqual(await w.op({ op: 'prompt', handle: r, text: 'go' }), { ok: true, result: 'sent' });
  await until(() => w.cmds.slice(before).some((c) => c.events.some((e) => e.event === 'turn.end')), 'turn end on the resumed session');
  onlyEnabled(w);
});
