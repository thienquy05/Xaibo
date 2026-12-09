// V1C-T06 (XAIBO-PROD-756, run 395; plan setup record E, V1C-T06 record D r3; PRD FR-40, FR-42): live state over the MCP channel.
// A real socket server with the MCP option over a synthetic store and grant file: lifecycle and health reach `sessions` under a read
// grant with control disabled; the service runs its own grant predicate and never trusts the ids it is sent; the MCP hello is the
// only verifier for MCP ops (install, report and OTLP tokens never work); revocation, narrowing and revision changes between the
// hello and the op are refused; caps and raw frame bounds hold; the client turns every fault into "Live state unavailable".
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { readDb } from '../../../src/mcp/db.ts';
import { boot } from '../../../src/service/boot.ts';
import { loadCatalog } from '../../../src/service/catalog/validate.ts';
import { openStore } from '../../../src/service/store/db.ts';
import { loadGrant } from '../../../src/mcp/grants.ts';
import { liveClient, NOT_INCLUDED, UNAVAILABLE } from '../../../src/mcp/live.ts';
import { mcpTools } from '../../../src/mcp/tools.ts';
import { createGrant, liveAnswer, mcpVerifier, revokeGrant, updateGrant } from '../../../src/service/mcp-grants.ts';
import { addRegistration, openRegistry } from '../../../src/service/receivers/registrations.ts';
import { startSocketServer, type SocketOptions } from '../../../src/service/receivers/socket.ts';
import { createDecoder, encodeFrame, liveKey } from '../../../src/shared/hook-protocol.ts';
import { createLogger } from '../../../src/shared/log.ts';
import { closeAll, mcpStore, R1, R2 } from '../../unit/mcp/helpers.ts';

after(closeAll);

const probe = await (async () => {
  const s = await mcpStore('xl-');
  return new Promise<string>((resolve) => {
    const srv = net.createServer().once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error')).listen(path.join(s.dir, 'p.sock'), () => srv.close(() => resolve('ok')));
  });
})();
const skip = probe === 'EPERM' ? 'Unix socket bind is denied here (Claude sandbox); runs in the unsandboxed suite' : false;
const NOW = 1_767_225_600_000;
const SCOPE = { profiles: [{ agent: 'claude', profile: 'p1' }], projects: [{ kind: 'repo' as const, key: R1 }] };

async function fixture(o: { rows?: number; limits?: NonNullable<SocketOptions['mcp']>['limits']; control?: boolean } = {}) {
  const s = await mcpStore('xl-');
  const ids: number[] = [];
  for (let i = 0; i < (o.rows ?? 3); i++) ids.push(s.session({ native: `live-${i}` }));
  const outside = s.session({ native: 'outside', repo: R2, cwd: '/tmp/xaibo-fixture/r2' });
  const grant = createGrant(s.dir, { client: { agent: 'claude', profile: 'p1' } }).id;
  updateGrant(s.dir, grant, 1, { sessions: SCOPE, usage: [], control: o.control ?? false });
  const asked: number[][] = [];
  const answer = liveAnswer(s.db, (agent, native) => (agent === 'claude' && native.startsWith('live-') && native !== 'live-1' ? { lifecycle: 'busy', health: 'connected' } : null), () => NOW);
  const logDir = path.join(s.dir, 'logs');
  const report = addRegistration(s.dir, { agent: 'claude', profileKey: 'p1' });
  const otlp = addRegistration(s.dir, { agent: 'claude', profileKey: 'p1', channel: 'otlp' });
  const delivered: unknown[] = [];
  const server = await startSocketServer({
    dataDir: s.dir, onEnvelope: async () => ({ status: 'accepted', code: 'ok' }), log: createLogger({ dir: logDir, secret: Buffer.alloc(32, 7) }),
    reports: { registry: openRegistry(s.dir), intake: { deliver: async (_r, f) => { delivered.push(f); return { status: 'rejected', code: 'shape' }; }, rejected: () => undefined } },
    mcp: { verify: mcpVerifier(s.dir).verify, live: (g, sessions) => { asked.push(sessions.map((x) => x.id)); return answer(g, sessions); }, ...(o.limits ? { limits: o.limits } : {}) },
  });
  const credential = () => loadGrant(s.dir, grant)!.credential;
  const db = readDb(s.file);
  const tools = mcpTools({ db, grant: () => loadGrant(s.dir, grant), live: liveClient(s.dir) });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await tools.call(name, args))!;
    let json: Record<string, unknown> = {};
    try { json = JSON.parse(r.content[0]!.text) as Record<string, unknown>; } catch { /* a fixed error text */ }
    return { r, text: r.content[0]!.text, json };
  };
  const logs = () => { try { return readdirSync(logDir).map((f) => readFileSync(path.join(logDir, f), 'utf8')).join(''); } catch { return ''; } };
  const key = (id: number) => { const r = s.db.prepare('SELECT agent, profile_id, native_session_id FROM sessions WHERE id = ?').get(id) as Record<string, string>; return liveKey(r.agent!, r.profile_id!, r.native_session_id!); };
  return { s, ids, outside, grant, credential, server, asked, call, logs, key, delivered, installToken: readFileSync(server.tokenFile, 'utf8'), report, otlp,
    close: async () => { db.close(); await server.close(); } };
}

/** Raw chunks to the socket (numbers are pauses); resolves with every decoded reply once the server closes the connection. */
function talk(sock: string, chunks: (Buffer | number | (() => void))[], o: { keepOpen?: boolean } = {}): Promise<{ replies: Record<string, unknown>[]; closedMs: number }> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const push = createDecoder();
    const replies: Record<string, unknown>[] = [];
    const c = net.connect(sock);
    c.on('data', (d: Buffer) => { try { replies.push(...(push(d) as Record<string, unknown>[])); } catch { /* not a frame */ } });
    c.on('error', () => { /* reset by the server counts as closed */ });
    c.on('close', () => resolve({ replies, closedMs: Date.now() - t0 }));
    c.on('connect', async () => {
      for (const x of chunks) {
        if (typeof x === 'number') await new Promise((r) => setTimeout(r, x));
        else if (typeof x === 'function') x();
        else if (!c.destroyed) c.write(x);
      }
      if (!o.keepOpen) setTimeout(() => c.end(), 300);
    });
    setTimeout(() => reject(new Error('no close')), 10_000).unref();
  });
}
const mcpHello = (id: string, credential: string) => encodeFrame({ v: 1, mcp: id, credential });
const op = (sessions: { id: number; k: string }[]) => encodeFrame({ v: 1, op: 'live', sessions });
const oks = (r: { replies: Record<string, unknown>[] }) => r.replies.filter((x) => x.status === 'ok');

describe('live state over the MCP channel', { skip }, () => {
  test('lifecycle and health reach sessions under a read grant with control disabled', async () => {
    const f = await fixture();
    try {
      const r = await f.call('sessions');
      assert.deepEqual(r.json.live, { available: true, as_of: NOW });
      const items = r.json.items as { ref: string; lifecycle: unknown; health: unknown }[];
      const by = new Map(items.map((i) => [i.ref, [i.lifecycle, i.health]]));
      assert.deepEqual(by.get(`s${f.ids[0]}`), ['busy', 'connected']);
      assert.deepEqual(by.get(`s${f.ids[1]}`), [null, null], 'no engine status: null, never guessed');
      assert.equal(loadGrant(f.s.dir, f.grant)!.control, false);
      const one = await f.call('session', { ref: `s${f.ids[0]}` });
      assert.deepEqual(one.json.live, { available: true, as_of: NOW });
      assert.deepEqual([one.json.lifecycle, one.json.health], ['busy', 'connected']);
      for (const view of ['messages', 'turns', 'tools', 'usage']) assert.deepEqual((await f.call('session', { ref: `s${f.ids[0]}`, view })).json.live, { available: false, reason: NOT_INCLUDED }, view);
      assert.deepEqual((await f.call('search', { query: 'x' })).json.live, { available: false, reason: NOT_INCLUDED });
      assert.deepEqual((await f.call('usage', { kind: 'sessions' })).json.live, { available: false, reason: NOT_INCLUDED });
    } finally { await f.close(); }
  });

  test('an empty page still authenticates and answers as_of; 21 rows ask for exactly the 20 shown', async () => {
    const empty = await fixture({ rows: 0 });
    try {
      const r = await empty.call('sessions');
      assert.deepEqual(r.json.items, []);
      assert.deepEqual(r.json.live, { available: true, as_of: NOW });
      assert.deepEqual(empty.asked, [[]]);
    } finally { await empty.close(); }
    const big = await fixture({ rows: 21 });
    try {
      const r = await big.call('sessions');
      const shown = (r.json.items as { ref: string }[]).map((i) => Number(i.ref.slice(1)));
      assert.ok(shown.length >= 1 && shown.length <= 20 && typeof r.json.next === 'string');
      assert.equal(big.asked.length, 1);
      assert.equal(big.asked[0]!.length, 20, 'the 20 page candidates, never the 21st row');
      assert.equal(big.asked[0]!.includes(big.ids[20]!), false);
      assert.deepEqual(big.asked[0]!.slice(0, shown.length), shown, 'a page truncated by the 8 KiB cap shows a prefix of what was asked');
      assert.equal(r.json.truncated, shown.length < 20);
    } finally { await big.close(); }
  });

  test('the service runs its own predicate: ids outside the grant and stale selectors are never answered', async () => {
    const f = await fixture();
    try {
      const good = await talk(f.server.path, [Buffer.concat([mcpHello(f.grant, f.credential()), op([{ id: f.ids[0]!, k: f.key(f.ids[0]!) }])])]);
      assert.deepEqual(oks(good).map((x) => x.live), [[{ id: f.ids[0], lifecycle: 'busy', health: 'connected' }]]);
      const bad = await talk(f.server.path, [Buffer.concat([mcpHello(f.grant, f.credential()),
        op([{ id: f.outside, k: f.key(f.outside) }, { id: f.ids[0]!, k: f.key(f.ids[2]!) }, { id: 999_999, k: '0'.repeat(16) }])])]);
      assert.deepEqual(oks(bad).map((x) => x.live), [[]], 'outside the grant, a reused id (selector mismatch) and unknown ids answer alike: absent');
    } finally { await f.close(); }
  });

  test('cross-channel: install, report and OTLP credentials never authorize an MCP op; no channel switching', async () => {
    const f = await fixture();
    try {
      const sel = op([{ id: f.ids[0]!, k: f.key(f.ids[0]!) }]);
      for (const cred of [f.installToken, f.report.token, f.otlp.token]) {
        const r = await talk(f.server.path, [Buffer.concat([mcpHello(f.grant, cred), sel])]);
        assert.deepEqual(oks(r), []);
        assert.equal(r.replies[0]?.code, 'auth');
      }
      const viaHook = await talk(f.server.path, [Buffer.concat([encodeFrame({ v: 1, token: f.installToken }), sel])]);
      assert.deepEqual(oks(viaHook), [], 'an MCP op on a hook connection is a bad envelope');
      assert.equal(viaHook.replies.at(-1)?.status, 'rejected');
      const viaReport = await talk(f.server.path, [Buffer.concat([encodeFrame({ v: 1, registration: f.report.registration.id, token: f.report.token }), sel])]);
      assert.deepEqual(oks(viaReport), [], 'an MCP op on a report connection never returns live data');
      assert.ok(viaReport.replies.every((x) => !('live' in x)));
      const envelope = { v: 1, delivery_id: '00000000-0000-4000-8000-0000000d0601', agent: 'claude', profile_key: 'p1', event: 'Stop', session_id: null, cwd: null, received_ts: 1, payload: null };
      const onMcp = await talk(f.server.path, [Buffer.concat([mcpHello(f.grant, f.credential()), encodeFrame(envelope)])]);
      assert.deepEqual(oks(onMcp), []);
      assert.equal(onMcp.replies.at(-1)?.status, 'rejected');
      for (const hello of [{ v: 1, mcp: f.grant, credential: f.credential(), token: f.installToken }, { v: 1, mcp: f.grant, token: f.credential() }, { v: 2, mcp: f.grant, credential: f.credential() }]) {
        const r = await talk(f.server.path, [Buffer.concat([encodeFrame(hello), sel])]);
        assert.deepEqual(oks(r), [], JSON.stringify(Object.keys(hello)));
      }
    } finally { await f.close(); }
  });

  test('substitution, revocation, narrowing and revision changes between hello and op are refused', async () => {
    const f = await fixture();
    try {
      const other = createGrant(f.s.dir, { client: { agent: 'codex', profile: 'p2' } }).id;
      updateGrant(f.s.dir, other, 1, { sessions: SCOPE, usage: [], control: false });
      const sel = op([{ id: f.ids[0]!, k: f.key(f.ids[0]!) }]);
      const substituted = await talk(f.server.path, [Buffer.concat([mcpHello(f.grant, loadGrant(f.s.dir, other)!.credential), sel])]);
      assert.equal(substituted.replies[0]?.code, 'auth', 'id A with the credential of B');
      // narrowing (a new revision) between the hello and the op
      const narrowed = await talk(f.server.path, [mcpHello(f.grant, f.credential()), 150, sel]);
      assert.equal(oks(narrowed).length, 1, 'unchanged grant: answered');
      const rev = loadGrant(f.s.dir, f.grant)!.revision;
      const changed = await talk(f.server.path, [mcpHello(f.grant, f.credential()), 100, () => { updateGrant(f.s.dir, f.grant, rev, { sessions: { ...SCOPE, projects: [{ kind: 'repo', key: R2 }] }, usage: [], control: false }); }, 100, sel]);
      assert.deepEqual(oks(changed), []);
      assert.equal(changed.replies[0]?.code, 'auth', 'a revision change between hello and op');
      const cred = f.credential();
      const revoked = await talk(f.server.path, [mcpHello(f.grant, cred), 100, () => { revokeGrant(f.s.dir, f.grant, rev + 1); }, 100, sel]);
      assert.deepEqual(oks(revoked), []);
      assert.equal(revoked.replies[0]?.code, 'auth', 'revoked between hello and op');
      const after = await f.call('sessions');
      assert.equal(after.text, 'Xaibo access not granted');
    } finally { await f.close(); }
  });

  test('a malformed grant file denies every registration', async () => {
    const f = await fixture();
    try {
      const cred = f.credential();
      writeFileSync(path.join(f.s.dir, 'mcp-grants.json'), '{"version":1,"registrations":[{}]}', { mode: 0o600 });
      const r = await talk(f.server.path, [Buffer.concat([mcpHello(f.grant, cred), op([])])]);
      assert.equal(r.replies[0]?.code, 'auth');
    } finally { await f.close(); }
  });

  test('caps: concurrent MCP connections, global hello rate (distinct invalid ids), per-registration rate; all recover', async () => {
    const f = await fixture({ limits: { concurrent: 2, failuresPerSecond: 6, perRegistrationPerSecond: 3 } });
    try {
      // two connections that sent a hello and hold: a third MCP hello is busy; hook clients are unaffected
      const holders = [0, 1].map(() => talk(f.server.path, [mcpHello(f.grant, f.credential()), 600, op([])], { keepOpen: false }));
      await new Promise((r) => setTimeout(r, 100));
      const third = await talk(f.server.path, [Buffer.concat([mcpHello(f.grant, f.credential()), op([])])]);
      assert.equal(third.replies[0]?.code, 'busy');
      await Promise.all(holders);
      await new Promise((r) => setTimeout(r, 1100));
      // per registration: 3 a second
      const seq: string[] = [];
      for (let i = 0; i < 4; i++) { const r = await talk(f.server.path, [Buffer.concat([mcpHello(f.grant, f.credential()), op([])])]); seq.push(String(r.replies[0]?.status === 'ok' ? 'ok' : r.replies[0]?.code)); }
      assert.deepEqual(seq, ['ok', 'ok', 'ok', 'busy']);
      await new Promise((r) => setTimeout(r, 1100));
      // global: distinct invalid ids are auth until the window's hellos run out, then busy (no per-id state for unverified ids)
      const codes: string[] = [];
      for (let i = 0; i < 7; i++) {
        const r = await talk(f.server.path, [Buffer.concat([mcpHello(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, 'B'.repeat(43)), op([])])]);
        codes.push(String(r.replies[0]?.code));
      }
      assert.deepEqual(codes, ['auth', 'auth', 'auth', 'auth', 'auth', 'auth', 'busy']);
      await new Promise((r) => setTimeout(r, 1100));
      assert.equal(((await f.call('sessions')).json.live as { available: boolean }).available, true, 'recovered after the window');
    } finally { await f.close(); }
  });

  test('a verified peer that holds back its op loses the connection after the short op timer', async () => {
    const f = await fixture();
    try {
      const late = await talk(f.server.path, [mcpHello(f.grant, f.credential()), 800, op([])]);
      assert.deepEqual(oks(late), []);
      assert.equal(late.replies[0]?.code, 'deadline');
    } finally { await f.close(); }
  });

  test('caps are sliding windows: a burst straddling a one-second boundary is still capped', async () => {
    const f = await fixture({ limits: { concurrent: 4, failuresPerSecond: 3, perRegistrationPerSecond: 3 } });
    try {
      const at = async (t0: number, ms: number) => { const d = t0 + ms - Date.now(); if (d > 0) await new Promise((r) => setTimeout(r, d)); };
      const ask = async (cred = f.credential()) => { const r = await talk(f.server.path, [Buffer.concat([mcpHello(f.grant, cred), op([])])]); return String(r.replies[0]?.status === 'ok' ? 'ok' : r.replies[0]?.code); };
      let t0 = Date.now();
      const seq = [await ask()];
      await at(t0, 600);
      seq.push(await ask(), await ask());
      await at(t0, 1100); // the first request left the window, the other two did not
      seq.push(await ask(), await ask());
      assert.deepEqual(seq, ['ok', 'ok', 'ok', 'ok', 'busy'], 'per registration');
      await new Promise((r) => setTimeout(r, 1100));
      t0 = Date.now();
      const bad = 'E'.repeat(43);
      const fails = [await ask(bad)];
      await at(t0, 600);
      fails.push(await ask(bad), await ask(bad));
      await at(t0, 1100);
      fails.push(await ask(bad), await ask(bad));
      assert.deepEqual(fails, ['auth', 'auth', 'auth', 'auth', 'busy'], 'failed verifications, all registrations');
    } finally { await f.close(); }
  });

  test('a client that reads its reply but never closes loses its slot after the grace', async () => {
    const f = await fixture({ limits: { concurrent: 1, failuresPerSecond: 50, perRegistrationPerSecond: 50 } });
    try {
      const c = net.connect({ path: f.server.path, allowHalfOpen: true }); // a half-open client: it never ends its side
      let closed = false;
      c.on('close', () => { closed = true; });
      c.on('error', () => undefined);
      await new Promise((r) => c.once('connect', r));
      c.write(Buffer.concat([mcpHello(f.grant, f.credential()), op([])])); // never ends its side
      await new Promise((r) => setTimeout(r, 300));
      const held = await talk(f.server.path, [Buffer.concat([mcpHello(f.grant, f.credential()), op([])])]);
      assert.equal(held.replies[0]?.code, 'busy', 'the half-open client still holds the one slot');
      await new Promise((r) => setTimeout(r, 1300));
      assert.deepEqual(((await f.call('sessions')).json.live as { available: boolean }).available, true, 'the service dropped it after the grace');
      c.destroy();
      void closed;
    } finally { await f.close(); }
  });

  test('raw frame bound 4 KiB on an MCP connection: coalesced, padded, fragmented; one request per connection', async () => {
    const f = await fixture();
    try {
      const body = Buffer.from(`{"v":1,"op":"live","sessions":[]${' '.repeat(5000)}}`);
      const head = Buffer.alloc(4);
      head.writeUInt32BE(body.length);
      const padded = await talk(f.server.path, [Buffer.concat([mcpHello(f.grant, f.credential()), head, body])]);
      assert.deepEqual(oks(padded), [], 'whitespace-padded op over 4 KiB in the hello chunk');
      const whole = Buffer.concat([mcpHello(f.grant, f.credential()), op([{ id: f.ids[0]!, k: f.key(f.ids[0]!) }])]);
      const parts: (Buffer | number)[] = [];
      for (let i = 0; i < whole.length; i += 7) parts.push(whole.subarray(i, i + 7), 2);
      assert.equal(oks(await talk(f.server.path, parts)).length, 1, 'fragmented frames are fine');
      const twice = await talk(f.server.path, [Buffer.concat([mcpHello(f.grant, f.credential()), op([]), op([])])]);
      assert.deepEqual(oks(twice), [], 'a second frame behind the op: shape, no answer');
      assert.equal(twice.replies[0]?.code, 'shape');
      const tail = await talk(f.server.path, [Buffer.concat([mcpHello(f.grant, f.credential()), op([]), Buffer.from([0, 0])])]);
      assert.deepEqual(oks(tail), [], 'stray bytes behind the op');
      assert.equal(tail.replies[0]?.code, 'shape');
      const declared = Buffer.alloc(4);
      declared.writeUInt32BE(100_000);
      const big = await talk(f.server.path, [Buffer.concat([mcpHello(f.grant, f.credential()), declared, Buffer.from('{"v":1')])]);
      assert.equal(big.replies[0]?.code, 'oversize', 'a body declared over 4 KiB right behind the hello');
    } finally { await f.close(); }
  });

  test('logs and replies never carry the credential or the registration id', async () => {
    const f = await fixture();
    try {
      const cred = f.credential();
      const seen: string[] = [];
      for (const x of [[mcpHello(f.grant, cred), op([])], [mcpHello(f.grant, 'C'.repeat(43)), op([])], [mcpHello(f.grant, cred), encodeFrame({ v: 1 })]]) {
        seen.push(JSON.stringify((await talk(f.server.path, [Buffer.concat(x)])).replies));
      }
      seen.push(JSON.stringify(await f.call('sessions')));
      const all = seen.join('') + f.logs();
      assert.ok(!all.includes(cred) && !all.includes(f.grant));
    } finally { await f.close(); }
  });
});

describe('the client turns every fault into Live state unavailable', { skip }, () => {
  async function fake(handler: (c: net.Socket) => void, mode = 0o700) {
    const s = await mcpStore('xc-');
    const run = path.join(s.dir, 'run');
    mkdirSync(run, { mode });
    chmodSync(run, mode);
    let connections = 0;
    const srv = net.createServer((c) => { connections++; c.on('error', () => undefined); c.resume(); handler(c); }); // resume: a paused socket never sees EOF, so close() would wait forever
    await new Promise<void>((r) => srv.listen(path.join(run, 'xaibo.sock'), () => r()));
    const g = { id: '00000000-0000-4000-8000-000000000061', client: { agent: 'claude', profile: 'p1' }, credential: 'A'.repeat(43), revision: 1, created_at: 1, sessions: SCOPE, usage: [], control: false };
    return { ask: (budget = 300) => liveClient(s.dir, budget).ask(g, [{ id: 1, k: '0'.repeat(16) }]), connections: () => connections, close: () => new Promise<void>((r) => srv.close(() => r())) };
  }
  const frame = (x: unknown) => encodeFrame(x as Record<string, unknown>);
  for (const [name, handler] of [
    ['never answers', () => undefined],
    ['answers garbage', (c: net.Socket) => c.end(Buffer.from([0, 0, 0, 3, 0x7b, 0x7b, 0x7b]))],
    ['answers an id it was not asked', (c: net.Socket) => c.end(frame({ v: 1, status: 'ok', as_of: 1, live: [{ id: 2, lifecycle: 'busy', health: 'connected' }] }))],
    ['answers a duplicate', (c: net.Socket) => c.end(frame({ v: 1, status: 'ok', as_of: 1, live: [{ id: 1, lifecycle: 'busy', health: 'connected' }, { id: 1, lifecycle: 'idle', health: 'connected' }] }))],
    ['answers an unknown lifecycle', (c: net.Socket) => c.end(frame({ v: 1, status: 'ok', as_of: 1, live: [{ id: 1, lifecycle: 'dancing', health: 'connected' }] }))],
    ['answers with an extra key', (c: net.Socket) => c.end(frame({ v: 1, status: 'ok', as_of: 1, live: [], note: 'x' }))],
    ['rejects', (c: net.Socket) => c.end(frame({ v: 1, delivery_id: null, status: 'rejected', code: 'auth' }))],
    ['closes at once', (c: net.Socket) => c.destroy()],
  ] as [string, (c: net.Socket) => void][]) {
    test(name, async () => {
      const f = await fake(handler);
      try {
        const t0 = Date.now();
        assert.deepEqual(await f.ask(), { available: false, reason: UNAVAILABLE });
        assert.ok(Date.now() - t0 < 1500, 'within the budget');
      } finally { await f.close(); }
    });
  }
  test('a run dir open to others is never connected through', async () => {
    const f = await fake(() => undefined, 0o755);
    try {
      assert.deepEqual(await f.ask(), { available: false, reason: UNAVAILABLE });
      assert.equal(f.connections(), 0);
    } finally { await f.close(); }
  });
  test('a well-formed answer is taken', async () => {
    const f = await fake((c) => c.end(frame({ v: 1, status: 'ok', as_of: 7, live: [{ id: 1, lifecycle: 'needs-input', health: 'stale' }] })));
    try {
      const r = await f.ask();
      assert.equal(r.available, true);
      assert.deepEqual(r.available && [r.as_of, [...r.status]], [7, [[1, { lifecycle: 'needs-input', health: 'stale' }]]]);
    } finally { await f.close(); }
  });
});

test('the grant verifier re-reads only when the file identity changes; an invalid file is cached as deny-all', async () => {
  const s = await mcpStore('xv-');
  const id = createGrant(s.dir, { client: { agent: 'claude', profile: 'p1' } }).id;
  const v = mcpVerifier(s.dir);
  const cred = loadGrant(s.dir, id)!.credential;
  assert.equal(v.verify(id, cred)?.id, id);
  assert.equal(v.verify(id, cred)?.id, id);
  assert.equal(v.reads, 1, 'same identity: cached');
  assert.equal(v.verify(id, 'D'.repeat(43)), null);
  updateGrant(s.dir, id, 1, { sessions: SCOPE, usage: [], control: false });
  assert.equal(v.verify(id, cred)?.revision, 2, 'an atomic replacement is a new identity');
  assert.equal(v.reads, 2);
  writeFileSync(path.join(s.dir, 'mcp-grants.json'), 'not json', { mode: 0o600 });
  assert.equal(v.verify(id, cred), null);
  assert.equal(v.verify(id, cred), null);
  assert.equal(v.reads, 3, 'invalid is cached too, as deny-all');
});

test('production wiring: a booted service answers MCP live reads on its own socket', { skip, timeout: 30_000 }, async () => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'xw-')));
  const dataDir = path.join(base, 'd'), home = path.join(base, 'h');
  mkdirSync(dataDir);
  mkdirSync(home);
  // V1C-J-E2: claude grants are Connect-managed now (boot's sweep drops one no entry names): a non-Connect client here
  const grant = createGrant(dataDir, { client: { agent: 'gemini', profile: 'p1' } }).id;
  updateGrant(dataDir, grant, 1, { sessions: { profiles: [{ agent: 'fakeacp', profile: 'p1' }], projects: [{ kind: 'cwd', path: '/tmp/xaibo-fixture/w' }] }, usage: [], control: false });
  const svc = await boot({ dataDir, home, catalog: { ...loadCatalog(), agents: [] }, now: () => NOW });
  try {
    const sock = path.join(dataDir, 'run', 'xaibo.sock');
    for (let i = 0; i < 200 && !existsSync(sock); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(existsSync(sock), 'the service socket is up');
    // a channel session binds only while no observed row exists (acp-boot M4): bind first, then the row arrives
    assert.equal(svc.acp({ v: 1, type: 'acp', agent: 'fakeacp', profile: 'p1', session: 'sess-w-1', generation: 'gen-w', history: false,
      events: [{ v: 1, delivery_id: '00000000-0000-4000-8000-0000000d0699', session_id: 'sess-w-1', producer_id: 'acp', producer_seq: 1, event: 'session.start', source_ts: '2026-01-02T00:00:00.000Z', payload: {} }] }), 'bound');
    const pre = await openStore({ file: path.join(dataDir, 'xaibo.db'), backupDir: path.join(dataDir, 'backups') });
    pre.db.prepare("INSERT OR IGNORE INTO profiles (id, agent, root, origin) VALUES ('p1', 'fakeacp', '/tmp/xaibo-fixture/root', 'default')").run();
    pre.db.prepare("INSERT OR IGNORE INTO sessions (agent, profile_id, native_session_id) VALUES ('fakeacp', 'p1', 'sess-w-1')").run();
    pre.db.prepare("UPDATE sessions SET cwd = '/tmp/xaibo-fixture/w', last_activity = 1 WHERE agent = 'fakeacp' AND native_session_id = 'sess-w-1'").run();
    pre.db.close();
    const db = readDb(path.join(dataDir, 'xaibo.db'));
    try {
      const t = mcpTools({ db, grant: () => loadGrant(dataDir, grant), live: liveClient(dataDir) });
      const r = JSON.parse((await t.call('sessions', {}))!.content[0]!.text) as { live: { available: boolean; as_of: number }; items: { lifecycle: unknown }[] };
      assert.equal(r.live.available, true);
      assert.equal(typeof r.live.as_of, 'number');
      assert.equal(r.items.length, 1);
      assert.equal(typeof r.items[0]!.lifecycle, 'string', 'the engine status of the bound session, through boot\'s status()');
    } finally { db.close(); }
  } finally { svc.stop(); }
});
