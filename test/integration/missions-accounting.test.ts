// XAIBO-PROD-641 (V1M-T10; design .handoff/v1m-t10-design.md and its security review): run accounting and completion facts in the
// store. Usage rows are write-once per launch, recorded only after the launch exits, validated, and never replaced by zero; the run
// total counts every launch that really launched; completion comes only from journal evidence, and merge eligibility needs a
// cross-family approval (unknown family = same) and no escalation ever in the run. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import type { LaunchUsage } from '../../src/service/missions/ingestion.ts';
import { tempDir } from '../helpers/tmp.ts';
import { approveWithGrant, bindFirst } from '../helpers/mission-grant.ts';

let seq = 0;
const cmd = () => 'ac-' + (++seq);
const sess = () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0');
const G = 'c'.repeat(64), X = '1'.repeat(64);
const EXIT = { code: 0, signal: null };
const ok = <T extends { ok: boolean }>(r: T) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const usage = (amountUsd: number | null, o: Partial<LaunchUsage> = {}): LaunchUsage => ({
  tokens: amountUsd === null ? { uncachedInput: null, cacheRead: null, cacheWrite: null, output: null } : { uncachedInput: 100, cacheRead: 0, cacheWrite: 0, output: 50 }, tokenCoverage: amountUsd === null ? 'unavailable' : 'full',
  amountUsd, basis: 'agent_reported', coverage: amountUsd === null ? 'unavailable' : 'full', gaps: amountUsd === null ? ['spoofed'] : [], messages: 1, ...o });

async function setup(tasks = ['T1']) {
  const data = tempDir('xac-');
  mkdirSync(join(data, 'b'), { recursive: true });
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'b') });
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly });
  const inputsDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('in') })).value;
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey: 'repo:synthetic', root: 'docs/m1', taskIds: tasks, inputsDigest })).value;
  approveWithGrant(m, { runId, inputsDigest, cmd });
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }));
  /** An ended author attempt with a check on snapshot X. */
  const attempt = (taskId = 'T1', agent = 'claude-code') => {
    if (m.task(runId, taskId)?.state !== 'ready') ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'ready', actor: 'service' }));
    ok(m.claim({ commandId: cmd(), runId, taskId, paths: ['src/' + taskId + '.ts'] }));
    const a = ok(m.recordIntent({ commandId: cmd(), runId, taskId, principal: 'xaibo-author-1', worktree: 'w' + seq, contractDigest: G, agent })).value.attemptId;
    ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'running', actor: 'service' }));
    ok(m.transitionAttempt({ ...bindFirst(m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: sess() }));
    ok(m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'ended', actor: 'supervisor' }));
    ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'awaiting-evidence', actor: 'service' }));
    const check = ok(m.recordEvidence({ commandId: cmd(), attemptId: a, kind: 'check', digest: G, body: JSON.stringify({ snapshotDigest: X, ok: true }) })).value;
    return { a, check };
  };
  const review = (taskId: string, a: string, agent = 'claude-code') => {
    const r = ok(m.recordReviewIntent({ commandId: cmd(), runId, taskId, attemptId: a, principal: 'xaibo-reviewer-1', session: sess(), contractDigest: G, snapshotDigest: X, promptSha: G, diffSha: G, agent })).value;
    ok(m.transitionReview({ commandId: cmd(), reviewId: r, to: 'launched' }));
    return r;
  };
  const approve = (r: string, check: string, sameFamily: boolean) => m.completeReview({ commandId: cmd(), reviewId: r, verdict: 'approve', findingsDigest: G,
    body: JSON.stringify({ reviewId: r, verdict: 'approve', snapshotDigest: X, checkEvidenceId: check, sameFamily, q39: false }) });
  const verify = (taskId: string, check: string, ev: string) => ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'verified', actor: 'service', evidence: [check, ev] }));
  return { m, db: s.db, runId, attempt, review, approve, verify };
}

test('usage is recorded once per launch, only after it exits, only for a launch that launched, and validated (review H2, M1, M9, L5)', async () => {
  const s = await setup(['T1', 'T2']);
  const { a } = s.attempt();
  const rec = (o: Record<string, unknown>) => s.m.recordUsage({ commandId: cmd(), kind: 'attempt', launchId: a, exit: EXIT, usage: usage(0.01), ...o } as Parameters<typeof s.m.recordUsage>[0]);
  for (const [why, bad] of [['no exit', { exit: undefined }], ['full without amount', { usage: usage(0.01, { amountUsd: null }) }], ['negative', { usage: usage(-1) }],
    ['unavailable with an amount', { usage: usage(0.01, { coverage: 'unavailable' }) }], ['full with gaps', { usage: usage(0.01, { gaps: ['no-result'] }) }],
    ['bad gap', { usage: usage(0.01, { coverage: 'partial', gaps: ['Bad Gap!'] }) }], ['bad basis', { usage: usage(0.01, { basis: 'guess' as 'token_table' }) }],
    ['NaN tokens', { usage: usage(0.01, { tokens: { uncachedInput: Number.NaN, cacheRead: 0, cacheWrite: 0, output: 0 } }) }]] as const)
    assert.equal(rec(bad as Record<string, unknown>).ok, false, why);
  s.m.requestStop(s.runId, 'owner');
  ok(rec({})); // usage after Stop is still recorded (L5)
  assert.equal(rec({}).ok, false, 'write-once per launch');
  const t = await setup();
  t.m.transitionTask({ commandId: cmd(), runId: t.runId, taskId: 'T1', to: 'ready', actor: 'service' });
  ok(t.m.claim({ commandId: cmd(), runId: t.runId, taskId: 'T1', paths: ['src/T1.ts'] }));
  const ab = ok(t.m.recordIntent({ commandId: cmd(), runId: t.runId, taskId: 'T1', principal: 'xaibo-author-1', worktree: 'w', contractDigest: G })).value.attemptId;
  ok(t.m.transitionAttempt({ commandId: cmd(), attemptId: ab, to: 'abandoned', actor: 'service' }));
  assert.equal(t.m.recordUsage({ commandId: cmd(), kind: 'attempt', launchId: ab, exit: EXIT, usage: usage(0.01) }).ok, false, 'an abandoned attempt never launched');
});

test('runSpend counts every launch that launched, with tokens; an unrecorded launch is a gap and unavailable is never zero (review H2, M6)', async () => {
  const s = await setup();
  const { a } = s.attempt();
  assert.deepEqual(s.m.runSpend(s.runId).amountUsd, null, 'nothing recorded: unavailable, not 0');
  ok(s.m.recordUsage({ commandId: cmd(), kind: 'attempt', launchId: a, exit: EXIT, usage: usage(0.01) }));
  const never = ok(s.m.recordReviewIntent({ commandId: cmd(), runId: s.runId, taskId: 'T1', attemptId: a, principal: 'xaibo-reviewer-1', session: sess(), contractDigest: G, snapshotDigest: X, promptSha: G, diffSha: G })).value;
  ok(s.m.completeReview({ commandId: cmd(), reviewId: never, verdict: 'escalate', findingsDigest: G }));
  let sp = s.m.runSpend(s.runId);
  assert.deepEqual([sp.amountUsd, sp.coverage, sp.gaps, sp.launches], [0.01, 'full', [], 1], 'a review that never launched is not a launch');
  assert.deepEqual(sp.tokens, { uncachedInput: 100, cacheRead: 0, cacheWrite: 0, output: 50 });
  const t = await setup();
  const ta = t.attempt();
  ok(t.m.recordUsage({ commandId: cmd(), kind: 'attempt', launchId: ta.a, exit: EXIT, usage: usage(0.01) }));
  const r = t.review('T1', ta.a);
  ok(t.m.completeReview({ commandId: cmd(), reviewId: r, verdict: 'changes', findingsDigest: G }));
  sp = t.m.runSpend(t.runId);
  assert.deepEqual([sp.amountUsd, sp.coverage, sp.gaps, sp.launches, sp.recorded], [0.01, 'partial', ['launch-unrecorded'], 2, 1]);
  ok(t.m.recordUsage({ commandId: cmd(), kind: 'review', launchId: r, exit: EXIT, usage: usage(null) }));
  sp = t.m.runSpend(t.runId);
  assert.deepEqual([sp.amountUsd, sp.coverage, sp.tokenCoverage], [0.01, 'partial', 'partial'], 'an unavailable launch keeps the known subtotal as partial');
  assert.equal(sp.tokens.output, null, 'unknown tokens make the token total unavailable per component');
});

test('success, zero exit or a recorded result never make a task checked or verified; a later edit clears the facts (EC-124)', async () => {
  const s = await setup();
  s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T1', to: 'ready', actor: 'service' });
  ok(s.m.claim({ commandId: cmd(), runId: s.runId, taskId: 'T1', paths: ['src/T1.ts'] }));
  const a = ok(s.m.recordIntent({ commandId: cmd(), runId: s.runId, taskId: 'T1', principal: 'xaibo-author-1', worktree: 'w', contractDigest: G })).value.attemptId;
  ok(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T1', to: 'running', actor: 'service' }));
  ok(s.m.transitionAttempt({ ...bindFirst(s.m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: sess() }));
  ok(s.m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'ended', actor: 'supervisor' }));
  ok(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T1', to: 'awaiting-evidence', actor: 'service' }));
  ok(s.m.recordUsage({ commandId: cmd(), kind: 'attempt', launchId: a, exit: EXIT, usage: usage(0.01) }));
  let f = s.m.taskFacts(s.runId)[0]!;
  assert.deepEqual([f.endedUnverified, f.checked, f.reviewed, f.invalidated, f.blocked, f.published], [true, false, false, false, null, 'unavailable']);
  assert.equal(s.m.runCompletion(s.runId).complete, false);
  const check = ok(s.m.recordEvidence({ commandId: cmd(), attemptId: a, kind: 'check', digest: G, body: JSON.stringify({ snapshotDigest: X }) })).value;
  f = s.m.taskFacts(s.runId)[0]!;
  assert.deepEqual([f.endedUnverified, f.checked], [false, true]);
  ok(s.m.invalidateEvidence({ commandId: cmd(), evidenceId: check, reason: 'later-edit' }));
  f = s.m.taskFacts(s.runId)[0]!;
  assert.deepEqual([f.checked, f.invalidated], [false, true]);
});

test('merge eligibility needs a cross-family approval recomputed by the store; same family verifies but never merges (review M10, EC-125)', async () => {
  const s = await setup();
  const { a, check } = s.attempt('T1', 'claude-code');
  const r = s.review('T1', a, 'claude-code');
  assert.equal(s.approve(r, check, false).ok, false, 'the body may not claim another family');
  s.verify('T1', check, ok(s.approve(r, check, true)).value.evidenceId!);
  let c = s.m.runCompletion(s.runId);
  assert.deepEqual([c.complete, c.mergeEligible], [true, false]);
  const u = await setup();
  const ua = u.attempt('T1', 'unknown-agent');
  assert.equal(u.approve(u.review('T1', ua.a), ua.check, false).ok, false, 'an unknown family counts as the same family');
  const x = await setup();
  const xa = x.attempt('T1', 'codex');
  x.verify('T1', xa.check, ok(x.approve(x.review('T1', xa.a), xa.check, false)).value.evidenceId!);
  c = x.m.runCompletion(x.runId);
  assert.deepEqual([c.complete, c.mergeEligible, c.blocking], [true, true, []]);
});

test('an escalation blocks merge for the rest of the run, even after the owner unparks; a stopped park does not (review H1, L9)', async () => {
  const s = await setup();
  const one = s.attempt('T1', 'codex');
  const r = s.review('T1', one.a, 'claude-code');
  ok(s.m.completeReview({ commandId: cmd(), reviewId: r, verdict: 'escalate', findingsDigest: G }));
  assert.equal(ok(s.m.decideRound({ commandId: cmd(), runId: s.runId, taskId: 'T1', attemptId: one.a, rounds: 2, retries: 1 })).value, 'escalate');
  assert.equal(s.m.taskFacts(s.runId)[0]!.blocked, 'escalate');
  assert.deepEqual(s.m.runCompletion(s.runId).blocking, [{ taskId: 'T1', reason: 'escalate' }]);
  ok(s.m.ownerTransitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T1', to: 'ready', approval: { approvalId: cmd(), grantDigest: String((s.m.run(s.runId) as { grantDigest: string }).grantDigest) } }));
  const two = s.attempt('T1', 'codex');
  s.verify('T1', two.check, ok(s.approve(s.review('T1', two.a, 'claude-code'), two.check, false)).value.evidenceId!);
  const c = s.m.runCompletion(s.runId);
  assert.deepEqual([c.complete, c.mergeEligible], [true, false], 'escalations block automatic merge permanently for the run');
  const t = await setup();
  const ta = t.attempt('T1', 'codex');
  const tr = t.review('T1', ta.a, 'claude-code');
  ok(t.m.completeReview({ commandId: cmd(), reviewId: tr, verdict: 'changes', findingsDigest: G }));
  ok(t.m.transitionRun({ commandId: cmd(), runId: t.runId, to: 'paused', actor: 'service' }));
  assert.deepEqual(t.m.decideRound({ commandId: cmd(), runId: t.runId, taskId: 'T1', attemptId: ta.a, rounds: 2, retries: 1 }), { ok: false, code: 'not-running' }, 'a paused run decides after resume');
  t.m.requestStop(t.runId, 'owner');
  assert.equal(ok(t.m.decideRound({ commandId: cmd(), runId: t.runId, taskId: 'T1', attemptId: ta.a, rounds: 2, retries: 1 })).value, 'stopped');
  assert.equal(t.m.taskFacts(t.runId)[0]!.blocked, 'stopped');
});

test('an attempt session is unique and never a reviewer session (review L7)', async () => {
  const s = await setup(['T1', 'T2']);
  const { a } = s.attempt('T1');
  const rs = '00000000-0000-4000-8000-00000000ffff';
  ok(s.m.recordReviewIntent({ commandId: cmd(), runId: s.runId, taskId: 'T1', attemptId: a, principal: 'xaibo-reviewer-1', session: rs, contractDigest: G, snapshotDigest: X, promptSha: G, diffSha: G }));
  s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T2', to: 'ready', actor: 'service' });
  ok(s.m.claim({ commandId: cmd(), runId: s.runId, taskId: 'T2', paths: ['src/T2.ts'] }));
  const b = ok(s.m.recordIntent({ commandId: cmd(), runId: s.runId, taskId: 'T2', principal: 'xaibo-author-1', worktree: 'w2', contractDigest: G })).value.attemptId;
  assert.equal((s.m.transitionAttempt({ ...bindFirst(s.m, b), commandId: cmd(), attemptId: b, to: 'launched', actor: 'supervisor', pid: 4243, pidStart: 1, session: rs }) as { code?: string }).code, 'conflict');
});

test('code review: usage rows can be neither changed nor deleted; agent, launched_at, verdict and ended reviews are fixed by the store (M-1, migration 034)', async () => {
  const s = await setup();
  const { a, check } = s.attempt();
  ok(s.m.recordUsage({ commandId: cmd(), kind: 'attempt', launchId: a, exit: EXIT, usage: usage(0.01) }));
  assert.throws(() => s.db.prepare('UPDATE mission_usage SET amount_usd = 0').run(), /write-once/);
  assert.throws(() => s.db.prepare('DELETE FROM mission_usage').run(), /cannot be deleted/);
  assert.throws(() => s.db.prepare("UPDATE mission_attempts SET agent = 'codex'").run(), /agent is write-once/);
  const r = s.review('T1', a);
  assert.throws(() => s.db.prepare('UPDATE mission_reviews SET launched_at = 1').run(), /launch time are write-once/);
  assert.throws(() => s.db.prepare("UPDATE mission_reviews SET state = 'ended'").run(), /verdict exactly when ended/);
  ok(s.approve(r, check, true));
  assert.throws(() => s.db.prepare("UPDATE mission_reviews SET verdict = 'changes'").run(), /never changes/);
  assert.throws(() => s.db.prepare("INSERT INTO mission_reviews (id, run_id, task_id, attempt_id, principal, session, contract_digest, snapshot_digest, prompt_sha, diff_sha, state, verdict, created_at, updated_at) VALUES ('x', ?, 'T1', ?, 'p', 's9', 'c', 's', 'p', 'd', 'intent', 'approve', 1, 1)").run(s.runId, a), /verdict exactly when ended/);
});

test('code review: unknown spend is counted for the cap (M-2); a still-launched launch is refused, a review abandoned after launch is accepted; running launches show', async () => {
  const s = await setup();
  s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T1', to: 'ready', actor: 'service' });
  ok(s.m.claim({ commandId: cmd(), runId: s.runId, taskId: 'T1', paths: ['src/T1.ts'] }));
  const a = ok(s.m.recordIntent({ commandId: cmd(), runId: s.runId, taskId: 'T1', principal: 'xaibo-author-1', worktree: 'w', contractDigest: G })).value.attemptId;
  ok(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T1', to: 'running', actor: 'service' }));
  ok(s.m.transitionAttempt({ ...bindFirst(s.m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: sess() }));
  assert.equal(s.m.recordUsage({ commandId: cmd(), kind: 'attempt', launchId: a, exit: EXIT, usage: usage(0.01) }).ok, false, 'still launched');
  let sp = s.m.runSpend(s.runId);
  assert.deepEqual([sp.running, sp.unpriced, sp.gaps, sp.amountUsd], [1, 1, ['launch-running'], null]);
  ok(s.m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'ended', actor: 'supervisor' }));
  ok(s.m.recordUsage({ commandId: cmd(), kind: 'attempt', launchId: a, exit: EXIT, usage: usage(null) }));
  sp = s.m.runSpend(s.runId);
  assert.deepEqual([sp.running, sp.unpriced, sp.recorded], [0, 1, 1], 'a recorded launch without an amount still counts as unknown spend');
  ok(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T1', to: 'awaiting-evidence', actor: 'service' }));
  const r = ok(s.m.recordReviewIntent({ commandId: cmd(), runId: s.runId, taskId: 'T1', attemptId: a, principal: 'xaibo-reviewer-1', session: sess(), contractDigest: G, snapshotDigest: X, promptSha: G, diffSha: G })).value;
  ok(s.m.transitionReview({ commandId: cmd(), reviewId: r, to: 'launched' }));
  ok(s.m.transitionReview({ commandId: cmd(), reviewId: r, to: 'abandoned' }));
  ok(s.m.recordUsage({ commandId: cmd(), kind: 'review', launchId: r, exit: { code: null, signal: 'SIGKILL' }, usage: usage(0.002, { coverage: 'partial', gaps: ['no-result'] }) }));
  assert.equal(s.m.runSpend(s.runId).amountUsd, 0.002);
});

test('code review: running out of rounds parks with reason rounds and blocks merge; a later check does not unverify the task (L-7)', async () => {
  const s = await setup();
  const one = s.attempt('T1', 'codex');
  const r = s.review('T1', one.a, 'claude-code');
  ok(s.m.completeReview({ commandId: cmd(), reviewId: r, verdict: 'changes', findingsDigest: G }));
  assert.equal(ok(s.m.decideRound({ commandId: cmd(), runId: s.runId, taskId: 'T1', attemptId: one.a, rounds: 1, retries: 0 })).value, 'escalate');
  assert.equal(s.m.taskFacts(s.runId)[0]!.blocked, 'rounds');
  assert.equal(s.m.runCompletion(s.runId).escalated, true);
  const x = await setup();
  const xa = x.attempt('T1', 'codex');
  x.verify('T1', xa.check, ok(x.approve(x.review('T1', xa.a), xa.check, false)).value.evidenceId!);
  ok(x.m.recordEvidence({ commandId: cmd(), attemptId: xa.a, kind: 'check', digest: G, body: JSON.stringify({ snapshotDigest: '3'.repeat(64) }) }));
  assert.equal(x.m.runCompletion(x.runId).complete, true, 'completion uses the check the approval is bound to');
});

test('code review L-2: a reviewer session is never an attempt session of another run', async () => {
  const s = await setup();
  const { a } = s.attempt();
  const authorSession = (s.db.prepare('SELECT session FROM mission_attempts WHERE id = ?').get(a) as { session: string }).session;
  const inputsDigest = ok(s.m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('in2') })).value;
  const { runId: r2 } = ok(s.m.createRun({ commandId: cmd(), repoKey: 'repo:synthetic2', root: 'docs/m2', taskIds: ['U1'], inputsDigest })).value;
  approveWithGrant(s.m, { runId: r2, inputsDigest, cmd, repoKey: 'repo:synthetic2' });
  ok(s.m.transitionRun({ commandId: cmd(), runId: r2, to: 'running', actor: 'service' }));
  if (s.m.task(r2, 'U1')?.state !== 'ready') ok(s.m.transitionTask({ commandId: cmd(), runId: r2, taskId: 'U1', to: 'ready', actor: 'service' }));
  ok(s.m.claim({ commandId: cmd(), runId: r2, taskId: 'U1', paths: ['src/U1.ts'] }));
  const b = ok(s.m.recordIntent({ commandId: cmd(), runId: r2, taskId: 'U1', principal: 'xaibo-author-2', worktree: 'wu', contractDigest: G })).value.attemptId;
  ok(s.m.transitionTask({ commandId: cmd(), runId: r2, taskId: 'U1', to: 'running', actor: 'service' }));
  ok(s.m.transitionAttempt({ ...bindFirst(s.m, b), commandId: cmd(), attemptId: b, to: 'launched', actor: 'supervisor', pid: 4244, pidStart: 1, session: sess() }));
  ok(s.m.transitionAttempt({ commandId: cmd(), attemptId: b, to: 'ended', actor: 'supervisor' }));
  ok(s.m.transitionTask({ commandId: cmd(), runId: r2, taskId: 'U1', to: 'awaiting-evidence', actor: 'service' }));
  assert.equal(s.m.recordReviewIntent({ commandId: cmd(), runId: r2, taskId: 'U1', attemptId: b, principal: 'xaibo-reviewer-1', session: authorSession, contractDigest: G, snapshotDigest: X, promptSha: G, diffSha: G }).ok, false);
});
