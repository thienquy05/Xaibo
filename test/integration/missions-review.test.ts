// XAIBO-PROD-640 (V1M-T08; design .handoff/v1m-t08-design.md and its security review): the store side of a fresh review. A review
// intent is journaled behind the dispatch gate with identities from the store (author principal from the attempt row, author session
// from its launch); a reviewer may not share either; one verdict per (attempt, snapshot); an approval becomes review evidence only on
// the snapshot of a still-valid check; verification needs check and review on the same snapshot; rounds are decided in one transaction
// and exhaustion parks. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { tempDir } from '../helpers/tmp.ts';
import { approveWithGrant, bindFirst } from '../helpers/mission-grant.ts';

let seq = 0;
const cmd = () => 'rv-' + (++seq);
const G = 'c'.repeat(64), X = '1'.repeat(64), Y = '2'.repeat(64);
const AUTHOR_S = '00000000-0000-4000-8000-0000000000a1', REV_S = '00000000-0000-4000-8000-0000000000b1';
const ok = <T extends { ok: boolean }>(r: T) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };

async function setup() {
  const data = tempDir('xrv-');
  mkdirSync(join(data, 'b'), { recursive: true });
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'b') });
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly });
  const inputsDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('in') })).value;
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey: 'repo:synthetic', root: 'docs/m1', taskIds: ['T1'], inputsDigest })).value;
  approveWithGrant(m, { runId, inputsDigest, cmd });
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }));
  let attempts = 0;
  const attempt = () => {
    if (m.task(runId, 'T1')?.state !== 'ready') ok(m.transitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'ready', actor: 'service' }));
    ok(m.claim({ commandId: cmd(), runId, taskId: 'T1', paths: ['src/a.ts'] }));
    const a = ok(m.recordIntent({ commandId: cmd(), runId, taskId: 'T1', principal: 'xaibo-author-1', worktree: 'w' + seq, contractDigest: G })).value.attemptId;
    ok(m.transitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'running', actor: 'service' }));
    ok(m.transitionAttempt({ ...bindFirst(m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: ++attempts === 1 ? AUTHOR_S : '00000000-0000-4000-8000-0000000002' + String(attempts).padStart(2, '0') })); // V1M-T10 L7: unique
    ok(m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'ended', actor: 'supervisor' }));
    ok(m.transitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'awaiting-evidence', actor: 'service' }));
    const check = ok(m.recordEvidence({ commandId: cmd(), attemptId: a, kind: 'check', digest: G, body: JSON.stringify({ snapshotDigest: X, ok: true }) })).value;
    return { a, check };
  };
  return { m, runId, attempt };
}
const intent = (s: Awaited<ReturnType<typeof setup>>, a: string, o: Record<string, unknown> = {}) => s.m.recordReviewIntent({ commandId: cmd(), runId: s.runId, taskId: 'T1', attemptId: a,
  principal: 'xaibo-reviewer-1', session: REV_S, contractDigest: G, snapshotDigest: X, promptSha: G, diffSha: G, ...o });
const approve = (s: Awaited<ReturnType<typeof setup>>, reviewId: string, check: string, snap = X, extra: Record<string, unknown> = {}) => {
  s.m.transitionReview({ commandId: cmd(), reviewId, to: 'launched' });
  return s.m.completeReview({ commandId: cmd(), reviewId, verdict: 'approve', findingsDigest: G,
    body: JSON.stringify({ reviewId, verdict: 'approve', snapshotDigest: snap, checkEvidenceId: check, sameFamily: true, q39: false, ...extra }) });
};

test('a review intent takes identities from the store: never the author principal or session; behind the dispatch gate (review H3)', async () => {
  const s = await setup();
  const { a } = s.attempt();
  assert.equal(intent(s, a, { principal: 'xaibo-author-1' }).ok, false, 'same principal');
  assert.equal(intent(s, a, { session: AUTHOR_S }).ok, false, 'same session');
  const r = ok(intent(s, a)).value;
  assert.equal(intent(s, a).ok, false, 'one review per attempt and snapshot (review M3)');
  ok(s.m.transitionReview({ commandId: cmd(), reviewId: r, to: 'abandoned' }));
  ok(intent(s, a, { session: '00000000-0000-4000-8000-0000000000b2' })); // a crashed review may retry with a fresh session (L5)
  s.m.requestStop(s.runId, 'owner');
  assert.equal(intent(s, a, { snapshotDigest: Y }).ok, false, 'a stopped run launches no review');
});

test('an approval becomes review evidence only on the snapshot of a still-valid check; the task then verifies (review H4)', async () => {
  const s = await setup();
  const { a, check } = s.attempt();
  const r = ok(intent(s, a)).value;
  assert.equal(approve(s, r, check, Y).ok, false, 'a body for another snapshot');
  assert.equal(approve(s, r, 'nope').ok, false, 'an unknown check');
  const ev = ok(approve(s, r, check)).value.evidenceId!;
  ok(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T1', to: 'verified', actor: 'service', evidence: [check, ev] }));
});

test('a check invalidated and re-recorded on new content never verifies with the old approval (review H4)', async () => {
  const s = await setup();
  const { a, check } = s.attempt();
  const ev = ok(approve(s, ok(intent(s, a)).value, check)).value.evidenceId!;
  ok(s.m.invalidateEvidence({ commandId: cmd(), evidenceId: check, reason: 'later edit' }));
  const check2 = ok(s.m.recordEvidence({ commandId: cmd(), attemptId: a, kind: 'check', digest: G, body: JSON.stringify({ snapshotDigest: Y, ok: true }) })).value;
  assert.equal(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T1', to: 'verified', actor: 'service', evidence: [check2, ev] }).ok, false);
});

test('changes: revise while rounds remain (claims released, task ready); exhaustion parks; escalate parks at once (review M3)', async () => {
  const s = await setup();
  const one = s.attempt();
  const r1 = ok(intent(s, one.a)).value;
  ok(s.m.transitionReview({ commandId: cmd(), reviewId: r1, to: 'launched' }));
  ok(s.m.completeReview({ commandId: cmd(), reviewId: r1, verdict: 'changes', findingsDigest: G }));
  assert.equal(s.m.evidenceValidity(one.a, 'review'), 'unavailable', 'an adverse verdict is never review evidence (L4)');
  assert.equal(ok(s.m.decideRound({ commandId: 'round:' + one.a, runId: s.runId, taskId: 'T1', attemptId: one.a, rounds: 2, retries: 1 })).value, 'revise');
  assert.equal(s.m.task(s.runId, 'T1')?.state, 'ready');
  assert.deepEqual(s.m.activeClaims(s.runId, 'T1'), []);
  const two = s.attempt();
  const r2 = ok(intent(s, two.a, { session: '00000000-0000-4000-8000-0000000000b9' })).value; // sessions are never reused (M-3)
  ok(s.m.transitionReview({ commandId: cmd(), reviewId: r2, to: 'launched' }));
  ok(s.m.completeReview({ commandId: cmd(), reviewId: r2, verdict: 'changes', findingsDigest: G }));
  assert.equal(ok(s.m.decideRound({ commandId: 'round:' + two.a, runId: s.runId, taskId: 'T1', attemptId: two.a, rounds: 2, retries: 1 })).value, 'escalate');
  assert.equal(s.m.task(s.runId, 'T1')?.state, 'parked');
  const t = await setup();
  const x = t.attempt();
  const rx = ok(intent(t, x.a)).value;
  ok(t.m.completeReview({ commandId: cmd(), reviewId: rx, verdict: 'escalate', findingsDigest: G }));
  assert.equal(ok(t.m.decideRound({ commandId: 'round:' + x.a, runId: t.runId, taskId: 'T1', attemptId: x.a, rounds: 2, retries: 1 })).value, 'escalate');
  assert.equal(t.m.task(t.runId, 'T1')?.state, 'parked');
});

test('code review: awaiting-evidence -> ready only through decideRound; a launch after Stop, an approval never launched, a reused session and a forged body are refused (H-2, M-2, M-3, M-4)', async () => {
  const s = await setup();
  const { a, check } = s.attempt();
  assert.equal(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T1', to: 'ready', actor: 'service' }).ok, false, 'H-2');
  const r = ok(intent(s, a)).value;
  assert.equal(s.m.completeReview({ commandId: cmd(), reviewId: r, verdict: 'approve', findingsDigest: G, body: JSON.stringify({ reviewId: r, verdict: 'approve', snapshotDigest: X, checkEvidenceId: check, q39: false }) }).ok, false, 'M-2: never launched');
  assert.equal(approve(s, r, check, X, { q39: true }).ok, false, 'M-4: q39 is always false');
  assert.equal(approve(s, r, check, X, { reviewId: 'other' }).ok, false, 'M-4: the body names its review');
  ok(s.m.transitionReview({ commandId: cmd(), reviewId: r, to: 'abandoned' }));
  assert.equal(intent(s, a).ok, false, 'M-3: a session is never reused');
  const r2 = ok(intent(s, a, { session: '00000000-0000-4000-8000-0000000000c1' })).value;
  s.m.requestStop(s.runId, 'owner');
  assert.equal(s.m.transitionReview({ commandId: cmd(), reviewId: r2, to: 'launched' }).ok, false, 'M-2: no launch after Stop');
});

test('code review M-3: a review abandoned more often than retries allow is not relaunched (no review shopping)', async () => {
  const s = await setup();
  const { a } = s.attempt();
  const r1 = ok(intent(s, a, { retries: 1 })).value;
  ok(s.m.transitionReview({ commandId: cmd(), reviewId: r1, to: 'abandoned' }));
  const r2 = ok(intent(s, a, { session: '00000000-0000-4000-8000-0000000000d1', retries: 1 })).value;
  ok(s.m.transitionReview({ commandId: cmd(), reviewId: r2, to: 'abandoned' }));
  assert.equal(intent(s, a, { session: '00000000-0000-4000-8000-0000000000d2', retries: 1 }).ok, false);
  assert.equal(intent(s, a, { session: '00000000-0000-4000-8000-0000000000d3', retries: Number.NaN }).ok, false, 're-review: retries is a safe integer');
});
