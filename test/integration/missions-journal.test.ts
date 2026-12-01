// XAIBO-PROD-632 (V1M-T01; plan v1-M, design .handoff/v1m-t01-design.md and its security review): the service-owned mission
// store. Migration 029 and schema.sql; nothing executes without committed authority; crash before/after commit; restart
// pauses; duplicate commands; newer record version and newer store; disk full and a broken connection halt while Stop is
// still answered; owner approvals; run gating and the stop latch; claims; evidence-gated verification; immutable records;
// synchronous FULL + fullfsync around authority transactions. Synthetic ids and paths only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadMigrations, openStore, schemaSnapshot } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore, type MissionStore } from '../../src/service/missions/journal.ts';
import { tempDir } from '../helpers/tmp.ts';
import { approveWithGrant, bindFirst, putGrant } from '../helpers/mission-grant.ts';
import { grantBytes } from '../../src/service/missions/grant.ts';

const G = 'a'.repeat(64);
const G2 = 'b'.repeat(64);
const REPO = 'repo:/tmp/xaibo-fixture/r1';
let seq = 0;
const cmd = () => `cmd-${++seq}`;
const ok = <T>(r: { ok: boolean; value?: T; code?: string }, what = ''): T => { assert.equal(r.ok, true, `${what}: ${r.code ?? ''}`); return r.value as T; };
const code = (r: { ok: boolean; code?: string }) => (r.ok ? 'ok' : r.code);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const rs = (r: unknown) => (r !== null && typeof r === 'object' ? (r as { state: string }).state : r);
const rp = (r: unknown) => (r !== null && typeof r === 'object' ? (r as { pauseReason: string | null }).pauseReason : r);
const fullFault = () => Object.assign(new Error('disk full'), { errcode: 13 });

type Fault = ((stage: string, db: DatabaseSync) => void) | null;
async function setup(o: { file?: string; proxy?: (db: DatabaseSync) => DatabaseSync } = {}) {
  const dir = realpathSync(tempDir('xm-'));
  const file = o.file ?? join(dir, 'xaibo.db');
  const store = await openStore({ file, backupDir: join(dir, 'backups') });
  const db = o.proxy ? o.proxy(store.db) : store.db;
  const writer = new Writer(db);
  const ctl: { fault: Fault; halts: string[] } = { fault: null, halts: [] };
  let t = 1_000;
  const m = createMissionStore({ db, writer, readOnly: store.readOnly, now: () => t++, fault: (s) => ctl.fault?.(s, store.db), onHalt: (r) => ctl.halts.push(r) });
  return { dir, file, db: store.db, writer, m, ctl, readOnly: store.readOnly };
}

/** V1M-T02 (XAIBO-PROD-633): draft -> approved needs immutable inputs bound to the run and named in the approval. */
function inputs(m: MissionStore, text = 'synthetic inputs') {
  return ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode(text) }), 'inputs');
}
const GRANTS = new Map<string, string>(); // XAIBO-PROD-673: each run's real stored grant digest
const gd = (runId: string) => GRANTS.get(runId)!;
function approvedRun(m: MissionStore, taskIds = ['t1']) {
  const inputsDigest = inputs(m);
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey: REPO, root: 'docs/missions/m1', taskIds, inputsDigest }), 'create');
  GRANTS.set(runId, approveWithGrant(m, { runId, inputsDigest, cmd, repoKey: REPO }).grantDigest);
  return runId;
}
/** V1M-T15a: a running run approved with a real stored grant (review intents read it). */
function grantedRun(m: MissionStore, taskIds = ['t1']) {
  const inputsDigest = inputs(m);
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey: REPO, root: 'docs/missions/m1', taskIds, inputsDigest }), 'create');
  approveWithGrant(m, { runId, inputsDigest, cmd, repoKey: REPO, grant: { contracts: { author: G, reviewer: G, check: 'f'.repeat(64) } } });
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }), 'start');
  return runId;
}
function runningRun(m: MissionStore, taskIds = ['t1']) {
  const runId = approvedRun(m, taskIds);
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }), 'start');
  return runId;
}
function claimed(m: MissionStore, runId: string, taskId = 't1', paths = [`src/${taskId}.ts`]) {
  ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'ready', actor: 'service' }), 'ready');
  ok(m.claim({ commandId: cmd(), runId, taskId, paths }), 'claim');
}
function intent(m: MissionStore, runId: string, taskId = 't1') {
  return ok(m.recordIntent({ commandId: cmd(), runId, taskId, principal: 'xaibo-author-1', worktree: '/tmp/xaibo-fixture/wt1', contractDigest: G }), 'intent').attemptId;
}
function ended(m: MissionStore, runId: string, taskId = 't1') {
  claimed(m, runId, taskId);
  const attemptId = intent(m, runId, taskId);
  ok(m.transitionAttempt({ ...bindFirst(m, attemptId), commandId: cmd(), attemptId, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 99, session: '00000000-0000-4000-8000-0000000003' + String(++reviewSeq).padStart(2, '0') }), 'launched'); // V1M-T10 L7: unique
  ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'running', actor: 'service' }), 'running');
  ok(m.transitionAttempt({ commandId: cmd(), attemptId, to: 'ended', actor: 'supervisor' }), 'ended');
  ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'awaiting-evidence', actor: 'service' }), 'awaiting');
  return attemptId;
}
const S1 = '1'.repeat(64), S2 = '2'.repeat(64);
const evidence = (m: MissionStore, attemptId: string, kind: 'check', snap = S1) =>
  ok(m.recordEvidence({ commandId: cmd(), attemptId, kind, digest: G, body: JSON.stringify({ snapshotDigest: snap, ok: true }) }), kind);
let reviewSeq = 0;
/** V1M-T08: review evidence comes only from a completed review (code review H-1). */
function reviewed(m: MissionStore, runId: string, taskId: string, attemptId: string, checkEvidenceId: string, snap = S1): string {
  const session = '00000000-0000-4000-8000-0000000001' + String(++reviewSeq).padStart(2, '0');
  const reviewId = ok(m.recordReviewIntent({ commandId: cmd(), runId, taskId, attemptId, principal: 'xaibo-reviewer-1', session, contractDigest: G, snapshotDigest: snap, promptSha: G, diffSha: G }), 'review intent');
  ok(m.transitionReview({ commandId: cmd(), reviewId, to: 'launched' }), 'review launched');
  return ok(m.completeReview({ commandId: cmd(), reviewId, verdict: 'approve', findingsDigest: G,
    body: JSON.stringify({ reviewId, verdict: 'approve', snapshotDigest: snap, checkEvidenceId, sameFamily: true, q39: false }) }), 'review').evidenceId!;
}

test('029 applies through openStore and schema.sql matches', async () => {
  const { db } = await setup();
  assert.equal(schemaSnapshot(db), readFileSync(new URL('../../src/service/store/schema.sql', import.meta.url), 'utf8'));
});

test('a run moves draft -> approved -> running -> completed only with evidence; the journal records each step in order', async () => {
  const { m } = await setup();
  const runId = grantedRun(m);
  assert.equal(code(m.transitionRun({ commandId: cmd(), runId, to: 'completed', actor: 'service' })), 'evidence', 'a task is not verified');
  const a = ended(m, runId);
  assert.equal(code(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'verified', actor: 'service', evidence: [] })), 'evidence');
  const check = evidence(m, a, 'check');
  assert.equal(code(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'verified', actor: 'service', evidence: [check] })), 'evidence', 'no review');
  assert.equal(code(m.recordEvidence({ commandId: cmd(), attemptId: a, kind: 'review', digest: G, body: '{}' })), 'invalid', 'V1M-T08 code review H-1: review evidence only from a completed review');
  const review = reviewed(m, runId, 't1', a, check);
  ok(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'verified', actor: 'service', evidence: [check, review] }), 'verify');
  // XAIBO-PROD-655 (V1M-T15j review H1): every task verified is no longer enough without a prepared integration covering them all
  // (the positive path is in missions-integration: "T15j completion")
  assert.equal(code(m.transitionRun({ commandId: cmd(), runId, to: 'completed', actor: 'service' })), 'evidence', 'no prepared integration');
  const j = m.journal(runId);
  assert.deepEqual(j.filter((r) => r.kind === 'run').map((r) => r.to_state), ['draft', 'approved', 'running'], 'T15j: completion waits for a prepared integration');
  assert.deepEqual(j.map((r) => r.seq), [...j.map((r) => r.seq)].sort((x, y) => x - y));
  assert.ok(j.every((r) => r.actor === 'owner' || r.actor === 'service' || r.actor === 'supervisor'));
});

test('verification needs valid check and review evidence of the latest ended attempt; invalidation reopens the task', async () => {
  const { m } = await setup();
  const runId = grantedRun(m, ['t1', 't2']);
  const a1 = ended(m, runId, 't1');
  const b = ended(m, runId, 't2');
  const otherCheck = evidence(m, b, 'check');
  const otherReview = reviewed(m, runId, 't2', b, otherCheck);
  assert.equal(code(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'verified', actor: 'service', evidence: [otherCheck, otherReview] })), 'evidence', 'another task attempt');
  const check = evidence(m, a1, 'check');
  const review = reviewed(m, runId, 't1', a1, check);
  assert.equal(m.evidenceValidity(a1, 'check'), 'valid');
  ok(m.invalidateEvidence({ commandId: cmd(), evidenceId: review, reason: 'later-edit' }));
  assert.equal(m.evidenceValidity(a1, 'review'), 'invalidated');
  assert.equal(code(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'verified', actor: 'service', evidence: [check, review] })), 'evidence', 'invalidated review');
  const check2 = evidence(m, a1, 'check', S2); // a new verification on new content, then a fresh review of it
  const review2 = reviewed(m, runId, 't1', a1, check2, S2);
  assert.equal(code(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'verified', actor: 'service', evidence: [check, review2] })), 'evidence', 'check and review on different snapshots');
  ok(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'verified', actor: 'service', evidence: [check2, review2] }));
  ok(m.invalidateEvidence({ commandId: cmd(), evidenceId: check2, reason: 'later-edit' }));
  assert.equal(m.task(runId, 't1')?.state, 'awaiting-evidence', 'invalidating evidence of a verified task reopens it in the same transaction');
  assert.equal(m.evidenceValidity('no-such-attempt', 'check'), 'unavailable', 'missing evidence is unavailable');
});

test('nothing executes without committed authority: a crash before commit leaves no intent; after commit it survives reopen', async () => {
  const s = await setup();
  const runId = runningRun(s.m);
  claimed(s.m, runId);
  s.ctl.fault = (stage) => { if (stage === 'commit') throw new Error('crash'); };
  const r = s.m.recordIntent({ commandId: cmd(), runId, taskId: 't1', principal: 'xaibo-author-1', worktree: '/tmp/xaibo-fixture/wt1', contractDigest: G });
  assert.equal(code(r), 'failed');
  assert.equal(s.m.halted, null, 'a non-storage failure refuses the action without halting every mission');
  assert.equal((s.db.prepare('SELECT count(*) AS n FROM mission_attempts').get() as { n: number }).n, 0);
  s.ctl.fault = null;
  const attemptId = intent(s.m, runId);
  s.db.close();
  const again = await setup({ file: s.file });
  assert.equal(again.m.attempt(attemptId)?.state, 'intent', 'committed authority survives a restart');
  assert.equal(again.m.reconcileOnStart(), 1);
  assert.equal(rs(again.m.run(runId)), 'paused');
});

test('restart pauses running and approved runs; stopping and draft keep their state; resume needs the owner and no live attempt', async () => {
  const s = await setup();
  const running = runningRun(s.m);
  claimed(s.m, running);
  intent(s.m, running);
  const approved = approvedRun(s.m);
  const stopping = runningRun(s.m);
  s.m.requestStop(stopping, 'supervisor');
  const { runId: draft } = ok(s.m.createRun({ commandId: cmd(), repoKey: REPO, root: 'docs/missions/m2', taskIds: ['t1'] }));
  assert.equal(s.m.reconcileOnStart(), 2);
  assert.deepEqual([running, approved, stopping, draft].map((id) => rs(s.m.run(id))), ['paused', 'paused', 'stopping', 'draft']);
  assert.equal(rp(s.m.run(running)), 'restart');
  assert.equal(code(s.m.transitionRun({ commandId: cmd(), runId: running, to: 'running', actor: 'service' })), 'invalid', 'only the owner resumes');
  assert.equal(code(s.m.ownerTransitionRun({ commandId: cmd(), runId: running, to: 'running', approval: { approvalId: cmd(), grantDigest: gd(running) } })), 'busy', 'an intent attempt is unreconciled');
  ok(s.m.ownerTransitionRun({ commandId: cmd(), runId: approved, to: 'running', approval: { approvalId: cmd(), grantDigest: gd(approved) } }), 'resume');
});

test('owner approvals are single-use and bound to the run grant; service and supervisor cannot widen', async () => {
  const { m } = await setup();
  const inputsDigest = inputs(m);
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey: REPO, root: 'docs/missions/m1', taskIds: ['t1'], inputsDigest }));
  assert.equal(code(m.transitionRun({ commandId: cmd(), runId, to: 'approved', actor: 'service' })), 'invalid');
  assert.equal(code(m.transitionRun({ commandId: cmd(), runId, to: 'approved', actor: 'owner' as never })), 'invalid', 'no owner actor string');
  assert.equal(code(m.ownerTransitionRun({ commandId: cmd(), runId, to: 'approved', approval: { approvalId: cmd(), grantDigest: 'not-a-digest' } })), 'invalid');
  const approvalId = cmd();
  const G = putGrant(m, { runId, inputsDigest, cmd, repoKey: REPO }).grantDigest;
  ok(m.ownerTransitionRun({ commandId: cmd(), runId, to: 'approved', approval: { approvalId, grantDigest: G, inputsDigest } }));
  const { runId: other } = ok(m.createRun({ commandId: cmd(), repoKey: REPO, root: 'docs/missions/m2', taskIds: ['t1'], inputsDigest }));
  assert.equal(code(m.ownerTransitionRun({ commandId: cmd(), runId: other, to: 'approved', approval: { approvalId, grantDigest: putGrant(m, { runId: other, inputsDigest, cmd, repoKey: REPO }).grantDigest, inputsDigest } })), 'conflict', 'approval reused');
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }));
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'paused', actor: 'supervisor' }));
  assert.equal(code(m.ownerTransitionRun({ commandId: cmd(), runId, to: 'running', approval: { approvalId: cmd(), grantDigest: G2 } })), 'conflict', 'stale grant');
  ok(m.ownerTransitionRun({ commandId: cmd(), runId, to: 'running', approval: { approvalId: cmd(), grantDigest: G } }));
  ok(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'parked', actor: 'service' }));
  assert.equal(code(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'ready', actor: 'service' })), 'invalid');
  ok(m.ownerTransitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'ready', approval: { approvalId: cmd(), grantDigest: G } }));
});

test('XAIBO-PROD-673 (D-M-14 item 5): draft -> approved needs the stored grant for this run and these inputs', async () => {
  const { m } = await setup();
  const inputsDigest = inputs(m);
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey: REPO, root: 'docs/missions/m1', taskIds: ['t1'], inputsDigest }));
  const { runId: other } = ok(m.createRun({ commandId: cmd(), repoKey: REPO, root: 'docs/missions/m2', taskIds: ['t1'], inputsDigest }));
  const approve = (grantDigest: string) => m.ownerTransitionRun({ commandId: cmd(), runId, to: 'approved', approval: { approvalId: cmd(), grantDigest, inputsDigest } });
  const notGrant = ok(m.putSnapshot({ commandId: cmd(), kind: 'policy', content: new TextEncoder().encode('not a grant') }));
  const { grant } = putGrant(m, { runId, inputsDigest, cmd });
  const artifact = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: grantBytes({ ...grant, issuedAt: grant.issuedAt + 1 }) })); // review 3: grant-shaped, wrong kind
  for (const [g, why] of [[G, 'no stored grant'], [notGrant, 'not a grant'], [artifact, 'a grant-shaped artifact snapshot'], [putGrant(m, { runId: other, inputsDigest, cmd }).grantDigest, 'another run\'s grant'],
    [putGrant(m, { runId, inputsDigest: inputs(m, 'other inputs'), cmd }).grantDigest, 'a grant for other inputs'],
    [putGrant(m, { runId, inputsDigest, cmd, grant: { limits: undefined } as never }).grantDigest, 'a malformed grant']] as const) {
    assert.equal(code(approve(g)), 'invalid', why);
  }
  assert.equal(rs(m.run(runId)), 'draft');
  ok(approve(putGrant(m, { runId, inputsDigest, cmd }).grantDigest), 'the real grant');
});

test('dispatch-direction changes need a running run; narrowing changes work in every state', async () => {
  const { m } = await setup();
  const runId = runningRun(m, ['t1', 't2']);
  claimed(m, runId, 't1');
  const attemptId = intent(m, runId, 't1');
  ok(m.transitionTask({ commandId: cmd(), runId, taskId: 't2', to: 'ready', actor: 'service' }));
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'paused', actor: 'service' }));
  assert.equal(code(m.claim({ commandId: cmd(), runId, taskId: 't2', paths: ['src/t2.ts'] })), 'not-running');
  assert.equal(code(m.recordIntent({ commandId: cmd(), runId, taskId: 't1', principal: 'xaibo-author-1', worktree: '/tmp/xaibo-fixture/wt1', contractDigest: G })), 'not-running');
  ok(m.transitionAttempt({ ...bindFirst(m, attemptId), commandId: cmd(), attemptId, to: 'launched', actor: 'supervisor', pid: 7, pidStart: 7 }), 'a spawn that already happened is always recorded (code review M4)');
  ok(m.transitionAttempt({ commandId: cmd(), attemptId, to: 'ended', actor: 'supervisor' }), 'ended');
  assert.equal(code(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'running', actor: 'service' })), 'not-running');
  ok(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'parked', actor: 'service' }), 'park');
  ok(m.release({ commandId: cmd(), runId, taskId: 't1' }), 'release');
});

test('Stop: latched before journaling, honoured by dispatch even when the journal write failed; supervisor stops any live state', async () => {
  const s = await setup();
  const runId = runningRun(s.m, ['t1', 't2']);
  claimed(s.m, runId, 't1');
  ok(s.m.transitionTask({ commandId: cmd(), runId, taskId: 't2', to: 'ready', actor: 'service' }));
  s.ctl.fault = (stage) => { if (stage === 'commit') throw new Error('crash'); };
  assert.deepEqual(s.m.requestStop(runId, 'supervisor'), { stop: true, journaled: false });
  s.ctl.fault = null;
  assert.equal(rs(s.m.run(runId)), 'running', 'the journal write failed');
  assert.equal(code(s.m.claim({ commandId: cmd(), runId, taskId: 't2', paths: ['src/t2.ts'] })), 'stopped', 'latched');
  assert.equal(code(s.m.recordIntent({ commandId: cmd(), runId, taskId: 't1', principal: 'xaibo-author-1', worktree: '/tmp/xaibo-fixture/wt1', contractDigest: G })), 'stopped');
  const approved = approvedRun(s.m);
  assert.deepEqual(s.m.requestStop(approved, 'supervisor'), { stop: true, journaled: true });
  assert.equal(rs(s.m.run(approved)), 'stopped');
  const paused = runningRun(s.m);
  ok(s.m.transitionRun({ commandId: cmd(), runId: paused, to: 'paused', actor: 'service' }));
  assert.deepEqual(s.m.requestStop(paused, 'owner'), { stop: true, journaled: true });
  assert.equal(rs(s.m.run(paused)), 'stopping');
  ok(s.m.transitionRun({ commandId: cmd(), runId: paused, to: 'stopped', actor: 'supervisor' }));
});

test('duplicate command ids return the first result once; the same id with another request conflicts', async () => {
  const { m, db } = await setup();
  const runId = runningRun(m);
  claimed(m, runId);
  const c = { commandId: cmd(), runId, taskId: 't1', principal: 'xaibo-author-1', worktree: '/tmp/xaibo-fixture/wt1', contractDigest: G };
  const first = m.recordIntent(c);
  const second = m.recordIntent(c);
  assert.equal(first.ok && second.ok && second.duplicate === true && second.value.attemptId === first.value.attemptId, true);
  assert.equal((db.prepare('SELECT count(*) AS n FROM mission_attempts').get() as { n: number }).n, 1);
  assert.equal((db.prepare('SELECT count(*) AS n FROM mission_journal WHERE command_id = ?').get(c.commandId) as { n: number }).n, 1);
  assert.equal(code(m.recordIntent({ ...c, worktree: '/tmp/xaibo-fixture/wt2' })), 'conflict');
});

test('a newer record version is unavailable and refused; a newer store is read-only: halted, running reads paused, Stop answered', async () => {
  const s = await setup();
  const runId = runningRun(s.m);
  const later = runningRun(s.m);
  s.db.prepare('UPDATE mission_runs SET schema_version = 99 WHERE id = ?').run(later);
  assert.equal(s.m.run(later), 'unavailable');
  assert.equal(code(s.m.transitionRun({ commandId: cmd(), runId: later, to: 'paused', actor: 'service' })), 'unavailable');
  s.db.close();
  const raw = new DatabaseSync(s.file);
  raw.exec('PRAGMA user_version = 999');
  raw.close();
  const ro = await setup({ file: s.file });
  assert.equal(ro.readOnly, true);
  assert.equal(ro.m.halted, 'read-only');
  assert.equal(rs(ro.m.run(runId)), 'paused', 'a halted store never reads running');
  assert.equal(code(ro.m.createRun({ commandId: cmd(), repoKey: REPO, root: 'docs/missions/m9', taskIds: ['t1'] })), 'halted');
  assert.deepEqual(ro.m.requestStop(runId, 'supervisor'), { stop: true, journaled: false });
});

test('disk full halts every mission (onHalt), Stop is still answered; constraint-style failures refuse without halting', async () => {
  const s = await setup();
  const runId = runningRun(s.m);
  assert.equal(code(s.m.transitionRun({ commandId: cmd(), runId, to: 'paused', actor: 'service', reason: 'x'.repeat(5000) })), 'invalid', 'bounds checked first');
  s.ctl.fault = (stage) => { if (stage === 'commit') throw Object.assign(new Error('constraint'), { errcode: 19 }); };
  assert.equal(code(s.m.transitionRun({ commandId: cmd(), runId, to: 'paused', actor: 'service' })), 'failed');
  assert.equal(s.m.halted, null);
  s.ctl.fault = (stage) => { if (stage === 'commit') throw fullFault(); };
  assert.equal(code(s.m.transitionRun({ commandId: cmd(), runId, to: 'paused', actor: 'service' })), 'halted');
  assert.equal(s.m.halted, 'journal-failed');
  assert.deepEqual(s.ctl.halts, ['journal-failed']);
  s.ctl.fault = null;
  assert.equal(code(s.m.createRun({ commandId: cmd(), repoKey: REPO, root: 'docs/missions/m3', taskIds: ['t1'] })), 'halted', 'halt lasts until restart');
  assert.deepEqual(s.m.requestStop(runId, 'supervisor'), { stop: true, journaled: false });
  assert.equal(rs(s.m.run(runId)), 'paused', 'halted reads never show running');
});

test('a connection left inside a transaction (failed ROLLBACK) halts the store and the writer reports broken', async () => {
  let breakRollback = false;
  const s = await setup({ proxy: (db) => new Proxy(db, { get(t, k) {
    if (k === 'exec') return (sql: string) => { if (sql === 'ROLLBACK' && breakRollback) throw new Error('rollback failed'); return t.exec(sql); };
    const v = Reflect.get(t, k, t) as unknown;
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
  } }) });
  const runId = runningRun(s.m);
  breakRollback = true;
  s.ctl.fault = (stage) => { if (stage === 'commit') throw new Error('crash'); };
  assert.equal(code(s.m.transitionRun({ commandId: cmd(), runId, to: 'paused', actor: 'service' })), 'halted');
  assert.equal(s.writer.broken, true);
  assert.equal(s.m.halted, 'journal-failed');
});

test('a failed pragma restore after COMMIT returns the committed result, then halts', async () => {
  const s = await setup();
  const runId = runningRun(s.m);
  s.ctl.fault = (stage) => { if (stage === 'restore') throw new Error('restore failed'); };
  ok(s.m.transitionRun({ commandId: cmd(), runId, to: 'paused', actor: 'service' }), 'committed');
  assert.equal(s.m.halted, 'journal-failed');
});

test('authority transactions run with synchronous FULL and fullfsync; ingest keeps NORMAL', async () => {
  const s = await setup();
  const seen: unknown[] = [];
  const pragma = (db: DatabaseSync, p: string) => Object.values(db.prepare(`PRAGMA ${p}`).get() ?? {})[0];
  s.ctl.fault = (stage, db) => { if (stage === 'commit') seen.push(pragma(db, 'synchronous'), pragma(db, 'fullfsync')); };
  runningRun(s.m);
  assert.deepEqual(seen.slice(0, 2), [2, 1]);
  assert.deepEqual([pragma(s.db, 'synchronous'), pragma(s.db, 'fullfsync'), pragma(s.db, 'checkpoint_fullfsync')], [1, 0, 1]);
});

test('one durable owner per canonical claim key across missions of a repository; release refused while an attempt is live', async () => {
  const { m } = await setup();
  const a = runningRun(m);
  const b = runningRun(m);
  claimed(m, a, 't1', ['src/shared.ts', 'src/a.ts']);
  ok(m.transitionTask({ commandId: cmd(), runId: b, taskId: 't1', to: 'ready', actor: 'service' }));
  assert.equal(code(m.claim({ commandId: cmd(), runId: b, taskId: 't1', paths: ['src/b.ts', 'src/shared.ts'] })), 'conflict');
  assert.equal(m.task(b, 't1')?.state, 'ready', 'all or nothing');
  const inputsDigest = inputs(m, 'other inputs');
  const { runId: c2 } = ok(m.createRun({ commandId: cmd(), repoKey: 'repo:/tmp/xaibo-fixture/r2', root: 'docs/missions/m2', taskIds: ['t1'], inputsDigest }));
  approveWithGrant(m, { runId: c2, inputsDigest, cmd, repoKey: 'repo:/tmp/xaibo-fixture/r2' });
  ok(m.transitionRun({ commandId: cmd(), runId: c2, to: 'running', actor: 'service' }));
  claimed(m, c2, 't1', ['src/shared.ts']); // the same key in another repository (the mission's repository, never a caller's)
  assert.equal(code(m.claim({ commandId: cmd(), runId: a, taskId: 't1', paths: [] })), 'invalid');
  intent(m, a);
  assert.equal(code(m.release({ commandId: cmd(), runId: a, taskId: 't1' })), 'busy');
});

test('journal, snapshots and evidence are append-only or write-once, including INSERT OR REPLACE and identity columns', async () => {
  const { m, db } = await setup();
  const runId = runningRun(m);
  const attemptId = ended(m, runId);
  const ev = evidence(m, attemptId, 'check');
  const content = new TextEncoder().encode('# plan\n');
  const digest = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content }));
  assert.equal(digest, sha(content));
  assert.deepEqual(m.getSnapshot(digest), content);
  assert.equal(code(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new Uint8Array(1024 * 1024 + 1) })), 'invalid');
  const j = m.journal(runId)[0]!;
  for (const sql of [
    'UPDATE mission_journal SET to_state = \'running\'', 'DELETE FROM mission_journal',
    `INSERT OR REPLACE INTO mission_journal (command_id, request_digest, run_id, at, kind, subject, actor) VALUES ('${j.command_id}', 'x', NULL, 0, 'run', 's', 'service')`,
    'UPDATE mission_snapshots SET content = x\'00\'', 'DELETE FROM mission_snapshots',
    `INSERT OR REPLACE INTO mission_snapshots (digest, kind, content, created_at) VALUES ('${digest}', 'artifact', x'00', 0)`,
    `UPDATE mission_evidence SET digest = '${G2}'`,
    `INSERT OR REPLACE INTO mission_evidence (id, run_id, attempt_id, kind, validity, digest, created_at) VALUES ('${ev}', '${runId}', '${attemptId}', 'check', 'valid', '${G}', 0)`,
    `UPDATE mission_runs SET grant_digest = '${G2}'`,
    'UPDATE mission_attempts SET principal = \'someone-else\'', 'UPDATE mission_attempts SET pid = 1',
  ]) assert.throws(() => db.exec(sql), Error, sql);
  ok(m.invalidateEvidence({ commandId: cmd(), evidenceId: ev, reason: 'later-edit' }));
  assert.throws(() => db.exec('UPDATE mission_evidence SET validity = \'valid\''), Error, 'invalidated never becomes valid again');
});

test('code review H1: a missing approval id or command id is invalid, never the string "undefined"', async () => {
  const { m } = await setup();
  const runId = runningRun(m);
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'paused', actor: 'service' }));
  for (let i = 0; i < 2; i++) {
    assert.equal(code(m.ownerTransitionRun({ commandId: cmd(), runId, to: 'running', approval: { grantDigest: G } as never })), 'invalid');
  }
  assert.equal(code(m.transitionRun({ runId, to: 'stopping', actor: 'service' } as never)), 'invalid');
  assert.equal(code(m.transitionTask({ commandId: cmd(), runId, to: 'parked', actor: 'service' } as never)), 'invalid');
  assert.equal(code(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'parked', actor: 'service', evidence: [undefined] } as never)), 'invalid');
});

test('code review H2: only claim() makes a task claimed', async () => {
  const { m, db } = await setup();
  const runId = runningRun(m);
  ok(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'ready', actor: 'service' }));
  assert.equal(code(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'claimed', actor: 'service' })), 'invalid');
  assert.equal(code(m.recordIntent({ commandId: cmd(), runId, taskId: 't1', principal: 'xaibo-author-1', worktree: '/tmp/xaibo-fixture/wt1', contractDigest: G })), 'invalid');
  assert.equal((db.prepare('SELECT count(*) AS n FROM mission_attempts').get() as { n: number }).n, 0);
});

test('code review M4: a stop latched between spawn and its record still lets the supervisor record pid and start', async () => {
  const { m } = await setup();
  const runId = runningRun(m);
  claimed(m, runId);
  const attemptId = intent(m, runId);
  bindFirst(m, attemptId); // main binds before it spawns (V1M-T15b), so the binding predates the stop
  m.requestStop(runId, 'supervisor');
  ok(m.transitionAttempt({ commandId: cmd(), attemptId, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 99 }));
  assert.equal(m.attempt(attemptId)?.state, 'launched');
});

test('code review M5: runs, attempts and missions cannot be replaced or deleted', async () => {
  const { m, db } = await setup();
  const runId = runningRun(m);
  claimed(m, runId);
  const attemptId = intent(m, runId);
  for (const sql of [
    `INSERT OR REPLACE INTO mission_runs (id, mission_id, schema_version, state, grant_digest, created_at, updated_at) SELECT id, mission_id, 1, 'running', '${G2}', created_at, updated_at FROM mission_runs WHERE id = '${runId}'`,
    `DELETE FROM mission_runs WHERE id = '${runId}'`,
    `INSERT OR REPLACE INTO mission_attempts (id, run_id, task_id, n, state, principal, worktree, contract_digest, created_at, updated_at) SELECT id, run_id, task_id, n, state, 'someone-else', worktree, contract_digest, created_at, updated_at FROM mission_attempts WHERE id = '${attemptId}'`,
    `DELETE FROM mission_attempts WHERE id = '${attemptId}'`,
    "INSERT OR REPLACE INTO missions (id, schema_version, repo_key, root, created_at) SELECT id, 1, 'repo:/tmp/xaibo-fixture/other', root, created_at FROM missions",
    'DELETE FROM missions',
  ]) {
    db.exec('PRAGMA foreign_keys = OFF'); // re-review: the triggers alone must refuse, not the parent/child references
    try { assert.throws(() => db.exec(sql), Error, sql); } finally { db.exec('PRAGMA foreign_keys = ON'); }
  }
  assert.equal(rs(m.run(runId)), 'running');
});

test('code review L6: a refusal whose ROLLBACK fails halts at once', async () => {
  let breakRollback = false;
  const s = await setup({ proxy: (db) => new Proxy(db, { get(t, k) {
    if (k === 'exec') return (sql: string) => { if (sql === 'ROLLBACK' && breakRollback) throw new Error('rollback failed'); return t.exec(sql); };
    const v = Reflect.get(t, k, t) as unknown;
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
  } }) });
  const runId = runningRun(s.m);
  breakRollback = true;
  assert.equal(code(s.m.transitionRun({ commandId: cmd(), runId, to: 'approved', actor: 'service' })), 'halted');
  assert.equal(s.m.halted, 'journal-failed');
});

test('code review L7: I/O, corruption and read-only storage errors halt', async () => {
  for (const errcode of [8, 10, 11, 26, 266]) {
    const s = await setup();
    const runId = runningRun(s.m);
    s.ctl.fault = (stage) => { if (stage === 'commit') throw Object.assign(new Error('storage'), { errcode }); };
    assert.equal(code(s.m.transitionRun({ commandId: cmd(), runId, to: 'paused', actor: 'service' })), 'halted', String(errcode));
  }
});

test('code review L8: a read-only store without the mission tables reads unavailable, never throws', async () => {
  const dir = realpathSync(tempDir('xm-old-'));
  const file = join(dir, 'xaibo.db');
  const old = await openStore({ file, backupDir: join(dir, 'backups'), migrations: loadMigrations().filter((x) => x.version < 29) });
  old.db.close();
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA user_version = 999');
  raw.close();
  const s = await setup({ file });
  assert.equal(s.m.halted, 'read-only');
  assert.equal(s.m.run('r'), 'unavailable');
  assert.equal(s.m.task('r', 't1'), null);
  assert.equal(s.m.attempt('a'), null);
  assert.deepEqual(s.m.journal('r'), []);
  assert.equal(s.m.evidenceValidity('a', 'check'), 'unavailable');
  assert.equal(s.m.getSnapshot(G), 'unavailable');
  assert.equal(s.m.reconcileOnStart(), 0);
});

test('code review L9: at most 64 evidence ids per verification', async () => {
  const { m } = await setup();
  const runId = runningRun(m);
  ended(m, runId);
  const many = Array.from({ length: 65 }, (_, i) => `ev-${i}`);
  assert.equal(code(m.transitionTask({ commandId: cmd(), runId, taskId: 't1', to: 'verified', actor: 'service', evidence: many })), 'invalid');
});

test('EC-122: two store instances on one database claim overlapping keys: exactly one wins, the loser is refused then gets conflict, no partial claim rows', async () => {
  const a = await setup();
  const b = await setup({ file: a.file });
  const r1 = runningRun(a.m);
  const r2 = runningRun(a.m);
  ok(a.m.transitionTask({ commandId: cmd(), runId: r1, taskId: 't1', to: 'ready', actor: 'service' }));
  ok(b.m.transitionTask({ commandId: cmd(), runId: r2, taskId: 't1', to: 'ready', actor: 'service' }), 'the second instance sees the run');
  const rows = (runId: string) => (a.db.prepare('SELECT count(*) AS n FROM mission_claims WHERE run_id = ?').get(runId) as { n: number }).n;
  b.db.exec('PRAGMA busy_timeout = 0');
  let inside: string | undefined;
  // B claims while A's claim transaction is open (after its rows, before COMMIT)
  a.ctl.fault = (stage) => { if (stage === 'commit' && inside === undefined) inside = code(b.m.claim({ commandId: cmd(), runId: r2, taskId: 't1', paths: ['src/b.ts', 'src/'] })); };
  ok(a.m.claim({ commandId: cmd(), runId: r1, taskId: 't1', paths: ['src/shared.ts', 'src/a.ts'] }), 'A wins');
  a.ctl.fault = null;
  assert.ok(inside !== undefined && inside !== 'ok', 'the overlapping claim inside A\'s transaction is refused: ' + inside);
  assert.equal(b.m.halted, null, 'a busy loser never halts the other missions');
  assert.equal(rows(r2), 0, 'no partial claim rows');
  assert.equal(code(b.m.claim({ commandId: cmd(), runId: r2, taskId: 't1', paths: ['src/b.ts', 'src/'] })), 'conflict', 'after A commits the loser gets the conflict');
  assert.equal(code(b.m.claim({ commandId: cmd(), runId: r2, taskId: 't1', paths: ['SRC/b.ts', 'src/shared.ts'] })), 'conflict', 'the same key');
  assert.deepEqual([rows(r1), rows(r2)], [2, 0]);
  assert.equal(b.m.task(r2, 't1')?.state, 'ready', 'all or nothing');
  assert.equal(a.m.task(r1, 't1')?.state, 'claimed');
});

test('XAIBO-PROD-666 ceiling evidenceBytes: an evidence body over 8 KiB is refused; exactly 8 KiB is recorded', async () => {
  const { m } = await setup();
  const runId = runningRun(m);
  const attemptId = ended(m, runId);
  const body = (n: number) => { const b = JSON.stringify({ snapshotDigest: S1, ok: true, pad: '' }); return JSON.stringify({ snapshotDigest: S1, ok: true, pad: 'x'.repeat(n - b.length) }); };
  assert.equal(body(8193).length, 8193);
  assert.equal(code(m.recordEvidence({ commandId: cmd(), attemptId, kind: 'check', digest: G, body: body(8193) })), 'invalid');
  ok(m.recordEvidence({ commandId: cmd(), attemptId, kind: 'check', digest: G, body: body(8192) }), 'at the bound');
});

// Gate M round 1 (XAIBO-PROD-680, design review 2): a run that ended never keeps the repository's one integration slot
test('GM-1: an active integration of a run that ended (stopped) frees the repository for the next begin; a running run still holds it', async () => {
  const s = await setup();
  const a = runningRun(s.m), b = runningRun(s.m);
  const begin = (runId: string, ref: string) => s.m.beginIntegration({ commandId: cmd(), runId, repoKey: REPO, target: 'mission/m1', targetHead: 'a'.repeat(40), ref });
  const ia = ok<string>(begin(a, 'mission/m1/_integration-a'), 'begin a');
  assert.equal(code(begin(b, 'mission/m1/_integration-b')), 'busy', 'a running run holds the slot');
  ok(s.m.transitionRun({ commandId: cmd(), runId: a, to: 'stopping', actor: 'supervisor' }), 'stopping');
  ok(s.m.transitionRun({ commandId: cmd(), runId: a, to: 'stopped', actor: 'supervisor' }), 'stopped');
  ok<string>(begin(b, 'mission/m1/_integration-b'), 'the slot is free once run a ended');
  assert.equal(s.m.integration(ia)?.state, 'failed');
});

// Gate M round 1 (XAIBO-PROD-683, Codex a1/a2): the command-id bound and the byte-counted evidence ceiling
test('GM-4 a1: command ids up to 512 printable characters are accepted; longer ones are refused', async () => {
  const s = await setup();
  const inputsDigest = inputs(s.m);
  assert.equal(code(s.m.createRun({ commandId: 'c'.repeat(300), repoKey: REPO, root: 'docs/missions/m1', taskIds: ['t1'], inputsDigest })), 'ok');
  assert.equal(code(s.m.createRun({ commandId: 'd'.repeat(513), repoKey: REPO, root: 'docs/missions/m2', taskIds: ['t1'], inputsDigest })), 'invalid');
});

test('GM-4 a2: the 8 KiB evidence ceiling counts bytes: a multibyte body over 8192 bytes is refused although it has fewer than 8192 characters', async () => {
  const s = await setup();
  const euro = String.fromCharCode(0x20ac); // 3 bytes in UTF-8
  assert.equal(code(s.m.recordEvidence({ commandId: cmd(), attemptId: 'a-none', kind: 'check', digest: G, body: euro.repeat(3000) })), 'invalid');
  assert.notEqual(code(s.m.recordEvidence({ commandId: cmd(), attemptId: 'a-none', kind: 'check', digest: G, body: euro.repeat(2000) })), 'invalid', 'control: 6000 bytes');
  assert.equal(code(s.m.completeReview({ commandId: cmd(), reviewId: 'r-none', verdict: 'approve', findingsDigest: G, body: euro.repeat(3000) })), 'invalid');
});
