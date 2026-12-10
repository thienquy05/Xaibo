// V1C-T08a (XAIBO-PROD-759, run 398; PRD FR-40, FR-42 narrowed by D-C-01 D1; plan V1C-T08 record F r4 sections 1, 2 and 4 shapes):
// the control tool (version 1, action interrupt, a ref; anything else sends nothing; a ref outside the grant answers like an
// unknown one), its fixed outcome texts, the protocol server's notifications/cancelled fast path (typed id, no latch, queue
// resumes, reply suppressed; EOF aborts a pending control call only), the socket op parser and the service<->main IPC shapes.
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { after, describe, test } from 'node:test';
import { readDb } from '../../../src/mcp/db.ts';
import type { Grant } from '../../../src/mcp/grants.ts';
import type { ControlAnswer, LiveSource } from '../../../src/mcp/live.ts';
import { serve } from '../../../src/mcp/server.ts';
import { CONTROL_TEXT, controlResult } from '../../../src/mcp/tools/control.ts';
import { mcpTools, type Tools } from '../../../src/mcp/tools.ts';
import type { ToolResult } from '../../../src/mcp/envelope.ts';
import { liveKey, parseControlOp } from '../../../src/shared/hook-protocol.ts';
import { parseServiceCommand, parseServiceEvent } from '../../../src/shared/ipc.ts';
import { closeAll, grantOf, mcpStore, R1, R2, scopeOf } from './helpers.ts';

after(closeAll);
const tick = () => new Promise<void>((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };
const REQ = '00000000-0000-4000-8000-000000000301';

function fakeLive(answer: ControlAnswer = { kind: 'done', outcome: 'requested' }) {
  const calls: { g: Grant; session: { id: number; k: string }; signal: AbortSignal | undefined }[] = [];
  const live: LiveSource = {
    ask: async () => ({ available: false, reason: 'Live state unavailable' }),
    control: async (g, session, signal) => { calls.push({ g, session, signal }); return answer; },
  };
  return { live, calls };
}
async function fixture(answer?: ControlAnswer, control = true) {
  const s = await mcpStore();
  const inside = s.session({ native: 'inside-1', title: 'Synthetic inside' });
  const outside = s.session({ native: 'outside-1', repo: R2, cwd: '/tmp/xaibo-fixture/r2' });
  const g: Grant = { ...grantOf(scopeOf([{ kind: 'repo', key: R1 }])), control };
  const db = readDb(s.file);
  const { live, calls } = fakeLive(answer);
  const t = mcpTools({ db, grant: () => g, live });
  const call = async (args: Record<string, unknown>) => (await t.call('control', args)) as ToolResult;
  return { s, inside, outside, g, t, call, calls, close: () => db.close() };
}
const ok = (ref: number | string) => ({ version: 1, action: 'interrupt', ref: typeof ref === 'number' ? `s${ref}` : ref });

describe('control tool', () => {
  test('listed only while enabled, with the D13 schema and non-read-only annotations', async () => {
    const f = await fixture();
    try {
      const d = f.t.list().find((x) => x.name === 'control')!;
      assert.deepEqual(d.inputSchema, { type: 'object', properties: { version: { const: 1 }, action: { enum: ['interrupt'] }, ref: { type: 'string' } },
        required: ['version', 'action', 'ref'], additionalProperties: false });
      assert.deepEqual(d.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
      assert.match(d.description, /nothing happens unless the owner confirms/);
    } finally { f.close(); }
    const off = await fixture(undefined, false);
    try { assert.equal(off.t.call('control', ok(off.inside)), null); } finally { off.close(); }
  });
  test('anything but version 1, action interrupt and a ref sends nothing', async () => {
    const f = await fixture();
    try {
      for (const a of [{}, { version: 2, action: 'interrupt', ref: `s${f.inside}` }, { version: 1, action: 'resume', ref: `s${f.inside}` }, { version: '1', action: 'interrupt', ref: `s${f.inside}` },
        { ...ok(f.inside), extra: 1 }, ok('x1'), ok('s0'), { version: 1, action: 'interrupt' }]) {
        const r = await f.call(a as Record<string, unknown>);
        assert.equal(r.isError, true);
        assert.equal(r.content[0]!.text, 'Invalid arguments', JSON.stringify(a));
      }
      assert.equal(f.calls.length, 0);
    } finally { f.close(); }
  });
  test('a ref outside the grant answers like an unknown ref, and nothing is sent', async () => {
    const f = await fixture();
    try {
      for (const ref of [f.outside, 999_999]) assert.equal((await f.call(ok(ref))).content[0]!.text, 'Session not found');
      assert.equal(f.calls.length, 0);
    } finally { f.close(); }
  });
  test('a visible ref goes to the service as its row id and selector, with the call\'s abort signal', async () => {
    const f = await fixture();
    try {
      const ac = new AbortController();
      const r = (await f.t.call('control', ok(f.inside), ac.signal)) as ToolResult;
      assert.deepEqual(f.calls.map((c) => c.session), [{ id: f.inside, k: liveKey('claude', 'p1', 'inside-1') }]);
      assert.equal(f.calls[0]!.signal, ac.signal);
      assert.equal(f.calls[0]!.g.id, f.g.id);
      assert.deepEqual(r, { content: [{ type: 'text', text: CONTROL_TEXT.requested }] }, 'requested is not an error');
    } finally { f.close(); }
  });
  test('fixed outcome texts; everything but requested is an error', async () => {
    assert.deepEqual(CONTROL_TEXT, {
      requested: 'Interrupt requested. The owner confirmed it and Xaibo sent it to the agent; this does not prove the turn stopped.',
      cancelled: 'The owner declined. Nothing was interrupted.',
      expired: 'Request expired. Nothing was interrupted.',
      'not-controlled': 'This session is not controlled by Xaibo. Nothing was interrupted.',
      'no-turn': 'No turn is running in this session. Nothing was interrupted.',
      busy: 'Xaibo cannot take this interrupt request now. Nothing was interrupted.',
      failed: 'Xaibo could not send the interrupt. Nothing was interrupted.',
      denied: 'Xaibo access not granted',
      unavailable: 'Interrupt outcome unavailable.',
      down: 'Xaibo app not running — nothing interrupted',
      fail: 'Control unavailable — nothing interrupted',
    });
    const answers: [ControlAnswer, string][] = [
      ...(['cancelled', 'expired', 'not-controlled', 'no-turn', 'busy', 'failed', 'denied', 'unavailable'] as const).map((o): [ControlAnswer, string] => [{ kind: 'done', outcome: o }, CONTROL_TEXT[o]]),
      [{ kind: 'down' }, CONTROL_TEXT.down], [{ kind: 'fail' }, CONTROL_TEXT.fail]];
    for (const [a, text] of answers) {
      const f = await fixture(a);
      try { assert.deepEqual(await f.call(ok(f.inside)), { content: [{ type: 'text', text }], isError: true }); } finally { f.close(); }
    }
  });
});

test('P10 pin: the control success result is exactly {content:[{type, text}]}: no isError key, no notice wrapping', () => {
  const r = controlResult({ kind: 'done', outcome: 'requested' });
  assert.deepEqual(Object.keys(r), ['content']);
  assert.deepEqual(r, { content: [{ type: 'text', text: CONTROL_TEXT.requested }] });
});

describe('protocol server: notifications/cancelled', () => {
  function start() {
    const input = new PassThrough(), output = new PassThrough();
    const chunks: string[] = [];
    output.on('data', (d) => { chunks.push(String(d)); });
    const signals: { name: string; signal: AbortSignal }[] = [];
    const resolvers: ((r: ToolResult) => void)[] = [];
    const tools: Tools = {
      list: () => [],
      call: (name, _a, signal) => { signals.push({ name, signal: signal! }); return new Promise<ToolResult>((r) => { resolvers.push(r); }); },
    };
    const exits: number[] = [];
    serve({ input, output, tools, exit: (c) => { exits.push(c); } });
    const send = (...m: object[]) => { input.write(`${m.map((x) => JSON.stringify(x)).join('\n')}\n`); };
    const frames = () => chunks.join('').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { id?: unknown; result?: unknown; error?: { code: number } });
    const finish = (i: number) => resolvers[i]!({ content: [{ type: 'text', text: `done ${i}` }] });
    return { input, send, frames, signals, finish, exits };
  }
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'synthetic-client', version: '1.0.0' } } };
  const inited = { jsonrpc: '2.0', method: 'notifications/initialized' };
  const callOf = (id: unknown, name = 'control') => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } });
  const cancel = (requestId: unknown) => ({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId, reason: 'synthetic' } });
  const ping = (id: unknown) => ({ jsonrpc: '2.0', id, method: 'ping' });
  async function ready() { const s = start(); s.send(init, inited); await settle(); return s; }

  test('a cancel for the in-flight id aborts it at once: the queue resumes and its late reply is never written', async () => {
    const s = await ready();
    s.send(callOf(7));
    await settle();
    s.send(ping(8));
    await settle();
    assert.equal(s.frames().some((f) => f.id === 8), false, 'one call at a time');
    s.send(cancel(7));
    await settle();
    assert.equal(s.signals[0]!.signal.aborted, true);
    assert.equal(s.frames().some((f) => f.id === 8), true, 'the queue resumed');
    s.finish(0);
    await settle();
    assert.equal(s.frames().some((f) => f.id === 7), false, 'suppressed');
    s.send(callOf(7)); // the id is released, so it may be used again
    await settle();
    s.finish(1);
    await settle();
    assert.equal(s.frames().filter((f) => f.id === 7).length, 1);
    assert.deepEqual(s.exits, []);
  });
  test('ids match by type and value: "7" does not cancel 7', async () => {
    const s = await ready();
    s.send(callOf(7));
    await settle();
    s.send(cancel('7'));
    await settle();
    assert.equal(s.signals[0]!.signal.aborted, false);
    s.finish(0);
    await settle();
    assert.equal(s.frames().filter((f) => f.id === 7).length, 1);
  });
  test('a cancel for an id not in flight is ignored and leaves no latch', async () => {
    const s = await ready();
    s.send(cancel(9));
    await settle();
    s.send(callOf(9));
    await settle();
    assert.equal(s.signals[0]!.signal.aborted, false);
    s.finish(0);
    await settle();
    assert.equal(s.frames().filter((f) => f.id === 9).length, 1);
  });
  test('EOF aborts a pending control call; a pending read call is still answered', async () => {
    const c = await ready();
    c.send(callOf(5));
    await settle();
    c.input.end();
    await settle();
    assert.equal(c.signals[0]!.signal.aborted, true);
    c.finish(0);
    await settle();
    assert.equal(c.frames().some((f) => f.id === 5), false);
    assert.deepEqual(c.exits, [0]);
    const r = await ready();
    r.send(callOf(6, 'sessions'));
    await settle();
    r.input.end();
    await settle();
    assert.equal(r.signals[0]!.signal.aborted, false);
    r.finish(0);
    await settle();
    assert.equal(r.frames().some((f) => f.id === 6), true);
    assert.deepEqual(r.exits, [0]);
  });
});

describe('protocol server: EOF and queued control calls (code review 1)', () => {
  function start() {
    const input = new PassThrough(), output = new PassThrough();
    const chunks: string[] = [];
    output.on('data', (d) => { chunks.push(String(d)); });
    const calls: string[] = [];
    const resolvers: ((r: ToolResult) => void)[] = [];
    const tools: Tools = { list: () => [], call: (name) => { calls.push(name); return new Promise<ToolResult>((r) => { resolvers.push(r); }); } };
    const exits: number[] = [];
    serve({ input, output, tools, exit: (c) => { exits.push(c); } });
    const send = (...m: object[]) => { input.write(`${m.map((x) => JSON.stringify(x)).join('\n')}\n`); };
    const frames = () => chunks.join('').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { id?: unknown; result?: { content: { text: string }[]; isError?: boolean } });
    return { input, send, frames, calls, resolvers, exits };
  }
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'synthetic-client', version: '1.0.0' } } };
  const inited = { jsonrpc: '2.0', method: 'notifications/initialized' };
  const callOf = (id: number, name: string) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } });
  test('control running and another queued: EOF aborts the first and the queued one never starts', async () => {
    const s = start();
    s.send(init, inited, callOf(2, 'control'), callOf(3, 'control'));
    await settle();
    s.input.end();
    await settle();
    assert.deepEqual(s.calls, ['control'], 'the queued control call was never started');
    const f3 = s.frames().find((f) => f.id === 3);
    assert.deepEqual(f3?.result, { content: [{ type: 'text', text: CONTROL_TEXT.expired }], isError: true });
    assert.deepEqual(s.exits, [0]);
  });
  test('a read running and a control queued: after EOF the read is answered and the control never starts', async () => {
    const s = start();
    s.send(init, inited, callOf(2, 'sessions'), callOf(3, 'control'));
    await settle();
    s.input.end();
    await settle();
    s.resolvers[0]!({ content: [{ type: 'text', text: 'page' }] });
    await settle();
    assert.deepEqual(s.calls, ['sessions']);
    assert.equal(s.frames().find((f) => f.id === 2)?.result?.content[0]?.text, 'page');
    assert.equal(s.frames().find((f) => f.id === 3)?.result?.content[0]?.text, CONTROL_TEXT.expired);
    assert.deepEqual(s.exits, [0]);
  });
});

describe('wire shapes', () => {
  const op = (o: Record<string, unknown> = {}) => ({ v: 1, op: 'control', version: 1, action: 'interrupt', session: { id: 3, k: '0123456789abcdef' }, ...o });
  test('parseControlOp: exactly {v, op, version 1, action interrupt, session {id, k}}', () => {
    assert.deepEqual(parseControlOp(op()), op());
    for (const bad of [op({ version: 2 }), op({ action: 'resume' }), op({ extra: 1 }), op({ session: { id: 0, k: '0123456789abcdef' } }), op({ session: { id: 3, k: 'zz' } }),
      op({ session: { id: 3, k: '0123456789abcdef', x: 1 } }), op({ op: 'live' }), { ...op(), v: 2 }]) assert.equal(parseControlOp(bad), null, JSON.stringify(bad));
  });
  test('service commands from main: offer, confirm, done with one outcome union', () => {
    const offer = { v: 1, type: 'mcpControlOffer', id: 4, req: REQ };
    const confirm = { v: 1, type: 'mcpControlConfirm', id: 5, req: REQ, gen: 'gen-1', target: 'turn-1' };
    assert.deepEqual(parseServiceCommand(offer), offer);
    assert.deepEqual(parseServiceCommand(confirm), confirm);
    for (const outcome of ['not-controlled', 'no-turn', 'expired', 'cancelled', 'busy', 'requested', 'failed', 'unavailable']) { // V1C-T08b: unavailable after the commit
      const d = { v: 1, type: 'mcpControlDone', req: REQ, outcome };
      assert.deepEqual(parseServiceCommand(d), d);
    }
    for (const bad of [{ ...offer, req: 'not-a-uuid' }, { ...offer, extra: 1 }, { ...confirm, target: '' }, { ...confirm, target: 'x'.repeat(257) },
      { v: 1, type: 'mcpControlDone', req: REQ, outcome: 'denied' }]) {
      assert.equal(parseServiceCommand(bad), null, JSON.stringify(bad));
    }
  });
  test('service events to main: request, gone, reply', () => {
    const ev = { v: 1, type: 'mcpControl', req: REQ, agent: 'codex', profile: 'p2', session: 'thread-1', gen: 'gen-1', channel: 'app-server', from: { agent: 'claude', profile: 'p1' }, title: null };
    const gone = { v: 1, type: 'mcpControlGone', req: REQ };
    const offer = { v: 1, type: 'mcpControlReply', id: 4, result: { status: 'offer', offer: { req: REQ, title: null, agent: 'codex', profile: 'p2', session: 'thread-1', gen: 'gen-1',
      channel: 'acp', registration: { id: REQ, agent: 'claude', profile: 'p1', label: 'Claude Code · Default' } } } };
    for (const e of [ev, gone, offer, { v: 1, type: 'mcpControlReply', id: 5, result: { status: 'go' } }, { v: 1, type: 'mcpControlReply', id: 5, result: { status: 'refused' } }]) {
      assert.deepEqual(parseServiceEvent(e), e);
    }
    for (const bad of [{ ...ev, channel: 'pty' }, { ...ev, extra: 1 }, { ...gone, req: 1 }, { v: 1, type: 'mcpControlReply', id: 5, result: { status: 'requested' } }]) {
      assert.equal(parseServiceEvent(bad), null, JSON.stringify(bad));
    }
  });
});
