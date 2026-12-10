// V1C-T03 (XAIBO-PROD-751; plan V1C-T03 record A, D-C-03): the xaibo-mcp stdio protocol: legacy MCP versions with a
// counter-offer, the new -> awaiting-initialized -> ready lifecycle, fail-closed framing (one fixed error, then close), bounded
// queue, backpressure, EOF drain, stdout frames only, and the T03 tool surface (4 tools, 5 with control; isError results).
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { describe, test } from 'node:test';
import { LIMITS, serve, VERSIONS } from '../../../src/mcp/server.ts';
import type { Grant } from '../../../src/mcp/grants.ts';
import { mcpTools } from '../../../src/mcp/tools.ts';
import type { ReadDb } from '../../../src/mcp/db.ts';

type Frame = { jsonrpc: string; id?: unknown; result?: Record<string, unknown>; error?: { code: number; message: string; data?: unknown } };
const tick = () => new Promise<void>((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };
const unavailable: ReadDb = { read: () => ({ ok: false, error: 'unavailable' }), close() {} };

function stalled() {
  const chunks: string[] = [];
  const pending: (() => void)[] = [];
  const w = new Writable({ highWaterMark: 1, write(c, _e, cb) { chunks.push(String(c)); pending.push(cb); } });
  return { w, chunks, async release() { for (let i = 0; i < 50; i++) { while (pending.length) pending.shift()!(); await tick(); } } };
}

// V1C-T04: a full synthetic grant so these protocol tests reach the tool path (grant checks: grants.test.ts)
const grantOf = (control: boolean): Grant => ({ id: '00000000-0000-4000-8000-000000000041', client: { agent: 'claude', profile: 'p1' }, credential: 'A'.repeat(43),
  revision: 1, created_at: 1, sessions: { profiles: [{ agent: 'claude', profile: 'p1' }], projects: [{ kind: 'repo', key: '/tmp/xaibo-fixture/.git' }] }, usage: [], control });

function start(o: { control?: boolean; db?: ReadDb; output?: Writable; chunks?: string[] } = {}) {
  const input = new PassThrough();
  let buf = '';
  const chunks = o.chunks ?? [];
  const output = o.output ?? new PassThrough();
  if (!o.output) output.on('data', (d) => { chunks.push(String(d)); });
  const exits: number[] = [];
  serve({ input, output, tools: mcpTools({ db: o.db ?? unavailable, grant: () => grantOf(o.control ?? false) }), exit: (c) => { exits.push(c); } });
  const lines = () => { buf = chunks.join(''); return buf.split('\n').slice(0, -1); };
  const frames = () => lines().map((l) => {
    const f = JSON.parse(l) as Frame;
    assert.equal(f.jsonrpc, '2.0'); // stdout carries only JSON-RPC frames
    return f;
  });
  const send = (...m: (object | string)[]) => { input.write(`${m.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n')}\n`); };
  return { input, frames, exits, send, rest: () => chunks.join('').split('\n').at(-1) };
}
const init = (id: number | string = 1, protocolVersion: unknown = '2025-11-25', p: Record<string, unknown> = {}) =>
  ({ jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'synthetic-client', version: '1.0.0' }, ...p } });
const initialized = { jsonrpc: '2.0', method: 'notifications/initialized' };
const req = (id: unknown, method: string, params?: unknown) => ({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
const call = (id: number, params: unknown) => req(id, 'tools/call', params);
async function ready(o: Parameters<typeof start>[0] = {}) {
  const s = start(o);
  s.send(init(), initialized);
  await settle();
  return s;
}
const errOf = (f: Frame | undefined) => f?.error?.code;
const text = (f: Frame | undefined) => (f?.result?.content as { text: string }[] | undefined)?.[0]?.text;

describe('lifecycle', () => {
  test('tools only in ready; second initialize refused; ping in every state', async () => {
    const s = start();
    s.send(req(1, 'ping'), req(2, 'tools/list'));
    await settle();
    s.send(init(3));
    await settle();
    s.send(req(4, 'ping'), req(5, 'tools/list'), initialized, req(6, 'tools/list'), req(7, 'ping'), init(8));
    await settle();
    const f = s.frames();
    assert.deepEqual(f.map((x) => x.id), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual(f[0]!.result, {});
    assert.equal(errOf(f[1]), -32600);
    assert.deepEqual(f[2]!.result, { protocolVersion: '2025-11-25', capabilities: { tools: { listChanged: false } }, serverInfo: f[2]!.result!.serverInfo });
    assert.equal((f[2]!.result!.serverInfo as { name: string }).name, 'xaibo');
    assert.equal(Object.hasOwn(f[2]!.result!, 'instructions'), false);
    assert.deepEqual(f[3]!.result, {});
    assert.equal(errOf(f[4]), -32600); // awaiting-initialized
    assert.equal((f[5]!.result!.tools as unknown[]).length, 4);
    assert.deepEqual(f[6]!.result, {});
    assert.equal(errOf(f[7]), -32600); // already initialized
    assert.deepEqual(s.exits, []);
  });

  test('an early initialized is ignored; a repeated one changes nothing', async () => {
    const s = start();
    s.send(initialized, init(1), req(2, 'tools/list'), initialized, initialized, req(3, 'tools/list'));
    await settle();
    const f = s.frames();
    assert.deepEqual(f.map((x) => x.id), [1, 2, 3]);
    assert.equal(errOf(f[1]), -32600);
    assert.equal((f[2]!.result!.tools as unknown[]).length, 4);
  });

  test('pipelined initialize, initialized and tools/list in one chunk are served in order', async () => {
    const s = start();
    s.send(init(1), initialized, req(2, 'tools/list'));
    await settle();
    assert.deepEqual(s.frames().map((x) => [x.id, x.error === undefined]), [[1, true], [2, true]]);
  });
});

describe('negotiation', () => {
  test('supported versions are echoed, newest first', async () => {
    assert.deepEqual([...VERSIONS], ['2025-11-25', '2025-06-18']);
    for (const v of VERSIONS) {
      const s = start();
      s.send(init(1, v));
      await settle();
      assert.equal(s.frames()[0]!.result!.protocolVersion, v);
    }
  });

  test('any other well-formed version gets the counter-offer 2025-11-25', async () => {
    for (const v of ['2024-11-05', '2025-03-26', '2026-07-28', '2099-01-01']) {
      const s = start();
      s.send(init(1, v));
      await settle();
      assert.equal(s.frames()[0]!.result!.protocolVersion, '2025-11-25', v);
    }
  });

  test('invalid initialize params -> -32602 and the state stays new', async () => {
    const bad: Record<string, unknown>[] = [
      { protocolVersion: 'latest' }, { protocolVersion: 20251125 }, { protocolVersion: undefined },
      { clientInfo: { name: 'x' } }, { clientInfo: { name: 1, version: '1' } }, { clientInfo: { name: 'x', version: 'v'.repeat(257) } }, { clientInfo: undefined },
      { capabilities: [] }, { capabilities: undefined }, { capabilities: { roots: 'x' } }, { capabilities: { roots: { listChanged: 'yes' } } },
      { capabilities: { sampling: { tools: 1 } } }, { capabilities: { sampling: { context: [] } } }, { capabilities: { elicitation: { url: 'x' } } },
      { capabilities: { elicitation: { form: null } } }, { capabilities: { experimental: 1 } }, { capabilities: { tasks: [] } },
    ];
    for (const p of bad) {
      const s = start();
      const m = init(1, '2025-11-25', p);
      if ('protocolVersion' in p && p.protocolVersion !== undefined) m.params.protocolVersion = p.protocolVersion;
      if (p.protocolVersion === undefined && 'protocolVersion' in p) delete (m.params as Record<string, unknown>).protocolVersion;
      s.send(m, init(2));
      await settle();
      const f = s.frames();
      assert.equal(errOf(f[0]), -32602, JSON.stringify(p));
      assert.equal(f[1]!.result!.protocolVersion, '2025-11-25', JSON.stringify(p)); // still new: a valid initialize succeeds
    }
  });

  test('params missing entirely -> -32602; unknown capability fields are accepted', async () => {
    const s = start();
    s.send(req(1, 'initialize'), init(2, '2025-06-18', { capabilities: { roots: { listChanged: true }, sampling: {}, elicitation: { form: {}, url: {} }, synthetic: 1 } }));
    await settle();
    const f = s.frames();
    assert.equal(errOf(f[0]), -32602);
    assert.equal(f[1]!.result!.protocolVersion, '2025-06-18');
  });
});

describe('methods and message kinds', () => {
  test('server/discover and unknown methods -> -32601 in every state; notifications and responses are never answered', async () => {
    const s = start();
    s.send(req(1, 'server/discover', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } }));
    await settle();
    s.send(init(2), initialized, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9 } }, { jsonrpc: '2.0', id: 9, result: {} },
      { jsonrpc: '2.0', id: 10, error: { code: 1, message: 'x' } }, req(3, 'server/discover'), req(4, 'resources/list'), req(5, 'ping'));
    await settle();
    const f = s.frames();
    assert.deepEqual(f.map((x) => x.id), [1, 2, 3, 4, 5]);
    assert.equal(errOf(f[0]), -32601);
    assert.notEqual(errOf(f[0]), -32022); // never a modern error: a dual-era client falls back
    assert.equal(errOf(f[2]), -32601);
    assert.equal(errOf(f[3]), -32601);
    assert.deepEqual(s.exits, []);
  });

  test('error frames are fixed: a known message per code and no data', async () => {
    const s = start();
    s.send(req(1, 'tools/list'), req(2, 'nope'), req(3, 'initialize'));
    await settle();
    for (const f of s.frames()) {
      assert.equal(Object.hasOwn(f.error!, 'data'), false);
      assert.equal(f.error!.message, { [-32600]: 'Invalid request', [-32601]: 'Method not found', [-32602]: 'Invalid params' }[f.error!.code]);
    }
  });
});

describe('channel-closing frames', () => {
  const cases: [string, string | Buffer, number, unknown][] = [
    ['not JSON', 'this is { not json', -32700, null],
    ['invalid UTF-8', Buffer.from([0x7b, 0xff, 0x7d]), -32700, null],
    ['batch array', JSON.stringify([req(1, 'ping')]), -32600, null],
    ['wrong jsonrpc', JSON.stringify({ jsonrpc: '1.0', id: 1, method: 'ping' }), -32600, 1],
    ['null id', JSON.stringify({ jsonrpc: '2.0', id: null, method: 'ping' }), -32600, null],
    ['object id', JSON.stringify({ jsonrpc: '2.0', id: {}, method: 'ping' }), -32600, null],
    ['fractional id', JSON.stringify({ jsonrpc: '2.0', id: 1.5, method: 'ping' }), -32600, null],
    ['long id', JSON.stringify({ jsonrpc: '2.0', id: 'i'.repeat(257), method: 'ping' }), -32600, null],
    ['non-string method', JSON.stringify({ jsonrpc: '2.0', id: 7, method: 5 }), -32600, 7],
    ['array params', JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping', params: [] }), -32600, 7],
    ['extra member', JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping', extra: 1 }), -32600, 7],
    ['result and error', JSON.stringify({ jsonrpc: '2.0', id: 7, result: {}, error: { code: 1, message: 'x' } }), -32600, 7],
    ['null error', JSON.stringify({ jsonrpc: '2.0', id: 7, error: null }), -32600, 7],
    ['error without message', JSON.stringify({ jsonrpc: '2.0', id: 7, error: { code: 1 } }), -32600, 7],
    ['error with a fractional code', JSON.stringify({ jsonrpc: '2.0', id: 7, error: { code: 1.5, message: 'x' } }), -32600, 7],
    ['a scalar', '42', -32600, null],
  ];
  for (const [name, line, code, id] of cases) {
    test(`${name}: one fixed error frame, then closed (exit 1)`, async () => {
      const s = start();
      s.input.write(Buffer.concat([typeof line === 'string' ? Buffer.from(line) : line, Buffer.from('\n')]));
      await settle();
      s.send(req(99, 'ping'));
      await settle();
      const f = s.frames();
      assert.equal(f.length, 1);
      assert.equal(errOf(f[0]), code);
      assert.equal(f[0]!.id, id);
      assert.deepEqual(s.exits, [1]);
    });
  }

  test('an id named __proto__ behaves like any other id', async () => {
    const s = start();
    s.send(req('__proto__', 'ping'), req('constructor', 'ping'));
    await settle();
    assert.deepEqual(s.frames().map((x) => x.id), ['__proto__', 'constructor']);
  });

  test('an oversized line closes the channel (one chunk, and split across chunks without a newline)', async () => {
    const one = start();
    one.input.write(`${'a'.repeat(LIMITS.line + 1)}\n`);
    await settle();
    assert.deepEqual(one.frames().map((x) => [x.id, errOf(x)]), [[null, -32700]]);
    assert.deepEqual(one.exits, [1]);
    const split = start();
    split.input.write('b'.repeat(LIMITS.line - 10));
    await settle();
    assert.deepEqual(split.exits, []);
    split.input.write('c'.repeat(20)); // still no newline: the retained partial line is over the bound
    await settle();
    assert.deepEqual(split.frames().map((x) => [x.id, errOf(x)]), [[null, -32700]]);
    assert.deepEqual(split.exits, [1]);
  });

  test('a line of exactly the bound is served', async () => {
    const s = start();
    const m = JSON.stringify(req(1, 'ping'));
    s.input.write(`${m}${' '.repeat(LIMITS.line - m.length)}\n`);
    await settle();
    assert.deepEqual(s.frames()[0]!.result, {});
  });

  test('split UTF-8 across chunks decodes', async () => {
    const s = start();
    const b = Buffer.from(`${JSON.stringify(init(1, '2025-11-25', { clientInfo: { name: 'é✓ client', version: '1' } }))}\n`);
    const cut = b.indexOf(Buffer.from('✓')) + 1;
    s.input.write(b.subarray(0, cut));
    await settle();
    s.input.write(b.subarray(cut));
    await settle();
    assert.equal(s.frames()[0]!.result!.protocolVersion, '2025-11-25');
  });

  test('a trailing \\r is stripped and empty lines are ignored', async () => {
    const s = start();
    s.input.write(`\n\r\n${JSON.stringify(req(1, 'ping'))}\r\n`);
    await settle();
    assert.deepEqual(s.frames().map((x) => x.id), [1]);
    assert.deepEqual(s.exits, []);
  });
});

describe('queue, duplicates and backpressure', () => {
  test('stalled stdout stops processing; drain resumes it in order', async () => {
    const out = stalled();
    const s = start({ output: out.w, chunks: out.chunks });
    s.send(init(1), initialized, req(2, 'tools/list'), req(3, 'ping'));
    await settle();
    assert.equal(out.chunks.length, 1); // the initialize answer is in flight; nothing else was processed
    await out.release();
    assert.deepEqual(s.frames().map((x) => x.id), [1, 2, 3]);
    assert.deepEqual(s.exits, []);
  });

  test('a duplicate queued id closes the channel: one reply per id, no handler runs twice', async () => {
    const out = stalled();
    const s = start({ output: out.w, chunks: out.chunks });
    s.send(req(5, 'ping'), req(6, 'ping'), req(6, 'ping'));
    await settle();
    await out.release();
    const f = s.frames();
    assert.deepEqual(f.map((x) => [x.id, errOf(x)]), [[5, undefined], [null, -32600]]);
    assert.deepEqual(s.exits, [1]);
  });

  test('repeating the id of an answer still waiting for a drain closes the channel without a second reply', async () => {
    const out = stalled();
    const s = start({ output: out.w, chunks: out.chunks });
    s.send(req(5, 'ping'), req(5, 'ping')); // one chunk: the first answer is written (not drained) when the second arrives
    await settle();
    await out.release();
    assert.deepEqual(s.frames().map((x) => [x.id, errOf(x)]), [[5, undefined], [null, -32600]]);
    assert.deepEqual(s.exits, [1]);
  });

  test('a malformed frame reusing an outstanding id is closed with id null', async () => {
    const out = stalled();
    const s = start({ output: out.w, chunks: out.chunks });
    s.send(req(5, 'ping'), { jsonrpc: '2.0', id: 5, error: null });
    await settle();
    await out.release();
    assert.deepEqual(s.frames().map((x) => [x.id, errOf(x)]), [[5, undefined], [null, -32600]]);
    assert.deepEqual(s.exits, [1]);
  });

  test('an id is free again once its answer drained', async () => {
    const out = stalled();
    const s = start({ output: out.w, chunks: out.chunks });
    s.send(req(5, 'ping'));
    await settle();
    await out.release();
    s.send(req(5, 'ping'));
    await settle();
    await out.release();
    assert.deepEqual(s.frames().map((x) => x.id), [5, 5]);
    assert.deepEqual(s.exits, []);
  });

  test('numeric and string ids are distinct', async () => {
    const out = stalled();
    const s = start({ output: out.w, chunks: out.chunks });
    s.send(req(0, 'ping'), req(1, 'ping'), req('1', 'ping'));
    await settle();
    await out.release();
    assert.deepEqual(s.frames().map((x) => x.id), [0, 1, '1']);
    assert.deepEqual(s.exits, []);
  });

  test('more than the queue bound while stalled closes the channel', async () => {
    const out = stalled();
    const s = start({ output: out.w, chunks: out.chunks });
    s.send(...Array.from({ length: LIMITS.queue + 2 }, (_, i) => req(i + 1, 'ping')));
    await settle();
    await out.release();
    const f = s.frames();
    assert.deepEqual(s.exits, [1]);
    assert.deepEqual(f.at(-1)!.error?.code, -32600);
    assert.equal(f.at(-1)!.id, null);
    assert.ok(f.length <= 2);
  });

  test('no drain within the bound closes (exit 1), also after EOF', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    for (const eof of [false, true]) {
      const out = stalled();
      const s = start({ output: out.w, chunks: out.chunks });
      s.send(req(1, 'ping'), req(2, 'ping'));
      if (eof) s.input.end();
      await settle();
      t.mock.timers.tick(LIMITS.drainMs - 1);
      await settle();
      assert.deepEqual(s.exits, []);
      t.mock.timers.tick(1);
      await settle();
      assert.deepEqual(s.exits, [1]);
    }
  });
});

describe('EOF and EPIPE', () => {
  test('EOF answers every accepted frame in order, discards an unterminated tail, then exits 0', async () => {
    const s = start();
    s.input.write(`${[1, 2, 3, 4, 5].map((i) => JSON.stringify(req(i, 'ping'))).join('\n')}\n{"jsonrpc":"2.0","id":6,"meth`);
    s.input.end();
    await settle();
    assert.deepEqual(s.frames().map((x) => x.id), [1, 2, 3, 4, 5]);
    assert.deepEqual(s.exits, [0]);
  });

  test('a write error (EPIPE) exits 0 once', async () => {
    const w = new Writable({ write(_c, _e, cb) { cb(Object.assign(new Error('synthetic'), { code: 'EPIPE' })); } });
    w.on('error', () => undefined);
    const s = start({ output: w });
    s.send(req(1, 'ping'), req(2, 'ping'));
    await settle();
    assert.deepEqual(s.exits, [0]);
  });
});

describe('tools', () => {
  test('tools/list: the four read tools, plus control only when enabled', async () => {
    const names = async (control: boolean) => {
      const s = await ready({ control });
      s.send(req(2, 'tools/list'));
      await settle();
      const tools = s.frames()[1]!.result!.tools as { name: string; inputSchema: { type: string }; annotations?: { readOnlyHint?: boolean } }[];
      for (const t of tools) assert.equal(t.inputSchema.type, 'object');
      for (const t of tools.filter((x) => x.name !== 'control')) assert.equal(t.annotations?.readOnlyHint, true);
      assert.equal(Object.hasOwn(s.frames()[1]!.result!, 'nextCursor'), false);
      return tools.map((t) => t.name);
    };
    assert.deepEqual(await names(false), ['sessions', 'session', 'search', 'usage']);
    assert.deepEqual(await names(true), ['sessions', 'session', 'search', 'usage', 'control']);
  });

  test('protocol errors: unknown or unlisted tool, bad name, arguments present and not an object', async () => {
    const s = await ready();
    s.send(call(2, { name: 'control', arguments: {} }), call(3, { name: 'nope' }), call(4, { arguments: {} }), call(5, { name: 1 }),
      call(6, { name: 'sessions', arguments: null }), call(7, { name: 'sessions', arguments: [] }), call(8, { name: 'sessions', arguments: 'x' }), req(9, 'tools/call'));
    await settle();
    assert.deepEqual(s.frames().slice(1).map((x) => [x.id, errOf(x)]), [2, 3, 4, 5, 6, 7, 8, 9].map((i) => [i, -32602]));
  });

  test('tool errors are isError results with fixed text; omitted arguments = {}', async () => {
    const s = await ready();
    s.send(call(2, { name: 'sessions' }), call(3, { name: 'search', arguments: { q: 'x' } }));
    await settle();
    const [, a, b] = s.frames();
    assert.equal(a!.result!.isError, true);
    assert.equal(text(a), 'Xaibo data unavailable');
    assert.equal(b!.result!.isError, true);
    assert.equal(text(b), 'Invalid arguments');
  });

  test('the DB outcome maps to fixed text; a good read runs the tool (V1C-T05c: usage then validates its kind)', async () => {
    const outcome = async (db: ReadDb) => {
      const s = await ready({ db });
      s.send(call(2, { name: 'usage', arguments: {} }));
      await settle();
      return text(s.frames()[1]);
    };
    assert.equal(await outcome({ read: () => ({ ok: false, error: 'version' }), close() {} }), 'Xaibo version mismatch');
    assert.equal(await outcome({ read: () => ({ ok: false, error: 'failed' }), close() {} }), 'Xaibo data unavailable');
    let ran = 0;
    assert.equal(await outcome({ read: (fn) => { ran++; return { ok: true, value: fn(null as never) }; }, close() {} }), 'Invalid arguments');
    assert.equal(ran, 1);
  });

  test('control, when enabled, is listed and callable (T08 fills it)', async () => {
    const s = await ready({ control: true });
    s.send(call(2, { name: 'control', arguments: {} }));
    await settle();
    assert.equal(s.frames()[1]!.result!.isError, true);
  });
});

// V1C-T06 (XAIBO-PROD-756, record D r3 section 4): a tool call may be asynchronous (the live request). Frames still run one at a
// time in order; EOF waits for the pending call; a close while it is pending aborts it and drops its late result; no second exit.
describe('async tool calls', () => {
  function deferredTools() {
    const pending: { resolve: (r: unknown) => void; reject: (e: unknown) => void; signal: AbortSignal | undefined }[] = [];
    const tools = {
      list: () => [{ name: 'slow', title: 'Slow', description: 'synthetic', inputSchema: { type: 'object' } }],
      call: (_n: string, _a: Record<string, unknown>, signal?: AbortSignal) => new Promise((resolve, reject) => { pending.push({ resolve, reject, signal }); }),
    };
    return { tools, pending, result: (t: string) => ({ content: [{ type: 'text', text: t }] }) };
  }
  function startWith(t: ReturnType<typeof deferredTools>, output?: Writable, chunks: string[] = []) {
    const input = new PassThrough();
    const out = output ?? new PassThrough();
    if (!output) out.on('data', (d) => { chunks.push(String(d)); });
    const exits: number[] = [];
    serve({ input, output: out, tools: t.tools as never, exit: (c) => { exits.push(c); } });
    const frames = () => chunks.join('').split('\n').slice(0, -1).map((l) => JSON.parse(l) as Frame);
    const send = (...m: object[]) => { input.write(`${m.map((x) => JSON.stringify(x)).join('\n')}\n`); };
    return { input, out, exits, frames, send };
  }
  const slow = (id: number) => call(id, { name: 'slow', arguments: {} });
  async function readyWith(t: ReturnType<typeof deferredTools>, output?: Writable, chunks?: string[]) {
    const s = startWith(t, output, chunks);
    s.send(init(), initialized);
    await settle();
    return s;
  }

  test('a pending call holds later frames; answers stay in order', async () => {
    const t = deferredTools();
    const s = await readyWith(t);
    s.send(slow(2), req(3, 'ping'));
    await settle();
    assert.deepEqual(s.frames().map((f) => f.id), [1], 'ping waits behind the pending call');
    t.pending[0]!.resolve(t.result('done'));
    await settle();
    assert.deepEqual(s.frames().map((f) => f.id), [1, 2, 3]);
    assert.equal(text(s.frames()[1]), 'done');
  });

  test('EOF waits for the pending call, answers it, then exits 0 once', async () => {
    const t = deferredTools();
    const s = await readyWith(t);
    s.send(slow(2));
    s.input.end();
    await settle();
    assert.deepEqual(s.exits, []);
    t.pending[0]!.resolve(t.result('late but owed'));
    await settle();
    assert.deepEqual(s.frames().map((f) => f.id), [1, 2]);
    assert.deepEqual(s.exits, [0]);
  });

  test('a rejecting call is an internal error', async () => {
    const t = deferredTools();
    const s = await readyWith(t);
    s.send(slow(2));
    await settle();
    t.pending[0]!.reject(new Error('boom'));
    await settle();
    assert.equal(errOf(s.frames()[1]), -32603);
  });

  for (const [name, act] of [
    ['a duplicate of the executing id', (s: ReturnType<typeof startWith>) => s.send(slow(2))],
    ['queue overflow while pending', (s: ReturnType<typeof startWith>) => { for (let i = 0; i < LIMITS.queue + 1; i++) s.send(req(100 + i, 'ping')); }],
    ['a framing failure', (s: ReturnType<typeof startWith>) => { s.input.write('{not json\n'); }],
    ['EPIPE', (s: ReturnType<typeof startWith>) => { s.out.emit('error', Object.assign(new Error('EPIPE'), { code: 'EPIPE' })); }],
  ] as [string, (s: ReturnType<typeof startWith>) => void][]) {
    test(`${name} before the call settles: aborted, no late reply, one exit`, async () => {
      const t = deferredTools();
      const s = await readyWith(t);
      s.send(slow(2));
      await settle();
      act(s);
      await settle();
      assert.equal(s.exits.length, 1);
      assert.equal(t.pending[0]!.signal?.aborted, true, 'the pending call is aborted');
      const n = s.frames().length;
      t.pending[0]!.resolve(t.result('too late'));
      await settle();
      assert.equal(s.frames().length, n, 'no reply after the close');
      assert.ok(!s.frames().some((f) => text(f) === 'too late'));
      assert.equal(s.exits.length, 1);
    });
  }

  test('a completion that meets stdout backpressure holds the next frame until the drain', async () => {
    const t = deferredTools();
    const st = stalled();
    const s = await readyWith(t, st.w, st.chunks);
    await st.release();
    s.send(slow(2), req(3, 'ping'));
    await settle();
    t.pending[0]!.resolve(t.result('x'.repeat(64)));
    await settle();
    const ids = () => st.chunks.join('').split('\n').slice(0, -1).map((l) => (JSON.parse(l) as Frame).id);
    assert.deepEqual(ids(), [1, 2], 'the ping waits for the drain');
    await st.release();
    assert.deepEqual(ids(), [1, 2, 3]);
  });
});
