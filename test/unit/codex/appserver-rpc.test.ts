// XAIBO V1A-T05 (EC-68, S-22; design .handoff/v1a-t05-design.md "Files: rpc.ts", review M3, M5, L3): the app-server JSON-RPC client
// over already-bounded lines. Only allowlisted client methods are ever written (type and runtime); only allowlisted
// notifications and server requests reach Xaibo; every other server request gets an immediate -32601 (an error is never an
// approval); error replies surface only their code. Bounded: outstanding calls, per-method deadlines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALLOWED_METHODS, NOTIFICATIONS, OPT_OUT, SERVER_REQUESTS, createRpc } from '../../../src/service/adapters/codex/appserver/rpc.ts';
import { METHODS } from '../../fixtures/fake-codex-appserver.ts';

const CANARY = 'canary-rpc-7d1f3a';

function rpc() {
  const written: Record<string, unknown>[] = [];
  const notes: [string, unknown][] = [];
  const reqs: [string, string | number, unknown][] = [];
  const r = createRpc({
    write: (line: string) => { written.push(JSON.parse(line) as Record<string, unknown>); return true; },
    now: () => Date.now(),
    onNotification: (method: string, params: unknown) => { notes.push([method, params]); },
    onRequest: (method: string, id: string | number, params: unknown) => { reqs.push([method, id, params]); },
  });
  return { r, written, notes, reqs };
}
const tick = () => new Promise((res) => setImmediate(res));

test('the runtime allowlist is exactly the seven client methods; read, list and steer are not reachable (review M3; D-A-15 C adds resume and fork)', () => {
  assert.deepEqual([...ALLOWED_METHODS].sort(), ['initialize', 'thread/fork', 'thread/loaded/list', 'thread/resume', 'thread/start', 'turn/interrupt', 'turn/start']);
  assert.deepEqual([...NOTIFICATIONS].sort(), ['error', 'item/started', 'serverRequest/resolved', 'thread/started', 'thread/status/changed', 'turn/completed', 'turn/started']);
  assert.deepEqual([...SERVER_REQUESTS].sort(), ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'item/tool/requestUserInput']);
});

test('a non-allowlisted method throws before anything is written', () => {
  const { r, written } = rpc();
  for (const m of METHODS.clientRequests.filter((x) => !ALLOWED_METHODS.has(x)))
    assert.throws(() => r.call(m as never, {}), Error, m);
  for (const m of ['thread/read', 'thread/list', 'turn/steer', 'account/rateLimits/read', 'command/exec', 'fs/readFile', 'config/value/write'])
    assert.throws(() => r.call(m as never, {}), Error, m);
  assert.throws(() => r.notify('exit' as never));
  assert.deepEqual(written, []);
  r.notify('initialized');
  assert.deepEqual(written, [{ method: 'initialized' }]);
});

test('an allowlisted call is written once with a fresh id and resolves with its result', async () => {
  const { r, written } = rpc();
  const p = r.call('thread/loaded/list', {});
  assert.equal(written.length, 1);
  assert.equal(written[0]!.method, 'thread/loaded/list');
  r.onLine(JSON.stringify({ id: written[0]!.id, result: { data: [], nextCursor: null } }));
  assert.deepEqual(await p, { ok: true, result: { data: [], nextCursor: null } });
  const q = r.call('thread/loaded/list', {});
  assert.notEqual(written[1]!.id, written[0]!.id);
  r.close();
  assert.deepEqual(await q, { ok: false, reason: 'closed' });
});

test('malformed lines and unknown response ids are dropped and counted, never thrown', async () => {
  const { r, notes, reqs } = rpc();
  const p = r.call('thread/loaded/list', {});
  for (const bad of ['', 'not json', '[1,2]', '42', 'null', '{"id":{"x":1},"result":{}}', JSON.stringify({ id: 999, result: {} }), JSON.stringify({ method: 7 }), `{"id":1,"result":${'['.repeat(10)}`])
    assert.doesNotThrow(() => r.onLine(bad), bad.slice(0, 30));
  await tick();
  assert.deepEqual([notes, reqs], [[], []]);
  assert.ok(r.stats().dropped + r.stats().malformed >= 8);
  r.close();
  assert.deepEqual(await p, { ok: false, reason: 'closed' }, 'an unknown id never resolves another call');
});

test('notifications: only the allowlist reaches Xaibo; the rest (account/rateLimits/updated, item/completed, deltas) are dropped and counted', () => {
  const { r, notes } = rpc();
  for (const m of METHODS.notifications) r.onLine(JSON.stringify({ method: m, params: { threadId: 't', text: CANARY } }));
  assert.deepEqual(notes.map(([m]) => m).sort(), [...NOTIFICATIONS].sort());
  assert.equal(r.stats().dropped, METHODS.notifications.length - NOTIFICATIONS.size);
});

test('allowlisted server requests reach Xaibo with their id (string or number); a duplicate id still pending is dropped', () => {
  const { r, reqs, written } = rpc();
  r.onLine(JSON.stringify({ id: 0, method: 'item/commandExecution/requestApproval', params: { command: 'ls' } }));
  r.onLine(JSON.stringify({ id: 'p-1', method: 'item/permissions/requestApproval', params: {} }));
  r.onLine(JSON.stringify({ id: 0, method: 'item/fileChange/requestApproval', params: {} })); // threat 2: replayed id while pending
  assert.deepEqual(reqs.map(([m, id]) => [m, id]), [['item/commandExecution/requestApproval', 0], ['item/permissions/requestApproval', 'p-1']]);
  assert.deepEqual(written, [], 'nothing answered on Xaibo\'s behalf');
  assert.equal(r.respond(0, { decision: 'decline' }), true);
  assert.deepEqual(written, [{ id: 0, result: { decision: 'decline' } }]);
});

test('an unsupported server request gets an immediate -32601 error, never a result; it reaches Xaibo only as a count (review L3)', () => {
  const { r, reqs, written } = rpc();
  const unsupported = METHODS.serverRequests.filter((m) => !SERVER_REQUESTS.has(m));
  assert.deepEqual(unsupported.sort(), ['account/chatgptAuthTokens/refresh', 'applyPatchApproval', 'attestation/generate', 'execCommandApproval', 'item/tool/call', 'mcpServer/elicitation/request']);
  unsupported.forEach((m, i) => r.onLine(JSON.stringify({ id: 100 + i, method: m, params: { message: CANARY } })));
  r.onLine(JSON.stringify({ id: 'x-1', method: 'item/unknownFuture/request', params: { message: CANARY } }));
  assert.deepEqual(reqs, []);
  assert.equal(written.length, unsupported.length + 1);
  for (const w of written) {
    assert.equal('result' in w, false, JSON.stringify(w));
    assert.equal((w.error as { code: number }).code, -32601);
    assert.equal(JSON.stringify(w).includes(CANARY), false);
  }
  assert.equal(r.stats().unsupported, unsupported.length + 1);
});

test('an error reply surfaces only its code, never its message or data (review L3)', async () => {
  const { r, written } = rpc();
  const p = r.call('turn/start', { threadId: 't', input: [] });
  r.onLine(JSON.stringify({ id: written[0]!.id, error: { code: -32000, message: CANARY, data: { detail: CANARY } } }));
  const res = await p;
  assert.deepEqual(res, { ok: false, code: -32000 });
  assert.equal(JSON.stringify(res).includes(CANARY), false);
});

test('at most 32 outstanding calls: the next is refused without being written', async () => {
  const { r, written } = rpc();
  const calls = Array.from({ length: 32 }, () => r.call('thread/loaded/list', {}));
  const extra = await r.call('thread/loaded/list', {});
  assert.deepEqual(extra, { ok: false, reason: 'capacity' });
  assert.equal(written.length, 32);
  r.close();
  await Promise.all(calls);
});

test('deadlines: initialize 10 s, thread/start, thread/resume and thread/fork 60 s, other calls 30 s; a late reply is dropped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_767_225_600_000 });
  const { r, written } = rpc();
  const settled: Record<string, unknown> = {};
  const track = (name: string, p: Promise<unknown>) => { void p.then((v) => { settled[name] = v; }); };
  track('initialize', r.call('initialize', { clientInfo: { name: 'xaibo', title: 'Xaibo', version: '0.0.0' }, capabilities: null }));
  track('thread/start', r.call('thread/start', { cwd: '/tmp/xaibo-fixture/appserver' }));
  track('turn/interrupt', r.call('turn/interrupt', { threadId: 't', turnId: 'u' }));
  track('thread/resume', r.call('thread/resume', { threadId: 't', excludeTurns: true }));
  track('thread/fork', r.call('thread/fork', { threadId: 't', excludeTurns: true }));
  const at = async (ms: number) => { t.mock.timers.tick(ms); for (let i = 0; i < 5; i++) await Promise.resolve(); };
  await at(9_900);
  assert.deepEqual(Object.keys(settled), []);
  await at(200);
  assert.deepEqual({ ...settled }, { initialize: { ok: false, reason: 'timeout' } });
  await at(20_000);
  assert.deepEqual(settled['turn/interrupt'], { ok: false, reason: 'timeout' });
  assert.equal('thread/start' in settled, false);
  assert.equal('thread/resume' in settled || 'thread/fork' in settled, false);
  await at(30_000);
  assert.deepEqual(settled['thread/start'], { ok: false, reason: 'timeout' });
  assert.deepEqual([settled['thread/resume'], settled['thread/fork']], [{ ok: false, reason: 'timeout' }, { ok: false, reason: 'timeout' }]);
  assert.doesNotThrow(() => r.onLine(JSON.stringify({ id: written[0]!.id, result: {} })), 'a reply after its deadline is dropped');
});

test('OPT_OUT names every notification of the pinned schema outside the allowlist, and none inside it (review M5)', () => {
  const pinned = new Set(METHODS.notifications);
  assert.deepEqual([...OPT_OUT].sort(), METHODS.notifications.filter((m) => !NOTIFICATIONS.has(m)).sort());
  for (const m of NOTIFICATIONS) assert.equal(pinned.has(m), true, `${m} is a pinned 0.160.0 notification`);
});
