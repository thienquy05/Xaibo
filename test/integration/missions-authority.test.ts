// XAIBO-PROD-642 (V1M-T11; design .handoff/v1m-t11-design.md v3 and its security reviews): authority in the store. authorize()
// revalidates the stored grant before every action (Stop, expiry, wall time, clock, action, retries, changed inputs or policy, spend
// threshold with per-launch cap reservation, journaled coverage grace); losing authority pauses, drops queued intents that are not in
// flight and journals the M20 facts; an end records the launch and its usage in one transaction and parks a stopped task; restart
// reconciliation trusts only confirmed runs, never resumes and never loses spend; resume is one transaction behind authorize.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { authorize, grantBytes, type Grant } from '../../src/service/missions/grant.ts';
import { PRESETS, effectiveNow, policyBytes, type Policy } from '../../src/service/missions/policy.ts';
import type { LaunchUsage } from '../../src/service/missions/ingestion.ts';
import { CEILINGS } from '../../src/service/missions/ceilings.ts';
import { tempDir } from '../helpers/tmp.ts';
import { bindFirst } from '../helpers/mission-grant.ts';

let seq = 0;
const cmd = () => 'au-' + (++seq);
const sess = () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0');
const G = 'c'.repeat(64);
const ADMISSION = { authorSlots: 2, reviewerPrincipal: true, checkPrincipal: true, verified: ['claude-code'] };
const GLOBAL: Policy = { ...PRESETS.balanced, tokens: 1_000_000, costUsd: 10 } as Policy;
const OKV = () => ({ ok: true as const });
const runOf = (m: { run: (id: string) => ReturnType<ReturnType<typeof createMissionStore>['run']> }, id: string) => { const r = m.run(id); return r && r !== 'unavailable' ? r : null; };
const ok = <T extends { ok: boolean }>(r: T) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const usage = (amountUsd: number | null, o: Partial<LaunchUsage> = {}): LaunchUsage => ({
  tokens: amountUsd === null ? { uncachedInput: null, cacheRead: null, cacheWrite: null, output: null } : { uncachedInput: 100, cacheRead: 0, cacheWrite: 0, output: 50 },
  tokenCoverage: amountUsd === null ? 'unavailable' : 'full', amountUsd, basis: 'agent_reported', coverage: amountUsd === null ? 'unavailable' : 'full', gaps: amountUsd === null ? ['spoofed'] : [], messages: 1, ...o });

async function setup(o: { tasks?: string[]; grant?: Partial<Grant>; data?: string; unstoredGrant?: boolean } = {}) {
  const data = o.data ?? tempDir('xau-');
  mkdirSync(join(data, 'b'), { recursive: true });
  const clock = { t: 1_000_000 };
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'b') });
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now: () => clock.t });
  const eff = effectiveNow({ approved: GLOBAL, global: GLOBAL, admission: ADMISSION });
  assert.ok(eff.ok);
  const approved = eff.policy;
  const policyDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'policy', content: policyBytes(approved) })).value;
  const inputsDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('in') })).value;
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey: 'repo:synthetic', root: 'docs/m1', taskIds: o.tasks ?? ['T1'], inputsDigest })).value;
  const grant: Grant = { schema: 1, runId, repoKey: 'repo:synthetic', inputsDigest, policyDigest,
    principals: { author: ['xaibo-author-1', 'xaibo-author-2'], reviewer: ['xaibo-reviewer-1'], check: ['xaibo-check-1'] }, contracts: { author: G, reviewer: 'e'.repeat(64), check: 'f'.repeat(64) },
    template: 'a'.repeat(64), actions: ['dispatch', 'retry', 'check', 'review', 'integrate-local'], target: 'mission/m1', remote: 'disabled', managed: 'none', issuedAt: clock.t, expiresAt: clock.t + 8 * 3600_000,
    limits: { wallMinutes: approved.wallMinutes, tokens: approved.tokens, costUsd: approved.costUsd, graceSec: approved.graceSec, workers: approved.workers, attempt: { ...approved.attempt }, retries: approved.retries, rounds: approved.rounds, launchCapUsd: 2 },
    ...o.grant };
  const grantDigest = o.unstoredGrant ? '9'.repeat(64) : ok(m.putSnapshot({ commandId: cmd(), kind: 'policy', content: grantBytes(grant) })).value;
  ok(m.ownerTransitionRun({ commandId: cmd(), runId, to: 'approved', approval: { approvalId: cmd(), grantDigest, inputsDigest } }));
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }));
  const auth = (action: Parameters<typeof authorize>[0]['action'], x: Partial<Parameters<typeof authorize>[0]> = {}) =>
    authorize({ store: m, runId, action, now: clock.t, admission: ADMISSION, global: GLOBAL, verify: OKV, ...x });
  const intent = (taskId = 'T1', principal = 'xaibo-author-1') => {
    if (m.task(runId, taskId)?.state !== 'ready') ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'ready', actor: 'service' }));
    ok(m.claim({ commandId: cmd(), runId, taskId, paths: ['src/' + taskId + '.ts'] }));
    return ok(m.recordIntent({ commandId: cmd(), runId, taskId, principal, worktree: 'w' + seq, contractDigest: G })).value.attemptId;
  };
  const launched = (taskId = 'T1') => {
    const a = intent(taskId);
    ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'running', actor: 'service' }));
    ok(m.transitionAttempt({ ...bindFirst(m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: sess() }));
    return a;
  };
  return { m, s, data, runId, grant, grantDigest, clock, auth, intent, launched };
}

test('authorize: the stored grant decides; Stop, expiry, wall time, a clock behind the journal, an ungranted action, changed inputs or a changed policy each refuse in order', async () => {
  const x = await setup();
  assert.deepEqual(x.auth('dispatch').ok, true);
  assert.deepEqual(x.auth('push' as 'dispatch'), { ok: false, code: 'action' });
  assert.deepEqual(x.auth('dispatch', { verify: () => ({ ok: false, code: 'changed', artifacts: ['plan.md'] }) }), { ok: false, code: 'changed', pause: 'inputs-changed' });
  assert.deepEqual(x.auth('dispatch', { global: { ...GLOBAL, costUsd: 5 } }), { ok: false, code: 'policy-changed', pause: 'policy-changed' }, 'tightening narrows: the run pauses for the owner');
  assert.deepEqual(x.auth('dispatch', { now: x.clock.t - 1 }), { ok: false, code: 'clock', pause: 'clock' }, 'review L5: the wall clock is behind the journal');
  assert.deepEqual(x.auth('dispatch', { now: x.grant.expiresAt }), { ok: false, code: 'expired', pause: 'expired' });
  assert.deepEqual(x.auth('dispatch', { now: x.clock.t + x.grant.limits.wallMinutes * 60_000 }), { ok: false, code: 'wall-time', pause: 'wall-time' });
  x.m.requestStop(x.runId, 'owner');
  assert.deepEqual(x.auth('dispatch'), { ok: false, code: 'stopped' });
  await assert.rejects(setup({ unstoredGrant: true }), /"code":"invalid"/, 'XAIBO-PROD-673 (D-M-14 item 5): the store refuses approval with a grant digest that has no stored grant');
  const y = await setup({ grant: { policyDigest: '9'.repeat(64) } });
  assert.deepEqual(y.auth('dispatch'), { ok: false, code: 'unavailable', pause: 'unavailable' }, 'a stored grant without a valid stored policy never authorizes, and pauses (code review H1)');
  const z = await setup();
  z.s.db.exec('DROP TRIGGER mission_snapshots_no_delete'); // simulated store corruption: the grant lost after approval
  z.s.db.prepare('DELETE FROM mission_snapshots WHERE digest = ?').run(z.grantDigest);
  assert.deepEqual(z.auth('dispatch'), { ok: false, code: 'unavailable', pause: 'unavailable' }, 'XAIBO-PROD-673 review 1: a grant snapshot missing after approval never authorizes');
});

test('authorize: a retry is the attempt row n > 1, needs the retry action and stays within 1 + retries (review M3, M5)', async () => {
  const x = await setup({ grant: { actions: ['dispatch', 'check', 'review'] } });
  const a1 = x.intent();
  assert.equal(x.auth('dispatch', { attemptId: a1 }).ok, true);
  ok(x.m.transitionAttempt({ commandId: cmd(), attemptId: a1, to: 'abandoned', actor: 'service' }));
  const a2 = ok(x.m.recordIntent({ commandId: cmd(), runId: x.runId, taskId: 'T1', principal: 'xaibo-author-1', worktree: 'w2', contractDigest: G })).value.attemptId;
  assert.deepEqual(x.auth('dispatch', { attemptId: a2 }), { ok: false, code: 'action' }, 'a second attempt is a retry');
});

test('spend: the threshold pauses; dispatch reserves one more launch cap; ended launches with unknown spend start a journaled grace that pauses after graceSec and survives restart; running launches never start it (review H4, L8)', async () => {
  const x = await setup();
  const a = x.launched();
  assert.equal(x.auth('dispatch').ok, true, 'a running launch is reserved at its cap, no grace');
  ok(x.m.endAttempt({ commandId: 'end:attempt:' + a, attemptId: a, exit: { code: 0, signal: null }, usage: usage(null) }));
  assert.equal(x.auth('check').ok, true, 'the grace starts at the first observation');
  x.clock.t += (x.grant.limits.graceSec - 1) * 1000;
  assert.equal(x.auth('check').ok, true);
  const again = createMissionStore({ db: x.s.db, writer: new Writer(x.s.db), readOnly: false, now: () => x.clock.t });
  x.clock.t += 2000;
  assert.deepEqual(authorize({ store: again, runId: x.runId, action: 'check', now: x.clock.t, admission: ADMISSION, global: GLOBAL, verify: OKV }), { ok: false, code: 'coverage', pause: 'coverage' }, 'the journaled grace is not reset by a new store');
  const t = await setup();
  const b = t.launched();
  ok(t.m.endAttempt({ commandId: 'end:attempt:' + b, attemptId: b, exit: { code: 0, signal: null }, usage: usage(t.grant.limits.costUsd - 1.5) })); // 8.5 known + (0 + 1) * 2 cap > 10
  assert.deepEqual(t.auth('dispatch'), { ok: false, code: 'reserve' }, 'known + (unpriced + 1) * cap would pass the limit: refused, not paused');
  assert.equal(t.auth('check').ok, true, 'other actions are not refused by the reservation');
  const u = await setup();
  const c = u.launched();
  ok(u.m.endAttempt({ commandId: 'end:attempt:' + c, attemptId: c, exit: { code: 0, signal: null }, usage: usage(u.grant.limits.costUsd) }));
  assert.deepEqual(u.auth('check'), { ok: false, code: 'threshold', pause: 'threshold' });
});

test('loseAuthorityJournal pauses a running run and drops queued intents that are not in flight; from a paused run it still drops (review H5, N2)', async () => {
  const x = await setup({ tasks: ['T1', 'T2', 'T3'] });
  const queued = x.intent('T1');
  const flying = x.intent('T2', 'xaibo-author-2');
  const r = ok(x.m.loseAuthorityJournal({ commandId: 'lost:' + x.runId + ':1', runId: x.runId, reason: 'threshold', inflight: [flying] })).value;
  assert.deepEqual(r, { paused: true, dropped: [queued] });
  assert.equal(runOf(x.m, x.runId)?.pauseReason, 'threshold');
  assert.equal(x.m.attempt(flying)?.state, 'intent', 'an in-flight spawn finishes through its end');
  assert.equal(x.m.recordIntent({ commandId: cmd(), runId: x.runId, taskId: 'T3', principal: 'xaibo-author-1', worktree: 'w3', contractDigest: G }).ok, false, 'a paused run takes no new intent');
  assert.deepEqual(ok(x.m.loseAuthorityJournal({ commandId: 'lost:' + x.runId + ':2', runId: x.runId, reason: 'watchdog', inflight: [] })).value, { paused: false, dropped: [flying] });
  ok(x.m.recordAuthorityLost({ commandId: 'lost-facts:' + x.runId + ':1', runId: x.runId, reason: 'threshold', decidedAt: 10, detectedAt: 5, results: [{ leaseId: 'L1', runId: x.runId, stopped: true, survivors: [] }] }));
  assert.ok(x.m.journal(x.runId).some((e) => e.kind === 'authority-lost'), 'M20 facts are journaled for the report');
});

test('endAttempt records the end and its usage in one transaction, is idempotent by its command id, and parks a stopped task (review H4, N5, N6)', async () => {
  const x = await setup({ tasks: ['T1', 'T2'] });
  const a = x.launched('T1');
  const end = { commandId: 'end:attempt:' + a, attemptId: a, exit: { code: 0, signal: null }, usage: usage(0.5) };
  ok(x.m.endAttempt(end));
  assert.equal(ok(x.m.endAttempt(end)).duplicate, true, 'a replay is done, not a conflict');
  assert.deepEqual([x.m.attempt(a)?.state, x.m.runSpend(x.runId).amountUsd, x.m.runSpend(x.runId).gaps], ['ended', 0.5, []], 'no transient launch-unrecorded');
  const b = x.launched('T2');
  ok(x.m.endAttempt({ commandId: 'end:attempt:' + b, attemptId: b, exit: { code: null, signal: 'SIGKILL' }, usage: usage(0.1, { coverage: 'partial', gaps: ['no-result'] }), stopReason: 'turn-limit' }));
  assert.deepEqual([x.m.task(x.runId, 'T2')?.state, x.m.taskFacts(x.runId).find((f) => f.taskId === 'T2')?.blocked], ['parked', 'turn-limit']);
  assert.equal(x.m.recordUsage({ commandId: cmd(), kind: 'attempt', launchId: b, exit: { code: null, signal: null }, usage: usage(0.1) }).ok, false, 'exit (null, null) only with the restart gap');
});

test('reconcileLaunches: only confirmed runs are reconciled; intents are abandoned, launched attempts end with a restart row, reviews are abandoned, tasks park; unconfirmed runs stay paused as unknown ownership (review H1, M5, N1)', async () => {
  const x = await setup({ tasks: ['T1', 'T2'] });
  const q = x.intent('T1');
  const live = x.launched('T2');
  assert.equal(x.m.reconcileOnStart(), 1, 'boot only pauses');
  assert.equal(x.m.attempt(live)?.state, 'launched', 'boot never ends a launch it cannot confirm');
  ok(x.m.reconcileLaunches({ commandId: 'reconcile:' + x.runId + ':1', confirmedRuns: [], leasesUnavailable: false, activePrincipals: [] }));
  assert.equal(runOf(x.m, x.runId)?.pauseReason, 'unknown-ownership');
  assert.equal(x.m.attempt(live)?.state, 'launched');
  assert.equal(x.m.resumeRun({ commandId: cmd(), runId: x.runId, approval: { approvalId: cmd(), grantDigest: x.grantDigest }, check: () => ({ ok: true }) }).ok, false, 'review M6: no resume while ownership is unknown');
  ok(x.m.reconcileLaunches({ commandId: 'reconcile:' + x.runId + ':2', confirmedRuns: [x.runId], leasesUnavailable: false, activePrincipals: ['xaibo-author-1'] }));
  assert.equal(x.m.attempt(q)?.state, 'abandoned');
  assert.equal(x.m.attempt(live)?.state, 'ended');
  assert.deepEqual(x.m.taskFacts(x.runId).map((f) => [f.taskId, f.blocked]), [['T1', 'restart'], ['T2', 'restart']]);
  const sp = x.m.runSpend(x.runId);
  assert.ok(sp.gaps.includes('restart') && sp.gaps.includes('restart-intent') && sp.unpriced >= 2, JSON.stringify(sp));
  assert.equal(sp.amountUsd, null, 'restart spend is unknown, never zero');
  const y = await setup();
  y.launched('T1');
  y.m.reconcileOnStart();
  ok(y.m.reconcileLaunches({ commandId: 'reconcile:' + y.runId + ':1', confirmedRuns: [y.runId], leasesUnavailable: true, activePrincipals: [] }));
  assert.equal(runOf(y.m, y.runId)?.pauseReason, 'unknown-ownership', 'an unreadable lease journal leaves every run unknown');
});

test('a stopping run is re-latched at reconcile and becomes stopped once confirmed (review L7, carried T10)', async () => {
  const x = await setup();
  x.launched('T1');
  x.m.requestStop(x.runId, 'owner');
  const again = createMissionStore({ db: x.s.db, writer: new Writer(x.s.db), readOnly: false, now: () => x.clock.t });
  again.reconcileOnStart();
  assert.deepEqual(authorize({ store: again, runId: x.runId, action: 'check', now: x.clock.t, admission: ADMISSION, global: GLOBAL, verify: OKV, resume: true }), { ok: false, code: 'stopped' });
  ok(again.reconcileLaunches({ commandId: 'reconcile:' + x.runId + ':1', confirmedRuns: [x.runId], leasesUnavailable: false, activePrincipals: [] }));
  assert.equal(runOf(again, x.runId)?.state, 'stopped');
});

test('resumeRun is one transaction behind authorize: a refusal acknowledges nothing; a resume acknowledges the current gaps only (review N4, M6)', async () => {
  const x = await setup();
  const a = x.launched();
  ok(x.m.endAttempt({ commandId: 'end:attempt:' + a, attemptId: a, exit: { code: 0, signal: null }, usage: usage(null) }));
  x.auth('check');
  x.clock.t += (x.grant.limits.graceSec + 1) * 1000;
  assert.equal(x.auth('check').ok, false);
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'paused', actor: 'service', reason: 'coverage' }));
  assert.equal(x.m.resumeRun({ commandId: cmd(), runId: x.runId, approval: { approvalId: cmd(), grantDigest: x.grantDigest }, check: () => ({ ok: false, code: 'expired' }) }).ok, false);
  assert.equal(x.m.coverageLaunches(x.runId).length, 1, 'nothing was acknowledged by the refused resume');
  ok(x.m.resumeRun({ commandId: cmd(), runId: x.runId, approval: { approvalId: cmd(), grantDigest: x.grantDigest }, check: () => x.auth('check', { resume: true }) })); // code review M1: the real check
  assert.equal(x.auth('check').ok, true, 'the acknowledged gap no longer runs a grace clock');
  assert.equal(x.m.runSpend(x.runId).unpriced, 1, 'acknowledgment never turns unknown spend into zero');
});

test('ceiling resumeAcknowledged: a resume acknowledges the first 64 coverage gaps; the rest keep their grace clocks until a later resume (D-M-33 item 5)', async () => {
  const x = await setup();
  const ins = x.s.db.prepare("INSERT INTO mission_journal (command_id, request_digest, run_id, at, kind, subject, actor, result) VALUES (?, ?, ?, ?, 'restart-intent', ?, 'service', 'null')");
  for (let i = 0; i <= CEILINGS.resumeAcknowledged.max; i++) ins.run('ri-' + i, 'd'.repeat(64), x.runId, x.clock.t, 'intent-' + i);
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'paused', actor: 'service', reason: 'coverage' }));
  const r = ok(x.m.resumeRun({ commandId: cmd(), runId: x.runId, approval: { approvalId: cmd(), grantDigest: x.grantDigest }, check: () => ({ ok: true }) }));
  assert.equal(r.value.length, CEILINGS.resumeAcknowledged.max);
  assert.equal(x.m.coverageLaunches(x.runId).length, 1, 'the one past the ceiling keeps its grace clock');
});

test('V1M-T17f4a (code review 2): a coverage gap counts once even when two journal facts name it', async () => {
  const x = await setup();
  const ins = x.s.db.prepare("INSERT INTO mission_journal (command_id, request_digest, run_id, at, kind, subject, actor, result) VALUES (?, ?, ?, ?, 'restart-intent', ?, 'service', 'null')");
  ins.run('dup-1', 'd'.repeat(64), x.runId, x.clock.t, 'intent-same');
  ins.run('dup-2', 'd'.repeat(64), x.runId, x.clock.t, 'intent-same');
  assert.deepEqual(x.m.coverageLaunches(x.runId), ['intent-same']);
});

test('code review M2/H2/L5: the attempt must match the grant (principal, author contract); spawned intents found at restart keep unknown spend; a newer-schema run never blocks reconcile', async () => {
  const x = await setup({ tasks: ['T1', 'T2'] });
  if (x.m.task(x.runId, 'T1')?.state !== 'ready') ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T1', to: 'ready', actor: 'service' }));
  ok(x.m.claim({ commandId: cmd(), runId: x.runId, taskId: 'T1', paths: ['src/T1.ts'] }));
  const other = ok(x.m.recordIntent({ commandId: cmd(), runId: x.runId, taskId: 'T1', principal: 'xaibo-author-1', worktree: 'wx', contractDigest: 'b'.repeat(64) })).value.attemptId;
  assert.deepEqual(x.auth('dispatch', { attemptId: other }), { ok: false, code: 'grant-mismatch', pause: 'grant-mismatch' }, 'another author contract than approved');
  const y = await setup();
  const stranger = y.intent('T1', 'xaibo-author-9');
  assert.deepEqual(y.auth('dispatch', { attemptId: stranger }), { ok: false, code: 'grant-mismatch', pause: 'grant-mismatch' }, 'a principal the grant does not name');
  y.m.reconcileOnStart();
  ok(y.m.reconcileLaunches({ commandId: 'reconcile:' + y.runId + ':1', confirmedRuns: [y.runId], leasesUnavailable: false, activePrincipals: [], spawned: [stranger] }));
  assert.ok(y.m.runSpend(y.runId).gaps.includes('restart-intent'), 'a spawn whose launch was never recorded is unknown spend');
  const z = await setup();
  z.s.db.prepare('UPDATE mission_runs SET schema_version = 99 WHERE id = ?').run(z.runId);
  ok(z.m.reconcileLaunches({ commandId: 'reconcile:z:1', confirmedRuns: [], leasesUnavailable: false, activePrincipals: [] }));
});

// Gate M round 1 (XAIBO-PROD-682, Codex d1): the watchdog's cheap check sees a policy change too (FR-62: it takes effect immediately)
test('GM-3 d1: the cheap watchdog check refuses policy-changed when the owner tightens the policy during a launch', async () => {
  const x = await setup();
  assert.equal(x.auth('dispatch', { cheap: true }).ok, true, 'control: unchanged policy');
  assert.deepEqual(x.auth('dispatch', { cheap: true, global: { ...GLOBAL, costUsd: 5 } }), { ok: false, code: 'policy-changed', pause: 'policy-changed' });
});
