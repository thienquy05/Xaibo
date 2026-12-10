// XAIBO-PROD-104 (P1-T06, ROB, OQ-P1-07): restart with bounded backoff, reset after a healthy period, no restart
// after stop, a fresh port per start, health transitions. Injected fork, channel, clock and timers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { HEALTHY_RESET_MS, nextDelay, Supervisor } from '../../src/main/service-supervisor.ts';
import type { Health } from '../../src/shared/ipc.ts';

class FakeChild extends EventEmitter {
  readonly sent: { msg: unknown; ports: unknown[] | undefined }[] = [];
  kills = 0;
  readonly pid: number;
  constructor(pid: number) { super(); this.pid = pid; }
  postMessage(msg: unknown, ports?: unknown[]) { this.sent.push({ msg, ports }); }
  kill() { this.kills++; return true; }
  ready() { this.emit('message', { v: 1, type: 'ready', readOnly: null }); }
  die(code = 1) { this.emit('exit', code); }
}

function harness(onNotify?: (n: unknown) => void, onMetrics?: (m: unknown) => void) {
  let t = 0;
  let ports = 0;
  const children: FakeChild[] = [];
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let timerId = 0;
  const health: Health[] = [];
  let spawns = 0;
  const sup = new Supervisor<{ n: number }>({
    fork: () => { const c = new FakeChild(children.length + 1); children.push(c); return c; },
    channel: () => ({ port1: { n: ++ports }, port2: { n: ++ports } }),
    onHealth: (h) => health.push(h),
    onSpawn: () => { spawns++; },
    setTimer: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; },
    clearTimer: (id) => { timers.delete(id as number); },
    now: () => t,
    quitMs: 2_000,
    ...(onNotify ? { onNotify } : {}),
    ...(onMetrics ? { onMetrics } : {}),
  });
  const fire = () => { // runs the single pending timer, returns its delay
    assert.equal(timers.size, 1, 'exactly one pending timer');
    const [id, { fn, ms }] = [...timers][0]!;
    timers.delete(id);
    fn();
    return ms;
  };
  return { sup, children, timers, health, fire, advance: (ms: number) => { t += ms; }, spawns: () => spawns, last: () => children.at(-1)! };
}

test('nextDelay: 0.5 s doubling to a 30 s cap, indefinitely', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(nextDelay), [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  assert.equal(nextDelay(1000), 30000);
  assert.equal(HEALTHY_RESET_MS, 60_000);
});

test('start: starting, then running on ready', () => {
  const h = harness();
  h.sup.start();
  assert.equal(h.children.length, 1);
  assert.equal(h.sup.health.state, 'starting');
  h.last().ready();
  assert.equal(h.sup.health.state, 'running');
  assert.deepEqual(h.health.map((x) => x.state), ['starting', 'running']);
});

test('unexpected exits restart with the backoff sequence; health counts the attempt', () => {
  const h = harness();
  h.sup.start();
  const delays: number[] = [];
  for (let i = 0; i < 8; i++) {
    h.last().die();
    assert.deepEqual({ state: h.sup.health.state, attempt: h.sup.health.attempt }, { state: 'restarting', attempt: i + 1 });
    delays.push(h.fire());
  }
  assert.deepEqual(delays, [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  assert.equal(h.children.length, 9);
});

test('the attempt counter resets once the exited service had been ready for the healthy period', () => {
  const h = harness();
  h.sup.start();
  for (let i = 0; i < 3; i++) { h.last().die(); h.fire(); }
  h.last().ready();
  h.advance(HEALTHY_RESET_MS - 1);
  h.last().die();
  assert.equal(h.fire(), 4000, 'not healthy long enough: no reset (fourth restart)');
  h.last().ready();
  h.advance(HEALTHY_RESET_MS);
  h.last().die();
  assert.equal(h.sup.health.attempt, 1);
  assert.equal(h.fire(), 500);
});

test('stop: quit is sent, no restart follows the exit, health is stopped', async () => {
  const h = harness();
  h.sup.start();
  h.last().ready();
  const stopped = h.sup.stop();
  assert.deepEqual(h.last().sent.at(-1)!.msg, { v: 1, type: 'quit' });
  h.last().die(0);
  await stopped;
  assert.equal(h.children.length, 1);
  assert.equal(h.timers.size, 0);
  assert.equal(h.sup.health.state, 'stopped');
});

test('stop during a pending restart cancels it', async () => {
  const h = harness();
  h.sup.start();
  h.last().die();
  assert.equal(h.timers.size, 1);
  await h.sup.stop();
  assert.equal(h.timers.size, 0);
  assert.equal(h.children.length, 1);
  assert.equal(h.sup.health.state, 'stopped');
});

test('stop kills a service that does not exit within quitMs', async () => {
  const h = harness();
  h.sup.start();
  const stopped = h.sup.stop();
  assert.equal(h.fire(), 2_000);
  assert.equal(h.last().kills, 1);
  h.last().die(null as unknown as number);
  await stopped;
  assert.equal(h.children.length, 1);
});

test('connect brokers a fresh port to the current service; onSpawn fires on every start', () => {
  const h = harness();
  assert.equal(h.sup.connect(), null, 'no service yet');
  h.sup.start();
  assert.equal(h.spawns(), 1);
  const p = h.sup.connect();
  assert.deepEqual(p, { n: 2 });
  assert.deepEqual(h.last().sent.at(-1), { msg: { v: 1, type: 'port' }, ports: [{ n: 1 }] });
  h.last().die();
  assert.equal(h.sup.connect(), null, 'no service while restarting');
  h.fire();
  assert.equal(h.spawns(), 2);
  assert.deepEqual(h.sup.connect(), { n: 4 });
});

test('notify events go to onNotify (P3-T11); they do not change health', () => {
  const got: unknown[] = [];
  const h = harness((n) => got.push(n));
  h.sup.start();
  h.last().emit('message', { v: 1, type: 'notify', agent: 'Codex', label: null, state: 'needs-input', cwd: '/tmp/x' });
  assert.deepEqual(got, [{ v: 1, type: 'notify', agent: 'Codex', label: null, state: 'needs-input' }]);
  assert.equal(h.sup.health.state, 'starting');
});

test('invalid messages from the service are dropped and counted', () => {
  const h = harness();
  h.sup.start();
  h.last().emit('message', { v: 1, type: 'ready' });
  h.last().emit('message', 'ready');
  assert.equal(h.sup.health.state, 'starting');
  assert.equal(h.sup.dropped, 2);
});

// XAIBO-PROD-427 (P4-T10c2): content-free service metrics reach main validated; they never change health.
test('P4-T10c2: metrics events go to onMetrics, extra keys stripped; an invalid one is dropped', () => {
  const got: unknown[] = [];
  const h = harness(undefined, (m) => got.push(m));
  h.sup.start();
  const metrics = { writerQueueAgeMs: 12, parseLagMs: 40, walBytes: 4096, watchHandles: 3, statusSessions: 2, deltaResyncs: 0, diskFull: 0, metricsPaused: 0 };
  h.last().emit('message', { v: 1, type: 'metrics', metrics: { ...metrics, cwd: 1 } });
  h.last().emit('message', { v: 1, type: 'metrics', metrics: { ...metrics, walBytes: -1 } });
  assert.deepEqual(got, [{ v: 1, type: 'metrics', metrics }]);
  assert.equal(h.sup.dropped, 1);
  assert.equal(h.sup.health.state, 'starting');
});

// XAIBO-PROD-597 (P6-T08a slice B; security review M5): a grant event is dispatched to onGrant explicitly, never to onNotify.
test('P6-T08a: grant events go to onGrant only, never to onNotify', () => {
  const notes: unknown[] = [], grants: unknown[] = [];
  const child = new FakeChild(1);
  const sup = new Supervisor<{ n: number }>({ fork: () => child, channel: () => ({ port1: { n: 1 }, port2: { n: 2 } }), onHealth: () => {}, setTimer: () => 0, clearTimer: () => {},
    now: () => 0, quitMs: 1, onNotify: (n) => notes.push(n), onGrant: (g) => grants.push(g) });
  sup.start();
  child.emit('message', { v: 1, type: 'grant', id: 3, result: { status: 'granted' } });
  child.emit('message', { v: 1, type: 'grant', id: 4, result: { status: 'nope' } }); // invalid: dropped
  assert.deepEqual(grants, [{ v: 1, type: 'grant', id: 3, result: { status: 'granted' } }]);
  assert.deepEqual(notes, []);
});

// XAIBO-PROD-647 (V1M-T15b): mission replies go to onMission only; a service exit while main lives calls onExit (Stop before respawn).
test('V1M-T15b: mission events go to onMission only; an unexpected exit calls onExit', () => {
  const missions: unknown[] = [], notes: unknown[] = [];
  let exits = 0;
  const child = new FakeChild(1);
  const sup = new Supervisor<{ n: number }>({ fork: () => child, channel: () => ({ port1: { n: 1 }, port2: { n: 2 } }), onHealth: () => {}, setTimer: () => 0, clearTimer: () => {},
    now: () => 0, quitMs: 1, onNotify: (n) => notes.push(n), onMission: (m) => missions.push(m), onExit: () => { exits++; } });
  sup.start();
  child.emit('message', { v: 1, type: 'mission', id: 3, ok: true, value: 'running' });
  child.emit('message', { v: 1, type: 'mission', id: 4, ok: 'yes' }); // invalid: dropped
  assert.deepEqual(missions, [{ v: 1, type: 'mission', id: 3, ok: true, value: 'running' }]);
  assert.deepEqual(notes, []);
  child.emit('exit', 1);
  assert.equal(exits, 1);
});

// V1C-T08b (XAIBO-PROD-760; plan V1C-T08 record F r4 section 4): MCP control events go to onMcpControl only.
test('V1C-T08b: mcpControl, mcpControlGone and mcpControlReply go to onMcpControl only; malformed ones are dropped', () => {
  const got: unknown[] = [], notes: unknown[] = [];
  const child = new FakeChild(1);
  const sup = new Supervisor<{ n: number }>({ fork: () => child, channel: () => ({ port1: { n: 1 }, port2: { n: 2 } }), onHealth: () => {}, setTimer: () => 0, clearTimer: () => {},
    now: () => 0, quitMs: 1, onNotify: (n) => notes.push(n), onMcpControl: (e) => got.push(e) });
  sup.start();
  const req = '00000000-0000-4000-8000-000000000301';
  const evs = [{ v: 1, type: 'mcpControl', req, agent: 'codex', profile: 'p2', session: 'thread-1', gen: 'g1', channel: 'app-server', from: { agent: 'claude', profile: 'p1' }, title: null }, { v: 1, type: 'mcpControlGone', req },
    { v: 1, type: 'mcpControlReply', id: 3, result: { status: 'go' } }];
  for (const e of evs) child.emit('message', e);
  child.emit('message', { v: 1, type: 'mcpControl', req, agent: 'codex', profile: 'p2', session: 'thread-1', gen: 'g1', channel: 'pty' });
  assert.deepEqual(got, evs);
  assert.deepEqual(notes, []);
});
