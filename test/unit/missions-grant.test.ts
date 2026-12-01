// XAIBO-PROD-642 (V1M-T11; design .handoff/v1m-t11-design.md v3 and its security reviews): the run grant and the per-launch
// limits. The grant is one canonical document whose digest the owner approval binds; it carries only finite limits equal to the
// approved policy, a local target, remote capabilities disabled and a bounded expiry. Per-launch turn and time limits come from the
// observed stream: a turn is a distinct top-level assistant message id of the bound session. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grantBytes, grantDigest, validateGrant, type Grant } from '../../src/service/missions/grant.ts';
import { createLimitGuard } from '../../src/service/missions/limits.ts';
import { PRESETS, type Policy } from '../../src/service/missions/policy.ts';

const H = (c: string) => c.repeat(64);
const policy: Policy = { ...PRESETS.balanced, tokens: 2_000_000, costUsd: 20 } as Policy;
const grant = (o: Partial<Grant> = {}): Grant => ({
  schema: 1, runId: 'run-1', repoKey: 'repo:synthetic', inputsDigest: H('a'), policyDigest: H('b'),
  principals: { author: ['xaibo-author-1'], reviewer: ['xaibo-reviewer-1'], check: ['xaibo-check-1'] },
  contracts: { author: H('c'), reviewer: H('d'), check: H('e') }, template: H('f'),
  actions: ['dispatch', 'retry', 'check', 'review', 'integrate-local'], target: 'mission/m1', remote: 'disabled', managed: 'none',
  issuedAt: 1_000_000, expiresAt: 1_000_000 + 8 * 3600_000,
  limits: { wallMinutes: policy.wallMinutes, tokens: policy.tokens, costUsd: policy.costUsd, graceSec: policy.graceSec, workers: policy.workers,
    attempt: { ...policy.attempt }, retries: policy.retries, rounds: policy.rounds, launchCapUsd: 2 },
  ...o,
});

test('the grant digest is canonical: key order never changes it; any field change does', () => {
  const g = grant();
  const shuffled = Object.fromEntries(Object.entries(g).reverse()) as unknown as Grant;
  assert.equal(grantDigest(shuffled), grantDigest(g));
  assert.match(grantDigest(g), /^[0-9a-f]{64}$/);
  assert.notEqual(grantDigest(grant({ expiresAt: g.expiresAt + 1 })), grantDigest(g));
  assert.equal(new TextDecoder().decode(grantBytes(g)), new TextDecoder().decode(grantBytes(shuffled)));
});

test('validateGrant: finite limits equal to the approved policy, local target, remote disabled, bounded expiry, role-named principals, no extra fields', () => {
  assert.deepEqual(validateGrant(grant(), policy), { ok: true });
  const bad: [string, unknown][] = [
    ['infinite cost', grant({ limits: { ...grant().limits, costUsd: Number.POSITIVE_INFINITY } })],
    ['zero tokens', grant({ limits: { ...grant().limits, tokens: 0 } })],
    ['wider than the policy', grant({ limits: { ...grant().limits, costUsd: policy.costUsd * 2 } })],
    ['cap above the cost limit', grant({ limits: { ...grant().limits, launchCapUsd: policy.costUsd + 1 } })],
    ['cap equal to the cost limit (code review M6)', grant({ limits: { ...grant().limits, launchCapUsd: policy.costUsd } })],
    ['remote enabled', { ...grant(), remote: 'enabled' }],
    ['unknown action', grant({ actions: ['dispatch', 'push'] as Grant['actions'] })],
    ['no check action (code review R2: the watchdog and resume authorize as check)', grant({ actions: ['dispatch', 'review'] })],
    ['expiry before issue', grant({ expiresAt: 999_999 })],
    ['expiry past 48 h', grant({ expiresAt: 1_000_000 + 49 * 3600_000 })],
    ['owner as author', grant({ principals: { author: ['owner'], reviewer: ['xaibo-reviewer-1'], check: ['xaibo-check-1'] } })],
    ['extra field', { ...grant(), push: true }],
    ['bad digest', grant({ template: 'x' })],
  ];
  for (const [why, g] of bad) assert.equal(validateGrant(g, policy).ok, false, why);
});

test('limit guard: distinct top-level ids count once; the turn after the bound stops with one message of overshoot; ambiguity stops (review L4)', () => {
  const S = '00000000-0000-4000-8000-0000000000a1';
  const m = (id: string, o: Record<string, unknown> = {}) => JSON.stringify({ type: 'assistant', session_id: S, parent_tool_use_id: null, message: { id }, ...o });
  let t = 0;
  const g = createLimitGuard({ session: S, turns: 2, minutes: 1, now: () => t });
  assert.equal(g.line(m('a')), null);
  assert.equal(g.line(m('a')), null, 'content blocks of one message are one turn');
  assert.equal(g.line(m('b')), null);
  assert.equal(g.line(JSON.stringify({ type: 'system', subtype: 'compact_boundary', session_id: S })), null, 'compaction does not change the count');
  assert.equal(g.line(m('c')), 'turn-limit');
  assert.deepEqual([g.report().turns, g.report().overshoot], [3, 1]);
  const amb = (l: string) => createLimitGuard({ session: S, turns: 5, minutes: 1, now: () => 0 }).line(l);
  assert.equal(amb(m('x', { parent_tool_use_id: 'toolu_1' })), 'ambiguous', 'child work');
  assert.equal(amb(m('x', { session_id: 'other' })), 'ambiguous', 'another session');
  assert.equal(amb(JSON.stringify({ type: 'assistant', session_id: S, parent_tool_use_id: null, message: {} })), 'ambiguous', 'no message id');
  assert.equal(amb('not json'), 'ambiguous');
  const tg = createLimitGuard({ session: S, turns: 5, minutes: 1, now: () => t });
  t = 59_999; assert.equal(tg.tick(), null);
  t = 60_000; assert.equal(tg.tick(), 'time-limit');
  t = 100; tg.line(m('z')); t = 350;
  assert.equal(tg.report().observationDelayMs, 250, 'time since the last observed line');
});
