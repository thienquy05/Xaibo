// XAIBO-PROD-642 (V1M-T11; design .handoff/v1m-t11-design.md v3 and its security reviews): the main side of authority. Losing
// authority closes the run gate first, starts every stop, journals best effort and then reports the M20 facts; the watchdog fails
// closed; Quit pauses; a service exit stops everything; restart replays pending ends before reconciling; a launch needs a fresh intent
// and current authority, records its launch and its end through the port, and parks on a limit. The port runs in-process here (the
// authenticated IPC transport is T15). Synthetic data only.
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { createInProcessPort } from '../../src/service/missions/port.ts';
import { grantBytes, type Authorized, type Grant } from '../../src/service/missions/grant.ts';
import { PRESETS, effectiveNow, policyBytes, type Policy } from '../../src/service/missions/policy.ts';
import { createLiveSpend, createRunWatches, createStopMarks, createWatchdog, createPendingEnds, loseAuthority, onServiceExit, quitMissions, reconcileMissions, resumeMissionRun, stopMissionRun, takeoverMission } from '../../src/main/missions/authority.ts';
import { launchAttempt } from '../../src/main/missions/launch.ts';
import type { LaunchUsage } from '../../src/service/missions/ingestion.ts';
import { tempDir } from '../helpers/tmp.ts';
import { canaries } from '../helpers/canary.ts';

let seq = 0;
const cmd = () => 'am-' + (++seq);
const G = 'c'.repeat(64);
const ADMISSION = { authorSlots: 2, reviewerPrincipal: true, checkPrincipal: true, verified: ['claude-code'] };
const GLOBAL: Policy = { ...PRESETS.balanced, tokens: 1_000_000, costUsd: 10 } as Policy;
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ok = <T extends { ok: boolean }>(r: T) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
/** V1M-T15a R5: the binding a launch is bound with (lease L1 held by xaibo-author-1). */
const B = 'b'.repeat(64), SCOPE = JSON.stringify({ schema: 1, base: 'a'.repeat(40), worktreeId: 'w1', claimKeys: [], writePaths: [] });
const SCOPE_SHA = createHash('sha256').update(SCOPE).digest('hex');
const bindOf = (attemptId: string, session: string) => ({ intentDigest: B, binding: { leaseId: 'L1', attemptId, session, principal: 'xaibo-author-1', scopeSha: SCOPE_SHA } }) as never;
const USAGE: LaunchUsage = { tokens: { uncachedInput: 10, cacheRead: 0, cacheWrite: 0, output: 5 }, tokenCoverage: 'full', amountUsd: 0.01, basis: 'agent_reported', coverage: 'full', gaps: [], messages: 1 };

async function world(wo: { actions?: Grant['actions']; retries?: number } = {}) {
  const data = tempDir('xam-');
  mkdirSync(join(data, 'b'), { recursive: true });
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'b') });
  const clock = { t: 1_000_000 };
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now: () => clock.t });
  const eff = effectiveNow({ approved: GLOBAL, global: GLOBAL, admission: ADMISSION });
  assert.ok(eff.ok);
  const policyDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'policy', content: policyBytes(eff.policy) })).value;
  const inputsDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('in') })).value;
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey: 'repo:synthetic', root: 'docs/m1', taskIds: ['T1', 'T2'], inputsDigest })).value;
  const p = eff.policy;
  const grant: Grant = { schema: 1, runId, repoKey: 'repo:synthetic', inputsDigest, policyDigest, principals: { author: ['xaibo-author-1', 'xaibo-author-2'], reviewer: ['xaibo-reviewer-1'], check: ['xaibo-check-1'] },
    contracts: { author: G, reviewer: 'e'.repeat(64), check: 'f'.repeat(64) }, template: 'a'.repeat(64), actions: wo.actions ?? ['dispatch', 'retry', 'check', 'review', 'integrate-local'],
    target: 'mission/m1', remote: 'disabled', managed: 'none', issuedAt: clock.t, expiresAt: clock.t + 8 * 3600_000,
    limits: { wallMinutes: p.wallMinutes, tokens: p.tokens, costUsd: p.costUsd, graceSec: p.graceSec, workers: p.workers, attempt: { ...p.attempt }, retries: wo.retries ?? p.retries, rounds: p.rounds, launchCapUsd: 2 } };
  const grantDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'policy', content: grantBytes(grant) })).value;
  ok(m.ownerTransitionRun({ commandId: cmd(), runId, to: 'approved', approval: { approvalId: cmd(), grantDigest, inputsDigest } }));
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }));
  const port = createInProcessPort({ store: m, admission: ADMISSION, global: () => GLOBAL, verify: () => ({ ok: true }), now: () => clock.t });
  const intent = (taskId = 'T1', principal = 'xaibo-author-1') => {
    if (m.task(runId, taskId)?.state !== 'ready') ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'ready', actor: 'service' }));
    ok(m.claim({ commandId: cmd(), runId, taskId, paths: ['src/' + taskId + '.ts'] }));
    const id = ok(m.recordIntent({ commandId: cmd(), runId, taskId, principal, worktree: 'w' + seq, contractDigest: G, scope: SCOPE })).value.attemptId;
    ok(m.bindAttempt({ commandId: cmd(), attemptId: id, bindingDigest: B }));
    return id;
  };
  return { data, m, s, runId, grant, grantDigest, clock, port, intent };
}

/** A fake main supervisor recording the order of calls. */
function fakeSupervisor(o: { stopDelayMs?: number; survivors?: string[] } = {}) {
  const calls: string[] = [];
  const blocked = new Set<string>();
  let all = false;
  const flights: { runId: string; kind: 'attempt' | 'review'; id: string }[] = [];
  const held = [{ id: 'L1', user: 'xaibo-author-1', role: 'author' as const, runId: 'R', slot: 0, state: 'active' as const, at: 1 }];
  return {
    calls, flights, held,
    blockRun: (r: string) => { calls.push('block:' + r); blocked.add(r); },
    unblockRun: (r: string) => { calls.push('unblock:' + r); blocked.delete(r); },
    stop: async (_id: string, why: string) => { calls.push('stop:' + why); return { ok: true as const, value: { stopped: true, elapsedMs: 1, survivors: [] as string[] } }; },
    blockAll: () => { calls.push('blockAll'); all = true; },
    clearAll: () => { calls.push('clearAll'); all = false; },
    blocked: (r: string) => all || blocked.has(r),
    inflight: (r: string) => flights.filter((f) => f.runId === r).map((f) => ({ kind: f.kind, id: f.id })),
    stopRun: async (r: string, why: string) => { calls.push('stopRun:' + why); await settle(o.stopDelayMs ?? 1); calls.push('stopped'); return held.filter((l) => l.runId === r).map((l) => ({ leaseId: l.id, runId: r, stopped: !(o.survivors?.length), survivors: o.survivors ?? [], elapsedMs: 1 })); },
    stopAll: async (why: string) => { calls.push('stopAll:' + why); return []; },
    reconcile: async () => { calls.push('reconcile'); return { ok: true as const, value: [] as { id: string; stopped: boolean; user: string; runId: string }[] }; },
    leases: () => held.map((l) => ({ ...l })),
  };
}

test('loseAuthority: the gate closes first, every stop starts before the journal, in-flight intents are kept, the M20 facts are journaled; a dead service still gets the stop (review H2, M1, M2)', async () => {
  const w = await world();
  const queued = w.intent('T1');
  const flying = w.intent('T2', 'xaibo-author-2');
  const sup = fakeSupervisor();
  sup.held[0]!.runId = w.runId;
  sup.flights.push({ runId: w.runId, kind: 'attempt', id: flying });
  let t = 100;
  const r = await loseAuthority({ port: w.port, supervisor: sup, runId: w.runId, reason: 'threshold', detectedAt: 90, now: () => t++ });
  assert.deepEqual(sup.calls.slice(0, 2), ['block:' + w.runId, 'stopRun:threshold'], 'gate, then stop, before anything else');
  assert.deepEqual(r.dropped, [queued]);
  assert.equal(w.m.attempt(flying)?.state, 'intent');
  assert.ok(w.m.journal(w.runId).some((e) => e.kind === 'authority-lost'));
  assert.equal(typeof r.latencyMs, 'number');
  const dead = { ...w.port, loseAuthority: async () => { throw new Error('service down'); }, recordAuthorityLost: async () => { throw new Error('service down'); } };
  const sup2 = fakeSupervisor({ survivors: ['/usr/local/xaibo/claude'] });
  sup2.held[0]!.runId = w.runId;
  const r2 = await loseAuthority({ port: dead, supervisor: sup2, runId: w.runId, reason: 'unavailable', detectedAt: 1, now: () => 2 });
  assert.deepEqual([r2.dropped, r2.survivors], [null, ['/usr/local/xaibo/claude']], 'the stop still runs and survivors are reported');
});

test('watchdog: a threshold or an expired grant loses authority; the first failed check fails closed (D-M-35); a blocked run is left alone (review H3, N3)', async () => {
  const w = await world();
  const lost: string[] = [];
  const results: (() => Promise<Authorized>)[] = [
    async () => ({ ok: true, limits: w.grant.limits }), async () => ({ ok: false, code: 'threshold', pause: 'threshold' })];
  let i = 0;
  const port = { ...w.port, cheapCheck: async () => (results[Math.min(i++, results.length - 1)]!)() };
  const sup = fakeSupervisor();
  const dog = createWatchdog({ port, supervisor: sup, runId: w.runId, tickMs: 5, live: () => ({ usd: 0, tokens: 0 }), onLose: (why) => { lost.push(why); } });
  await settle(40); dog.stop();
  assert.deepEqual(lost, ['threshold']);
  const lost2: string[] = [];
  const failing = { ...w.port, cheapCheck: async () => { throw new Error('timeout'); } };
  const dog2 = createWatchdog({ port: failing, supervisor: sup, runId: w.runId, tickMs: 5, live: () => ({ usd: 0, tokens: 0 }), onLose: (why) => { lost2.push(why); } });
  await settle(40); dog2.stop();
  assert.deepEqual(lost2, ['unavailable'], 'fails closed at the first failed tick, once (D-M-35)');
  sup.blockRun(w.runId);
  const lost3: string[] = [];
  const dog3 = createWatchdog({ port, supervisor: sup, runId: w.runId, tickMs: 5, live: () => ({ usd: 0, tokens: 0 }), onLose: (why) => { lost3.push(why); } });
  await settle(30); dog3.stop();
  assert.deepEqual(lost3, []);
  assert.equal((await w.port.cheapCheck({ runId: w.runId, live: { usd: 0, tokens: 0 } })).ok, true);
  w.clock.t = w.grant.expiresAt;
  assert.deepEqual(await w.port.cheapCheck({ runId: w.runId, live: { usd: 0, tokens: 0 } }), { ok: false, code: 'expired', pause: 'expired' });
});

test('Quit pauses every running run and stops all; a service exit blocks everything first and stops all (review H1, E)', async () => {
  const w = await world();
  const sup = fakeSupervisor();
  sup.held[0]!.runId = w.runId;
  await quitMissions({ port: w.port, supervisor: sup, now: () => 5 });
  const run = w.m.run(w.runId);
  assert.deepEqual(run !== 'unavailable' && [run?.state, run?.pauseReason], ['paused', 'quit']);
  assert.ok(sup.calls.includes('stopAll:quit'));
  const sup2 = fakeSupervisor();
  await onServiceExit({ supervisor: sup2 });
  assert.deepEqual(sup2.calls, ['blockAll', 'stopAll:service-failure']);
});

test('restart: the supervisor reconciles first, pending ends are replayed before reconcileLaunches, then the gate clears; a corrupt pending file makes every run unknown (review H1, N5, L9)', async () => {
  const w = await world();
  const a = w.intent('T1');
  ok(w.m.transitionTask({ commandId: cmd(), runId: w.runId, taskId: 'T1', to: 'running', actor: 'service' }));
  ok(w.m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: '00000000-0000-4000-8000-0000000009a1' }));
  const pending = createPendingEnds(join(w.data, 'missions'));
  pending.add({ key: 'end:attempt:' + a, kind: 'attempt', id: a, exit: { code: 0, signal: null }, usage: USAGE });
  w.m.reconcileOnStart();
  const sup = fakeSupervisor();
  sup.held.length = 0;
  await reconcileMissions({ port: w.port, supervisor: sup, pending, now: () => 7 });
  assert.equal(w.m.attempt(a)?.state, 'ended');
  assert.equal(w.m.runSpend(w.runId).amountUsd, 0.01, 'the real end beat a restart row');
  assert.deepEqual(pending.all(), [], 'replayed entries leave the file');
  assert.deepEqual(sup.calls, ['blockAll', 'reconcile', 'clearAll'], 'code review L4: the gate is closed from the start of reconcile');
  const v = await world();
  v.intent('T1');
  v.m.reconcileOnStart();
  mkdirSync(join(v.data, 'missions'), { recursive: true });
  writeFileSync(join(v.data, 'missions', 'pending-ends.json'), '{not json');
  await reconcileMissions({ port: v.port, supervisor: fakeSupervisor(), pending: createPendingEnds(join(v.data, 'missions')), now: () => 8 });
  const run = v.m.run(v.runId);
  assert.equal(run !== 'unavailable' && run?.pauseReason, 'unknown-ownership');
});

test('launchAttempt: only a fresh intent with current authority launches; the launch and its end go through the port; a spawn failure abandons; a limit parks; a refusal that pauses loses authority (review M5, N6, L1)', async () => {
  const w = await world();
  const sup = fakeSupervisor();
  const pending = createPendingEnds(join(w.data, 'missions'));
  const a = w.intent('T1');
  type Cb = { onStop: (w: string) => void; onEnd: (e: { exit: { code: number | null; signal: string | null }; usage: LaunchUsage }) => void };
  let cb = null as Cb | null;
  const start = (o: { onStop: (w: string) => void; onEnd: (e: { exit: { code: number | null; signal: string | null }; usage: LaunchUsage }) => void }) => { cb = o; return { ok: true as const, value: { held: { pid: 4321, write: () => true, end: () => {} } } }; };
  sup.held[0]!.runId = w.runId; // V1M-T15a R5: an author lease of this run, held by the attempt principal
  const S = '00000000-0000-4000-8000-0000000009b1';
  const bind = (attemptId: string) => ({ intentDigest: B, binding: { leaseId: 'L1', attemptId, session: S, principal: 'xaibo-author-1', scopeSha: SCOPE_SHA } });
  const base = { port: w.port, supervisor: sup, runId: w.runId, leaseId: 'L1', session: S, pending, now: () => w.clock.t, start, startOptions: {} as never, live: createLiveSpend() };
  ok(await launchAttempt({ ...base, attemptId: a, startOptions: bind(a) as never }));
  assert.equal(w.m.attempt(a)?.state, 'launched');
  assert.deepEqual((await launchAttempt({ ...base, attemptId: a })).ok, false, 'never twice for one intent');
  const c1 = cb as unknown as Cb;
  c1.onStop('turn-limit');
  c1.onEnd({ exit: { code: null, signal: 'SIGKILL' }, usage: { ...USAGE, coverage: 'partial', gaps: ['no-result'] } });
  await settle(20);
  assert.equal(w.m.attempt(a)?.state, 'ended');
  assert.deepEqual(w.m.taskFacts(w.runId).find((f) => f.taskId === 'T1')?.blocked, 'turn-limit');
  assert.deepEqual(pending.all(), []);
  const b = w.intent('T2');
  const failing = () => ({ ok: false as const, code: 'not-active' });
  assert.equal((await launchAttempt({ ...base, attemptId: b, start: failing, startOptions: bind(b) as never })).ok, false);
  assert.equal(w.m.attempt(b)?.state, 'abandoned', 'a spawn that never started is abandoned, never launched');
  const x = await world();
  const xa = x.intent('T1');
  x.clock.t = x.grant.expiresAt;
  const sup2 = fakeSupervisor();
  sup2.held[0]!.runId = x.runId;
  assert.deepEqual(await launchAttempt({ ...base, port: x.port, supervisor: sup2, runId: x.runId, attemptId: xa, startOptions: bind(xa) as never, pending: createPendingEnds(join(x.data, 'missions')), now: () => x.clock.t }), { ok: false, code: 'expired', pause: 'expired' });
  assert.ok(sup2.calls.includes('block:' + x.runId), 'a pausing refusal loses authority');
});

test('pending ends are written atomically and validated (review N5)', async () => {
  const d = tempDir('xpe-');
  const p = createPendingEnds(d);
  p.add({ key: 'end:attempt:A1', kind: 'attempt', id: 'A1', exit: { code: 0, signal: null }, usage: USAGE });
  assert.deepEqual(createPendingEnds(d).all().map((e) => e.key), ['end:attempt:A1'], 'survives a new instance');
  p.remove('end:attempt:A1');
  assert.deepEqual(createPendingEnds(d).all(), []);
  writeFileSync(join(d, 'pending-ends.json'), JSON.stringify({ schema: 1, ends: [{ key: 'x' }] }));
  assert.equal(createPendingEnds(d).corrupt(), true);
});

test('review L7: a Stop taken while the store was halted is kept by main and applied at the next reconcile', async () => {
  const w = await world();
  const marks = createStopMarks(join(w.data, 'missions'));
  marks.add(w.runId);
  assert.deepEqual(createStopMarks(join(w.data, 'missions')).all(), [w.runId], 'kept across a restart');
  w.m.reconcileOnStart();
  const sup = fakeSupervisor();
  sup.held.length = 0;
  await reconcileMissions({ port: w.port, supervisor: sup, pending: createPendingEnds(join(w.data, 'missions')), stops: marks, now: () => 9 });
  const run = w.m.run(w.runId);
  assert.equal(run !== 'unavailable' && run?.state, 'stopped', 'the owner Stop wins over the restart pause');
  assert.deepEqual(marks.all(), []);
});

type CbX = { onStop: (w: string) => void; onEnd: (e: { exit: { code: number | null; signal: string | null }; usage: LaunchUsage }) => void; guard?: { line(l: string): string | null } };
const held = (pid?: number) => ({ ...(pid ? { pid } : {}), write: () => true, end: () => {} });

test('code review H1: the watchdog fails closed on refusals that carry no pause reason', async () => {
  const w = await world();
  const sup = fakeSupervisor();
  for (const code of ['not-running', 'unavailable', 'stopped']) {
    const lost: string[] = [];
    const dog = createWatchdog({ port: { cheapCheck: async () => ({ ok: false as const, code }) }, supervisor: sup, runId: w.runId, tickMs: 5, live: () => ({ usd: 0, tokens: 0 }), onLose: (x) => { lost.push(x); } });
    await settle(30); dog.stop();
    assert.deepEqual(lost, [code], code);
  }
});

test('code review H2/L1: a launch the store refuses to record stops its lease and leaves no pending end; a spawn without a pid is abandoned and records no end', async () => {
  const w = await world();
  const sup = fakeSupervisor();
  const pending = createPendingEnds(join(w.data, 'missions'));
  const a = w.intent('T1');
  let cb = null as CbX | null;
  const start = (o: CbX) => { cb = o; return { ok: true as const, value: { held: held(77) } }; };
  const port = { ...w.port, launched: async () => ({ ok: false as const, code: 'stopped' as const }) };
  sup.held[0]!.runId = w.runId;
  const base = { port, supervisor: sup, runId: w.runId, leaseId: 'L1', session: '00000000-0000-4000-8000-0000000009c1', pending, now: () => w.clock.t, startOptions: {} as never, live: createLiveSpend() };
  assert.equal((await launchAttempt({ ...base, attemptId: a, start, startOptions: bindOf(a, base.session) })).ok, false);
  assert.ok(sup.calls.includes('stop:unrecorded'), JSON.stringify(sup.calls));
  (cb as unknown as CbX).onEnd({ exit: { code: null, signal: 'SIGKILL' }, usage: USAGE });
  await settle(20);
  assert.deepEqual(pending.all(), []);
  const b = w.intent('T2');
  let cb2 = null as CbX | null;
  const nopid = (o: CbX) => { cb2 = o; return { ok: true as const, value: { held: held() } }; };
  assert.equal((await launchAttempt({ ...base, port: w.port, attemptId: b, start: nopid, startOptions: bindOf(b, base.session) })).ok, false);
  (cb2 as unknown as CbX).onEnd({ exit: { code: null, signal: null }, usage: USAGE });
  await settle(20);
  assert.deepEqual([pending.all(), w.m.attempt(b)?.state], [[], 'abandoned']);
});

test('code review H2: a pending end refused because the launch was never recorded becomes unknown spend at restart and leaves the file', async () => {
  const w = await world();
  const a = w.intent('T1');
  const pending = createPendingEnds(join(w.data, 'missions'));
  pending.add({ key: 'end:attempt:' + a, kind: 'attempt', id: a, exit: { code: 0, signal: null }, usage: USAGE });
  w.m.reconcileOnStart();
  const sup = fakeSupervisor();
  sup.held.length = 0;
  await reconcileMissions({ port: w.port, supervisor: sup, pending, now: () => 11 });
  assert.ok(w.m.runSpend(w.runId).gaps.includes('restart-intent'));
  assert.deepEqual(pending.all(), []);
});

test('code review M1: resume runs the real authority check in one transaction and reopens the main gate', async () => {
  const w = await world();
  const sup = fakeSupervisor();
  sup.held[0]!.runId = w.runId;
  await quitMissions({ port: w.port, supervisor: sup, now: () => 5 });
  sup.clearAll(); // a restart
  assert.equal(sup.blocked(w.runId), true, 'the run gate stays closed until resume');
  ok(await resumeMissionRun({ port: w.port, supervisor: sup, runId: w.runId, approval: { approvalId: cmd(), grantDigest: w.grantDigest }, watches: { watch: () => {} } }));
  assert.equal(sup.blocked(w.runId), false);
  const run = w.m.run(w.runId);
  assert.equal(run !== 'unavailable' && run?.state, 'running');
});

test('code review M3: every launch gets the grant limit guard; an ambiguous count pauses the run for coverage', async () => {
  const w = await world();
  const sup = fakeSupervisor();
  sup.held[0]!.runId = w.runId;
  const a = w.intent('T1');
  let got = null as CbX | null;
  const start = (o: CbX) => { got = o; return { ok: true as const, value: { held: held(5) } }; };
  ok(await launchAttempt({ port: w.port, supervisor: sup, runId: w.runId, leaseId: 'L1', attemptId: a, session: '00000000-0000-4000-8000-0000000009d1', pending: createPendingEnds(join(w.data, 'missions')), now: () => w.clock.t, start, startOptions: bindOf(a, '00000000-0000-4000-8000-0000000009d1'), live: createLiveSpend() }));
  const g = got as unknown as CbX;
  assert.equal(typeof g.guard?.line, 'function');
  g.onStop('ambiguous');
  g.onEnd({ exit: { code: null, signal: 'SIGTERM' }, usage: USAGE });
  await settle(40);
  const run = w.m.run(w.runId);
  assert.deepEqual(run !== 'unavailable' && [run?.state, run?.pauseReason], ['paused', 'coverage']);
});

test('code review M4: Quit closes every gate first and still stops all when the service hangs', async () => {
  const sup = fakeSupervisor();
  const hung = { runningRuns: () => new Promise<string[]>(() => {}), loseAuthority: async () => { throw new Error('x'); }, recordAuthorityLost: async () => { throw new Error('x'); } };
  await quitMissions({ port: hung as never, supervisor: sup, now: () => 1, timeoutMs: 30 });
  assert.equal(sup.calls[0], 'blockAll');
  assert.ok(sup.calls.includes('stopAll:quit'));
});

test('code review R1: a spawn whose launch the store refused becomes unknown spend, at once or through the pending file at restart', async () => {
  const w = await world();
  const sup = fakeSupervisor();
  const pending = createPendingEnds(join(w.data, 'missions'));
  const refused = { ...w.port, launched: async () => ({ ok: false as const, code: 'stopped' as const }) };
  const start = () => ({ ok: true as const, value: { held: held(88) } });
  sup.held[0]!.runId = w.runId;
  const base = { supervisor: sup, runId: w.runId, leaseId: 'L1', session: '00000000-0000-4000-8000-0000000009e1', pending, now: () => w.clock.t, start, startOptions: {} as never, live: createLiveSpend() };
  const a = w.intent('T1');
  assert.equal((await launchAttempt({ ...base, port: refused, attemptId: a, startOptions: bindOf(a, base.session) })).ok, false);
  assert.equal(w.m.attempt(a)?.state, 'abandoned');
  assert.ok(w.m.runSpend(w.runId).gaps.includes('restart-intent'), 'the store recorded the possible spend at once');
  const b = w.intent('T2');
  const down = { ...refused, unrecordedSpawn: async () => { throw new Error('service down'); } };
  assert.equal((await launchAttempt({ ...base, port: down, attemptId: b, session: '00000000-0000-4000-8000-0000000009e2', startOptions: bindOf(b, '00000000-0000-4000-8000-0000000009e2') })).ok, false);
  assert.deepEqual(pending.all().map((e) => e.id), [b], 'kept for the restart');
  const before = w.m.runSpend(w.runId).unpriced;
  w.m.reconcileOnStart();
  const sup2 = fakeSupervisor();
  sup2.held.length = 0;
  await reconcileMissions({ port: w.port, supervisor: sup2, pending, now: () => 12 });
  assert.equal(w.m.runSpend(w.runId).unpriced, before + 1, 'the pending spawn is unknown spend after the restart');
  assert.deepEqual(pending.all(), []);
});

test('code review R3: Quit finishes even when the service hangs inside loseAuthority', { timeout: 5_000 }, async () => {
  const sup = fakeSupervisor();
  const hang = () => new Promise<never>(() => {});
  const port = { runningRuns: async () => ['R'], loseAuthority: hang, recordAuthorityLost: hang };
  sup.held[0]!.runId = 'R';
  await quitMissions({ port: port as never, supervisor: sup, now: () => 1, timeoutMs: 30 });
  assert.ok(sup.calls.includes('stopAll:quit'));
});

test('EC-131: an author result text carrying canary credentials reaches the port, the journal and pending ends as question categories and lengths only', async () => {
  const w = await world();
  const sup = fakeSupervisor();
  sup.held[0]!.runId = w.runId;
  const pending = createPendingEnds(join(w.data, 'missions'));
  const planted = Object.values(canaries());
  const seen: unknown[] = [];
  const port = new Proxy(w.port, { get: (t, k) => { const v = Reflect.get(t, k); return typeof v === 'function' ? (...a: unknown[]) => { seen.push([k, a]); return v.apply(t, a); } : v; } });
  type End = { exit: { code: number | null; signal: string | null }; usage: LaunchUsage; result?: Record<string, unknown> | null };
  let onEnd = null as ((e: End) => void) | null;
  const start = (o: { onEnd: (e: End) => void }) => { onEnd = o.onEnd; return { ok: true as const, value: { held: { pid: 4321, write: () => true, end: () => {} } } }; };
  const a = w.intent('T1');
  const S = '00000000-0000-4000-8000-0000000009e1';
  ok(await launchAttempt({ port, supervisor: sup, runId: w.runId, leaseId: 'L1', attemptId: a, session: S, pending, now: () => w.clock.t, start, startOptions: bindOf(a, S), live: createLiveSpend() }));
  const text = 'done\n' + planted.join('\n') + '\nXAIBO-QUESTION secrets: may I use ' + planted[0] + '?\nXAIBO-QUESTION: ' + planted[1];
  onEnd!({ exit: { code: 0, signal: null }, usage: USAGE, result: { type: 'result', result: text } });
  await settle(30);
  assert.equal(w.m.attempt(a)?.state, 'ended');
  assert.ok(w.m.escalations(w.runId).some((e) => e.kind === 'question' && e.category === 'secrets'), 'the question still parks the task');
  const recorded = JSON.stringify({ seen, journal: w.m.journal(w.runId), escalations: w.m.escalations(w.runId), pending: pending.all() });
  for (const c of planted) assert.ok(!recorded.includes(c), 'a canary was recorded');
});

// XAIBO-PROD-663 (V1M-T17a3; design .handoff/v1m-t17a3-design.md v2): R1-R5 findings recorded through the store; one retry, then park
const sessionN = () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0');
const runningAttempt = (w: Awaited<ReturnType<typeof world>>, taskId = 'T1') => {
  const a = w.intent(taskId);
  ok(w.m.transitionTask({ commandId: cmd(), runId: w.runId, taskId, to: 'running', actor: 'service' }));
  const session = sessionN();
  ok(w.m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session }));
  return { a, session };
};
const blockedOf = (w: Awaited<ReturnType<typeof world>>, taskId = 'T1') => w.m.taskFacts(w.runId).find((t) => t.taskId === taskId)?.blocked;
const END = { exit: { code: null, signal: 'SIGTERM' }, usage: USAGE };

test('V1M-T17a3: a store-recorded R2 retry returns the running task to ready with its claims released; the next attempt is n 2', async () => {
  const w = await world();
  const { a, session } = runningAttempt(w);
  assert.equal(ok(w.m.recordFinding({ commandId: 'finding:' + a + ':R2', runId: w.runId, taskId: 'T1', rule: 'R2', session })).value.action, 'retry');
  ok(w.m.endAttempt({ commandId: cmd(), attemptId: a, ...END, stopReason: 'finding-retry' }));
  assert.equal(w.m.task(w.runId, 'T1')?.state, 'ready');
  assert.deepEqual(w.m.activeClaims(w.runId, 'T1'), [], 'code review L6: the claims are released');
  const a2 = w.intent('T1');
  assert.equal(w.m.attempt(a2)?.n, 2, 'the claim was released and a fresh attempt follows');
});

test('V1M-T17a3 (review M5): finding-retry without the store\'s own retry row parks; so does a second retry for the task (review L8)', async () => {
  const w = await world();
  const { a } = runningAttempt(w);
  ok(w.m.endAttempt({ commandId: cmd(), attemptId: a, ...END, stopReason: 'finding-retry' }));
  assert.deepEqual([w.m.task(w.runId, 'T1')?.state, blockedOf(w)], ['parked', 'finding-retry']);
  const y = await world();
  const first = runningAttempt(y);
  ok(y.m.recordFinding({ commandId: 'finding:' + first.a + ':R2', runId: y.runId, taskId: 'T1', rule: 'R2', session: first.session }));
  ok(y.m.endAttempt({ commandId: cmd(), attemptId: first.a, ...END, stopReason: 'finding-retry' }));
  const second = runningAttempt(y);
  assert.equal(ok(y.m.recordFinding({ commandId: 'finding:' + second.a + ':R3', runId: y.runId, taskId: 'T1', rule: 'R3', session: second.session })).value.action, 'retry', 'R3 counts on its own');
  ok(y.m.endAttempt({ commandId: cmd(), attemptId: second.a, ...END, stopReason: 'finding-retry' }));
  assert.deepEqual([y.m.task(y.runId, 'T1')?.state, blockedOf(y)], ['parked', 'finding-retry'], 'one retry per task, any rule');
});

test('V1M-T17a3 (review M3/M4): a retry during Stop parks as authority; a task already parked by an escalation keeps its park and the end is recorded', async () => {
  const w = await world();
  const { a, session } = runningAttempt(w);
  ok(w.m.recordFinding({ commandId: 'finding:' + a + ':R2', runId: w.runId, taskId: 'T1', rule: 'R2', session }));
  w.m.requestStop(w.runId, 'owner');
  ok(w.m.endAttempt({ commandId: cmd(), attemptId: a, ...END, stopReason: 'finding-retry' }));
  assert.deepEqual([w.m.task(w.runId, 'T1')?.state, blockedOf(w)], ['parked', 'authority']);
  const y = await world();
  const b = runningAttempt(y);
  ok(y.m.recordFinding({ commandId: 'finding:' + b.a + ':R2', runId: y.runId, taskId: 'T1', rule: 'R2', session: b.session }));
  assert.equal(ok(y.m.recordFinding({ commandId: cmd(), runId: y.runId, taskId: 'T1', rule: 'R1', session: b.session })).value.action, 'pause');
  ok(y.m.endAttempt({ commandId: cmd(), attemptId: b.a, ...END, stopReason: 'finding-retry' }));
  assert.equal(y.m.task(y.runId, 'T1')?.state, 'parked');
  assert.equal(y.m.attempt(b.a)?.state, 'ended');
});

async function findingLaunch(o: { port?: (p: Awaited<ReturnType<typeof world>>['port']) => Awaited<ReturnType<typeof world>>['port'] } = {}) {
  const w = await world();
  const sup = fakeSupervisor();
  sup.held[0]!.runId = w.runId;
  const a = w.intent('T1');
  const session = sessionN();
  let got = null as CbX | null;
  const start = (x: CbX) => { got = x; return { ok: true as const, value: { held: held(5) } }; };
  const port = o.port ? o.port(w.port) : w.port;
  ok(await launchAttempt({ port, supervisor: sup, runId: w.runId, leaseId: 'L1', attemptId: a, session, pending: createPendingEnds(join(w.data, 'missions')), now: () => w.clock.t, start, startOptions: bindOf(a, session), live: createLiveSpend() }));
  ok(w.m.transitionTask({ commandId: cmd(), runId: w.runId, taskId: 'T1', to: 'running', actor: 'service' }));
  return { w, a, g: got as unknown as CbX & { findings?: { line: unknown; tick: unknown }; onFinding: (rule: string) => Promise<string | null> } };
}

test('V1M-T17a3: launchAttempt wires the detector; a finding resolves through the store to a mapped stop; the retry end returns the task to ready', async () => {
  const { w, g } = await findingLaunch();
  assert.equal(typeof g.findings?.line, 'function');
  assert.equal(await g.onFinding('R2'), 'finding-retry');
  g.onStop('finding-retry');
  g.onEnd({ ...END, hints: 0 } as never);
  await settle(40);
  assert.equal(w.m.task(w.runId, 'T1')?.state, 'ready');
  const p = await findingLaunch();
  assert.equal(await p.g.onFinding('R5'), 'finding-pause');
});

test('V1M-T17a3 (review H1): a retry with permission hints parks as denied-hint; a later stop replaces finding-retry', async () => {
  const { w, g } = await findingLaunch();
  assert.equal(await g.onFinding('R3'), 'finding-retry');
  g.onStop('finding-retry');
  g.onEnd({ ...END, hints: 2 } as never);
  await settle(40);
  assert.deepEqual([w.m.task(w.runId, 'T1')?.state, blockedOf(w)], ['parked', 'denied-hint']);
  const y = await findingLaunch();
  assert.equal(await y.g.onFinding('R2'), 'finding-retry');
  y.g.onStop('finding-retry');
  y.g.onStop('ambiguous');
  y.g.onEnd({ ...END, hints: 0 } as never);
  await settle(40);
  const run = y.w.m.run(y.w.runId);
  assert.deepEqual(run !== 'unavailable' && [run?.state, run?.pauseReason], ['paused', 'coverage'], 'the later reason decides');
});

test('V1M-T17a3 (review M2): a recordFinding that committed but timed out is replayed; one that never answers stops as finding-unavailable', async () => {
  let tries = 0;
  const { g } = await findingLaunch({ port: (p) => ({ ...p, recordFinding: async (c: never) => { const r = await p.recordFinding(c); if (tries++ === 0) throw new Error('timeout'); return r; } }) as never });
  assert.equal(await g.onFinding('R2'), 'finding-retry');
  const y = await findingLaunch({ port: (p) => ({ ...p, recordFinding: async () => { throw new Error('unavailable'); } }) as never });
  assert.equal(await y.g.onFinding('R2'), 'finding-unavailable');
});

test('V1M-T17a3 (code review M1, security L1): a grant without the retry action, or with no retries, parks a finding retry', async () => {
  for (const wo of [{ actions: ['dispatch', 'check', 'review', 'integrate-local'] as Grant['actions'] }, { retries: 0 }]) {
    const w = await world(wo);
    const { a, session } = runningAttempt(w);
    ok(w.m.recordFinding({ commandId: 'finding:' + a + ':R2', runId: w.runId, taskId: 'T1', rule: 'R2', session }));
    ok(w.m.endAttempt({ commandId: cmd(), attemptId: a, ...END, stopReason: 'finding-retry' }));
    assert.deepEqual([w.m.task(w.runId, 'T1')?.state, blockedOf(w)], ['parked', 'finding-retry'], JSON.stringify(wo));
  }
});

test('V1M-T17a3 (code review L4, security L3): two findings recorded in one attempt still give its one retry', async () => {
  const w = await world();
  const { a, session } = runningAttempt(w);
  ok(w.m.recordFinding({ commandId: 'finding:' + a + ':R3', runId: w.runId, taskId: 'T1', rule: 'R3', session }));
  ok(w.m.recordFinding({ commandId: 'finding:' + a + ':R2', runId: w.runId, taskId: 'T1', rule: 'R2', session }));
  ok(w.m.endAttempt({ commandId: cmd(), attemptId: a, ...END, stopReason: 'finding-retry' }));
  assert.equal(w.m.task(w.runId, 'T1')?.state, 'ready');
});

test('V1M-T17a3 (code review L3): once the launch has ended, a failing finding is not sent again', async () => {
  let calls = 0;
  const { g } = await findingLaunch({ port: (p) => ({ ...p, recordFinding: async () => { calls++; await settle(20); throw new Error('timeout'); } }) as never });
  const pending = g.onFinding('R2');
  g.onEnd({ ...END, hints: 0 } as never);
  assert.equal(await pending, null, 'no decision after the end');
  assert.equal(calls, 1);
});

test('M20 (V1M-T17b1): the launch passes the limit guard facts with its end', async () => {
  let ended = null as Record<string, unknown> | null;
  const { g } = await findingLaunch({ port: (p) => ({ ...p, endAttempt: async (c: Record<string, unknown>) => { ended = c; return p.endAttempt(c as never); } }) as never });
  g.onEnd({ ...END, hints: 0 } as never);
  await settle(40);
  const lim = (ended as unknown as { limits?: { turns: number; overshoot: number } } | null)?.limits;
  assert.deepEqual(lim && [typeof lim.turns, lim.overshoot], ['number', 0]);
});

test('M20 (V1M-T17b1 review M1): the pending end keeps the limit facts and the restart replay sends them, so a committed end replays as a duplicate', async () => {
  let dropped = false;
  const { w, g } = await findingLaunch({ port: (p) => ({ ...p, endAttempt: async (c: never) => { const r = await p.endAttempt(c); if (!dropped) { dropped = true; throw new Error('timeout'); } return r; } }) as never });
  g.onEnd({ ...END, hints: 0 } as never);
  await settle(40);
  const pending = createPendingEnds(join(w.data, 'missions'));
  const e = pending.all()[0]!;
  assert.equal(typeof (e as { limits?: { turns?: unknown } }).limits?.turns, 'number', 'the entry carries the limits');
  const sent: Record<string, unknown>[] = [];
  const port = { ...w.port, endAttempt: async (c: Record<string, unknown>) => { sent.push(c); return w.port.endAttempt(c as never); }, openRuns: async () => [] } as never;
  const sup = fakeSupervisor();
  await reconcileMissions({ port, supervisor: sup as never, pending, now: () => w.clock.t });
  assert.deepEqual(sent.map((c) => typeof (c.limits as { turns?: unknown } | undefined)?.turns), ['number']);
  assert.equal(pending.all().length, 0, 'the replay was a duplicate, not a conflict');
});

// XAIBO-PROD-665 (V1M-T17b2): disk-full on main's mission state files never throws, never loses an end silently
test('V1M-T17b2: a pending-ends or stop-marks save that fails returns false and keeps the state in memory', async () => {
  const w = await world();
  const dir = join(w.data, 'ro');
  mkdirSync(dir, { mode: 0o700 });
  const pending = createPendingEnds(dir);
  const stops = createStopMarks(dir);
  chmodSync(dir, 0o500);
  try {
    const e = { key: 'end:attempt:A1', kind: 'attempt' as const, id: 'A1', exit: { code: 0, signal: null }, usage: USAGE };
    assert.equal(pending.add(e), false);
    assert.equal(pending.all().length, 1, 'kept in memory');
    assert.equal(stops.add(w.runId), false);
    assert.deepEqual(stops.all(), [w.runId]);
  } finally { chmodSync(dir, 0o700); }
});

test('V1M-T17b2: an end is delivered although its pending save failed; one neither saved nor delivered pauses the run', async () => {
  const failing = { add: () => false, remove: () => false, all: () => [], corrupt: () => false };
  const w = await world();
  const sup = fakeSupervisor();
  sup.held[0]!.runId = w.runId;
  const a = w.intent('T1');
  const session = sessionN();
  let got = null as CbX | null;
  const start = (x: CbX) => { got = x; return { ok: true as const, value: { held: held(5) } }; };
  ok(await launchAttempt({ port: w.port, supervisor: sup, runId: w.runId, leaseId: 'L1', attemptId: a, session, pending: failing as never, now: () => w.clock.t, start, startOptions: bindOf(a, session), live: createLiveSpend() }));
  (got as unknown as CbX).onEnd({ ...END });
  await settle(40);
  assert.equal(w.m.attempt(a)?.state, 'ended', 'delivered');
  const y = await world();
  const sup2 = fakeSupervisor();
  sup2.held[0]!.runId = y.runId;
  const b = y.intent('T1');
  const s2 = sessionN();
  let got2 = null as CbX | null;
  const port = { ...y.port, endAttempt: async () => { throw new Error('timeout'); } } as never;
  ok(await launchAttempt({ port, supervisor: sup2, runId: y.runId, leaseId: 'L1', attemptId: b, session: s2, pending: failing as never, now: () => y.clock.t, start: (x: CbX) => { got2 = x; return { ok: true as const, value: { held: held(5) } }; }, startOptions: bindOf(b, s2), live: createLiveSpend() }));
  (got2 as unknown as CbX).onEnd({ ...END });
  await settle(60);
  const run = y.m.run(y.runId);
  assert.deepEqual(run !== 'unavailable' && [run?.state, run?.pauseReason], ['paused', 'unavailable'], 'the lost end is visible');
});

test('V1M-T17b2 (review MEDIUM): a Stop that could be neither journaled nor saved as a stop mark reports durable false', async () => {
  const sup = fakeSupervisor();
  const failingStops = { add: () => false, remove: () => false, all: () => [], corrupt: () => false };
  const savedStops = { add: () => true, remove: () => true, all: () => [], corrupt: () => false };
  const port = (journaled: boolean) => ({ requestStop: async () => ({ stop: true, journaled }) }) as never;
  const a = await stopMissionRun({ port: port(false), supervisor: sup as never, stops: failingStops, runId: 'r1' });
  assert.equal((a as { durable?: unknown }).durable, false);
  const b = await stopMissionRun({ port: port(false), supervisor: sup as never, stops: savedStops, runId: 'r1' });
  assert.equal((b as { durable?: unknown }).durable, true, 'the stop mark is durable');
  const c = await stopMissionRun({ port: port(true), supervisor: sup as never, stops: failingStops, runId: 'r1' });
  assert.equal((c as { durable?: unknown }).durable, true, 'journaled');
});

// XAIBO-PROD-668 (V1M-T17b5, owner D-M-35): a hung service must not hold M20 past 5 s
test('D-M-35: one failed authority check loses authority at once (a later success does not undo it); a hung check is bounded at one tick', async () => {
  const w = await world();
  const sup = fakeSupervisor();
  let n = 0;
  const once: string[] = [];
  const flaky = { cheapCheck: async () => { if (n++ === 0) throw new Error('timeout'); return { ok: true as const, limits: w.grant.limits }; } };
  const d1 = createWatchdog({ port: flaky as never, supervisor: sup, runId: w.runId, tickMs: 5, live: () => ({ usd: 0, tokens: 0 }), onLose: (x) => { once.push(x); } });
  await settle(60); d1.stop();
  assert.deepEqual(once, ['unavailable']);
  const t0 = performance.now();
  const at: number[] = [];
  const d2 = createWatchdog({ port: { cheapCheck: () => new Promise<never>(() => {}) } as never, supervisor: sup, runId: w.runId, tickMs: 100, live: () => ({ usd: 0, tokens: 0 }), onLose: () => { at.push(performance.now() - t0); } });
  await settle(700); d2.stop();
  assert.equal(at.length, 1);
  assert.ok(at[0]! < 400, Math.round(at[0]!) + ' ms: one tick plus a one-tick bound (the old two-failure rule took about 600 ms)');
});

test('D-M-35: a service failure reaches onLose at once, without waiting on the run-state read', async () => {
  const w = await world();
  const sup = fakeSupervisor();
  const lost: string[] = [];
  const watches = createRunWatches({ port: { cheapCheck: async () => { throw new Error('timeout'); }, runState: () => new Promise<never>(() => {}) } as never, supervisor: sup,
    live: createLiveSpend(), tickMs: 5, onLose: (_runId, why) => { lost.push(why); } });
  watches.watch(w.runId);
  await settle(80); watches.unwatch(w.runId);
  assert.deepEqual(lost, ['unavailable']);
});

/** V1M-T18a (GM-EC127, owner D-M-47): a fake supervisor whose takeover is recorded; its stopRun also lists the taken-over lease, as the
 *  real one does while that lease's takeover stop runs (an end stop of it is then refused as not-active). */
function takeoverSupervisor(runId: string, o: { endRan?: boolean } = {}) {
  const sup = fakeSupervisor();
  sup.held[0]!.runId = runId;
  sup.held.push({ id: 'L2', user: 'xaibo-author-2', role: 'author' as const, runId, slot: 1, state: 'active' as const, at: 1 });
  sup.held.push({ id: 'L3', user: 'xaibo-author-1', role: 'author' as const, runId: 'other-run', slot: 0, state: 'active' as const, at: 1 });
  const realStopRun = sup.stopRun;
  return Object.assign(sup, {
    stopRun: async (r: string, why: string) => (await realStopRun(r, why)).map((x) => (x.leaseId === 'L1' && !o.endRan ? { ...x, stopped: false, elapsedMs: 0, code: 'not-active' } : x)),
    takeover: async (id: string) => { sup.calls.push('takeover:' + id); await settle(5); sup.calls.push('takeover-done'); return { ok: true as const, value: { stopped: true, elapsedMs: 7, survivors: [] as string[] } }; },
  });
}

test('V1M-T18a (GM-EC127): owner takeover closes the gate, stops that lease as a takeover and the rest of the run as ends, pauses the run, drops queued intents, keeps in-flight ones; only the owner resumes', async () => {
  const w = await world();
  const queued = w.intent('T1');
  const flying = w.intent('T2', 'xaibo-author-2');
  const sup = takeoverSupervisor(w.runId);
  sup.flights.push({ runId: w.runId, kind: 'attempt', id: flying });
  let t = 100;
  const r = ok(await takeoverMission({ port: w.port, supervisor: sup, runId: w.runId, leaseId: 'L1', now: () => t++ }));
  assert.deepEqual(sup.calls.slice(0, 3), ['block:' + w.runId, 'takeover:L1', 'stopRun:takeover'], 'gate first, then the takeover stop, then the run\'s other stops');
  assert.ok(!sup.calls.includes('stop:takeover') && !sup.calls.some((c) => c.startsWith('takeover:L2')), 'no other lease is taken over');
  assert.deepEqual(r.value.results.map((x) => [x.leaseId, x.stopped, x.elapsedMs]), [['L1', true, 7], ['L2', true, 1]], 'the taken-over lease answers from its own takeover');
  assert.equal(r.value.takenOver, true);
  assert.ok(sup.calls.indexOf('stopRun:takeover') < sup.calls.indexOf('takeover-done'), 'review L1: the run\'s other stops start while the takeover runs (M20)');
  assert.deepEqual(r.value.dropped, [queued]);
  assert.equal(w.m.attempt(flying)?.state, 'intent', 'an intent whose process started is never abandoned');
  const run = w.m.run(w.runId);
  assert.deepEqual(run !== 'unavailable' && [run?.state, run?.pauseReason], ['paused', 'takeover']);
  assert.ok(w.m.journal(w.runId).some((e) => e.kind === 'authority-lost'), 'the M20 facts are journaled');
  assert.equal(sup.blocked(w.runId), true, 'the run waits for the owner');
  const early = await resumeMissionRun({ port: w.port, supervisor: sup, runId: w.runId, approval: { approvalId: cmd(), grantDigest: w.grantDigest }, watches: { watch: () => {} } });
  assert.deepEqual([early.ok, !early.ok && early.code], [false, 'busy'], 'no resume while the in-flight launch is unresolved');
  ok(w.m.unrecordedSpawn({ commandId: cmd(), attemptId: flying })); // its end is recorded (here: a spawn never recorded)
  sup.flights.length = 0;
  ok(await resumeMissionRun({ port: w.port, supervisor: sup, runId: w.runId, approval: { approvalId: cmd(), grantDigest: w.grantDigest }, watches: { watch: () => {} } }));
  const resumed = w.m.run(w.runId);
  assert.deepEqual([sup.blocked(w.runId), resumed !== 'unavailable' && resumed?.state], [false, 'running']);
});

test('V1M-T18a (GM-EC127): a takeover of an unknown lease, another run\'s lease or a lease no longer active is refused with nothing changed', async () => {
  const w = await world();
  const queued = w.intent('T1');
  const sup = takeoverSupervisor(w.runId);
  sup.held[1]!.state = 'takeover' as never;
  for (const leaseId of ['L9', 'L3', 'L2']) assert.deepEqual(await takeoverMission({ port: w.port, supervisor: sup, runId: w.runId, leaseId, now: () => 1 }), { ok: false, code: 'not-found' }, leaseId);
  assert.deepEqual(sup.calls, []);
  const run = w.m.run(w.runId);
  assert.equal(run !== 'unavailable' && run?.state, 'running');
  assert.equal(w.m.attempt(queued)?.state, 'intent');
});

test('V1M-T18a (GM-EC127): a refused or failing takeover still pauses the run and reports the lease unconfirmed', async () => {
  const w = await world();
  const sup = takeoverSupervisor(w.runId);
  sup.takeover = async () => ({ ok: false as const, code: 'not-active' }) as never;
  const r = ok(await takeoverMission({ port: w.port, supervisor: sup, runId: w.runId, leaseId: 'L1', now: () => 1 }));
  assert.deepEqual(r.value.results.find((x) => x.leaseId === 'L1'), { leaseId: 'L1', runId: w.runId, stopped: false, survivors: [], code: 'not-active' });
  assert.equal(r.value.takenOver, false, 'review L2: a refused takeover is never reported as one');
  const run = w.m.run(w.runId);
  assert.deepEqual(run !== 'unavailable' && [run?.state, run?.pauseReason], ['paused', 'takeover']);
  const w2 = await world();
  const sup2 = takeoverSupervisor(w2.runId);
  sup2.takeover = async () => { throw new Error('launcher gone'); };
  const r2 = ok(await takeoverMission({ port: w2.port, supervisor: sup2, runId: w2.runId, leaseId: 'L1', now: () => 1 }));
  assert.equal(r2.value.results.find((x) => x.leaseId === 'L1')?.code, 'error');
  assert.equal(r2.value.takenOver, false);
});

test('V1M-T18a (code review M1): a takeover refused because an end stop of that lease was already running reports that real stop, not the refusal', async () => {
  const w = await world();
  const sup = takeoverSupervisor(w.runId, { endRan: true });
  sup.takeover = async () => ({ ok: false as const, code: 'not-active' }) as never;
  const r = ok(await takeoverMission({ port: w.port, supervisor: sup, runId: w.runId, leaseId: 'L1', now: () => 1 }));
  assert.deepEqual(r.value.results.map((x) => [x.leaseId, x.stopped, x.code]), [['L1', true, undefined], ['L2', true, undefined]]);
  assert.equal(r.value.takenOver, false, 'the lease was ended, not taken over');
});

// Gate M round 1 (XAIBO-PROD-682, Codex e1): a reasoned refusal (expiry, threshold) is computed on a running run; nothing waits on runState
test('GM-3 e1: a refusal with a pause reason reaches onLose at once, without waiting on the run-state read (M20)', async () => {
  const w = await world();
  const sup = fakeSupervisor();
  const lost: string[] = [];
  const watches = createRunWatches({ port: { cheapCheck: async () => ({ ok: false, code: 'expired', pause: 'expired' }), runState: () => new Promise<never>(() => {}) } as never, supervisor: sup,
    live: createLiveSpend(), tickMs: 5, onLose: (_runId, why) => { lost.push(why); } });
  watches.watch(w.runId);
  await settle(80); watches.unwatch(w.runId);
  assert.deepEqual(lost, ['expired']);
});

// Gate M round 1 (XAIBO-PROD-682, Codex e2): "Try Stop again" must never answer durable while the mark is still unsaved
test('GM-3 e2: a repeated Stop while the stop marks cannot be saved is still not durable; once writable the mark is saved', async () => {
  const w = await world();
  const dir = join(w.data, 'ro-gm3');
  mkdirSync(dir, { mode: 0o700 });
  const stops = createStopMarks(dir);
  chmodSync(dir, 0o500);
  try {
    assert.equal(stops.add(w.runId), false);
    assert.equal(stops.add(w.runId), false, 'the repeated Stop retries the save and reports it');
  } finally { chmodSync(dir, 0o700); }
  assert.equal(stops.add(w.runId), true);
  assert.deepEqual(createStopMarks(dir).all(), [w.runId], 'saved once the folder is writable');
});
