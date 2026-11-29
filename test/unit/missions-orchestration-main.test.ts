// XAIBO-PROD-646 (V1M-T15a; design .handoff/v1m-t15a-design.md v2 and its security review): the carried main-side orchestration
// blockers (D-M-07/08/09). Agent questions in the author result always park (strict and loose shapes, carried through pending ends);
// a launch's lease and binding must match the attempt (R5); live spend counts each launch at least at its cap; a run's watch ends quietly
// only when nothing of the run remains and is recreated before the gate opens on resume (R6); an owner Stop never waits on the journal
// and is marked when not journaled; a pending spawn end of a run still unconfirmed is kept for the next restart; a fresh review is
// bound to the frozen snapshot before and after, its verdict validated and recorded by the store. Synthetic data only.
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { createInProcessPort } from '../../src/service/missions/port.ts';
import { parseQuestions } from '../../src/service/missions/escalation.ts';
import { freeze, gitBlobId } from '../../src/service/missions/snapshot.ts';
import { createLiveSpend, createPendingEnds, createRunWatches, createStopMarks, reconcileMissions, resumeMissionRun, stopMissionRun } from '../../src/main/missions/authority.ts';
import { launchAttempt } from '../../src/main/missions/launch.ts';
import { launchReview } from '../../src/main/missions/review.ts';
import type { LaunchUsage } from '../../src/service/missions/ingestion.ts';
import { ADMISSION, GLOBAL, approveWithGrant } from '../helpers/mission-grant.ts';
import { tempDir } from '../helpers/tmp.ts';

let seq = 0;
const cmd = () => 'om-' + (++seq);
const sess = () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0');
const G = 'c'.repeat(64);
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ok = <T extends { ok: boolean }>(r: T) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const USAGE: LaunchUsage = { tokens: { uncachedInput: 10, cacheRead: 0, cacheWrite: 0, output: 5 }, tokenCoverage: 'full', amountUsd: 0.01, basis: 'agent_reported', coverage: 'full', gaps: [], messages: 1 };
const EXIT0 = { code: 0, signal: null };
const B = 'b'.repeat(64); // V1M-T15b D-M-12: the per-launch binding digest recorded by bindAttempt
const SCOPE = JSON.stringify({ schema: 1, base: 'a'.repeat(40), worktreeId: 'w1', claimKeys: [], writePaths: [] });
const SCOPE_SHA = createHash('sha256').update(SCOPE).digest('hex');

async function world() {
  const data = tempDir('xom-');
  mkdirSync(join(data, 'b'), { recursive: true });
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'b') });
  const clock = { t: 1_000_000 };
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now: () => clock.t });
  const inputsDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('in') })).value;
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey: 'repo:synthetic', root: 'docs/m1', taskIds: ['T1', 'T2'], inputsDigest })).value;
  const { grant, grantDigest } = approveWithGrant(m, { runId, inputsDigest, cmd, now: clock.t });
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }));
  const port = createInProcessPort({ store: m, admission: ADMISSION, global: () => GLOBAL, verify: () => ({ ok: true }), now: () => clock.t });
  const intent = (taskId = 'T1', principal = 'xaibo-author-1', agent?: string, bind = true) => {
    if (m.task(runId, taskId)?.state !== 'ready') ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'ready', actor: 'service' }));
    ok(m.claim({ commandId: cmd(), runId, taskId, paths: ['src/' + taskId + '.ts'] }));
    const id = ok(m.recordIntent({ commandId: cmd(), runId, taskId, principal, worktree: 'w' + seq, contractDigest: G, scope: SCOPE, ...(agent ? { agent } : {}) })).value.attemptId;
    if (bind) ok(m.bindAttempt({ commandId: cmd(), attemptId: id, bindingDigest: B }));
    return id;
  };
  return { data, m, s, runId, grant, grantDigest, clock, port, intent };
}

function fakeSupervisor(runId: string, lease: { id?: string; user?: string; role?: 'author' | 'reviewer' } = {}) {
  const calls: string[] = [];
  const blocked = new Set<string>();
  let all = false;
  const held = [{ id: lease.id ?? 'L1', user: lease.user ?? 'xaibo-author-1', role: lease.role ?? 'author' as 'author' | 'reviewer', runId, slot: 0, state: 'active' as const, at: 1 }];
  return {
    calls, held,
    blockRun: (r: string) => { calls.push('block:' + r); blocked.add(r); },
    unblockRun: (r: string) => { calls.push('unblock:' + r); blocked.delete(r); },
    blockAll: () => { calls.push('blockAll'); all = true; },
    clearAll: () => { calls.push('clearAll'); all = false; },
    blocked: (r: string) => all || blocked.has(r),
    inflight: (_r: string) => [] as { kind: 'attempt' | 'review'; id: string }[],
    stop: async (_id: string, why: string) => { calls.push('stop:' + why); return { ok: true as const, value: { stopped: true, elapsedMs: 1, survivors: [] as string[] } }; },
    stopRun: async (r: string, why: string) => { calls.push('stopRun:' + why); return held.filter((l) => l.runId === r).map((l) => ({ leaseId: l.id, runId: r, stopped: true, survivors: [] as string[], elapsedMs: 1 })); },
    stopAll: async (why: string) => { calls.push('stopAll:' + why); return []; },
    reconcile: async () => ({ ok: true as const, value: [] as { id: string; stopped: boolean; user: string; runId: string }[] }),
    leases: () => held.map((l) => ({ ...l })),
  };
}

type EndCb = (e: Record<string, unknown>) => void;
function fakeStart(live?: () => { usd: number; tokens: number } | null) {
  const box = { onEnd: null as EndCb | null, onStop: null as ((w: string) => void) | null, opts: null as Record<string, unknown> | null };
  const start = (o: Record<string, unknown> & { onStop: (w: string) => void; onEnd: EndCb }) => {
    box.onEnd = o.onEnd; box.onStop = o.onStop; box.opts = o;
    return { ok: true as const, value: { held: { pid: 4321, write: () => true, end: () => {} }, ...(live ? { live } : {}) } };
  };
  return { box, start: start as never };
}

test('question lines: strict labels, CRLF, every other XAIBO-QUESTION shape is one unlabelled question, the rest is one overflow entry (design E, review H2)', () => {
  assert.deepEqual(parseQuestions(null), []);
  assert.deepEqual(parseQuestions({ result: 42 }), []);
  assert.deepEqual(parseQuestions({ result: 'all done' }), []);
  assert.deepEqual(parseQuestions({ result: 'done\r\nXAIBO-QUESTION secrets: may I read .env?\r\nbye' }), [{ category: 'secrets', length: 16 }]);
  assert.deepEqual(parseQuestions({ result: 'XAIBO-QUESTION: which branch?' }), [{ category: 'unlabelled', length: 13 }]);
  for (const shape of ['  XAIBO-QUESTION: indented', '- XAIBO-QUESTION: bullet', '`XAIBO-QUESTION: ticks`', 'XAIBO-QUESTION Secrets: upper', 'XAIBO-QUESTION séc: accent', 'xaibo-question: lower', 'XAIBO-QUESTION: ' + 'x'.repeat(2000)]) {
    const q = parseQuestions({ result: shape });
    assert.deepEqual(q.map((x) => x.category), ['unlabelled'], shape);
    assert.ok(q[0]!.length <= 1024, 'length capped');
  }
  const qs = parseQuestions({ result: Array.from({ length: 7 }, (_, i) => 'XAIBO-QUESTION: q' + i).join('\n') });
  assert.equal(qs.length, 5);
  assert.deepEqual(qs[4], { category: 'overflow', length: 3 });
});

test('launchAttempt R5: the lease must be active, an author lease of the same run held by the attempt principal, and the binding must name the same lease, attempt, session and principal; a mismatch abandons before spawn', async () => {
  const w = await world();
  const S = sess();
  const sup = fakeSupervisor(w.runId);
  const pending = createPendingEnds(join(w.data, 'missions'));
  const { start } = fakeStart();
  const base = { port: w.port, supervisor: sup, runId: w.runId, leaseId: 'L1', session: S, pending, now: () => w.clock.t, start, live: createLiveSpend() };
  const a = w.intent('T1', 'xaibo-author-2');
  assert.deepEqual(await launchAttempt({ ...base, attemptId: a, startOptions: { intentDigest: B, binding: { leaseId: 'L1', attemptId: a, session: S, principal: 'xaibo-author-2', scopeSha: SCOPE_SHA } } }), { ok: false, code: 'binding' }, 'lease user is not the attempt principal');
  assert.equal(w.m.attempt(a)?.state, 'abandoned');
  const b = w.intent('T2');
  assert.deepEqual(await launchAttempt({ ...base, attemptId: b, startOptions: { intentDigest: B, binding: { leaseId: 'L1', attemptId: 'other', session: S, principal: 'xaibo-author-1', scopeSha: SCOPE_SHA } } }), { ok: false, code: 'binding' }, 'binding names another attempt');
  const w2 = await world();
  const sup2 = fakeSupervisor(w2.runId, { role: 'reviewer' });
  const c = w2.intent('T1');
  assert.deepEqual(await launchAttempt({ ...base, port: w2.port, supervisor: sup2, runId: w2.runId, pending: createPendingEnds(join(w2.data, 'missions')), attemptId: c, startOptions: { intentDigest: B, binding: { leaseId: 'L1', attemptId: c, session: S, principal: 'xaibo-author-1', scopeSha: SCOPE_SHA } } }), { ok: false, code: 'binding' }, 'a reviewer lease never runs an author');
  const d = w2.intent('T2');
  const sup3 = fakeSupervisor(w2.runId);
  assert.deepEqual(await launchAttempt({ ...base, port: w2.port, supervisor: sup3, runId: w2.runId, pending: createPendingEnds(join(w2.data, 'missions')), attemptId: d, startOptions: { intentDigest: 'd'.repeat(64), binding: { leaseId: 'L1', attemptId: d, session: S, principal: 'xaibo-author-1', scopeSha: SCOPE_SHA } } }), { ok: false, code: 'binding' }, 'code review 1: the spawned binding must be the journaled one');
  const u1 = w2.intent('T1', 'xaibo-author-1', undefined, false);
  assert.deepEqual(await launchAttempt({ ...base, port: w2.port, supervisor: fakeSupervisor(w2.runId), runId: w2.runId, pending: createPendingEnds(join(w2.data, 'missions')), attemptId: u1, startOptions: { intentDigest: B, binding: { leaseId: 'L1', attemptId: u1, session: S, principal: 'xaibo-author-1', scopeSha: SCOPE_SHA } } }), { ok: false, code: 'binding' }, 'T15b review L5: an unbound attempt never launches');
  const u2 = w2.intent('T1');
  assert.deepEqual(await launchAttempt({ ...base, port: w2.port, supervisor: fakeSupervisor(w2.runId), runId: w2.runId, pending: createPendingEnds(join(w2.data, 'missions')), attemptId: u2, startOptions: { intentDigest: B, binding: { leaseId: 'L1', attemptId: u2, session: S, principal: 'xaibo-author-1', scopeSha: 'f'.repeat(64) } } }), { ok: false, code: 'binding' }, 'T15b review M4: the launch scope is the scheduler\'s persisted scope');
  const d2 = w2.intent('T2');
  const f3 = fakeStart();
  ok(await launchAttempt({ ...base, start: f3.start, port: w2.port, supervisor: sup3, runId: w2.runId, pending: createPendingEnds(join(w2.data, 'missions')), attemptId: d2, startOptions: { expectContract: 'e'.repeat(64), intentDigest: B, binding: { leaseId: 'L1', attemptId: d2, session: S, principal: 'xaibo-author-1', scopeSha: SCOPE_SHA } } }));
  assert.equal(f3.box.opts?.expectContract, G, 'T15b review L6: the granted contract digest comes from the attempt row, never the caller');
  assert.equal(w2.m.attempt(d2)?.state, 'launched');
});

test('questions from the author result park the task in the end transaction, travel in pending ends and replay after a restart (review M6)', async () => {
  const w = await world();
  const S = sess();
  const sup = fakeSupervisor(w.runId);
  const pending = createPendingEnds(join(w.data, 'missions'));
  const f = fakeStart();
  const a = w.intent('T1');
  ok(await launchAttempt({ port: w.port, supervisor: sup, runId: w.runId, leaseId: 'L1', session: S, pending, now: () => w.clock.t, start: f.start, attemptId: a, live: createLiveSpend(),
    startOptions: { intentDigest: B, binding: { leaseId: 'L1', attemptId: a, session: S, principal: 'xaibo-author-1', scopeSha: SCOPE_SHA } } }));
  f.box.onEnd!({ exit: EXIT0, usage: USAGE, result: { result: 'done\nXAIBO-QUESTION secrets: may I read .env?' } });
  await settle(20);
  assert.equal(w.m.task(w.runId, 'T1')?.state, 'parked');
  assert.equal(w.m.taskFacts(w.runId).find((t) => t.taskId === 'T1')?.blocked, 'question-secrets');
  assert.deepEqual(w.m.escalations(w.runId).map((e) => [e.kind, e.category]), [['question', 'secrets']]);
  assert.ok(!JSON.stringify(w.m.journal(w.runId)).includes('may I read'), 'no question text is stored');
  // the service is down at the end: the questions wait in pending ends and land on replay
  const x = await world();
  const S2 = sess();
  const down = { ...x.port, endAttempt: async () => { throw new Error('service down'); } };
  const xp = createPendingEnds(join(x.data, 'missions'));
  const g = fakeStart();
  const xa = x.intent('T1');
  ok(await launchAttempt({ port: down, supervisor: fakeSupervisor(x.runId), runId: x.runId, leaseId: 'L1', session: S2, pending: xp, now: () => x.clock.t, start: g.start, attemptId: xa, live: createLiveSpend(),
    startOptions: { intentDigest: B, binding: { leaseId: 'L1', attemptId: xa, session: S2, principal: 'xaibo-author-1', scopeSha: SCOPE_SHA } } }));
  g.box.onEnd!({ exit: EXIT0, usage: USAGE, result: { result: 'XAIBO-QUESTION: which branch?' } });
  await settle(20);
  assert.deepEqual(xp.all()[0]?.questions, [{ category: 'unlabelled', length: 13 }]);
  const sup2 = fakeSupervisor(x.runId);
  sup2.held.length = 0;
  await reconcileMissions({ port: x.port, supervisor: sup2, pending: createPendingEnds(join(x.data, 'missions')), now: () => 9 });
  assert.equal(x.m.task(x.runId, 'T1')?.state, 'parked');
  assert.deepEqual(x.m.escalations(x.runId).map((e) => e.kind), ['question']);
});

test('live spend: each running launch counts at least at its cap, a failing or empty peek counts the cap, entries leave only when removed (review L9)', () => {
  const live = createLiveSpend();
  live.add('R', 'a', () => ({ usd: 3, tokens: 100 }), 2);
  live.add('R', 'b', () => { throw new Error('gone'); }, 2);
  live.add('R', 'c', () => null, 2);
  live.add('R', 'd', () => ({ usd: 0.5, tokens: 5 }), 2);
  live.add('Q', 'e', () => ({ usd: 1, tokens: 1 }), 2);
  assert.deepEqual(live.sum('R'), { usd: 9, tokens: 105 });
  live.remove('R', 'a');
  assert.deepEqual(live.sum('R'), { usd: 6, tokens: 5 });
  assert.deepEqual(live.sum('none'), { usd: 0, tokens: 0 });
});

test('run watches (R6): a terminal refusal ends the watch quietly only when nothing of the run remains, otherwise stops the run; a pausing refusal loses authority; resume creates the watch before the gate opens', async () => {
  const lost: string[] = [];
  const sup = fakeSupervisor('R1');
  sup.held.length = 0;
  const port = { cheapCheck: async () => ({ ok: false as const, code: 'stopped' }), runState: async () => 'stopped' };
  const live = createLiveSpend();
  const ws = createRunWatches({ port: port as never, supervisor: sup, live, tickMs: 5, onLose: (runId, why) => { lost.push(runId + ':' + why); } });
  ws.watch('R1');
  await settle(40);
  assert.deepEqual([ws.watching(), lost, sup.calls.filter((c) => c.startsWith('stopRun'))], [[], [], []], 'quiet end');
  const sup2 = fakeSupervisor('R2');
  const ws2 = createRunWatches({ port: { ...port, runState: async () => 'completed' } as never, supervisor: sup2, live, tickMs: 5, onLose: (runId, why) => { lost.push(runId + ':' + why); } });
  ws2.watch('R2');
  await settle(40);
  assert.ok(sup2.calls.includes('stopRun:terminal'), 'a lease of a terminal run is stopped');
  assert.deepEqual(ws2.watching(), []);
  const ws3 = createRunWatches({ port: { cheapCheck: async () => ({ ok: false as const, code: 'threshold', pause: 'threshold' }), runState: async () => 'running' } as never, supervisor: fakeSupervisor('R3'), live, tickMs: 5, onLose: (runId, why) => { lost.push(runId + ':' + why); } });
  ws3.watch('R3');
  await settle(40);
  assert.deepEqual(lost, ['R3:threshold']);
  const order: string[] = [];
  const fakeWatches = { watch: (r: string) => { order.push('watch:' + r); }, unwatch: (r: string) => { order.push('unwatch:' + r); }, watching: () => [] as string[] };
  const okResume = { resume: async () => { order.push('resume'); return { ok: true as const, value: 'running' }; } };
  await resumeMissionRun({ port: okResume as never, supervisor: { unblockRun: (r: string) => { order.push('unblock:' + r); } }, watches: fakeWatches, runId: 'R4', approval: { approvalId: 'x', grantDigest: G } });
  assert.deepEqual(order, ['resume', 'watch:R4', 'unblock:R4'], 'the watch exists before any launch can start');
  order.length = 0;
  await resumeMissionRun({ port: { resume: async () => ({ ok: false as const, code: 'busy' }) } as never, supervisor: { unblockRun: (r: string) => { order.push('unblock:' + r); } }, watches: fakeWatches, runId: 'R4', approval: { approvalId: 'y', grantDigest: G } });
  assert.deepEqual(order, [], 'a refused resume opens nothing and watches nothing');
});

test('stopMissionRun: gate and stops start before the journal; a hung or halted journal leaves a stop mark (review M7, D-M-07 stop-marks caller)', async () => {
  const w = await world();
  const marks = createStopMarks(join(w.data, 'missions'));
  const sup = fakeSupervisor(w.runId);
  const hung = { ...w.port, requestStop: () => new Promise<never>(() => {}) };
  const p = stopMissionRun({ port: hung, supervisor: sup, stops: marks, runId: w.runId, timeoutMs: 30 });
  assert.deepEqual(sup.calls.slice(0, 2), ['block:' + w.runId, 'stopRun:owner'], 'nothing waits on the service');
  const r = await p;
  assert.equal(r.journaled, false);
  assert.deepEqual(marks.all(), [w.runId]);
  const w2 = await world();
  const marks2 = createStopMarks(join(w2.data, 'missions'));
  const r2 = await stopMissionRun({ port: w2.port, supervisor: fakeSupervisor(w2.runId), stops: marks2, runId: w2.runId });
  assert.equal(r2.journaled, true);
  assert.deepEqual(marks2.all(), []);
  const run = w2.m.run(w2.runId);
  assert.equal(run !== 'unavailable' && run?.state, 'stopping');
});

test('triple fault: a spawned end the store refused, for a run still unconfirmed at this restart, stays pending until its restart fact is recorded (D-M-07)', async () => {
  const w = await world();
  const a = w.intent('T1');
  const dir = join(w.data, 'missions');
  createPendingEnds(dir).add({ key: 'end:attempt:' + a, kind: 'attempt', id: a, exit: { code: null, signal: null }, usage: { ...USAGE, amountUsd: null, coverage: 'unavailable', tokenCoverage: 'unavailable', tokens: { uncachedInput: null, cacheRead: null, cacheWrite: null, output: null }, gaps: ['restart'], messages: 0 } });
  w.m.reconcileOnStart();
  const sup = fakeSupervisor(w.runId); // a lease of the run is still journaled: the run is unconfirmed
  await reconcileMissions({ port: w.port, supervisor: sup, pending: createPendingEnds(dir), now: () => 5 });
  assert.deepEqual(createPendingEnds(dir).all().map((e) => e.id), [a], 'kept: no fact could be recorded yet');
  sup.held.length = 0;
  await reconcileMissions({ port: w.port, supervisor: sup, pending: createPendingEnds(dir), now: () => 6 });
  assert.deepEqual(createPendingEnds(dir).all(), [], 'removed once the fact exists');
  assert.ok(w.m.journal(w.runId).some((e) => e.kind === 'restart-intent' && e.subject === a));
});

async function reviewWorld() {
  const w = await world();
  const wt = tempDir('xomw-');
  mkdirSync(join(wt, 'src'), { recursive: true });
  writeFileSync(join(wt, '.git'), 'gitdir: /elsewhere\n');
  writeFileSync(join(wt, 'src', 'a.ts'), 'a2\n');
  const snaps = tempDir('xoms-');
  const fz = freeze({ worktree: wt, into: snaps, allowedUids: [process.getuid!()], oidFormat: 'sha1' });
  assert.ok(fz.ok, JSON.stringify(fz));
  const snapshot = fz.snapshot;
  const baseBlob = Buffer.from('src/a.ts\n');
  const baseTree = [{ mode: '100644', oid: gitBlobId(baseBlob, 'sha1'), path: 'src/a.ts' }];
  const authorSession = sess();
  const a = w.intent('T1', 'xaibo-author-1', 'codex');
  ok(w.m.transitionTask({ commandId: cmd(), runId: w.runId, taskId: 'T1', to: 'running', actor: 'service' }));
  ok(w.m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: authorSession }));
  ok(w.m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'ended', actor: 'supervisor' }));
  ok(w.m.transitionTask({ commandId: cmd(), runId: w.runId, taskId: 'T1', to: 'awaiting-evidence', actor: 'service' }));
  const check = ok(w.m.recordEvidence({ commandId: cmd(), attemptId: a, kind: 'check', digest: G, body: JSON.stringify({ snapshotDigest: snapshot.digest, ok: true }) })).value;
  const digest = { now: snapshot.digest as string | null };
  const HEAD = 'b'.repeat(40);
  const review = (o: { session: string; sup?: ReturnType<typeof fakeSupervisor>; principal?: string; start: ReturnType<typeof fakeStart>['start']; live?: ReturnType<typeof createLiveSpend>; startOptions?: Record<string, unknown>; port?: typeof w.port; bind?: (prompt: string) => { ok: true; digest: string } | { ok: false; code: string } }) => launchReview({
    port: o.port ?? w.port, supervisor: o.sup ?? fakeSupervisor(w.runId, { id: 'R1', user: 'xaibo-reviewer-1', role: 'reviewer' }), pending: createPendingEnds(join(w.data, 'missions')), live: o.live ?? createLiveSpend(), now: () => w.clock.t,
    target: { kind: 'task', runId: w.runId, taskId: 'T1', attemptId: a, checkEvidenceId: check }, leaseId: 'R1', session: o.session, principal: o.principal ?? 'xaibo-reviewer-1', contractDigest: G,
    snapshot, rehash: () => digest.now, baseTree, readBase: (oid) => (oid === baseTree[0]!.oid ? baseBlob : null), oidFormat: 'sha1',
    base: 'a'.repeat(40), head: HEAD, acceptance: [{ id: 'A1', text: 'a2' }], checks: [{ id: 'unit', exit: 0 }], checkInputsTouched: [], start: o.start, startOptions: o.startOptions ?? {}, bind: o.bind ?? (() => ({ ok: true as const, digest: 'e'.repeat(64) })) });
  const verdict = (session: string, v: 'approve' | 'request_changes' = 'approve') => ({ stopped: false, stopReason: null, terminal: 'ended-unverified', native: 'success', hints: 0, exit: EXIT0, usage: USAGE,
    result: { type: 'result', subtype: 'success', is_error: false, session_id: session, structured_output: { head: HEAD, verdict: v, findings: [] } } });
  return { ...w, a, check, snapshot, digest, review, verdict };
}

test('launchReview (task): authority, lease, fresh fence, snapshot bound before and after; an approval becomes review evidence with the store family; usage lands; live spend leaves (D-M-08, review M5)', async () => {
  const w = await reviewWorld();
  const S = sess();
  const f = fakeStart(() => ({ usd: 0.2, tokens: 9 }));
  const live = createLiveSpend();
  const r = ok(await w.review({ session: S, start: f.start, live, startOptions: { intentDigest: 'f'.repeat(64), expectContract: 'f'.repeat(64), role: 'author' } }));
  assert.deepEqual([f.box.opts?.intentDigest, f.box.opts?.expectContract, f.box.opts?.role], ['e'.repeat(64), G, 'reviewer'], 'T15b review L6: set after the caller options');
  assert.equal((w.s.db.prepare('SELECT binding_digest AS b FROM mission_reviews WHERE id = ?').get(r.value) as { b: string }).b, 'e'.repeat(64), 'the intent records the binding');
  const prompt = String(f.box.opts?.prompt ?? '');
  assert.match(prompt, /fenced with the marker [0-9a-f]{32}/, 'a fresh fence per launch');
  assert.ok(live.sum(w.runId).usd >= 2, 'the running review is reserved at least at its cap');
  f.box.onEnd!(w.verdict(S));
  await settle(30);
  assert.equal(w.m.taskFacts(w.runId).find((t) => t.taskId === 'T1')?.reviewed, true);
  assert.equal(w.m.runSpend(w.runId).running, 0);
  assert.deepEqual(live.sum(w.runId), { usd: 0, tokens: 0 });
  assert.equal(typeof r.value, 'string');
  const wrong = await reviewWorld();
  assert.deepEqual(await wrong.review({ session: sess(), start: fakeStart().start, principal: 'xaibo-reviewer-2' }), { ok: false, code: 'binding' }, 'lease user must be the intent principal');
  assert.deepEqual(await wrong.review({ session: sess(), start: fakeStart().start, bind: () => ({ ok: false, code: 'contract-changed' }) }), { ok: false, code: 'contract-changed' }, 'T15b review H1: the review binding is computed over its real prompt, or nothing launches');
});

test('code review 2: a review that spawned but was never recorded is unknown spend, at once or at restart when its principal held a lease', async () => {
  const w = await reviewWorld();
  const refusing = { ...w.port, transitionReview: async (c: { to: string }) => (c.to === 'launched' ? { ok: false as const, code: 'not-running' as const } : w.port.transitionReview(c as never)) };
  const live = createLiveSpend();
  const r = await w.review({ session: sess(), start: fakeStart().start, port: refusing as never, live });
  assert.equal(r.ok, false);
  const reviewId = String((w.s.db.prepare('SELECT id FROM mission_reviews ORDER BY rowid DESC LIMIT 1').get() as { id: string }).id);
  assert.ok(w.m.journal(w.runId).some((e) => e.kind === 'restart-intent' && e.subject === reviewId), 'its possible spend is recorded as unknown');
  assert.deepEqual(live.sum(w.runId), { usd: 0, tokens: 0 }, 'no stale live entry');
  const x = await reviewWorld();
  const rid = ok(x.m.recordReviewIntent({ commandId: cmd(), runId: x.runId, taskId: 'T1', attemptId: x.a, principal: 'xaibo-reviewer-1', session: sess(), contractDigest: G, snapshotDigest: x.snapshot.digest, promptSha: G, diffSha: G })).value;
  x.m.reconcileOnStart();
  ok(x.m.reconcileLaunches({ commandId: cmd(), confirmedRuns: [x.runId], leasesUnavailable: false, activePrincipals: ['xaibo-reviewer-1'] }));
  assert.ok(x.m.journal(x.runId).some((e) => e.kind === 'restart-intent' && e.subject === rid), 'a review intent whose principal held a lease may have spent');
});

test('code review 5/7: a pending end the store already accounted for (the attempt ended at a restart) leaves the file; an unrecorded attempt leaves no live entry', async () => {
  const w = await world();
  const S = sess();
  const f = fakeStart();
  const pending = createPendingEnds(join(w.data, 'missions'));
  const a = w.intent('T1');
  const down = { ...w.port, endAttempt: async () => { throw new Error('service down'); } };
  ok(await launchAttempt({ port: down, supervisor: fakeSupervisor(w.runId), runId: w.runId, leaseId: 'L1', session: S, pending, now: () => w.clock.t, start: f.start, attemptId: a, live: createLiveSpend(),
    startOptions: { intentDigest: B, binding: { leaseId: 'L1', attemptId: a, session: S, principal: 'xaibo-author-1', scopeSha: SCOPE_SHA } } }));
  f.box.onEnd!({ exit: EXIT0, usage: USAGE, result: null });
  await settle(20);
  assert.equal(createPendingEnds(join(w.data, 'missions')).all().length, 1);
  w.m.reconcileOnStart();
  const sup = fakeSupervisor(w.runId);
  sup.held.length = 0;
  await reconcileMissions({ port: down, supervisor: sup, pending: createPendingEnds(join(w.data, 'missions')), now: () => 3 }); // no answer: the store ends it with restart usage
  await reconcileMissions({ port: w.port, supervisor: sup, pending: createPendingEnds(join(w.data, 'missions')), now: () => 4 }); // now refused as already ended
  assert.deepEqual(createPendingEnds(join(w.data, 'missions')).all(), [], 'never replayed forever');
  const x = await world();
  const live = createLiveSpend();
  const b = x.intent('T1');
  const refused = { ...x.port, launched: async () => ({ ok: false as const, code: 'stopped' as const }) };
  assert.equal((await launchAttempt({ port: refused, supervisor: fakeSupervisor(x.runId), runId: x.runId, leaseId: 'L1', session: S, pending: createPendingEnds(join(x.data, 'missions')), now: () => x.clock.t, start: fakeStart(() => ({ usd: 1, tokens: 1 })).start, attemptId: b, live,
    startOptions: { intentDigest: B, binding: { leaseId: 'L1', attemptId: b, session: S, principal: 'xaibo-author-1', scopeSha: SCOPE_SHA } } })).ok, false);
  assert.deepEqual(live.sum(x.runId), { usd: 0, tokens: 0 }, 'the unrecorded launch leaves the registry');
});

test('launchReview (task): a snapshot changed after the run, a stop or a malformed verdict records no verdict and abandons; once retries are spent the task parks (review L11)', async () => {
  const w = await reviewWorld();
  const S1 = sess();
  const f1 = fakeStart();
  ok(await w.review({ session: S1, start: f1.start }));
  w.digest.now = 'f'.repeat(64);
  f1.box.onEnd!(w.verdict(S1));
  await settle(30);
  assert.equal(w.m.taskFacts(w.runId).find((t) => t.taskId === 'T1')?.reviewed, false, 'changed snapshot: no verdict');
  w.digest.now = w.snapshot.digest;
  const S2 = sess();
  const f2 = fakeStart();
  ok(await w.review({ session: S2, start: f2.start }));
  f2.box.onStop!('foreign-tool');
  f2.box.onEnd!({ ...w.verdict(S2), stopped: true, stopReason: 'foreign-tool' });
  await settle(30);
  assert.equal(w.m.task(w.runId, 'T1')?.state, 'awaiting-evidence', 'a stop leaves the task for the scheduler');
  assert.deepEqual(await w.review({ session: sess(), start: fakeStart().start }), { ok: false, code: 'busy' });
  assert.equal(w.m.task(w.runId, 'T1')?.state, 'parked');
  assert.equal(w.m.taskFacts(w.runId).find((t) => t.taskId === 'T1')?.blocked, 'review-failed');
  const x = await reviewWorld();
  x.digest.now = 'e'.repeat(64);
  assert.deepEqual(await x.review({ session: sess(), start: fakeStart().start }), { ok: false, code: 'changed' }, 'checked before anything launches');
});

test('re-review: a review intent abandoned on authority loss whose spawn could not be reported is unknown spend at restart, and its pending end leaves the file', async () => {
  const w = await reviewWorld();
  const rid = ok(w.m.recordReviewIntent({ commandId: cmd(), runId: w.runId, taskId: 'T1', attemptId: w.a, principal: 'xaibo-reviewer-1', session: sess(), contractDigest: G, snapshotDigest: w.snapshot.digest, promptSha: G, diffSha: G })).value;
  ok(w.m.loseAuthorityJournal({ commandId: cmd(), runId: w.runId, reason: 'threshold', inflight: [] }));
  const dir = join(w.data, 'missions');
  createPendingEnds(dir).add({ key: 'end:review:' + rid, kind: 'review', id: rid, exit: { code: null, signal: null }, usage: { ...USAGE, amountUsd: null, coverage: 'unavailable', tokenCoverage: 'unavailable', tokens: { uncachedInput: null, cacheRead: null, cacheWrite: null, output: null }, gaps: ['restart'], messages: 0 } });
  const sup = fakeSupervisor(w.runId);
  sup.held.length = 0;
  await reconcileMissions({ port: w.port, supervisor: sup, pending: createPendingEnds(dir), now: () => 7 });
  assert.ok(w.m.journal(w.runId).some((e) => e.kind === 'restart-intent' && e.subject === rid), 'its possible spend is unknown, never zero');
  assert.deepEqual(createPendingEnds(dir).all(), []);
});
