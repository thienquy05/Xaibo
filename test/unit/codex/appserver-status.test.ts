// XAIBO V1A-T05 (PRD §6.3 app-server rows, §5.5; design .handoff/v1a-t05-design.md "Status mapping"): app-server notifications and
// server requests become normalized evidence for the bound thread only, ids and states only (never content). Each row is checked
// through the T04 engine and control registry, as the service ingests it: an owned observation of a live app-server generation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openStore } from '../../../src/service/store/db.ts';
import { createEngine, type Ev } from '../../../src/service/status/engine.ts';
import { createControl } from '../../../src/service/status/control.ts';
import { toEvs } from '../../../src/service/adapters/codex/appserver/status.ts';
import { applyOwned } from '../../../src/service/status/owned.ts';
import { parseServiceCommand } from '../../../src/shared/ipc.ts';
import { tempDir } from '../../helpers/tmp.ts';

const TID = '00000000-0000-4000-8000-0000000a5e01', OTHER = '00000000-0000-4000-8000-0000000a5e09', TURN = '00000000-0000-4000-8000-0000000a5e02';
const T0 = Date.parse('2026-01-01T00:00:00.000Z'), GEN = '00000000-0000-4000-8000-0000000a5e0a';
const CANARY = 'canary-status-91c2e0';
const status = (type: string, activeFlags: string[] = []) => ({ method: 'thread/status/changed', params: { threadId: TID, status: type === 'active' ? { type, activeFlags } : { type } } });
const turnMsg = (method: 'turn/started' | 'turn/completed', s: string) =>
  ({ method, params: { threadId: TID, turn: { id: TURN, items: [], itemsView: 'notLoaded', status: s, error: s === 'failed' ? { message: CANARY, codexErrorInfo: null, additionalDetails: CANARY, misalignment: null } : null, startedAt: 1, completedAt: null, durationMs: null } } });

async function world() {
  const dir = tempDir('xaibo-appserver-status-');
  const { db } = await openStore({ file: join(dir, 'xaibo.db'), backupDir: join(dir, 'b') });
  let now = T0, seq = 0;
  const control = createControl();
  const e = createEngine({ db, now: () => now, settleMs: 4000, log: () => {}, control });
  assert.equal(control.bind({ agent: 'codex', profile: 'p1', sessionId: TID, channel: 'app-server', gen: GEN }), true);
  const ingest = (evs: Ev[], ms: number) => { now = T0 + ms; e.ingest({ source: 'owned', agent: 'codex', profile: 'p1', sessionId: TID, gen: GEN, seq: ++seq, evs, receivedTs: now }); };
  ingest([{ k: 'channel.open', gen: GEN }], 0);
  /** Maps one message for the bound thread and ingests what it yields; returns the mapping. */
  const feed = (m: { method: string; params: unknown; id?: string | number }, ms: number) => {
    const out = toEvs(m, TID);
    if (out) ingest(out.evs, ms);
    return out;
  };
  /** Main's control command (live false) as the service applies it: control lost and the engine's channel.lost (owned.ts). */
  const lost = () => {
    const c = parseServiceCommand({ v: 1, type: 'control', agent: 'codex', profile: 'p1', session: TID, gen: GEN, live: false });
    assert.ok(c);
    assert.equal(applyOwned(c, { control, engine: e, now: () => now }), true);
  };
  return { feed, lost, st: () => e.status('codex', 'p1', TID)!, at: (ms: number) => { now = T0 + ms; } };
}

test('§6.3: active is busy; active + waitingOnApproval is waiting-for-permission; + waitingOnUserInput is needs-input', async () => {
  const w = await world();
  w.feed(turnMsg('turn/started', 'inProgress'), 10);
  w.feed(status('active'), 20);
  assert.deepEqual([w.st().lifecycle, w.st().confidence], ['busy', 'confirmed']);
  w.feed(status('active', ['waitingOnApproval']), 30);
  assert.equal(w.st().lifecycle, 'waiting-for-permission');
  w.feed(status('active'), 40);
  assert.equal(w.st().lifecycle, 'busy', 'the flag cleared');
  w.feed(status('active', ['waitingOnUserInput']), 50);
  assert.equal(w.st().lifecycle, 'needs-input');
});

test('§6.3: idle is idle and systemError is error', async () => {
  const w = await world();
  w.feed(status('active'), 10);
  w.feed(status('idle'), 20);
  assert.equal(w.st().lifecycle, 'idle');
  w.feed(status('systemError'), 30);
  assert.equal(w.st().lifecycle, 'error');
});

test('§6.3: notLoaded is detached: last lifecycle kept, confidence reduced, control lost', async () => {
  const w = await world();
  w.feed(turnMsg('turn/started', 'inProgress'), 10);
  w.feed(status('active'), 20);
  const out = w.feed(status('notLoaded'), 30);
  assert.equal(out?.detached, true, 'main revokes control for it (control live false, ownership detached)');
  assert.equal(out?.evs.some((x: Ev) => x.k === 'session.end' || x.k === 'turn.end' || x.k === 'turn.idle'), false, 'never an ending');
  w.lost(); // what main's control command does in the service
  assert.deepEqual([w.st().lifecycle, w.st().confidence], ['busy', 'inferred']);
});

test('turn/started counts a turn; turn/completed completed shows Finishing… and settles to idle', async () => {
  const w = await world();
  w.feed(turnMsg('turn/started', 'inProgress'), 10);
  assert.deepEqual([w.st().lifecycle, w.st().turns], ['busy', 1]);
  w.feed(turnMsg('turn/completed', 'completed'), 1000);
  assert.equal(w.st().reason, 'Finishing…');
  w.at(1000 + 4001);
  assert.deepEqual([w.st().lifecycle, w.st().reason], ['idle', null]);
});

test('turn/completed interrupted records the interrupt outcome; failed is a turn error', async () => {
  const a = await world();
  a.feed(turnMsg('turn/started', 'inProgress'), 10);
  a.feed(turnMsg('turn/completed', 'interrupted'), 20);
  assert.equal(a.st().outcome, 'interrupted');
  const b = await world();
  b.feed(turnMsg('turn/started', 'inProgress'), 10);
  b.feed(turnMsg('turn/completed', 'failed'), 20);
  assert.equal(b.st().lifecycle, 'error');
});

test('an allowlisted server request is a pending request by its rpc id; serverRequest/resolved clears only that one', async () => {
  const w = await world();
  w.feed(turnMsg('turn/started', 'inProgress'), 10);
  w.feed({ id: 7, method: 'item/commandExecution/requestApproval', params: { threadId: TID, turnId: TURN, itemId: 'i1', command: 'ls' } }, 20);
  assert.equal(w.st().lifecycle, 'waiting-for-permission');
  w.feed({ id: 'q-1', method: 'item/tool/requestUserInput', params: { threadId: TID, turnId: TURN, itemId: 'i2', questions: [] } }, 30);
  w.feed({ method: 'serverRequest/resolved', params: { threadId: TID, requestId: 7 } }, 40);
  assert.equal(w.st().lifecycle, 'needs-input', 'the input request is still pending');
  w.feed({ method: 'serverRequest/resolved', params: { threadId: TID, requestId: 'q-1' } }, 50);
  assert.equal(w.st().lifecycle, 'busy');
});

test('a message for a thread id not bound to this generation is dropped', () => {
  for (const m of [
    { method: 'thread/status/changed', params: { threadId: OTHER, status: { type: 'active', activeFlags: [] } } },
    { method: 'turn/completed', params: { threadId: OTHER, turn: { id: TURN, status: 'completed' } } },
    { id: 3, method: 'item/commandExecution/requestApproval', params: { threadId: OTHER, turnId: TURN, itemId: 'i', command: 'ls' } },
    { method: 'serverRequest/resolved', params: { threadId: OTHER, requestId: 3 } },
  ]) assert.equal(toEvs(m, TID), null, m.method);
});

test('malformed, unknown and deliberately dropped messages map to nothing (usage, rate limits, item content)', () => {
  for (const m of [
    { method: 'thread/status/changed', params: { threadId: TID, status: { type: 'warp' } } },
    { method: 'thread/status/changed', params: { threadId: TID, status: { type: 'active', activeFlags: ['other'] } } },
    { method: 'thread/status/changed', params: null },
    { method: 'thread/tokenUsage/updated', params: { threadId: TID, tokenUsage: { total: 1 } } },
    { method: 'account/rateLimits/updated', params: { rateLimits: {} } },
    { method: 'item/completed', params: { threadId: TID, turnId: TURN, item: { type: 'agentMessage', id: 'm', text: CANARY } } },
    { id: 9, method: 'item/tool/call', params: { threadId: TID } },
  ]) assert.equal(toEvs(m, TID)?.evs.length ?? 0, 0, JSON.stringify(m).slice(0, 60));
});

test('evidence carries ids and states only: no canary from commands, reasons, questions, paths or error text', () => {
  const msgs = [
    { id: 1, method: 'item/commandExecution/requestApproval', params: { threadId: TID, turnId: TURN, itemId: 'i1', command: CANARY, reason: CANARY, cwd: `/tmp/xaibo-fixture/${CANARY}` } },
    { id: 2, method: 'item/fileChange/requestApproval', params: { threadId: TID, turnId: TURN, itemId: 'i2', reason: CANARY, grantRoot: `/tmp/xaibo-fixture/${CANARY}` } },
    { id: 3, method: 'item/permissions/requestApproval', params: { threadId: TID, turnId: TURN, itemId: 'i3', cwd: '/tmp/xaibo-fixture/x', reason: CANARY, permissions: { network: { enabled: true }, fileSystem: { read: null, write: [CANARY] } } } },
    { id: 4, method: 'item/tool/requestUserInput', params: { threadId: TID, turnId: TURN, itemId: 'i4', questions: [{ id: 'q', header: CANARY, question: CANARY, isOther: false, isSecret: true, options: null }], isBlocking: true, autoResolutionMs: null } },
    { method: 'item/started', params: { threadId: TID, turnId: TURN, startedAtMs: 1, item: { type: 'fileChange', id: 'i2', changes: [{ path: `/tmp/xaibo-fixture/${CANARY}`, kind: { type: 'add' }, diff: CANARY }], status: 'inProgress' } } },
    { method: 'error', params: { threadId: TID, turnId: TURN, willRetry: false, error: { message: CANARY, codexErrorInfo: null, additionalDetails: CANARY, misalignment: null } } },
    turnMsg('turn/completed', 'failed'),
  ];
  for (const m of msgs) assert.equal(JSON.stringify(toEvs(m, TID)).includes(CANARY), false, m.method);
});

// ---- v1-A gate round 2, GA-6 (.handoff/gateA-r2-triage.md) ----

test('GA-6 R-S2: one app-server approval (its server request and the waitingOnApproval flag) notifies once, in either order', async () => {
  for (const order of ['request-first', 'flag-first'] as const) {
    const dir = tempDir('xaibo-appserver-wait-');
    const { db } = await openStore({ file: join(dir, 'xaibo.db'), backupDir: join(dir, 'b') });
    let now = T0, seq = 0;
    const waits: string[] = [];
    const control = createControl();
    const e = createEngine({ db, now: () => now, settleMs: 4000, log: () => {}, control, onWait: (...a) => { waits.push(a.join('/')); } });
    assert.equal(control.bind({ agent: 'codex', profile: 'p1', sessionId: TID, channel: 'app-server', gen: GEN }), true);
    const ingest = (evs: Ev[], ms: number) => { now = T0 + ms; e.ingest({ source: 'owned', agent: 'codex', profile: 'p1', sessionId: TID, gen: GEN, seq: ++seq, evs, receivedTs: now }); };
    ingest([{ k: 'channel.open', gen: GEN }], 0);
    const feed = (m: { method: string; params: unknown; id?: string | number }, ms: number) => { const out = toEvs(m, TID); assert.ok(out, m.method); ingest(out.evs, ms); };
    feed(turnMsg('turn/started', 'inProgress'), 10);
    const request = { method: 'item/commandExecution/requestApproval', id: 7, params: { threadId: TID, turnId: TURN, itemId: 'item-1' } };
    const flag = status('active', ['waitingOnApproval']);
    for (const [i, m] of (order === 'request-first' ? [request, flag] : [flag, request]).entries()) feed(m, 20 + i * 10);
    assert.equal(e.status('codex', 'p1', TID)!.lifecycle, 'waiting-for-permission', order);
    assert.equal(waits.length, 1, `${order}: one approval, one notification (got ${waits.length})`);
  }
});
