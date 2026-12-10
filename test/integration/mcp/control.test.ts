// V1C-T08a (XAIBO-PROD-759, run 398; PRD FR-40, FR-42 narrowed by D-C-01 D1; plan V1C-T08 record F r4 sections 1-3): the control op
// over the real service socket. A synthetic store and grant file, the service request store wired as boot wires it (grant re-read,
// the record-B predicate on the service connection, a fake control registry): pending until main answers, the outcome reaches the
// tool, a held request never takes a live-read slot, the requester going away expires it, invisible and uncontrolled sessions answer
// alike, other channels' credentials never work on the op, and a grant with control off is denied at the service too.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { readDb } from '../../../src/mcp/db.ts';
import { loadGrant } from '../../../src/mcp/grants.ts';
import { liveClient } from '../../../src/mcp/live.ts';
import { CONTROL_TEXT } from '../../../src/mcp/tools/control.ts';
import { mcpTools } from '../../../src/mcp/tools.ts';
import type { ToolResult } from '../../../src/mcp/envelope.ts';
import { createControlStore } from '../../../src/service/mcp-control.ts';
import { profileLabel } from '../../../src/service/api.ts';
import { controlResolve, createGrant, dropGrant, liveAnswer, mcpVerifier, onGrantWrite, registrationLabel, updateGrant } from '../../../src/service/mcp-grants.ts';
import { addRegistration, openRegistry } from '../../../src/service/receivers/registrations.ts';
import { startSocketServer, type McpLimits } from '../../../src/service/receivers/socket.ts';
import { createDecoder, encodeFrame, liveKey } from '../../../src/shared/hook-protocol.ts';
import { closeAll, mcpStore, R1, R2 } from '../../unit/mcp/helpers.ts';

after(closeAll);
const probe = await (async () => {
  const s = await mcpStore('xc-');
  return new Promise<string>((resolve) => {
    const srv = net.createServer().once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error')).listen(path.join(s.dir, 'p.sock'), () => srv.close(() => resolve('ok')));
  });
})();
const skip = probe === 'EPERM' ? 'Unix socket bind is denied here (Claude sandbox); runs in the unsandboxed suite' : false;
const SCOPE = { profiles: [{ agent: 'claude', profile: 'p1' }], projects: [{ kind: 'repo' as const, key: R1 }] };
const until = async (cond: () => boolean, ms = 3000) => { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); } };

async function fixture(o: { control?: boolean; limits?: McpLimits } = {}) {
  const s = await mcpStore('xc-');
  const owned = s.session({ native: 'owned-1', title: 'Synthetic owned' });
  const plain = s.session({ native: 'plain-1' });
  const outside = s.session({ native: 'outside-1', repo: R2, cwd: '/tmp/xaibo-fixture/r2' });
  const grant = createGrant(s.dir, { client: { agent: 'claude', profile: 'p1' } }).id;
  updateGrant(s.dir, grant, 1, { sessions: SCOPE, usage: [], control: o.control ?? true });
  const events: Record<string, unknown>[] = [];
  const store = createControlStore({
    grant: (id) => loadGrant(s.dir, id), resolve: controlResolve(s.db),
    holder: (k) => (k.agent === 'claude' && k.profile === 'p1' && k.sessionId === 'owned-1' ? { gen: 'gen-owned', channel: 'app-server' } : null),
    label: (c) => `${c.agent} · ${c.profile}`, emit: (e) => { events.push(e as unknown as Record<string, unknown>); },
    now: Date.now, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
  });
  const unsub = onGrantWrite((id) => store.grantChanged(id)); // as boot wires it
  const asked: number[][] = [];
  const answer = liveAnswer(s.db, () => ({ lifecycle: 'busy', health: 'connected' }), Date.now);
  const report = addRegistration(s.dir, { agent: 'claude', profileKey: 'p1' });
  const server = await startSocketServer({
    dataDir: s.dir, onEnvelope: async () => ({ status: 'accepted', code: 'ok' }),
    reports: { registry: openRegistry(s.dir), intake: { deliver: async () => ({ status: 'rejected', code: 'shape' }), rejected: () => undefined } },
    mcp: { verify: mcpVerifier(s.dir).verify, live: (g, x) => { asked.push(x.map((y) => y.id)); return answer(g, x); }, control: store, ...(o.limits ? { limits: o.limits } : {}) },
  });
  const db = readDb(s.file);
  const tools = mcpTools({ db, grant: () => loadGrant(s.dir, grant), live: liveClient(s.dir) });
  const credential = () => loadGrant(s.dir, grant)!.credential;
  const reqs = () => events.filter((e) => e.type === 'mcpControl').map((e) => e.req as string);
  return { s, owned, plain, outside, grant, store, events, reqs, asked, tools, credential, server, report, installToken: readFileSync(server.tokenFile, 'utf8'),
    k: (native: string) => liveKey('claude', 'p1', native), close: async () => { unsub(); db.close(); await server.close(); } };
}
const args = (id: number) => ({ version: 1, action: 'interrupt', ref: `s${id}` });

/** Raw frames to the socket; resolves with every decoded reply when the server closes the connection (or after ms). */
function talk(sock: string, frames: unknown[], ms = 2000): Promise<Record<string, unknown>[]> {
  return new Promise((resolve) => {
    const push = createDecoder();
    const replies: Record<string, unknown>[] = [];
    const c = net.connect(sock);
    const end = () => { clearTimeout(t); c.destroy(); resolve(replies); };
    const t = setTimeout(end, ms);
    c.on('connect', () => c.write(Buffer.concat(frames.map((f) => encodeFrame(f as Record<string, unknown>)))));
    c.on('data', (d: Buffer) => { try { replies.push(...(push(d) as Record<string, unknown>[])); } catch { /* not a frame */ } });
    c.on('error', () => { /* reset counts as closed */ });
    c.on('close', end);
  });
}
const op = (id: number, k: string) => ({ v: 1, op: 'control', version: 1, action: 'interrupt', session: { id, k } });

test('the requester label: catalog agent name and the Xaibo profile label; unknown identities are unlabeled', async () => {
  const s = await mcpStore('xc-');
  const label = registrationLabel(s.db, (a) => (a === 'claude' ? 'Claude Code' : null), '/tmp/xaibo-fixture-home');
  assert.equal(label({ agent: 'claude', profile: 'p1' }), `Claude Code · ${profileLabel('default', '/tmp/xaibo-fixture/p1', '/tmp/xaibo-fixture-home')}`);
  assert.notEqual(profileLabel('default', '/tmp/xaibo-fixture/p1', '/tmp/xaibo-fixture-home'), 'p1', 'a label, not the profile id');
  assert.equal(label({ agent: 'claude', profile: 'nope' }), 'Unlabeled registration');
  assert.equal(label({ agent: 'codex', profile: 'p2' }), 'Unlabeled registration', 'agent unknown to the catalog');
});

describe('control over the service socket', { skip }, () => {
  test('pending until main answers; cancelled reaches the tool and nothing else happens', async () => {
    const f = await fixture();
    try {
      const p = f.tools.call('control', args(f.owned)) as Promise<ToolResult>;
      await until(() => f.reqs().length === 1);
      assert.deepEqual(f.events[0], { v: 1, type: 'mcpControl', req: f.reqs()[0], agent: 'claude', profile: 'p1', session: 'owned-1', gen: 'gen-owned', channel: 'app-server', from: { agent: 'claude', profile: 'p1' }, title: 'Synthetic owned' });
      f.store.done(f.reqs()[0]!, 'cancelled');
      assert.deepEqual(await p, { content: [{ type: 'text', text: CONTROL_TEXT.cancelled }], isError: true });
    } finally { await f.close(); }
  });
  test('offer, confirm, then main\'s requested: the tool says requested', async () => {
    const f = await fixture();
    try {
      const p = f.tools.call('control', args(f.owned)) as Promise<ToolResult>;
      await until(() => f.reqs().length === 1);
      const req = f.reqs()[0]!;
      assert.equal(f.store.offer(req)?.title, 'Synthetic owned');
      assert.equal(f.store.confirm(req, 'gen-owned', 'turn-1'), true);
      f.store.done(req, 'requested');
      assert.deepEqual(await p, { content: [{ type: 'text', text: CONTROL_TEXT.requested }] });
    } finally { await f.close(); }
  });
  test('a held request does not take a live-read slot', async () => {
    const f = await fixture({ limits: { concurrent: 1, failuresPerSecond: 50, perRegistrationPerSecond: 20 } });
    try {
      const p = f.tools.call('control', args(f.owned)) as Promise<ToolResult>;
      await until(() => f.reqs().length === 1);
      const list = JSON.parse(((await f.tools.call('sessions', {})) as ToolResult).content[0]!.text) as { live: { available: boolean } };
      assert.equal(list.live.available, true, 'live read answered while the control request waits');
      f.store.done(f.reqs()[0]!, 'cancelled');
      await p;
    } finally { await f.close(); }
  });
  test('the requester going away (abort) expires the request and tells main', async () => {
    const f = await fixture();
    try {
      const ac = new AbortController();
      const p = f.tools.call('control', args(f.owned), ac.signal) as Promise<ToolResult>;
      await until(() => f.reqs().length === 1);
      ac.abort();
      await p;
      await until(() => f.events.some((e) => e.type === 'mcpControlGone'));
      assert.equal(f.store.size, 0);
      assert.equal(f.store.offer(f.reqs()[0]!), null);
    } finally { await f.close(); }
  });
  test('a grant write while the request waits expires it (writer to store, as boot wires it)', async () => {
    const f = await fixture();
    try {
      const p = f.tools.call('control', args(f.owned)) as Promise<ToolResult>;
      await until(() => f.reqs().length === 1);
      updateGrant(f.s.dir, f.grant, 2, { sessions: SCOPE, usage: [], control: true });
      assert.deepEqual(await p, { content: [{ type: 'text', text: CONTROL_TEXT.expired }], isError: true });
      assert.ok(f.events.some((e) => e.type === 'mcpControlGone'));
    } finally { await f.close(); }
  });
  test('invisible and uncontrolled sessions answer alike at the service', async () => {
    const f = await fixture();
    try {
      const hello = { v: 1, mcp: f.grant, credential: f.credential() };
      const a = await talk(f.server.path, [hello, op(f.outside, f.k('outside-1'))]);
      const b = await talk(f.server.path, [hello, op(f.plain, f.k('plain-1'))]);
      assert.deepEqual(a, [{ v: 1, status: 'done', outcome: 'not-controlled' }]);
      assert.deepEqual(b, a);
      assert.equal(f.events.length, 0);
    } finally { await f.close(); }
  });
  test('the install token and a report credential never authorize the control op', async () => {
    const f = await fixture();
    try {
      for (const hello of [{ v: 1, token: f.installToken }, { v: 1, registration: f.report.registration.id, token: f.report.token }]) {
        const r = await talk(f.server.path, [hello, op(f.owned, f.k('owned-1'))]);
        assert.ok(!r.some((x) => x.status === 'pending' || x.status === 'done'), JSON.stringify(r));
      }
      assert.equal(f.events.length, 0);
    } finally { await f.close(); }
  });
  test('P15 pin: a valid-shape op whose grant moved on or whose credential no longer verifies answers auth, never busy (rate after verify)', async () => {
    const f = await fixture({ limits: { concurrent: 4, failuresPerSecond: 50, perRegistrationPerSecond: 1 } });
    try {
      const hello = () => ({ v: 1, mcp: f.grant, credential: f.credential() });
      assert.deepEqual(await talk(f.server.path, [hello(), op(f.plain, f.k('plain-1'))]), [{ v: 1, status: 'done', outcome: 'not-controlled' }], 'the one op this second');
      /** The hello verifies; then `between` runs; then the op goes out on the same connection. */
      const staged = (between: () => void) => new Promise<Record<string, unknown>[]>((resolve) => {
        const push = createDecoder();
        const replies: Record<string, unknown>[] = [];
        const c = net.connect(f.server.path);
        const end = () => { clearTimeout(t); c.destroy(); resolve(replies); };
        const t = setTimeout(end, 2000);
        c.on('connect', () => { c.write(encodeFrame(hello())); setTimeout(() => { between(); c.write(encodeFrame(op(f.plain, f.k('plain-1')))); }, 50); });
        c.on('data', (d: Buffer) => { try { replies.push(...(push(d) as Record<string, unknown>[])); } catch { /* not a frame */ } });
        c.on('error', () => { /* reset counts as closed */ });
        c.on('close', end);
      });
      const rejected = (code: string) => [{ v: 1, delivery_id: null, status: 'rejected', code }];
      assert.deepEqual(await staged(() => updateGrant(f.s.dir, f.grant, 2, { sessions: SCOPE, usage: [], control: true })), rejected('auth'), 'revision moved on');
      assert.deepEqual(await staged(() => { dropGrant(f.s.dir, f.grant); }), rejected('auth'), 'credential no longer verifies');
    } finally { await f.close(); }
  });
  test('a grant with control off is denied at the service even when the op is sent anyway', async () => {
    const f = await fixture({ control: false });
    try {
      const r = await talk(f.server.path, [{ v: 1, mcp: f.grant, credential: f.credential() }, op(f.owned, f.k('owned-1'))]);
      assert.deepEqual(r, [{ v: 1, status: 'done', outcome: 'denied' }]);
      assert.equal(f.events.length, 0);
    } finally { await f.close(); }
  });
});
