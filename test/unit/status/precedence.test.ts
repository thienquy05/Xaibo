// XAIBO-PROD-698 (V1A-T04; PRD §5.5, plan V1A-T04, setup record A21): status precedence with owned control channels and the
// control registry behind "Controlled here". Owned channels (Codex app-server, ACP) outrank hooks and reports, which
// outrank native-file inference. Owned evidence counts only for the channel generation that is open now: a lost channel's
// late or replayed evidence never overrides newer evidence, and hooks drive status again once it is lost. Control is bound
// to (agent, profile, native session) and an opaque channel generation, never a pid; a release from an old generation never
// releases a newer one (pid reuse), and losing control never ends the session (EC-01). The owned-channel producers arrive
// with T05/T06 (the mechanism is agent-agnostic, so these tests use a Claude session whose hook helpers exist).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../../../src/service/store/db.ts';
import { createEngine, type Ev, type Observation, type OwnedObservation } from '../../../src/service/status/engine.ts';
import { createControl } from '../../../src/service/status/control.ts';
import { ownership } from '../../../src/service/status/ownership.ts';
import { fileObs, hookObs, SID, T0 } from '../../helpers/status.ts';

// Review H1/M1 (T04 code review): owned evidence counts only for a generation the control registry holds live as an app-server
// or ACP channel of exactly that session; a control loss or release is the one trigger of the engine's channel.lost; a restart
// (new engine, new registry) revokes a stored open channel.
async function harness(extra: { maxSessions?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'xaibo-precedence-'));
  const { db } = await openStore({ file: join(dir, 'xaibo.db'), backupDir: join(dir, 'b') });
  let now = T0;
  const waits: string[] = [];
  let e: ReturnType<typeof createEngine>;
  let control = createControl();
  // as the service's owned-channel intake (owned.ts, acp.ts end()): ending a generation it holds also ingests the engine's channel.lost
  const ended = (end: (gen: string) => void) => (gen: string) => {
    const held = control.holder(gen);
    end(gen);
    if (held) e.ingest({ source: 'owned', ...held.key, gen, seq: Number.MAX_SAFE_INTEGER, evs: [{ k: 'channel.lost', gen }], receivedTs: now });
  };
  const make = () => createEngine({ db, now: () => now, settleMs: 4000, log: () => {}, control, onWait: (...a) => waits.push(a.join('/')), ...extra });
  e = make();
  const feed = (o: Observation | OwnedObservation, ms: number) => { now = T0 + ms; e.ingest(o); return e.status('claude', 'p1', SID)!; };
  const bind = (gen: string, channel: 'app-server' | 'acp' | 'pty' = 'app-server', sessionId = SID) => control.bind({ agent: 'claude', profile: 'p1', sessionId, channel, gen });
  return { db, feed, waits, bind, control: () => ({ ...control, lost: ended(control.lost), release: ended(control.release) }), st: () => e.status('claude', 'p1', SID)!, at: (ms: number) => { now = T0 + ms; },
    restart: () => { e.close(); control = createControl(); e = make(); } };
}
let n = 0;
const O = (gen: string, evs: Ev[], at: number, seq = ++n): OwnedObservation =>
  ({ source: 'owned', agent: 'claude', profile: 'p1', sessionId: SID, gen, seq, evs, receivedTs: T0 + at });
const H = (event: string, p: Record<string, unknown> = {}, at = 0) => hookObs('claude', { hook_event_name: event, ...p }, { at });
const life = (s: { lifecycle: string; confidence: string }) => [s.lifecycle, s.confidence];

test('an open owned channel outranks hooks and native files; its own turn end drives the lifecycle', async () => {
  const h = await harness();
  h.bind('g1');
  h.feed(O('g1', [{ k: 'channel.open', gen: 'g1' }, { k: 'turn.start', typed: true }], 0), 0);
  assert.deepEqual(life(h.feed(H('Stop', {}, 100), 100)), ['busy', 'confirmed'], 'a hook turn end does not override the owned channel');
  h.feed(fileObs('claude', { type: 'assistant', message: { id: 'm', stop_reason: 'end_turn' } }, { at: 200 }), 200);
  assert.deepEqual(life(h.st()), ['busy', 'confirmed'], 'file inference never overrides it either');
  assert.equal(h.feed(O('g1', [{ k: 'request', kind: 'permission', id: 'a1' }], 300), 300).lifecycle, 'waiting-for-permission');
  assert.equal(h.feed(H('PermissionRequest', { tool_name: 'Write' }, 310), 310).lifecycle, 'waiting-for-permission');
  h.feed(O('g1', [{ k: 'resolve', id: 'a1', outcome: null }, { k: 'turn.end' }], 400), 400);
  h.at(5000);
  assert.deepEqual(life(h.st()), ['idle', 'confirmed'], 'only the owned channel resolves and ends its turn; the hook request is ignored');
});

test('a lost channel: hooks drive status again and its late or replayed evidence is ignored', async () => {
  const h = await harness();
  h.bind('g1');
  h.feed(O('g1', [{ k: 'channel.open', gen: 'g1' }, { k: 'turn.start', typed: true }], 0), 0);
  h.at(100);
  h.control().lost('g1'); // the one trigger: control loss sends the engine its channel.lost
  h.feed(H('UserPromptSubmit', { prompt: 'p' }, 200), 200);
  h.feed(H('Stop', {}, 300), 300);
  h.at(5000);
  assert.deepEqual(life(h.st()), ['idle', 'confirmed'], 'hooks take over after the loss');
  h.feed(O('g1', [{ k: 'turn.start', typed: true }], 5100), 5100);
  assert.deepEqual(life(h.st()), ['idle', 'confirmed'], 'evidence of the lost generation after its loss is stale');
  const replay = O('g1', [{ k: 'request', kind: 'input', id: 'q' }], 50, 1);
  h.feed(replay, 5200);
  h.feed(replay, 5300);
  assert.equal(h.st().lifecycle, 'idle', 'a delayed request of the old generation resolved by the loss stays history');
});

// GA-2 d3, h2 (gate round 1): owned evidence never marks the session hooked, so after a loss native files drive status again; a
// delayed owned turn start refolds before a later turn end.
test('GA-2 d3: after a mid-turn loss with no hooks, a native-file turn end drives the session idle', async () => {
  const h = await harness();
  h.bind('g1');
  h.feed(O('g1', [{ k: 'channel.open', gen: 'g1' }, { k: 'turn.start', typed: true }], 0), 0);
  h.at(100);
  h.control().lost('g1');
  h.feed(fileObs('claude', { type: 'assistant', message: { id: 'm', stop_reason: 'end_turn' } }, { at: 200 }), 200);
  h.at(5000);
  assert.equal(h.st().lifecycle, 'idle', 'file evidence is not outranked by a lost channel');
});

test('GA-2 h2: a delayed owned turn start (ts 50) arriving after its turn end (ts 200) refolds in causal order: idle', async () => {
  const h = await harness();
  h.bind('g1');
  h.feed(O('g1', [{ k: 'channel.open', gen: 'g1' }], 0), 0);
  h.feed(O('g1', [{ k: 'turn.end' }], 200), 200);
  h.feed(O('g1', [{ k: 'turn.start', typed: true }], 50), 250);
  h.at(5000);
  assert.deepEqual(life(h.st()), ['idle', 'confirmed']);
});

test('reconnect needs a fresh generation: only the newly opened channel counts; a lost generation never reopens', async () => {
  const h = await harness();
  h.bind('g1');
  h.feed(O('g1', [{ k: 'channel.open', gen: 'g1' }], 0), 0);
  h.at(100);
  h.control().lost('g1');
  h.feed(O('g1', [{ k: 'channel.open', gen: 'g1' }, { k: 'turn.start', typed: true }], 150), 150);
  assert.equal(h.st().lifecycle, 'unknown', 'review M2: a replayed open of a lost generation restores nothing');
  h.bind('g2');
  h.feed(O('g2', [{ k: 'channel.open', gen: 'g2' }, { k: 'turn.start', typed: true }], 200), 200);
  h.feed(O('g1', [{ k: 'turn.end' }], 300), 300);
  assert.deepEqual(life(h.st()), ['busy', 'confirmed'], 'the old generation cannot end the new channel\'s turn');
  h.feed(O('g2', [{ k: 'turn.end' }], 400), 400);
  h.at(5000);
  assert.equal(h.st().lifecycle, 'idle');
});

test('evidence without an open channel never claims the owned tier; a restart reloads the same status', async () => {
  const h = await harness();
  h.feed(H('UserPromptSubmit', { prompt: 'p' }, 0), 0);
  h.feed(O('gx', [{ k: 'turn.end' }], 100), 100);
  assert.deepEqual(life(h.st()), ['busy', 'confirmed'], 'a channel that never opened has no authority');
  h.bind('g1');
  h.feed(O('g1', [{ k: 'channel.open', gen: 'g1' }, { k: 'request', kind: 'permission', id: 'a' }], 200), 200);
  assert.equal(h.st().lifecycle, 'waiting-for-permission');
  h.restart();
  h.at(300);
  assert.notEqual(h.st().lifecycle, 'waiting-for-permission', 'review H1: a restart revokes the stored open channel and its unanswerable request');
  h.feed(H('Stop', {}, 400), 400);
  h.at(5000);
  assert.deepEqual(life(h.st()), ['idle', 'confirmed'], 'hooks drive status again after a restart');
});

test('review H1: eviction and reload while the channel is live keep the same status', async () => {
  const h = await harness({ maxSessions: 1 });
  h.bind('g1');
  h.feed(O('g1', [{ k: 'channel.open', gen: 'g1' }, { k: 'request', kind: 'permission', id: 'a' }], 0), 0);
  const before = h.st();
  h.feed(hookObs('claude', { hook_event_name: 'UserPromptSubmit', prompt: 'p' }, { at: 10, session: '00000000-0000-4000-8000-0000000f0899' }), 10); // evicts SID
  assert.deepEqual(h.st(), before);
});

test('review M1: owned evidence needs a live app-server or ACP binding of exactly this session; a PTY never ranks above hooks', async () => {
  const h = await harness();
  h.feed(H('UserPromptSubmit', { prompt: 'p' }, 0), 0);
  h.feed(O('g0', [{ k: 'channel.open', gen: 'g0' }, { k: 'turn.end' }], 50), 50);
  assert.equal(h.st().reason, null, 'unbound generation: rejected');
  h.bind('gp', 'pty');
  h.feed(O('gp', [{ k: 'channel.open', gen: 'gp' }, { k: 'turn.end' }], 100), 100);
  assert.equal(h.st().reason, null, 'a PTY binding is ownership, never above-hooks lifecycle');
  h.bind('go', 'app-server', '00000000-0000-4000-8000-0000000f0898');
  h.feed(O('go', [{ k: 'channel.open', gen: 'go' }, { k: 'turn.end' }], 150), 150);
  assert.equal(h.st().reason, null, 'a generation bound to another session');
  h.control().release('gp'); // one live controller per session: the PTY's control ends first
  assert.equal(h.bind('ga', 'acp'), true);
  h.feed(O('ga', [{ k: 'channel.open', gen: 'ga' }, { k: 'turn.end' }], 200), 200);
  assert.equal(h.st().reason, 'Finishing…', 'a live ACP binding of this session counts');
});

test('review M3/M4: pending work never crosses the hand-over; owned requests notify once; loss downgrades to inferred', async () => {
  const h = await harness();
  h.feed(H('UserPromptSubmit', { prompt: 'p' }, 0), 0);
  h.feed(H('PreToolUse', { tool_use_id: 't1', tool_name: 'Write' }, 10), 10);
  h.feed(H('PermissionRequest', { tool_name: 'Write' }, 20), 20);
  h.bind('g1');
  h.feed(O('g1', [{ k: 'channel.open', gen: 'g1' }, { k: 'turn.start', typed: true }], 100), 100);
  assert.deepEqual(life(h.st()), ['busy', 'confirmed'], 'the hook request from before the open is not the channel\'s wait');
  const before = h.waits.length; // the hook request notified on its own
  h.feed(O('g1', [{ k: 'tool.start', id: 'o1', tool: 'Bash' }, { k: 'request', kind: 'permission', id: 'o1' }], 200), 200);
  assert.deepEqual(h.waits.slice(before), ['claude/p1/' + SID + '/waiting-for-permission'], 'an owned request notifies, once');
  h.feed(O('g1', [{ k: 'request', kind: 'permission', id: 'o1' }], 210), 210);
  assert.equal(h.waits.length, before + 1);
  h.at(300);
  h.control().lost('g1');
  const s = h.st();
  assert.deepEqual([s.lifecycle, s.confidence, s.findings], ['busy', 'inferred', []], 'loss: no stuck wait or tool, never ended, no longer confirmed');
});

test('review L1/L3/L4/L5: forged markers, malformed or oversized observations and seq regressions are rejected without throwing', async () => {
  const h = await harness();
  h.bind('g1');
  h.feed(O('g1', [{ k: 'channel.open', gen: 'g1' }, { k: 'turn.start', typed: true }], 0, 10), 0);
  for (const bad of [{ ...O('g1', [{ k: 'turn.end' }], 5), gen: 7 }, { ...O('g1', [{ k: 'turn.end' }], 5), gen: 'x'.repeat(300) }, { ...O('g1', [{ k: 'turn.end' }], 5), receivedTs: Number.NaN },
    O('g1', Array.from({ length: 300 }, () => ({ k: 'activity' }) as Ev), 5), O('g1', [{ k: 'turn.end' }], 5, 9)])
    assert.doesNotThrow(() => h.feed(bad as never, 5));
  assert.deepEqual(life(h.st()), ['busy', 'confirmed'], 'none of them ended the turn');
  // a forged row: the owned marker on a hook-ranked row (rank 0) is skipped whole on reload, never folded as owned evidence
  h.db.prepare(`INSERT INTO status_evidence (agent, profile_id, native_session_id, dedup, ts, rank, seq, confidence, ev) VALUES ('claude', 'p1', ?, 'd:forged', ?, 0, 999999, 'confirmed', ?)`)
    .run(SID, T0 + 7, JSON.stringify([{ k: 'owned', gen: 'g1' }, { k: 'turn.end' }]));
  h.restart();
  h.at(9000);
  assert.notEqual(h.st().reason, 'Finishing…', 'the forged turn end never applies');
  assert.notEqual(h.st().lifecycle, 'idle');
});

test('re-review N1/N2/N4 and P8: no stale call or background work after a loss; lost only alone; a delayed owned event folds in place', async () => {
  const h = await harness();
  h.bind('g1');
  h.feed(O('g1', [{ k: 'channel.open', gen: 'g1' }, { k: 'turn.start', typed: true }, { k: 'tool.start', id: 'o1', tool: 'Bash', background: true }], 0), 0);
  h.feed(O('g1', [{ k: 'turn.end' }], 10), 10);
  h.at(20);
  h.control().lost('g1');
  h.at(5000);
  assert.notEqual(h.st().reason, 'Background work', 'N2: the dead channel\'s background work does not keep the session busy');
  h.feed(H('PermissionRequest', { tool_name: 'Write' }, 5100), 5100);
  h.feed(H('PostToolUse', { tool_use_id: 'o1' }, 5200), 5200);
  assert.equal(h.st().lifecycle, 'waiting-for-permission', 'N1: a request without a call id never joins the dead channel\'s call');
  const g = await harness();
  g.bind('g2');
  g.feed(O('g2', [{ k: 'channel.open', gen: 'g2' }, { k: 'turn.start', typed: true }], 0), 0);
  g.feed(O('g2', [{ k: 'channel.lost', gen: 'g2' }, { k: 'turn.start', typed: true }], 10), 10);
  assert.equal(g.control().holder('g2')?.live, true, 'N4: a lost inside a multi-event frame is rejected; control is still live');
  g.feed(H('Stop', {}, 20), 20);
  assert.deepEqual(life(g.st()), ['busy', 'confirmed'], 'so the channel still outranks hooks');
  const p = await harness();
  p.bind('g3');
  p.feed(O('g3', [{ k: 'channel.open', gen: 'g3' }], 0), 0);
  p.feed(H('UserPromptSubmit', { prompt: 'p' }, 100), 100);
  p.feed(O('g3', [{ k: 'turn.start', typed: true }], 50), 150);
  assert.deepEqual(life(p.st()), ['busy', 'confirmed'], 'P8: the delayed owned turn start lands in causal order');
});

test('control is bound to session and generation, never a pid; old releases and child exit never end the session', async () => {
  const c = createControl();
  const key = { agent: 'codex', profile: 'p1', sessionId: SID };
  assert.equal(ownership({ control: c.evidence(key) }), 'observed-externally', 'nothing bound: observation only');
  assert.equal(c.bind({ ...key, channel: 'pty', gen: 'h1' }), true);
  assert.equal(ownership({ control: c.evidence(key) }), 'controlled-here');
  assert.equal(ownership({ control: c.evidence({ ...key, profile: 'p2' }) }), 'observed-externally', 'another profile is another session');
  assert.equal(c.bind({ ...key, channel: 'app-server', gen: 'h2' }), false, 'one live controller per session');
  assert.equal(c.bind({ agent: 'codex', profile: 'p1', sessionId: 'other', channel: 'pty', gen: 'h1' }), false, 'one session per generation');
  c.lost('h1');
  assert.deepEqual(c.evidence(key), { holder: 'this-xaibo', live: false, fresh: false }, 'a lost channel revokes control until rebinding');
  assert.equal(ownership({ control: c.evidence(key) }), 'observed-externally');
  assert.equal(c.bind({ ...key, channel: 'pty', gen: 'h3' }), true, 'rebinding needs a new generation');
  c.release('h1');
  assert.equal(ownership({ control: c.evidence(key) }), 'controlled-here', 'a stale generation (pid reuse) never releases the new one');
  assert.equal(c.bind({ ...key, channel: 'pty', gen: 'h1' }), false, 'a spent generation never binds again');
  c.release('h3');
  assert.equal(c.evidence(key), null, 'released: no control evidence, and the session itself is untouched');
  const ends: string[] = [];
  const d = createControl();
  // the intake tells the engine only for a generation the registry still holds (owned.ts, acp.ts end())
  const end = (f: (gen: string) => void, gen: string) => { const held = d.holder(gen); f(gen); if (held) ends.push(`${gen}:${held.key.sessionId}`); };
  d.bind({ ...key, channel: 'acp', gen: 'a1' });
  assert.deepEqual(d.holder('a1'), { key, channel: 'acp', live: true });
  end(d.lost, 'a1'); end(d.lost, 'a1'); end(d.release, 'nope');
  assert.deepEqual([ends, d.holder('a1')], [[`a1:${SID}`], null], 'one end per generation; the engine hears it once');
});

test('only bounded, well-formed bindings are accepted', () => {
  const c = createControl();
  for (const bad of [{ agent: '', profile: 'p1', sessionId: SID }, { agent: 'codex', profile: 'p1', sessionId: 'x'.repeat(300) }, { agent: 'codex', profile: 'p1', sessionId: SID, extra: 1 }])
    assert.equal(c.bind({ ...bad, channel: 'pty', gen: 'g' } as never), false);
  assert.equal(c.bind({ agent: 'codex', profile: 'p1', sessionId: SID, channel: 'telnet' as never, gen: 'g' }), false);
});

// ---- v1-A gate round 2, GA-6 (.handoff/gateA-r2-triage.md) ----

test('GA-6 R-S3: a backward wall-clock step never sorts a channel loss before its open; hooks drive status again', async () => {
  const h = await harness();
  h.bind('g1');
  h.feed(O('g1', [{ k: 'channel.open', gen: 'g1' }, { k: 'turn.start', typed: true }], 1000), 1000);
  h.at(400); // the wall clock steps back 600 ms before the channel is lost
  h.control().lost('g1');
  assert.deepEqual(life(h.st()), ['busy', 'inferred'], 'the loss counts: nothing confirms liveness any more');
  h.feed(H('Stop', {}, 1100), 1100);
  h.at(6100);
  assert.equal(h.st().lifecycle, 'idle', 'a later hook turn end is no longer outranked by the lost channel');
});
