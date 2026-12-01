// XAIBO-PROD-632 (V1M-T01; plan v1-M, design .handoff/v1m-t01-design.md and its security review): the mission transition
// table. Every (from, to, actor) listed here is permitted and every other combination is refused; 'owner' appears only on the
// widening edges, which the store additionally binds to a single-use owner approval and the run's current grant digest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTORS, ATTEMPT_STATES, permitted, RUN_STATES, TASK_STATES } from '../../src/service/missions/state.ts';

const S = ['service'] as const;
const SYS = ['service', 'supervisor'] as const;
const OWNER = ['owner'] as const;
type Edges = Record<string, readonly string[]>;

const RUN: Edges = {
  'draft>approved': OWNER, 'draft>stopped': SYS,
  'approved>running': S, 'approved>paused': S, 'approved>stopped': SYS,
  'running>paused': SYS, 'paused>running': OWNER,
  'running>stopping': SYS, 'paused>stopping': SYS, 'stopping>stopped': SYS,
  'running>completed': S, 'running>failed': S,
};
const TASK: Edges = {
  'pending>ready': S, 'ready>claimed': S, 'claimed>ready': S, 'claimed>running': S,
  'running>awaiting-evidence': S, 'awaiting-evidence>verified': S, 'awaiting-evidence>running': S, 'awaiting-evidence>ready': S, // V1M-T08 revision round
  'verified>awaiting-evidence': S, 'parked>ready': OWNER, 'verified>parked': S,
  'pending>parked': S, 'ready>parked': S, 'claimed>parked': S, 'running>parked': S, 'awaiting-evidence>parked': S,
  'claimed>failed': S, 'running>failed': S, 'awaiting-evidence>failed': S,
};
const ATTEMPT: Edges = { 'intent>launched': ['supervisor'], 'intent>abandoned': S, 'launched>ended': ['supervisor'] };

for (const [kind, states, edges] of [['run', RUN_STATES, RUN], ['task', TASK_STATES, TASK], ['attempt', ATTEMPT_STATES, ATTEMPT]] as const) {
  test(`${kind}: exactly the listed (from, to, actor) triples are permitted`, () => {
    let allowed = 0;
    for (const from of states) for (const to of states) for (const actor of ACTORS) {
      const want = (edges[`${from}>${to}`] ?? []).includes(actor);
      assert.equal(permitted(kind, from, to, actor), want, `${kind} ${from} -> ${to} by ${actor}`);
      if (want) allowed++;
    }
    assert.equal(allowed, Object.values(edges).reduce((n, a) => n + a.length, 0));
  });
}

test('terminal states have no exit; owner is never permitted a narrowing edge', () => {
  for (const [kind, states, terminal] of [['run', RUN_STATES, ['stopped', 'completed', 'failed']], ['task', TASK_STATES, ['failed']],
    ['attempt', ATTEMPT_STATES, ['ended', 'abandoned']]] as const) {
    for (const from of terminal) for (const to of states) for (const actor of ACTORS) assert.equal(permitted(kind, from, to, actor), false, `${kind} ${from}`);
  }
  for (const to of ['stopping', 'stopped', 'paused', 'failed', 'completed'] as const) {
    for (const from of RUN_STATES) assert.equal(permitted('run', from, to, 'owner'), false, `owner ${from} -> ${to}`);
  }
});

test('unknown states and actors are refused', () => {
  assert.equal(permitted('run', 'draft', 'approved', 'worker' as never), false);
  assert.equal(permitted('run', 'bogus' as never, 'running', 'service'), false);
  assert.equal(permitted('task', 'ready', '__proto__' as never, 'service'), false);
});
