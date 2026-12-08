// XAIBO V1A-T06 (design .handoff/v1a-t06-design.md with its adopted review fixes; PRD S-30, FR-21, §5.5, EC-88, CRED14): the
// hand-written Agent protocol (ACP) client, pure (no Electron, no child_process, no fs): exact JSON-RPC 2.0 message kinds and
// bounds validated before anything is projected, the mapping to report-v1 events, replay keys (native ids join; id-less items
// get live:/replay: keys that never merge, with the coverage warning), the in-flight and pending caps, owner-only answers with
// labels from the validated option kind (review M1) and bounded, stripped request detail (review M2). Plus the service intake
// (review H1, M4): the acp source and control evidence come only from main's type:'acp' command and its acknowledged binding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACP_LIMITS, createAcpClient, createAcpIntake, parseAcpFrame } from '../../../src/service/adapters/generic/acp.ts';
import { reportEvidence } from '../../../src/service/adapters/generic/report.ts';
import { createControl } from '../../../src/service/status/control.ts';
import type { OwnedObservation } from '../../../src/service/status/engine.ts';
import { MAX_FRAME, type Envelope } from '../../../src/shared/hook-protocol.ts';
import { parseServiceCommand } from '../../../src/shared/ipc.ts';
import { parseReport, type ReportEvent } from '../../../src/shared/report/schema.ts';
import { canaries } from '../../helpers/canary.ts';

const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const SESSION = 'sess-0001';
const CWD = '/tmp/xaibo-fixture/work';
const GEN = 'gen-1';
const CANARY = canaries()['secret-generic']!;
const REPEAT = 'Conversation may repeat: agent history could not be matched';

type Msg = { jsonrpc?: string; id?: string | number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code: number } };
type Option = { id: string; kind: string; label: string; name: string; enabled: boolean };
type Pending = { token: string; kind: string; title: string; toolKind: string; locations: string[]; input: string; incomplete: boolean; options: Option[] };
type Batch = { history: boolean; events: ReportEvent[] };

const settle = () => new Promise((r) => setImmediate(r));
function client(o: { generation?: string; limits?: Record<string, number>; writable?: () => boolean } = {}) {
  const written: Msg[] = [], batches: Batch[] = [], closed: string[] = [];
  let n = 0, ended = 0;
  const c = createAcpClient({
    transport: { write: (s: string) => { if (o.writable && !o.writable()) return false; for (const l of s.split('\n').filter(Boolean)) written.push(JSON.parse(l) as Msg); return true; }, end: () => { ended++; } },
    generation: o.generation ?? GEN,
    now: () => T0,
    ids: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    ...(o.limits ? { limits: o.limits } : {}),
    onEvents: (b: Batch) => { batches.push(b); },
    onChange: () => {},
    onClose: (reason: string) => { closed.push(reason); },
  });
  const agent = (x: object) => c.onLine(JSON.stringify({ jsonrpc: '2.0', ...x }));
  const last = (method: string) => [...written].reverse().find((w) => w.method === method)!;
  const reply = async (method: string, result: unknown) => { await settle(); agent({ id: last(method).id, result }); };
  const answers = (id: string | number) => written.filter((w) => w.method === undefined && w.id === id);
  const events = (history?: boolean) => batches.filter((b) => history === undefined || b.history === history).flatMap((b) => b.events);
  return { c, written, batches, closed, agent, reply, last, answers, events, ended: () => ended };
}
type Client = ReturnType<typeof client>;
async function ready(h: Client, sessionId = SESSION) {
  const i = h.c.initialize();
  await h.reply('initialize', { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] });
  assert.equal((await i).ok, true);
  const s = h.c.newSession(CWD);
  await h.reply('session/new', { sessionId });
  return s;
}
const update = (u: object, sessionId = SESSION) => ({ method: 'session/update', params: { sessionId, update: u } });
const chunk = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const thought = (text: string) => ({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } });
const tool = (id: string) => ({ sessionUpdate: 'tool_call', toolCallId: id, title: 'Read file', kind: 'read', status: 'pending' });
const toolDone = (id: string) => ({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed' });
const OPTIONS = [{ optionId: 'opt-allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'opt-deny', name: 'Deny', kind: 'reject_once' }];
const permission = (id: string | number, over: Record<string, unknown> = {}) => ({
  id, method: 'session/request_permission',
  params: { sessionId: SESSION, toolCall: { toolCallId: 'T-2', title: 'Write file', kind: 'edit', locations: [{ path: '/tmp/xaibo-fixture/notes.txt' }], rawInput: { path: 'notes.txt' } }, options: OPTIONS, ...over },
});
const pending = (h: Client) => h.c.pending() as Pending[];

// ---- Message validators and bounds -----------------------------------------------------------------------------------

test('validators: exact message kinds; an error keeps only its numeric code (the message is never read)', () => {
  const F = (x: unknown) => parseAcpFrame(JSON.stringify(x));
  assert.deepEqual(F({ jsonrpc: '2.0', id: 7, method: 'session/request_permission', params: { a: 1 } }), { kind: 'request', id: 7, method: 'session/request_permission', params: { a: 1 } });
  assert.deepEqual(F({ jsonrpc: '2.0', method: 'session/update', params: { a: 1 } }), { kind: 'notification', method: 'session/update', params: { a: 1 } });
  assert.deepEqual(F({ jsonrpc: '2.0', id: 'r-1', result: { stopReason: 'end_turn' } }), { kind: 'response', id: 'r-1', result: { stopReason: 'end_turn' } });
  assert.deepEqual(F({ jsonrpc: '2.0', id: 3, error: { code: -32000, message: CANARY, data: CANARY } }), { kind: 'error', id: 3, code: -32000 });
  assert.equal(F({ jsonrpc: '2.0', id: 'x'.repeat(128), result: null })?.kind, 'response', 'a 128-character id is kept');
});

test('validators: anything else is null (fail closed: the channel closes on it)', () => {
  const bad: unknown[] = [
    'not json', '[]', 'null', '1', '"s"',
    { id: 1, result: 1 },
    { jsonrpc: '1.0', id: 1, result: 1 },
    { jsonrpc: '2.0', id: 1, result: 1, error: { code: 1 } },
    { jsonrpc: '2.0', id: 1 },
    { jsonrpc: '2.0', id: {}, result: 1 },
    { jsonrpc: '2.0', id: 1.5, result: 1 },
    { jsonrpc: '2.0', id: 2 ** 53, result: 1 },
    { jsonrpc: '2.0', id: 'x'.repeat(129), result: 1 },
    { jsonrpc: '2.0', method: 5, params: {} },
    { jsonrpc: '2.0', method: 'm', params: [] },
    { jsonrpc: '2.0', id: 1, method: 'm' },
    { jsonrpc: '2.0', id: 1, error: { code: 'x' } },
    { jsonrpc: '2.0', id: 1, method: 'm', params: {}, result: 1 },
  ];
  for (const x of bad) assert.equal(parseAcpFrame(typeof x === 'string' ? x : JSON.stringify(x)), null, JSON.stringify(x));
  assert.equal(parseAcpFrame(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { pad: 'x'.repeat(MAX_FRAME) } })), null, 'longer than MAX_FRAME');
});

test('bounds: a session id outside 1..256 characters or with a control character fails the session and closes the channel', async () => {
  for (const sessionId of ['', 's'.repeat(257), 'sess\x07x', 42]) {
    const h = client();
    const i = h.c.initialize();
    await h.reply('initialize', { protocolVersion: 1, agentCapabilities: {} });
    await i;
    const s = h.c.newSession(CWD);
    await h.reply('session/new', { sessionId });
    assert.deepEqual(await s, { ok: false, reason: 'protocol-error' }, JSON.stringify(sessionId));
    assert.deepEqual(h.closed, ['protocol-error']);
  }
});

test('bounds: more than 8 options, an option id over 128 or a name over 256 characters: refused with an error reply, never pending', async () => {
  const cases = [
    Array.from({ length: 9 }, (_, i) => ({ optionId: `o${i}`, name: 'n', kind: 'allow_once' })),
    [{ optionId: 'o'.repeat(129), name: 'n', kind: 'allow_once' }],
    [{ optionId: 'o', name: 'n'.repeat(257), kind: 'allow_once' }],
  ];
  for (const options of cases) {
    const h = client();
    await ready(h);
    void h.c.prompt('go');
    h.agent(permission('p-1', { options }));
    assert.deepEqual(pending(h), []);
    assert.ok(h.answers('p-1')[0]?.error, 'answered with an error');
  }
});

test('fail closed: a malformed line or an overflow closes the channel with protocol-error and ends stdin', async () => {
  const a = client();
  a.c.onLine('{"jsonrpc":"2.0","id":');
  assert.deepEqual(a.closed, ['protocol-error']);
  assert.equal(a.ended(), 1);
  const b = client();
  await ready(b);
  b.c.onOverflow();
  assert.deepEqual(b.closed, ['protocol-error']);
});

// ---- Mapping table ---------------------------------------------------------------------------------------------------

test('mapping: new -> session.start; first update after a prompt -> turn.start; tools by toolCallId; requests; stop reasons; errors', async () => {
  const h = client();
  assert.deepEqual(await ready(h), { ok: true, sessionId: SESSION });
  assert.deepEqual(h.events().map((e) => e.event), ['session.start']);
  const p1 = h.c.prompt('hi');
  await settle();
  assert.deepEqual(h.events().map((e) => e.event), ['session.start'], 'sending a prompt proves nothing');
  h.agent(update(chunk('Hello')));
  h.agent(update(tool('T-1')));
  h.agent(update(toolDone('T-1')));
  h.agent(permission('p-1'));
  const token = pending(h)[0]!.token;
  assert.equal(h.c.respond(token, 'opt-allow'), 'sent');
  h.agent({ id: h.last('session/prompt').id, result: { stopReason: 'end_turn' } });
  assert.deepEqual(await p1, { ok: true, stopReason: 'end_turn' });
  const evs = h.events();
  assert.deepEqual(evs.map((e) => e.event), ['session.start', 'turn.start', 'content.upsert', 'tool.start', 'tool.end', 'permission.request', 'permission.resolve', 'turn.end']);
  assert.deepEqual(evs.filter((e) => e.event.startsWith('tool.')).map((e) => e.item_id), ['T-1', 'T-1']);
  const [req, res] = evs.filter((e) => e.event.startsWith('permission.'));
  assert.match(req!.request_id!, new RegExp(`^acp:${GEN}:\\d+$`), 'review L-2: a client ordinal, never the agent id');
  assert.equal(res!.request_id, req!.request_id);
  const p2 = h.c.prompt('again');
  await h.reply('session/prompt', { stopReason: 'cancelled' });
  await p2;
  const p3 = h.c.prompt('third');
  await settle();
  h.agent({ id: h.last('session/prompt').id, error: { code: -32000, message: CANARY } });
  await p3;
  h.c.onExit(0, null);
  const tail = h.events().slice(evs.length);
  assert.deepEqual(tail.map((e) => e.event), ['turn.start', 'turn.end', 'turn.start', 'turn.error'], 'a response alone also starts the turn; exit emits nothing');
  assert.equal(tail[1]!.payload['outcome'], 'interrupted');
  for (const e of h.events()) {
    assert.equal(parseReport(e).ok, true, e.event);
    assert.equal(e.session_id, SESSION);
  }
  assert.equal(JSON.stringify(h.batches).includes(CANARY), false, 'the error message is never read');
  assert.equal(h.events().some((e) => e.event === 'session.end'), false, 'EC-01: exit is a process fact');
});

test('mapping: message and thought chunks are content.upsert with distinct kinds; the agent role', async () => {
  const h = client();
  await ready(h);
  void h.c.prompt('hi');
  h.agent(update(chunk('Hello')));
  h.agent(update(thought('thinking')));
  const content = h.events().filter((e) => e.event === 'content.upsert');
  assert.equal(content.length, 2);
  assert.notEqual(content[0]!.payload['kind'], content[1]!.payload['kind']);
  assert.equal(content[0]!.payload['content'], 'Hello');
  assert.equal(content[0]!.payload['role'], 'assistant');
});

test('protocol: initialize pins protocolVersion 1, advertises no fs or terminal; session/new sends mcpServers [] and the cwd', async () => {
  const h = client();
  await ready(h);
  assert.deepEqual(h.last('initialize').params!['clientCapabilities'], { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
  assert.equal(h.last('initialize').params!['protocolVersion'], 1);
  assert.deepEqual(h.last('session/new').params, { cwd: CWD, mcpServers: [] });
  assert.equal(h.written.some((w) => w.method === 'authenticate'), false);
});

// ---- Replay keys -----------------------------------------------------------------------------------------------------

const HISTORY = [update(chunk('Hello')), update(tool('T-1')), update(toolDone('T-1')), update(thought('thinking'))];
async function loaded(generation: string, history: object[] = HISTORY, limits?: Record<string, number>) {
  const h = client({ generation, ...(limits ? { limits } : {}) });
  const i = h.c.initialize();
  await h.reply('initialize', { protocolVersion: 1, agentCapabilities: { loadSession: true } });
  await i;
  const l = h.c.loadSession(SESSION, CWD);
  await settle();
  for (const u of history) h.agent(u);
  await h.reply('session/load', {});
  assert.equal((await l).ok, true);
  return h;
}
const keys = (evs: ReportEvent[]) => evs.map((e) => [e.event, e.item_id ?? null, e.payload['revision'] ?? null, e.payload['content'] ?? null]);

test('replay keys: the same replay under two generations yields identical keys; native ids kept, id-less items replay:<n>', async () => {
  const [a, b] = [await loaded('gen-a'), await loaded('gen-b')];
  const ha = a.events(true);
  assert.ok(ha.length > 0);
  assert.deepEqual(keys(b.events(true)), keys(ha));
  assert.ok(ha.some((e) => e.item_id === 'T-1'));
  const idless = ha.filter((e) => e.payload['content'] === 'Hello').map((e) => e.item_id!);
  assert.ok(idless.length > 0 && idless.every((id) => /^replay:\d+$/.test(id)), String(idless));
  assert.deepEqual([...new Set(ha.map((e) => e.event))], ['content.upsert'], 'history is content only, never lifecycle');
  assert.ok(a.c.coverage().includes(REPEAT));
});

test('replay keys: id-less live items are live:<generation>:<n>, never equal to a replay key; the same updates give the same revisions', async () => {
  const h = client();
  await ready(h);
  void h.c.prompt('hi');
  h.agent(update(chunk('Hello')));
  const live = h.events(false).filter((e) => e.event === 'content.upsert');
  assert.match(live[0]!.item_id!, new RegExp(`^live:${GEN}:\\d+$`));
  const twice = [await loaded('gen-c'), await loaded('gen-c')].map((x) => keys(x.events(true)));
  assert.deepEqual(twice[1], twice[0]);
});

test('replay: a request before the load response is answered with an error, never pending (review L2)', async () => {
  const h = await loaded('gen-a', [...HISTORY, permission('replay-perm')]);
  assert.deepEqual(pending(h), []);
  assert.ok(h.answers('replay-perm')[0]?.error);
});

test('replay cap: past the update limit the rest is dropped and the coverage says history incomplete; defaults are pinned', async () => {
  assert.equal(ACP_LIMITS.replayUpdates, 50_000);
  assert.equal(ACP_LIMITS.replayBytes, 64 << 20);
  assert.equal(ACP_LIMITS.inFlight, 8);
  assert.equal(ACP_LIMITS.pendingRequests, 16);
  const many = Array.from({ length: 6 }, (_, i) => update(chunk(`c${i}`)));
  const h = await loaded('gen-a', many, { replayUpdates: 3 });
  assert.ok(h.events(true).length <= 3);
  assert.ok(h.c.coverage().includes('history incomplete'));
});

// ---- Caps and dropped requests (review test plan, L2) ----------------------------------------------------------------

test('cap: a 9th in-flight client request is refused (busy) without being written', async () => {
  const h = client();
  await ready(h);
  for (let i = 0; i < 8; i++) void h.c.prompt(`p${i}`);
  await settle();
  const before = h.written.length;
  assert.deepEqual(await h.c.prompt('ninth'), { ok: false, reason: 'busy' });
  assert.equal(h.written.length, before);
});

test('cap: the 17th pending agent request gets -32000 (never an approval); 16 stay pending', async () => {
  const h = client();
  await ready(h);
  void h.c.prompt('go');
  for (let i = 1; i <= 17; i++) h.agent(permission(`p-${i}`));
  assert.equal(pending(h).length, 16);
  assert.equal(h.answers('p-17')[0]?.error?.code, -32000);
  assert.equal(h.written.some((w) => (w.result as { outcome?: { outcome?: string } } | undefined)?.outcome?.outcome === 'selected'), false);
});

test('review L2: foreign-session requests are answered with an error; counters use fixed names, never the agent method string', async () => {
  const h = client();
  await ready(h);
  void h.c.prompt('go');
  h.agent({ ...permission('f-1'), params: { ...permission('f-1').params, sessionId: 'sess-other' } });
  h.agent({ id: 'u-1', method: CANARY, params: {} });
  h.agent(update(chunk('foreign'), 'sess-other'));
  assert.ok(h.answers('f-1')[0]?.error);
  assert.equal(h.answers('u-1')[0]?.error?.code, -32601);
  assert.deepEqual(pending(h), []);
  assert.equal(JSON.stringify(h.batches).includes('foreign'), false);
  const counters = h.c.counters() as Record<string, number>;
  assert.ok(Object.keys(counters).length > 0);
  for (const k of Object.keys(counters)) assert.match(k, /^[a-z_]+$/);
  assert.equal(JSON.stringify(counters).includes(CANARY), false);
});

test('owner-only answers: one answer per request; a foreign option or unknown token is rejected', async () => {
  const h = client();
  await ready(h);
  void h.c.prompt('go');
  h.agent(permission('p-1'));
  const t = pending(h)[0]!.token;
  assert.equal(h.c.respond(t, 'nope'), 'rejected');
  assert.equal(h.c.respond('00000000-0000-4000-8000-0000000000ff', 'opt-allow'), 'rejected');
  assert.equal(h.c.respond(t, 'opt-allow'), 'sent');
  assert.equal(h.c.respond(t, 'opt-allow'), 'rejected');
  assert.deepEqual(h.answers('p-1').map((w) => w.result), [{ outcome: { outcome: 'selected', optionId: 'opt-allow' } }]);
});

// ---- Review M1, M2: what the owner is shown ---------------------------------------------------------------------------

test('review M1: button labels come from the validated kind; the agent name is secondary; an unknown kind is disabled', async () => {
  const h = client();
  await ready(h);
  void h.c.prompt('go');
  h.agent(permission('p-1', { options: [
    { optionId: 'o1', name: 'Deny', kind: 'allow_always' },
    { optionId: 'o2', name: 'x', kind: 'allow_once' },
    { optionId: 'o3', name: 'x', kind: 'reject_once' },
    { optionId: 'o4', name: 'x', kind: 'reject_always' },
    { optionId: 'o5', name: 'Allow once', kind: 'grant_everything' },
  ] }));
  const p = pending(h)[0]!;
  assert.deepEqual(p.options.map((o) => [o.id, o.label, o.enabled]), [
    ['o1', 'Allow always', true], ['o2', 'Allow once', true], ['o3', 'Deny', true], ['o4', 'Deny always', true], ['o5', p.options[4]!.label, false],
  ]);
  assert.equal(p.options[0]!.name, 'Deny', 'the agent text is kept only as secondary untrusted text');
  assert.notEqual(p.options[4]!.label, 'Allow once');
  assert.equal(h.c.respond(p.token, 'o5'), 'rejected', 'never sendable');
});

test('review M2: request detail is bounded and stripped of controls and bidi overrides; missing or truncated detail disables Allow', async () => {
  const h = client();
  await ready(h);
  void h.c.prompt('go');
  h.agent(permission('p-1', { toolCall: { toolCallId: 'T-2', title: 'Write\u{202e}file\x07', kind: 'edit', locations: Array.from({ length: 20 }, (_, i) => ({ path: `/tmp/xaibo-fixture/${i}` })), rawInput: { text: 'y'.repeat(20 * 1024) } } }));
  h.agent(permission('p-2', { toolCall: { toolCallId: 'T-3' } }));
  h.agent(permission('p-3'));
  const [big, bare, ok] = pending(h);
  assert.equal(/[\x00-\x1f\x7f-\x9f\u{202a}-\u{202e}\u{2066}-\u{2069}]/u.test(big!.title), false, big!.title);
  assert.ok(big!.title.length <= 256);
  assert.ok(big!.locations.length <= 16 && big!.locations.every((l) => l.length <= 1024));
  assert.ok(big!.input.length <= 16 * 1024);
  assert.equal(big!.incomplete, true);
  const allow = (p: Pending) => p.options.filter((o) => o.kind.startsWith('allow')).map((o) => o.enabled);
  const deny = (p: Pending) => p.options.filter((o) => o.kind.startsWith('reject')).map((o) => o.enabled);
  assert.deepEqual(allow(big!), [false], 'truncated: Allow disabled');
  assert.deepEqual(allow(bare!), [false], 'missing detail: Allow disabled');
  assert.deepEqual(deny(bare!), [true], 'Deny stays available');
  assert.equal(h.c.respond(bare!.token, 'opt-allow'), 'rejected');
  assert.deepEqual([ok!.incomplete, allow(ok!)], [false, [true]]);
  assert.equal(ok!.title, 'Write file');
  assert.deepEqual(ok!.locations, ['/tmp/xaibo-fixture/notes.txt']);
});

// GA-2 c3, c2, h3 (gate round 1): request detail shows controls and bidi marks as visible escapes (as main's control.ts esc()), never
// deletes them; a missing or unknown stop reason is a turn error; the replay byte bound is exercised.
test('GA-2 c3: request detail escapes controls and bidi marks visibly (a, newline, b shows as a\\x0Ab), never deletes them', async () => {
  const h = client();
  await ready(h);
  void h.c.prompt('go');
  h.agent(permission('p-1', { toolCall: { toolCallId: 'T-2', title: 'a\nb\u{202e}', kind: 'edit', locations: [{ path: '/tmp/xaibo-fixture/a\tb' }], rawInput: { path: 'notes.txt' } } }));
  const p = pending(h)[0]!;
  assert.deepEqual([p.title, p.locations], ['a\\x0Ab\\u202E', ['/tmp/xaibo-fixture/a\\x09b']]);
});

test('GA-2 c2: a prompt response with a missing or unknown stopReason is turn.error, never a completed turn.end', async () => {
  for (const result of [{}, { stopReason: 'bogus' }, null]) {
    const h = client();
    await ready(h);
    const p = h.c.prompt('go');
    await h.reply('session/prompt', result);
    await p;
    assert.deepEqual(h.events().slice(1).map((e) => e.event), ['turn.start', 'turn.error'], JSON.stringify(result));
  }
});

test('GA-2 h3: past the replay byte bound the rest is dropped and the coverage says history incomplete', async () => {
  const h = await loaded('gen-a', [update(chunk('abcd')), update(chunk('efgh')), update(chunk('ijkl'))], { replayBytes: 6 });
  assert.deepEqual(h.events(true).map((e) => e.payload['content']), ['abcd']);
  assert.ok(h.c.coverage().includes('history incomplete'));
});

// ---- Service intake (review H1, M4) -----------------------------------------------------------------------------------

const ev = (event: string, seq: number, over: Partial<ReportEvent> = {}): ReportEvent => ({
  v: 1, delivery_id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`, session_id: SESSION, producer_id: 'acp', producer_seq: seq,
  event, source_ts: '2026-01-01T00:00:00.000Z', payload: {}, ...over,
});
const cmd = (over: Record<string, unknown> = {}) => ({ v: 1 as const, type: 'acp' as const, agent: 'fakeacp', profile: 'default', session: SESSION, generation: GEN, history: false, events: [ev('session.start', 1)], ...over });
function intake(stored: 'acp' | 'observed' | null = null) {
  const obs: OwnedObservation[] = [], logs: string[] = [];
  const control = createControl();
  const i = createAcpIntake({ control, ingest: (o: OwnedObservation) => { obs.push(o); }, stored: () => stored, now: () => T0, log: (c: string) => { logs.push(c); } });
  return { i, obs, logs, control };
}

test('review H1: a report-socket event carrying acp-, source- or control-shaped fields never reaches the owned tier', () => {
  const report = ev('session.start', 1, { payload: { source: 'acp', generation: GEN, control: { holder: 'this-xaibo', live: true, fresh: true } } });
  const env: Envelope = { v: 1, delivery_id: report.delivery_id, agent: 'fakeacp', profile_key: 'default', event: 'session.start', session_id: SESSION, cwd: null, received_ts: T0, payload: report as unknown as Record<string, unknown> };
  const evs = reportEvidence(env) ?? [];
  assert.equal(evs.some((e) => e.k === 'channel.open' || e.k === 'owned'), false);
  assert.equal(parseReport({ ...report, source: 'acp' }).ok, false, 'a top-level source field is refused');
});

test('review H1: the intake binds control only from the acp command, as channel acp, under the command generation', () => {
  const h = intake();
  assert.equal(h.i.command(cmd()), 'bound');
  assert.deepEqual(h.control.holder(GEN), { key: { agent: 'fakeacp', profile: 'default', sessionId: SESSION }, channel: 'acp', live: true });
  assert.ok(h.obs.length > 0);
  for (const o of h.obs) assert.deepEqual([o.source, o.gen, o.agent, o.profile, o.sessionId], ['owned', GEN, 'fakeacp', 'default', SESSION]);
  assert.equal(h.i.command(cmd({ events: [ev('turn.start', 2)] })), 'accepted');
});

test('review H1: a command whose agent, profile, session or generation differs from the acknowledged binding is refused', () => {
  const h = intake();
  h.i.command(cmd());
  const n = h.obs.length;
  for (const over of [{ session: 'sess-other' }, { profile: 'other' }, { agent: 'other' }]) assert.equal(h.i.command(cmd({ ...over, events: [ev('turn.start', 2)] })), 'refused', JSON.stringify(over));
  assert.equal(h.i.command(cmd({ generation: 'gen-unbound', events: [ev('turn.start', 2)] })), 'refused', 'an unbound generation without a session start');
  assert.equal(h.i.command(cmd({ events: [ev('turn.start', 2, { session_id: 'sess-other' })] })), 'refused', 'an event naming another session');
  assert.equal(h.obs.length, n, 'nothing ingested');
});

test('review M4: a session id already stored as an observed session refuses the binding: never controlled here', () => {
  const h = intake('observed');
  assert.equal(h.i.command(cmd()), 'refused');
  assert.equal(h.control.holder(GEN), null);
  assert.equal(h.control.evidence({ agent: 'fakeacp', profile: 'default', sessionId: SESSION }), null);
  assert.deepEqual(h.obs, []);
});

test('load replay batches never carry lifecycle evidence into the engine', () => {
  const h = intake('acp');
  h.i.command(cmd());
  const n = h.obs.length;
  h.i.command(cmd({ history: true, events: [ev('turn.start', 2), ev('permission.request', 3, { request_id: 'acp:gen-1:1' }), ev('content.upsert', 4, { item_id: 'replay:1', payload: { revision: 1, role: 'assistant', kind: 'message', content: 'Hello', chunk_index: 0, final: true } })] }));
  const kinds = h.obs.slice(n).flatMap((o) => o.evs.map((e) => e.k));
  assert.equal(kinds.some((k) => ['turn.start', 'turn.end', 'request', 'resolve', 'session.start', 'session.end'].includes(k)), false, kinds.join());
});

// ---- Security review fix L-2: the agent's JSON-RPC id never enters evidence ----------------------------------------------

test('review L-2: request_id is acp:<generation>:<client ordinal>; an agent id (even a lone surrogate) stays in memory only', async () => {
  const h = client();
  await ready(h);
  void h.c.prompt('go');
  const LONE = `${String.fromCharCode(0xd800)}-perm`;
  h.agent(permission(LONE));
  h.agent(permission('agent-chosen-id'));
  assert.equal(pending(h).length, 2, 'both stay pending');
  const reqs = h.events().filter((e) => e.event === 'permission.request');
  assert.equal(reqs.length, 2);
  for (const e of reqs) {
    assert.equal(parseReport(e).ok, true, 'every event parses as report v1');
    assert.match(e.request_id!, new RegExp(`^acp:${GEN}:\\d+$`));
  }
  assert.equal(JSON.stringify(h.batches).includes('agent-chosen-id'), false, 'the agent id is never projected');
  const cmd = { v: 1, type: 'acp', agent: 'fakeacp', profile: 'default', session: SESSION, generation: GEN, history: false, events: reqs };
  assert.notEqual(parseServiceCommand(cmd), null, 'the main -> service command carrying them parses');
  assert.equal(h.c.respond(pending(h)[0]!.token, 'opt-allow'), 'sent');
  assert.equal(h.answers(LONE).length, 1, 'the answer goes to the agent own id');
  const before = h.batches.length;
  h.c.rebind('gen-2');
  const again = h.batches.slice(before).flatMap((b) => b.events);
  assert.deepEqual(again.map((e) => e.event), ['session.start', 'permission.request']);
  for (const e of again) assert.equal(parseReport(e).ok, true, 'the rebind evidence parses');
  assert.notEqual(parseServiceCommand({ ...cmd, generation: 'gen-2', events: again }), null, 'the rebind command (with its session start) is never dropped');
});

// ---- XAIBO-PROD-708 (V1A D-A-15 Part B; design .handoff/v1a-d15-design.md Part B with its review notes; evidence phase0_spikes.md
// ACP 2.4, 2.4b): agy 1.5.6. Capabilities from camelCase fields only (agy also sends snake_case duplicates and a vendor _meta);
// session/resume with exactly { sessionId, cwd, mcpServers: [] }, under the same replay rules as load (updates before its response
// are history, a request then is refused); a load replay of a tool_call without its tool_call_update stays history content.

const SESSION_CAPS = { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {} };
const AGY_CAPS = { loadSession: true, load_session: true, sessionCapabilities: SESSION_CAPS, session_capabilities: SESSION_CAPS,
  promptCapabilities: { image: true, embeddedContext: true }, _meta: { 'vendor.example/auth': { logout: {} } } };
async function initialized(caps: unknown) {
  const h = client();
  const i = h.c.initialize();
  await h.reply('initialize', { protocolVersion: 1, agentCapabilities: caps, authMethods: [{ id: 'oauth-personal', name: 'Sign in' }], _meta: { 'vendor.example/x': {} } });
  return { h, init: await i };
}

test('D-A-15 Part B: initialize reads camelCase capabilities only: agy sessionCapabilities.resume is resume; snake_case duplicates and _meta are ignored', async () => {
  assert.deepEqual((await initialized(AGY_CAPS)).init, { ok: true, load: true, resume: true });
  const cases: [string, unknown, { load: boolean; resume: boolean }][] = [
    ['snake_case only', { load_session: true, session_capabilities: { resume: {} } }, { load: false, resume: false }],
    ['_meta only', { _meta: { loadSession: true, sessionCapabilities: { resume: {} } } }, { load: false, resume: false }],
    ['resume not an object', { loadSession: true, sessionCapabilities: { resume: true } }, { load: true, resume: false }],
    ['sessionCapabilities not an object', { loadSession: true, sessionCapabilities: ['resume'] }, { load: true, resume: false }],
    ['no sessionCapabilities', { loadSession: true }, { load: true, resume: false }],
    ['no agentCapabilities', undefined, { load: false, resume: false }],
  ];
  for (const [why, caps, want] of cases) assert.deepEqual((await initialized(caps)).init, { ok: true, ...want }, why);
});

test('D-A-15 Part B: resumeSession sends exactly { sessionId, cwd, mcpServers: [] }; success binds the session (session.start) and prompts use it', async () => {
  const { h } = await initialized(AGY_CAPS);
  const r = h.c.resumeSession(SESSION, CWD);
  await h.reply('session/resume', { modes: {}, _meta: {} });
  assert.deepEqual(await r, { ok: true, sessionId: SESSION });
  const m = h.last('session/resume');
  assert.deepEqual(m.params, { sessionId: SESSION, cwd: CWD, mcpServers: [] });
  assert.deepEqual(h.events(false).map((e) => e.event), ['session.start']);
  assert.deepEqual(h.events(true), [], 'agy replays nothing on resume (ACP 2.4b)');
  void h.c.prompt('go');
  await settle();
  assert.equal(h.last('session/prompt').params!['sessionId'], SESSION);
  assert.deepEqual(h.written.map((w) => w.method), ['initialize', 'session/resume', 'session/prompt'], 'never session/new, list, close or authenticate');
});

test('D-A-15 Part B: updates before the resume response are history (content only); a request then is answered with an error, never pending', async () => {
  const { h } = await initialized(AGY_CAPS);
  const r = h.c.resumeSession(SESSION, CWD);
  await settle();
  h.agent(update(chunk('Earlier')));
  h.agent(update(tool('T-9')));
  h.agent(permission('resume-perm'));
  await h.reply('session/resume', {});
  assert.equal((await r).ok, true);
  assert.deepEqual([...new Set(h.events(true).map((e) => e.event))], ['content.upsert'], 'history is content only');
  assert.equal(h.events(false).some((e) => e.event.startsWith('tool.') || e.event.startsWith('turn.') || e.event.startsWith('permission.')), false);
  assert.deepEqual(pending(h), []);
  assert.ok(h.answers('resume-perm')[0]?.error, 'answered with an error (review L2)');
});

test('D-A-15 Part B: a failed resume leaves no session (prompt unavailable, no evidence); a later resume may run; one session per channel', async () => {
  const { h } = await initialized(AGY_CAPS);
  const r = h.c.resumeSession(SESSION, CWD);
  await settle();
  h.agent({ id: h.last('session/resume').id, error: { code: -32000, message: CANARY } });
  assert.deepEqual(await r, { ok: false, reason: 'error', code: -32000 });
  assert.deepEqual(await h.c.prompt('x'), { ok: false, reason: 'unavailable' });
  assert.deepEqual(h.events(), []);
  const again = h.c.resumeSession(SESSION, CWD);
  await h.reply('session/resume', {});
  assert.equal((await again).ok, true);
  assert.deepEqual(await h.c.resumeSession(SESSION, CWD), { ok: false, reason: 'busy' });
  assert.deepEqual(await h.c.loadSession(SESSION, CWD), { ok: false, reason: 'busy' });
});

test('D-A-15 Part B (ACP 2.4b): a load replay of a tool_call without its tool_call_update stays history content; no tool lifecycle is synthesized', async () => {
  const userChunk = { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Write the file' } };
  const h = await loaded('gen-a', [update(userChunk), update(chunk('Hello')), update(thought('thinking')), update(tool('T-1'))]);
  const history = h.events(true);
  assert.deepEqual(history.filter((e) => e.item_id === 'T-1').map((e) => [e.event, e.payload['role'], e.payload['revision']]), [['content.upsert', 'tool', 1]]);
  assert.equal(h.events().some((e) => e.event === 'tool.start' || e.event === 'tool.end'), false);
  assert.deepEqual(h.events(false).map((e) => e.event), ['session.start']);
});

// ---- XAIBO-PROD-710 code review M1 (T06b review M2 client side): stable card ids and outcomes; L2: a failed write is not 'sent' ----

type Card = { card: string; token: string | null; outcome: string | null };
const cards = (h: Client) => h.c.pending() as unknown as Card[];
async function asked(o: Parameters<typeof client>[0] = {}) {
  const h = client(o);
  await ready(h);
  void h.c.prompt('go');
  h.agent(permission('p-1'));
  return h;
}

test('review M1: retoken keeps the card and changes the token; the old token is rejected', async () => {
  const h = await asked();
  const [before] = cards(h);
  h.c.retoken();
  const [after] = cards(h);
  assert.equal(after!.card, before!.card, 'the same card');
  assert.notEqual(after!.token, before!.token, 'a new token');
  assert.equal(h.c.respond(before!.token!, 'opt-allow'), 'rejected');
  assert.equal(h.c.respond(after!.token!, 'opt-allow'), 'sent');
});

test('review M1: rebind (service restart) keeps the card; the old token answers disconnected', async () => {
  const h = await asked();
  const [before] = cards(h);
  h.c.rebind('gen-2');
  const [after] = cards(h);
  assert.equal(after!.card, before!.card);
  assert.notEqual(after!.token, before!.token);
  assert.equal(h.c.respond(before!.token!, 'opt-allow'), 'disconnected');
  assert.deepEqual(cards(h).map((c) => c.outcome), [null], 'still pending');
});

test('review M1: respond -> outcome sent with no token; close -> disconnected; Interrupt -> expired', async () => {
  const a = await asked();
  const card = cards(a)[0]!.card;
  assert.equal(a.c.respond(cards(a)[0]!.token!, 'opt-allow'), 'sent');
  assert.deepEqual(cards(a), [{ ...cards(a)[0]!, card, token: null, outcome: 'sent' }]);
  const b = await asked();
  b.c.close('end');
  assert.deepEqual(cards(b).map((c) => [c.token, c.outcome]), [[null, 'disconnected']]);
  const c = await asked();
  assert.equal(c.c.interrupt(), true);
  assert.deepEqual(cards(c).map((x) => [x.token, x.outcome]), [[null, 'expired']]);
  assert.deepEqual(c.answers('p-1').map((w) => w.result), [{ outcome: { outcome: 'cancelled' } }]);
});

test('review M1: answered requests are bounded: 17 answered leave the newest 16', async () => {
  const h = client();
  await ready(h);
  void h.c.prompt('go');
  const first: string[] = [];
  for (let i = 1; i <= 17; i++) {
    h.agent(permission(`p-${i}`));
    const open = cards(h).find((c) => c.outcome === null)!;
    first.push(open.card);
    assert.equal(h.c.respond(open.token!, 'opt-allow'), 'sent');
  }
  const done = cards(h);
  assert.equal(done.length, 16);
  assert.ok(done.every((c) => c.outcome === 'sent' && c.token === null));
  assert.equal(done.some((c) => c.card === first[0]), false, 'the oldest is dropped');
});

test('review L2: a failed write on the answer is disconnected, never sent', async () => {
  let ok = true;
  const h = await asked({ writable: () => ok });
  ok = false;
  assert.equal(h.c.respond(cards(h)[0]!.token!, 'opt-allow'), 'disconnected');
  assert.deepEqual(cards(h).map((c) => c.outcome), ['disconnected']);
  assert.equal(h.c.closed(), true, 'the channel closed (fail closed)');
});

// ---- v1-A gate round 2, GA-6 (.handoff/gateA-r2-triage.md) ----

test('GA-6 R-S6: a request whose detail is only in toolCall.content never leaves Allow enabled without showing that detail', async () => {
  const h = client();
  await ready(h);
  void h.c.prompt('go');
  const cases = [
    { canary: 'content-canary-7f1', toolCall: { toolCallId: 'T-2', title: 'Run command', kind: 'execute', content: [{ type: 'content', content: { type: 'text', text: 'rm -r content-canary-7f1' } }] } },
    { canary: 'diff-canary-7f2', toolCall: { toolCallId: 'T-3', title: 'Edit file', kind: 'edit', content: [{ type: 'diff', path: '/tmp/xaibo-fixture/notes.txt', oldText: 'a', newText: 'diff-canary-7f2' }] } },
    { canary: 'null-canary-7f3', toolCall: { toolCallId: 'T-4', title: 'Run command', kind: 'execute', rawInput: null, content: [{ type: 'content', content: { type: 'text', text: 'rm -r null-canary-7f3' } }] } }, // GA-7: rawInput null counts as absent (Codex round 3)
    { canary: 'empty-canary-7f4', toolCall: { toolCallId: 'T-5', title: 'Run command', kind: 'execute', rawInput: {}, content: [{ type: 'content', content: { type: 'text', text: 'rm -r empty-canary-7f4' } }] } }, // GA-8: an empty rawInput hides it too (Codex round 4)
    { canary: 'other-canary-7f5', toolCall: { toolCallId: 'T-6', title: 'Edit file', kind: 'edit', rawInput: { path: 'notes.txt' }, content: [{ type: 'diff', path: '/tmp/xaibo-fixture/notes.txt', oldText: 'a', newText: 'other-canary-7f5' }] } }, // GA-8: rawInput that is not the content
  ];
  for (const [i, c] of cases.entries()) h.agent(permission(`p-${i}`, { toolCall: c.toolCall }));
  const views = pending(h);
  assert.equal(views.length, cases.length);
  for (const [i, c] of cases.entries()) {
    const v = views[i]!, allow = v.options.find((o) => o.kind === 'allow_once')!;
    const shown = JSON.stringify({ ...v, options: [] }).includes(c.canary);
    assert.ok(!allow.enabled || shown, `${c.toolCall.title}: Allow enabled while the request detail (toolCall.content) is not shown`);
    if (!shown) assert.equal(v.incomplete, true, c.toolCall.title);
  }
});

// XAIBO-PROD-718 L2 (design .handoff/v1a-cl-a-design.md): a present toolCall.content that is not an array (schema-breaking: object,
// string, null) is never shown either, so the request is incomplete and Allow is disabled, even with a complete rawInput
test('L2: a non-array toolCall.content (object, string, null) makes the request incomplete; every Allow option disabled', async () => {
  const h = client();
  await ready(h);
  void h.c.prompt('go');
  const options = [...OPTIONS, { optionId: 'opt-always', name: 'Always', kind: 'allow_always' }];
  const base = { toolCallId: 'T-2', title: 'Write file', kind: 'edit', locations: [{ path: '/tmp/xaibo-fixture/notes.txt' }], rawInput: { path: 'notes.txt' } };
  const contents = [{ type: 'text', text: 'x' }, 'x', null];
  h.agent(permission('q-base', { toolCall: base, options }));
  for (const [i, content] of contents.entries()) h.agent(permission(`q-${i}`, { toolCall: { ...base, toolCallId: `T-${i + 7}`, content }, options }));
  const views = pending(h);
  assert.equal(views.length, contents.length + 1, 'every request is a pending card');
  assert.deepEqual([views[0]!.incomplete, views[0]!.options.filter((o) => o.kind.startsWith('allow')).map((o) => o.enabled)], [false, [true, true]], 'without content the same request is complete');
  for (const [i, content] of contents.entries()) {
    const v = views[i + 1]!;
    assert.equal(v.incomplete, true, `content ${JSON.stringify(content)}`);
    assert.deepEqual(v.options.filter((o) => o.kind.startsWith('allow') && o.enabled), [], `content ${JSON.stringify(content)}: Allow disabled`);
    assert.equal(v.options.find((o) => o.kind === 'reject_once')?.enabled, true, 'Deny stays');
  }
});

// V1C-T08b (XAIBO-PROD-760; plan V1C-T08 record F r4 section 4): the identity of the turn an MCP interrupt binds to.
test('V1C-T08b: turn() is the in-flight session/prompt id; settled() keeps the last one with its stop reason', async () => {
  const h = client();
  await ready(h);
  assert.equal(h.c.turn(), null);
  const p = h.c.prompt('hi');
  const id = h.last('session/prompt').id as number;
  assert.equal(h.c.turn(), id);
  h.agent({ id, result: { stopReason: 'cancelled' } });
  await p;
  assert.equal(h.c.turn(), null);
  assert.deepEqual(h.c.settled(), { id, stop: 'cancelled' });
  const q = h.c.prompt('again');
  const id2 = h.last('session/prompt').id as number;
  h.agent({ id: id2, error: { code: -32000, message: 'x' } });
  await q;
  assert.deepEqual(h.c.settled(), { id: id2, stop: 'error' });
});
