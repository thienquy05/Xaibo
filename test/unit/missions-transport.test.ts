// XAIBO-PROD-647 (V1M-T15b; design .handoff/v1m-t15b-design.md v2 and its security review): the main <-> service mission RPC and
// the main lifecycle. Mission commands exist only on the parent channel (never a renderer request), are validated for shape and size,
// correlated by id, bounded and timed out, reset on a service exit or respawn; the service answers each id once; the runtime stops
// before it journals on Quit and service exit, reconciles before it watches at boot, and launches nothing while unprovisioned.
// Attempts are bound once, before launch (D-M-12). Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { createInProcessPort } from '../../src/service/missions/port.ts';
import { answerMission } from '../../src/service/missions/port-ipc.ts';
import { MISSION_OPS, parsePortRequest, parseServiceCommand, parseServiceEvent, type ServiceCommand } from '../../src/shared/ipc.ts';
import { createRemotePort } from '../../src/main/missions/remote-port.ts';
import { createMissionRuntime } from '../../src/main/missions/runtime.ts';
import { createLiveSpend, createPendingEnds, createStopMarks } from '../../src/main/missions/authority.ts';
import { launchAttempt } from '../../src/main/missions/launch.ts';
import type { LaunchUsage } from '../../src/service/missions/ingestion.ts';
import { ADMISSION, GLOBAL, approveWithGrant } from '../helpers/mission-grant.ts';
import { tempDir } from '../helpers/tmp.ts';

let seq = 0;
const cmd = () => 'tp-' + (++seq);
const sess = () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0');
const G = 'c'.repeat(64), B = 'b'.repeat(64);
const SCOPE = JSON.stringify({ schema: 1, base: 'a'.repeat(40), worktreeId: 'w1', claimKeys: [], writePaths: [] });
const SCOPE_SHA = createHash('sha256').update(SCOPE).digest('hex');
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ok = <T extends { ok: boolean }>(r: T) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const USAGE: LaunchUsage = { tokens: { uncachedInput: 10, cacheRead: 0, cacheWrite: 0, output: 5 }, tokenCoverage: 'full', amountUsd: 0.01, basis: 'agent_reported', coverage: 'full', gaps: [], messages: 1 };

async function world() {
  const data = tempDir('xtp-');
  mkdirSync(join(data, 'b'), { recursive: true });
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'b') });
  const clock = { t: 1_000_000 };
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now: () => clock.t });
  const inputsDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('in') })).value;
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey: 'repo:synthetic', root: 'docs/m1', taskIds: ['T1', 'T2'], inputsDigest })).value;
  approveWithGrant(m, { runId, inputsDigest, cmd, now: clock.t });
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }));
  const local = createInProcessPort({ store: m, admission: () => ADMISSION, global: () => GLOBAL, verify: () => ({ ok: true }), now: () => clock.t });
  const intent = (taskId = 'T1', bind = true) => {
    if (m.task(runId, taskId)?.state !== 'ready') ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'ready', actor: 'service' }));
    ok(m.claim({ commandId: cmd(), runId, taskId, paths: ['src/' + taskId + '.ts'] }));
    const a = ok(m.recordIntent({ commandId: cmd(), runId, taskId, principal: 'xaibo-author-1', worktree: 'w' + seq, contractDigest: G, scope: SCOPE })).value.attemptId;
    if (bind) ok(m.bindAttempt({ commandId: cmd(), attemptId: a, bindingDigest: B }));
    return a;
  };
  return { data, m, runId, clock, local, intent };
}
/** The wire: remote port -> parse (service side) -> answerMission -> parse (main side) -> receive, asynchronously like a real channel. */
function wire(local: ReturnType<typeof createInProcessPort>, o: { drop?: boolean; delayMs?: number; delayOps?: Record<string, number>; holdOps?: Record<string, number>; timeoutMs?: number; slowMs?: number } = {}) {
  const sent: unknown[] = [];
  const remote = createRemotePort({ timeoutMs: o.timeoutMs ?? 50, slowMs: o.slowMs ?? 100, send: (c: ServiceCommand) => {
    sent.push(c);
    if (o.drop) return;
    const parsed = parseServiceCommand(JSON.parse(JSON.stringify(c)));
    if (!parsed || parsed.type !== 'mission') return;
    // the service answers at once; only the reply travels late (a slow channel), so a timed-out call may still have committed
    void new Promise((r) => setTimeout(r, o.holdOps?.[parsed.op] ?? 0)).then(() => answerMission(local, parsed)).then((ev) => setTimeout(() => { const back = parseServiceEvent(JSON.parse(JSON.stringify(ev))); if (back && back.type === 'mission') remote.receive(back); }, o.delayOps?.[parsed.op] ?? o.delayMs ?? 0));
  } });
  return { remote, sent };
}
function fakeSupervisor(runId: string) {
  const calls: string[] = [];
  const blocked = new Set<string>();
  let all = false;
  const held = [{ id: 'L1', user: 'xaibo-author-1', role: 'author' as 'author' | 'reviewer', runId, slot: 0, state: 'active' as const, at: 1 }];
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
    stopAll: async (why: string) => { calls.push('stopAll:' + why); await settle(20); calls.push('stopped-all'); return [] as never[]; },
    reconcile: async () => { calls.push('reconcile'); return { ok: true as const, value: [] as { id: string; stopped: boolean; user: string; runId: string }[] }; },
    leases: () => held.map((l) => ({ ...l })),
  };
}

test('mission commands: one op from the allowlist, at most two JSON args within 64 KiB, no prototype keys; events within 256 KiB; never a renderer request', async () => {
  const w = await world();
  assert.deepEqual([...MISSION_OPS].sort(), Object.keys(w.local).sort(), 'exactly the port operations');
  const good = { v: 1, type: 'mission', id: 7, op: 'runState', args: [w.runId] };
  assert.deepEqual(parseServiceCommand(good), good);
  for (const bad of [{ ...good, op: 'evil' }, { ...good, id: -1 }, { ...good, args: [1, 2, 3] }, { ...good, args: 'x' }, { ...good, args: ['x'.repeat(70_000)] },
    { ...good, args: [JSON.parse('{"__proto__":{"admin":true}}')] }, { ...good, args: [{ a: { constructor: { prototype: 1 } } }] }, { ...good, extra: 1 }, { ...good, v: 2 }])
    assert.equal(parseServiceCommand(bad), null, JSON.stringify(bad).slice(0, 80));
  assert.deepEqual(parseServiceCommand({ v: 1, type: 'missionAdmission', admission: ADMISSION }), { v: 1, type: 'missionAdmission', admission: ADMISSION });
  assert.equal(parseServiceCommand({ v: 1, type: 'missionAdmission', admission: { ...ADMISSION, authorSlots: -1 } }), null);
  assert.equal(parseServiceCommand({ v: 1, type: 'missionAdmission', admission: { ...ADMISSION, verified: [1] } }), null);
  assert.deepEqual(parseServiceEvent({ v: 1, type: 'mission', id: 7, ok: true, value: { a: 1 } }), { v: 1, type: 'mission', id: 7, ok: true, value: { a: 1 } });
  assert.deepEqual(parseServiceEvent({ v: 1, type: 'mission', id: 7, ok: false, code: 'failed' }), { v: 1, type: 'mission', id: 7, ok: false, code: 'failed' });
  assert.equal(parseServiceEvent({ v: 1, type: 'mission', id: 7, ok: true, value: 'x'.repeat(300_000) }), null);
  assert.equal(parsePortRequest({ v: 1, type: 'mission', id: 1, op: 'requestStop', args: [w.runId] }), null, 'review L9: no renderer path to mission authority');
});

test('answerMission: one reply per id; an unknown op or a thrown error is failed; values pass through', async () => {
  const w = await world();
  assert.deepEqual(await answerMission(w.local, { v: 1, type: 'mission', id: 1, op: 'runState', args: [w.runId] }), { v: 1, type: 'mission', id: 1, ok: true, value: 'running' });
  assert.deepEqual(await answerMission(w.local, { v: 1, type: 'mission', id: 2, op: 'nope' as never, args: [] }), { v: 1, type: 'mission', id: 2, ok: false, code: 'failed' });
  const throwing = { ...w.local, runState: async () => { throw new Error('boom'); } };
  assert.deepEqual(await answerMission(throwing, { v: 1, type: 'mission', id: 3, op: 'runState', args: [w.runId] }), { v: 1, type: 'mission', id: 3, ok: false, code: 'failed' });
});

test('remote port: timeouts, a bounded pending set, reset on exit with increasing ids, local refusal of bad args; the full transport runs a launch and a restart', async () => {
  const w = await world();
  const dead = wire(w.local, { drop: true });
  await assert.rejects(dead.remote.port.runState(w.runId), /timeout/);
  const pending = Array.from({ length: 300 }, () => dead.remote.port.runState(w.runId).catch((e: Error) => e.message));
  assert.ok((await Promise.all(pending)).includes('busy'), 'at most 256 pending calls');
  const before = (dead.sent.at(-1) as { id: number }).id;
  const p = dead.remote.port.runState(w.runId).catch((e: Error) => e.message);
  dead.remote.reset('exit');
  assert.equal(await p, 'exit', 'a service exit settles every pending call at once, with its reason');
  await dead.remote.port.runState(w.runId).catch(() => null);
  assert.ok((dead.sent.at(-1) as { id: number }).id > before, 'ids keep increasing across resets');
  await assert.rejects(dead.remote.port.runState('x'.repeat(70_000)), /invalid/, 'checked before sending');
  const n = dead.sent.length;
  await dead.remote.port.requestStop(undefined as never).catch(() => null);
  assert.equal(dead.sent.length, n, 'an undefined argument is refused locally, never sent');
  // the real thing, end to end
  const live = wire(w.local);
  assert.equal(await live.remote.port.runState(w.runId), 'running');
  const S = sess();
  const a = w.intent('T1');
  const box = { onEnd: null as null | ((e: Record<string, unknown>) => void) };
  const start = ((o: { onEnd: (e: Record<string, unknown>) => void }) => { box.onEnd = o.onEnd; return { ok: true as const, value: { held: { pid: 4321 } } }; }) as never;
  const sup = fakeSupervisor(w.runId);
  ok(await launchAttempt({ port: live.remote.port, supervisor: sup, runId: w.runId, leaseId: 'L1', session: S, pending: createPendingEnds(join(w.data, 'missions')), now: () => w.clock.t, start, live: createLiveSpend(),
    attemptId: a, startOptions: { intentDigest: B, binding: { leaseId: 'L1', attemptId: a, session: S, principal: 'xaibo-author-1', scopeSha: SCOPE_SHA } } }));
  assert.equal(w.m.attempt(a)?.state, 'launched');
  box.onEnd!({ exit: { code: 0, signal: null }, usage: USAGE, result: null });
  await settle(60);
  assert.equal(w.m.attempt(a)?.state, 'ended', 'the end went through the transport');
});

test('bindAttempt: once, only while the attempt is an intent, a 64-hex digest; attempt() returns the binding, worktree and scope (review H1, M4)', async () => {
  const w = await world();
  const a = w.intent('T1', false);
  assert.equal(w.m.bindAttempt({ commandId: cmd(), attemptId: a, bindingDigest: 'x' }).ok, false);
  ok(w.m.bindAttempt({ commandId: cmd(), attemptId: a, bindingDigest: B }));
  assert.equal(w.m.bindAttempt({ commandId: cmd(), attemptId: a, bindingDigest: 'd'.repeat(64) }).ok, false, 'write-once');
  const row = w.m.attempt(a)!;
  assert.deepEqual([row.bindingDigest, row.scope, typeof row.worktree], [B, SCOPE, 'string']);
  ok(w.m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'abandoned', actor: 'service' }));
  const b = w.intent('T2', false);
  ok(w.m.transitionTask({ commandId: cmd(), runId: w.runId, taskId: 'T2', to: 'running', actor: 'service' }));
  assert.equal((w.m.transitionAttempt({ commandId: cmd(), attemptId: b, to: 'launched', actor: 'supervisor', pid: 1, pidStart: 1, session: sess() }) as { code?: string }).code, 'binding', 'never launched unbound (V1M-T15c)');
  ok(w.m.bindAttempt({ commandId: cmd(), attemptId: b, bindingDigest: B }));
  ok(w.m.transitionAttempt({ commandId: cmd(), attemptId: b, to: 'launched', actor: 'supervisor', pid: 1, pidStart: 1, session: sess() }));
  assert.equal(w.m.bindAttempt({ commandId: cmd(), attemptId: b, bindingDigest: 'd'.repeat(64) }).ok, false, 'never after launch');
});

test('runtime: boot reconciles before it watches and waits for a service-exit stop; Quit stops before any port call and awaits the stops; unprovisioned launches nothing (review H2, L7, L8)', async () => {
  const w = await world();
  const order: string[] = [];
  const sup = fakeSupervisor(w.runId);
  sup.held.length = 0;
  const watches = { watch: (r: string) => { order.push('watch:' + r); }, unwatch: () => {}, watching: () => [] as string[] };
  const live = wire(w.local);
  const rt = createMissionRuntime({ port: live.remote.port, reset: (why) => live.remote.reset(why), supervisor: sup, pending: createPendingEnds(join(w.data, 'missions')), stops: createStopMarks(join(w.data, 'missions')),
    live: createLiveSpend(), watches, now: () => w.clock.t });
  rt.serviceExit();
  const booted = rt.boot();
  await booted;
  const iExit = sup.calls.indexOf('stopped-all'), iRec = sup.calls.indexOf('reconcile');
  assert.ok(iExit >= 0 && iRec > iExit, 'boot waits for the exit stop: ' + sup.calls.join(','));
  assert.deepEqual(order, ['watch:' + w.runId], 'every running run is watched after reconcile');
  // Quit with a hung service: blockAll and stopAll first, and the stops are awaited
  const hung = wire(w.local, { drop: true });
  const sup2 = fakeSupervisor(w.runId);
  const rt2 = createMissionRuntime({ port: hung.remote.port, reset: (why) => hung.remote.reset(why), supervisor: sup2, pending: createPendingEnds(join(w.data, 'm2')), stops: createStopMarks(join(w.data, 'm2')),
    live: createLiveSpend(), watches, now: () => w.clock.t });
  await rt2.quit();
  assert.deepEqual(sup2.calls.slice(0, 2), ['blockAll', 'stopAll:quit'], 'review H2: stops start from local leases before any port call');
  assert.ok(sup2.calls.includes('stopped-all'), 'Quit returns only after the stops finished');
  // unprovisioned: no supervisor, boot and quit do nothing harmful
  const rt3 = createMissionRuntime({ port: live.remote.port, reset: () => {}, supervisor: null, pending: createPendingEnds(join(w.data, 'm3')), stops: createStopMarks(join(w.data, 'm3')), live: createLiveSpend(), watches, now: () => w.clock.t });
  assert.equal(rt3.provisioned, false);
  await rt3.boot();
  await rt3.quit();
  assert.deepEqual(await rt3.stop(w.runId), { journaled: true, durable: true, results: [] }, 'Stop still journals through the service (V1M-T17b2: durable)');
});

test('runtime.resume: a timed-out resume re-reads the run and opens the gate only for a running run (review L7)', async () => {
  const w = await world();
  ok(w.m.loseAuthorityJournal({ commandId: cmd(), runId: w.runId, reason: 'threshold', inflight: [] }));
  const slow = wire(w.local, { delayOps: { resume: 150 } }); // longer than the slow-op timeout, still delivered
  const sup = fakeSupervisor(w.runId);
  const order: string[] = [];
  const watches = { watch: (r: string) => { order.push('watch:' + r); }, unwatch: () => {}, watching: () => [] as string[] };
  const rt = createMissionRuntime({ port: slow.remote.port, reset: () => {}, supervisor: sup, pending: createPendingEnds(join(w.data, 'missions')), stops: createStopMarks(join(w.data, 'missions')), live: createLiveSpend(), watches, now: () => w.clock.t });
  const run = w.m.run(w.runId);
  const grantDigest = run && run !== 'unavailable' ? String(run.grantDigest) : '';
  await rt.resume(w.runId, { approvalId: cmd(), grantDigest });
  const after = w.m.run(w.runId);
  assert.equal(after !== 'unavailable' && after?.state, 'running', 'the resume committed after the timeout');
  assert.deepEqual(order, ['watch:' + w.runId], 'the re-read saw running: watched');
  assert.ok(sup.calls.includes('unblock:' + w.runId), 'and the gate opened');
});

test('code review: a failed resume opens the gate only for a timed-out resume of a paused run with no stop mark; a boot spanning a second service exit never clears its gates; rejecting stops are observed', async () => {
  const w = await world();
  ok(w.m.loseAuthorityJournal({ commandId: cmd(), runId: w.runId, reason: 'threshold', inflight: [] }));
  const run = w.m.run(w.runId);
  const grantDigest = run && run !== 'unavailable' ? String(run.grantDigest) : '';
  const slow = wire(w.local, { delayOps: { resume: 150 } });
  const sup = fakeSupervisor(w.runId);
  const order: string[] = [];
  const watches = { watch: (r: string) => { order.push('watch:' + r); }, unwatch: () => {}, watching: () => [] as string[] };
  const stops = createStopMarks(join(w.data, 'm-marked'));
  stops.add(w.runId); // the owner stopped it while the journal was down
  const rt = createMissionRuntime({ port: slow.remote.port, reset: () => {}, supervisor: sup, pending: createPendingEnds(join(w.data, 'm-marked')), stops, live: createLiveSpend(), watches, now: () => w.clock.t });
  await rt.resume(w.runId, { approvalId: cmd(), grantDigest });
  assert.deepEqual([order, sup.calls.includes('unblock:' + w.runId)], [[], false], 'code review 1: a stop mark wins over a re-read');
  // a boot that spans a second service exit
  const x = await world();
  const sx = fakeSupervisor(x.runId);
  sx.held.length = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const slowSup = { ...sx, reconcile: async () => { await gate; return { ok: true as const, value: [] as { id: string; stopped: boolean; user: string; runId: string }[] }; } };
  const xw = wire(x.local);
  const rx = createMissionRuntime({ port: xw.remote.port, reset: () => {}, supervisor: slowSup, pending: createPendingEnds(join(x.data, 'missions')), stops: createStopMarks(join(x.data, 'missions')), live: createLiveSpend(), watches, now: () => x.clock.t });
  const booting = rx.boot();
  await settle(5);
  void rx.serviceExit(); // a second exit while boot 1 reconciles
  release();
  await booting;
  assert.equal(slowSup.blocked('any-run'), true, 'code review 2: the gates stay closed until the next boot');
  assert.ok(!sx.calls.slice(sx.calls.lastIndexOf('blockAll')).includes('clearAll'), sx.calls.join(','));
  // rejecting stops never escape
  const y = await world();
  const sy = { ...fakeSupervisor(y.runId), stopAll: async () => { throw new Error('launcher gone'); } };
  const yw = wire(y.local, { drop: true });
  const ry = createMissionRuntime({ port: yw.remote.port, reset: () => {}, supervisor: sy, pending: createPendingEnds(join(y.data, 'missions')), stops: createStopMarks(join(y.data, 'missions')), live: createLiveSpend(), watches, now: () => y.clock.t });
  await ry.serviceExit();
  await assert.rejects(ry.quit(), /launcher gone/, 'Quit reports the failure to its caller (which still stops the service)');
});

test('code review 4/6: the spawned binding is the journaled one even if the caller mutates its options during authority; replies with undefined keys still cross', async () => {
  const w = await world();
  const S = sess();
  const a = w.intent('T1');
  const so: Record<string, unknown> = { intentDigest: B, binding: { leaseId: 'L1', attemptId: a, session: S, principal: 'xaibo-author-1', scopeSha: SCOPE_SHA } };
  let got: Record<string, unknown> | null = null;
  const start = ((o: Record<string, unknown>) => { got = o; return { ok: true as const, value: { held: { pid: 4321 } } }; }) as never;
  const port = { ...w.local, authorize: async (c: Parameters<typeof w.local.authorize>[0]) => { so.intentDigest = 'f'.repeat(64); return w.local.authorize(c); } };
  ok(await launchAttempt({ port, supervisor: fakeSupervisor(w.runId), runId: w.runId, leaseId: 'L1', session: S, pending: createPendingEnds(join(w.data, 'missions')), now: () => w.clock.t, start, live: createLiveSpend(), attemptId: a, startOptions: so }));
  assert.equal((got as unknown as Record<string, unknown>).intentDigest, B, 'set from the attempt row after the caller options');
  const local = { ...w.local, runState: async () => ({ state: 'running', extra: undefined }) as never };
  assert.deepEqual(await answerMission(local, { id: 9, op: 'runState', args: [w.runId] }), { v: 1, type: 'mission', id: 9, ok: true, value: { state: 'running' } });
});

test('re-review: an owner Stop in flight wins over a timed-out resume fallback', async () => {
  const w = await world();
  ok(w.m.loseAuthorityJournal({ commandId: cmd(), runId: w.runId, reason: 'threshold', inflight: [] }));
  const run = w.m.run(w.runId);
  const grantDigest = run && run !== 'unavailable' ? String(run.grantDigest) : '';
  // production ordering: the owner presses Stop mid-resume; its journal wait (timeoutMs) outlasts the resume's timeout (slowMs)
  const net = wire(w.local, { timeoutMs: 300, slowMs: 200, delayOps: { resume: 400 }, holdOps: { requestStop: 600 } });
  const sup = fakeSupervisor(w.runId);
  const watches = { watch: () => {}, unwatch: () => {}, watching: () => [] as string[] };
  const rt = createMissionRuntime({ port: net.remote.port, reset: () => {}, supervisor: sup, pending: createPendingEnds(join(w.data, 'missions')), stops: createStopMarks(join(w.data, 'missions')), live: createLiveSpend(), watches, now: () => w.clock.t });
  const resuming = rt.resume(w.runId, { approvalId: cmd(), grantDigest });
  await settle(100);
  const stopping = rt.stop(w.runId);
  await resuming;
  assert.ok(!sup.calls.includes('unblock:' + w.runId), 'the gate the owner just closed stays closed: ' + sup.calls.join(','));
  await stopping;
});

// Gate M round 1 (XAIBO-PROD-682, Codex h2): a resume that committed but answered late restarts the loop like an answered one
test('GM-3 h2: a timed-out resume that committed restarts the run loop (drive)', async () => {
  const w = await world();
  ok(w.m.loseAuthorityJournal({ commandId: cmd(), runId: w.runId, reason: 'threshold', inflight: [] }));
  const slow = wire(w.local, { delayOps: { resume: 150 } });
  const sup = fakeSupervisor(w.runId);
  const drives: string[] = [];
  const watches = { watch: () => {}, unwatch: () => {}, watching: () => [] as string[] };
  const rt = createMissionRuntime({ port: slow.remote.port, reset: () => {}, supervisor: sup, pending: createPendingEnds(join(w.data, 'missions')), stops: createStopMarks(join(w.data, 'missions')), live: createLiveSpend(), watches, now: () => w.clock.t, drive: (r: string) => { drives.push(r); } });
  const run = w.m.run(w.runId);
  const grantDigest = run && run !== 'unavailable' ? String(run.grantDigest) : '';
  await rt.resume(w.runId, { approvalId: cmd(), grantDigest });
  assert.ok(sup.calls.includes('unblock:' + w.runId));
  assert.deepEqual(drives, [w.runId], 'the run loop restarts');
});

// Gate M round 1 (XAIBO-PROD-682, Codex h1): an owner Stop wins over a resume reply that arrives after it, timed out or not
test('GM-3 h1: a resume answered after the owner pressed Stop never reopens the gate or drives the run', async () => {
  const w = await world();
  ok(w.m.loseAuthorityJournal({ commandId: cmd(), runId: w.runId, reason: 'threshold', inflight: [] }));
  const run = w.m.run(w.runId);
  const grantDigest = run && run !== 'unavailable' ? String(run.grantDigest) : '';
  const net = wire(w.local, { timeoutMs: 1000, slowMs: 1000, delayOps: { resume: 200 }, holdOps: { requestStop: 600 } });
  const sup = fakeSupervisor(w.runId);
  const drives: string[] = [];
  const watched: string[] = [];
  const watches = { watch: (r: string) => { watched.push(r); }, unwatch: () => {}, watching: () => [] as string[] };
  const rt = createMissionRuntime({ port: net.remote.port, reset: () => {}, supervisor: sup, pending: createPendingEnds(join(w.data, 'missions')), stops: createStopMarks(join(w.data, 'missions')), live: createLiveSpend(), watches, now: () => w.clock.t, drive: (r: string) => { drives.push(r); } });
  const resuming = rt.resume(w.runId, { approvalId: cmd(), grantDigest });
  await settle(50);
  const stopping = rt.stop(w.runId);
  const r = await resuming;
  assert.ok(!sup.calls.includes('unblock:' + w.runId), 'the gate the owner closed stays closed: ' + sup.calls.join(','));
  assert.deepEqual([drives, watched], [[], []], 'no drive and no watch after the Stop');
  assert.deepEqual(r, { ok: false, code: 'stopped' }, 'GM-3 review: the owner is never told the run resumed');
  await stopping;
});

// GM-3 re-review: a run with a local stop mark (a Stop the journal never took) is never resumed in the service behind the owner's back
test('GM-3: a resume of a run with a stop mark is refused before the service is asked; the run stays paused', async () => {
  const w = await world();
  ok(w.m.loseAuthorityJournal({ commandId: cmd(), runId: w.runId, reason: 'threshold', inflight: [] }));
  const run = w.m.run(w.runId);
  const grantDigest = run && run !== 'unavailable' ? String(run.grantDigest) : '';
  const stops = createStopMarks(join(w.data, 'm-gm3'));
  stops.add(w.runId);
  const sup = fakeSupervisor(w.runId);
  const watches = { watch: () => {}, unwatch: () => {}, watching: () => [] as string[] };
  const rt = createMissionRuntime({ port: wire(w.local).remote.port, reset: () => {}, supervisor: sup, pending: createPendingEnds(join(w.data, 'm-gm3')), stops, live: createLiveSpend(), watches, now: () => w.clock.t });
  assert.deepEqual(await rt.resume(w.runId, { approvalId: cmd(), grantDigest }), { ok: false, code: 'stopped' });
  const after = w.m.run(w.runId);
  assert.equal(after !== 'unavailable' && after?.state, 'paused', 'the service never committed a resume');
});
