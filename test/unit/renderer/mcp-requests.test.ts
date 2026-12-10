// V1C-T08c (XAIBO-PROD-761, run 400; plan V1C-T08 record F r4 section 5; design §6.17.4/§6.17.5): the Needs attention model for MCP
// interrupt requests. main's list is parsed strictly (ids and states only); the renderer asks main with a request id only; every
// state has its fixed words; pending and unresolved entries count and stay; only settled ones can be dismissed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dismissible, MCP_STATE_TEXT, openRequests, requestLine } from '../../../src/renderer/overview/mcp-requests.ts';
import * as requestsModel from '../../../src/renderer/overview/mcp-requests.ts'; // R-c-3: mcpAnnouncement is an intended export
import { MCP_CONTROL_STATES, parseMcpControlAsk, parseMcpControlEntries } from '../../../src/shared/ipc.ts';

const REQ = '00000000-0000-4000-8000-000000000301';
const entry = (o: Record<string, unknown> = {}) => ({ req: REQ, agent: 'codex', profile: 'p2', session: 'thread-1', channel: 'app-server', state: 'pending', from: { agent: 'claude', profile: 'p1' }, title: 'Synthetic session', ...o });

test('main\'s list: exact entries, known states only, at most 128 (32 pending + 8 settled + one unresolved per controlled session)', () => {
  assert.equal(parseMcpControlEntries(Array(100).fill(entry()))?.length, 100);
  assert.deepEqual(parseMcpControlEntries([entry({ title: null })]), [entry({ title: null })]);
  assert.deepEqual(parseMcpControlEntries([entry(), entry({ state: 'requested', channel: 'acp' })]), [entry(), entry({ state: 'requested', channel: 'acp' })]);
  for (const bad of [[entry({ state: 'done' })], [entry({ extra: 1 })], [entry({ req: 'x' })], [entry({ channel: 'pty' })], [entry({ from: { agent: 'claude' } })], 'x', Array(129).fill(entry()), [entry({ title: 'x'.repeat(8193) })]]) {
    assert.equal(parseMcpControlEntries(bad), null, JSON.stringify(bad).slice(0, 60));
  }
});

test('the renderer asks with a request id only', () => {
  assert.deepEqual(parseMcpControlAsk({ op: 'list' }), { op: 'list' });
  assert.deepEqual(parseMcpControlAsk({ op: 'review', req: REQ }), { op: 'review', req: REQ });
  assert.deepEqual(parseMcpControlAsk({ op: 'dismiss', req: REQ }), { op: 'dismiss', req: REQ });
  for (const bad of [{ op: 'review' }, { op: 'review', req: REQ, gen: 'g1' }, { op: 'interrupt', req: REQ }, { op: 'review', req: 'not-a-uuid' }, null]) assert.equal(parseMcpControlAsk(bad), null);
});

test('every state has its words (design §6.17.4); requester and destination in one line', () => {
  assert.deepEqual(MCP_STATE_TEXT, {
    pending: 'Interrupt requested', confirming: 'Confirming', requested: 'Requested', unavailable: 'Interrupt outcome unavailable', stopped: 'Turn stopped',
    ended: 'Turn ended', cancelled: 'Cancelled — nothing interrupted', expired: 'Request expired — nothing interrupted', failed: 'Not sent — nothing interrupted',
  });
  assert.deepEqual(Object.keys(MCP_STATE_TEXT).sort(), [...MCP_CONTROL_STATES].sort());
  const names = (agent: string) => ({ claude: 'Claude Code', codex: 'Codex' }[agent] ?? agent);
  const profiles = (agent: string, id: string) => (id === 'p1' ? 'Default' : id === 'p2' ? 'Work' : null);
  assert.equal(requestLine(entry() as never, names, profiles), 'Claude Code / Default → Codex / Work');
  assert.equal(requestLine(entry({ profile: 'p9' }) as never, names, profiles), 'Claude Code / Default → Codex', 'an unknown profile label is left out, never a raw id');
});

test('pending and unresolved entries count; only settled ones are dismissible', () => {
  const list = MCP_CONTROL_STATES.map((state) => entry({ state })) as never[];
  assert.equal(openRequests(list), 2, 'pending and confirming need the owner');
  assert.deepEqual(MCP_CONTROL_STATES.filter((s) => dismissible(s)), ['stopped', 'ended', 'cancelled', 'expired', 'failed']);
});

type Announce = (prev: ReadonlyMap<string, string> | null, list: readonly ReturnType<typeof entry>[], name: (agent: string) => string) => string | null;
test('R-c-3: entries already present when Needs attention mounts are not announced; later arrivals and state changes are', () => {
  const mcpAnnouncement = (requestsModel as unknown as { mcpAnnouncement?: Announce }).mcpAnnouncement;
  assert.equal(typeof mcpAnnouncement, 'function', 'mcp-requests.ts exports mcpAnnouncement(prev, list, name); prev null = first render (mount)');
  const name = (a: string) => (a === 'codex' ? 'Codex' : a);
  const R2 = '00000000-0000-4000-8000-000000000302';
  assert.equal(mcpAnnouncement!(null, [entry(), entry({ req: R2, state: 'expired' })], name), null, 'at mount: silent');
  assert.equal(mcpAnnouncement!(null, [], name), null);
  assert.equal(mcpAnnouncement!(new Map(), [entry()], name), 'Interrupt requested for Codex', 'an arrival after mount');
  assert.equal(mcpAnnouncement!(new Map([[REQ, 'pending']]), [entry({ state: 'expired' })], name), MCP_STATE_TEXT.expired, 'a later state change');
  assert.equal(mcpAnnouncement!(new Map([[REQ, 'pending']]), [entry()], name), null, 'nothing new');
});
