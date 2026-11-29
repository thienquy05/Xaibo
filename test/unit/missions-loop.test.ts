// XAIBO-PROD-652 (V1M-T15g; design .handoff/v1m-t15g-design.md v2 and its security review): main's run loop over fakes, with the real
// launchAttempt. Order per task: preflight -> start -> watch -> author lease -> next attempt -> ACEs -> bindLaunch -> bindAttempt -> spawn
// (never before the binding is journaled: the D-M-13 ordering test) -> end (bounded) -> author stop -> ACE revoke -> verifier. Failures
// abandon the intent and launch nothing; a verifier that cannot run refuses before any lease; leftover ACEs block every lease.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRunLoop } from '../../src/main/missions/loop.ts';
import { createLiveSpend, createPendingEnds } from '../../src/main/missions/authority.ts';
import { MISSION_OPS, parseMissionAsk } from '../../src/shared/ipc.ts';
import { tempDir } from '../helpers/tmp.ts';

const RUN = 'r-1';
const SCOPE = JSON.stringify({ schema: 1, base: 'a'.repeat(40), worktreeId: 'w1', claimKeys: ['src/a.ts'], writePaths: ['src/a.ts'] });
const SCOPE_SHA = createHash('sha256').update(SCOPE).digest('hex');
const B = 'b'.repeat(64);
const USAGE = { tokens: { uncachedInput: 1, cacheRead: 0, cacheWrite: 0, output: 1 }, tokenCoverage: 'full', amountUsd: 0.01, basis: 'agent_reported', coverage: 'full', gaps: [], messages: 1 };
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

function world(o: { reviewCode?: string; startCode?: string; preflightThrows?: boolean; tasks?: number; bindAttempt?: boolean; bind?: boolean; preflight?: string | null; acesPending?: boolean; revoke?: boolean[]; verifier?: { ok: boolean; reason?: string }; end?: boolean; state?: string } = {}) {
  const calls: string[] = [];
  let left = o.tasks ?? 1;
  let n = 0;
  const attempts = new Map<string, Record<string, unknown>>();
  const port = {
    checkPlan: async () => { calls.push('checkPlan'); return { ok: true, ids: ['m0000000000000001'], checkDigest: '9'.repeat(64), managed: 'none' }; },
    runState: async () => o.state ?? 'approved',
    startRun: async () => { calls.push('startRun'); return { ok: true }; },
    nextAttempt: async (c: { principal: string; runId?: string }) => {
      calls.push('nextAttempt');
      if (left-- <= 0) return { ok: false, code: 'idle' };
      const id = 'att-' + (++n);
      attempts.set(id, { state: 'intent', n: 1, taskId: 'T' + n, runId: (c as { runId?: string }).runId ?? RUN, principal: c.principal, contractDigest: 'c'.repeat(64), bindingDigest: null, worktree: 'w1', scope: SCOPE });
      return { ok: true, attemptId: id, taskId: 'T' + n, worktreeId: 'w1', cwd: '/m/wt-' + n, root: '/m', base: 'a'.repeat(40), head: 'a'.repeat(40), writePaths: ['src/a.ts'], scopeSha: SCOPE_SHA, prompt: '{"schema":1}', managed: 'none' };
    },
    attempt: async (id: string) => attempts.get(id) ?? null,
    bindAttempt: async (c: { attemptId: string; bindingDigest: string }) => {
      calls.push('bindAttempt');
      if (o.bindAttempt === false) return { ok: false, code: 'conflict' };
      attempts.get(c.attemptId)!.bindingDigest = c.bindingDigest;
      return { ok: true, value: c.attemptId };
    },
    abandonAttempt: async (id: string) => { calls.push('abandon'); attempts.get(id)!.state = 'abandoned'; return { ok: true }; },
    authorize: async () => ({ ok: true, limits: { attempt: { turns: 30, minutes: 30 }, launchCapUsd: 1, rounds: 2, retries: 1 } }),
    launched: async (c: { attemptId: string }) => { calls.push('launched'); attempts.get(c.attemptId)!.state = 'launched'; return { ok: true }; },
    endAttempt: async (c: { attemptId: string }) => { calls.push('endAttempt'); attempts.get(c.attemptId)!.state = 'ended'; return { ok: true }; },
    unrecordedSpawn: async () => ({ ok: true }),
    taskLaunched: async () => { calls.push('taskLaunched'); return { ok: true }; },
    checked: async () => { calls.push('checked'); return { ok: true }; },
    verifyFailed: async (c: { reason: string }) => { calls.push('verifyFailed:' + c.reason); return { ok: true }; },
    loseAuthority: async () => ({ ok: true, value: { paused: true, dropped: [] } }),
    recordAuthorityLost: async () => ({ ok: true }),
  };
  const blocked = new Set<string>();
  let stops = 0;
  const lease = { id: 'L1', user: 'xaibo-author-1', role: 'author' as const, runId: RUN as string, slot: 0, state: 'active' as const, at: 1 };
  const sup = {
    acquire: async (c: { role: string; runId: string }) => { calls.push('acquire:' + c.role); lease.runId = c.runId; return { ok: true as const, lease }; },
    leases: () => [lease],
    blocked: (r: string) => blocked.has(r),
    blockRun: (r: string) => { blocked.add(r); },
    inflight: () => [],
    stopRun: async () => [],
    launch: () => ({ ok: true }),
    stop: async (_id: string, why: string) => { stops++; calls.push('stop:' + why); return { ok: true as const, value: { stopped: true, elapsedMs: 1, survivors: [] as string[] } }; },
  };
  const revokes = [...(o.revoke ?? [])];
  const aces = {
    pending: () => o.acesPending === true,
    grant: async (c: { worktree: string; root: string; user: string; writePaths: string[] }) => { calls.push('grant:' + c.user + ':' + c.root + ':' + c.writePaths.join()); return { ok: true as const }; },
    revoke: async () => { calls.push('revoke'); return revokes.length ? revokes.shift()! : true; },
  };
  const starts: Record<string, unknown>[] = [];
  const start = (s: Record<string, unknown> & { onEnd: (e: unknown) => void; onStop: (w: string) => void; supervisor: { stop: (id: string, why: string) => Promise<unknown> } }) => {
    calls.push('spawn');
    starts.push(s);
    if (o.startCode) return { ok: false, code: o.startCode };
    if (o.end !== false) setTimeout(() => s.onEnd({ exit: { code: 0, signal: null }, usage: USAGE, result: null }), 5);
    return { ok: true, value: { held: { pid: 77 } } };
  };
  const loop = createRunLoop({
    port: port as never, supervisor: () => sup as never, aces: aces as never,
    watches: { watch: (r: string) => { calls.push('watch:' + r); } },
    preflight: async () => { calls.push('preflight'); if (o.preflightThrows) throw new Error('boom'); return o.preflight ?? null; },
    bind: (c: { binding: Record<string, unknown> }) => { calls.push('bind'); return o.bind === false ? { ok: false, code: 'contract-changed' } : { ok: true, digest: B }; },
    start: start as never, startOptions: () => ({ configPath: '/cfg' }),
    verifier: (async (c: { attemptId: string }) => { calls.push('verifier:' + c.attemptId); return o.verifier ?? { ok: true, evidenceId: 'ev1', snapshot: { dir: '/nonexistent/xaibo-snapshot', digest: 'f'.repeat(64), entries: [] }, baseTree: [], oidFormat: 'sha1' }; }) as never,
    reviewer: (async (c: { attemptId: string }) => { calls.push('reviewer:' + c.attemptId); return { code: o.reviewCode ?? 'verified' }; }) as never,
    finisher: (async () => { calls.push('finisher'); return { code: 'completed' }; }) as never,
    pending: createPendingEnds(tempDir('xlp-')), live: createLiveSpend(), now: Date.now,
    newSession: () => '00000000-0000-4000-8000-000000000001', endWaitMs: () => 200,
  });
  return { loop, calls, starts, sup, get stops() { return stops; } };
}
const at = (calls: string[], p: string) => calls.findIndex((c) => c.startsWith(p));

test('order per task: preflight -> start -> watch -> author lease -> next -> ACEs -> bind -> bindAttempt -> spawn -> end -> author stop -> revoke -> verifier -> checked; idle ends the drive with the lease stopped', async () => {
  const w = world();
  const r = await w.loop.drive(RUN);
  assert.equal(r.code, 'completed', 'T15j: idle -> the finisher\'s code');
  const c = w.calls;
  for (const [a, b] of [['preflight', 'startRun'], ['startRun', 'watch:'], ['watch:', 'acquire:author'], ['acquire:author', 'nextAttempt'], ['nextAttempt', 'grant:'], ['grant:', 'bind'],
    ['bind', 'bindAttempt'], ['bindAttempt', 'spawn'], ['spawn', 'taskLaunched'], ['endAttempt', 'stop:ended'], ['stop:ended', 'revoke'], ['revoke', 'verifier:'], ['verifier:', 'checked'], ['checked', 'reviewer:']] as const)
    assert.ok(at(c, a) >= 0 && at(c, a) < at(c, b), a + ' before ' + b + ': ' + c.join(' '));
  assert.ok(c.includes('grant:xaibo-author-1:/m:src/a.ts'), 'H3: the root is passed for the per-lease search entry');
  assert.equal(c.filter((x) => x === 'stop:idle').length, 1, 'the idle lease is stopped');
  assert.ok(at(c, 'stop:idle') < at(c, 'finisher'), 'T15j: an idle author leg finishes the run (inside the lock, after the lease)');
  const s = w.starts[0]!;
  assert.equal(s.intentDigest, B);
  assert.equal(s.approvedManaged, 'none');
  assert.equal(s.contract, 'claude-author', 'T15h: the provisioned author contract id (T15g used "author")');
  assert.equal(s.cwd, '/m/wt-1');
  assert.deepEqual((s.binding as { scopeSha: string }).scopeSha, SCOPE_SHA);
  assert.equal(s.configPath, '/cfg');
});

test('D-M-13 ordering: a refused bindAttempt or a failed bindLaunch never spawns; the intent is abandoned, the lease stopped and the ACEs revoked', async () => {
  for (const o of [{ bindAttempt: false }, { bind: false }]) {
    const w = world(o);
    await w.loop.drive(RUN);
    assert.equal(w.calls.includes('spawn'), false, JSON.stringify(o) + ': ' + w.calls.join(' '));
    assert.ok(w.calls.includes('abandon'));
    assert.ok(w.calls.includes('revoke'));
    assert.ok(w.calls.some((x) => x.startsWith('stop:')));
    if (o.bind === false) assert.equal(w.calls.includes('bindAttempt'), false);
  }
});

test('M7: a verifier that cannot run refuses before the run starts or any lease; leftover ACEs that cannot be revoked block every lease', async () => {
  const w = world({ preflight: 'containment' });
  assert.equal((await w.loop.drive(RUN)).code, 'verifier-unavailable');
  assert.equal(w.calls.includes('startRun'), false);
  assert.equal(w.calls.some((x) => x.startsWith('acquire')), false);
  const a = world({ acesPending: true, revoke: [false] });
  assert.equal((await a.loop.drive(RUN)).code, 'acl-unrevoked');
  assert.equal(a.calls.some((x) => x.startsWith('acquire')), false);
});

test('H1: a revoke that fails after the attempt parks the task verify-acl and skips the verifier', async () => {
  const w = world({ revoke: [false] });
  assert.equal((await w.loop.drive(RUN)).code, 'acl-unrevoked');
  assert.ok(w.calls.includes('verifyFailed:acl'));
  assert.equal(w.calls.some((x) => x.startsWith('verifier:')), false);
});

test('verifier outcomes: a failure parks verify-<reason>; not-running records nothing; two tasks run one after another', async () => {
  const f = world({ verifier: { ok: false, reason: 'check-failed' } });
  await f.loop.drive(RUN);
  assert.ok(f.calls.includes('verifyFailed:check-failed'));
  const n = world({ verifier: { ok: false, reason: 'not-running' } });
  await n.loop.drive(RUN);
  assert.equal(n.calls.some((x) => x.startsWith('verifyFailed')), false);
  const two = world({ tasks: 2 });
  await two.loop.drive(RUN);
  assert.equal(two.calls.filter((x) => x === 'spawn').length, 2);
  assert.ok(at(two.calls, 'verifier:att-1') < two.calls.lastIndexOf('spawn'), 'serial: the first task is verified before the second spawns');
});

test('M6: the wait for the end is bounded: no end -> author-hung, the lease stopped and revoked, no verifier', async () => {
  const w = world({ end: false });
  assert.equal((await w.loop.drive(RUN)).code, 'author-hung');
  assert.ok(w.calls.includes('verifyFailed:author-hung'));
  assert.ok(w.calls.includes('revoke'));
  assert.equal(w.calls.some((x) => x.startsWith('verifier:')), false);
});

test('L17: a stop already started by the monitor is the one the loop waits for (memoized per lease); a second drive of the run joins the first', async () => {
  const w = world();
  const p1 = w.loop.drive(RUN), p2 = w.loop.drive(RUN);
  assert.equal(p1, p2);
  await p1;
  const s = w.starts[0]!;
  const sup = s.supervisor as { stop: (id: string, why: string) => Promise<unknown> };
  const before = w.stops;
  const a = await sup.stop('L1', 'again');
  assert.equal(w.stops, before, 'no second supervisor stop for the same lease');
  assert.deepEqual((a as { ok: boolean }).ok, true);
});

test('a running run is not started again and is watched before the lease; a blocked or unprovisioned run never acquires', async () => {
  const w = world({ state: 'running' });
  await w.loop.drive(RUN);
  assert.equal(w.calls.includes('startRun'), false);
  assert.ok(at(w.calls, 'watch:') < at(w.calls, 'acquire'));
  const b = world();
  b.sup.blockRun(RUN);
  assert.equal((await b.loop.drive(RUN)).code, 'blocked');
  assert.equal(b.calls.some((x) => x.startsWith('acquire')), false);
});

test('XAIBO-PROD-654 (V1M-T15i): the renderer may start the containment evidence run with no arguments only', () => {
  assert.deepEqual(parseMissionAsk({ op: 'missionContainment' }), { op: 'missionContainment' });
  assert.equal(parseMissionAsk({ op: 'missionContainment', path: '/tmp/x' }), null);
});

test('IPC: the dispatch operations are parent-channel mission ops only; the renderer parser refuses them', () => {
  for (const op of ['startRun', 'checkPlan', 'nextAttempt', 'taskLaunched', 'verifyInputs', 'recordCheckEvidence', 'checked', 'verifyFailed']) {
    assert.ok((MISSION_OPS as readonly string[]).includes(op), op);
    assert.equal(parseMissionAsk({ op, runId: RUN }), null, op);
  }
});

test('review (code H2 / security H1): one author leg at a time across runs: grants and revokes of two runs never interleave', async () => {
  const w = world({ tasks: 2, state: 'running' });
  await Promise.all([w.loop.drive('r-a'), w.loop.drive('r-b')]);
  const seq = w.calls.filter((c) => c.startsWith('grant:') || c === 'revoke').map((c) => (c === 'revoke' ? 'R' : 'G')).join('');
  assert.match(seq, /^(GR)+$/, seq);
  assert.equal(w.calls.filter((c) => c === 'spawn').length, 2);
});

test('security review M2: a preflight that throws fails closed', async () => {
  const w = world({ preflightThrows: true });
  assert.equal((await w.loop.drive(RUN)).code, 'verifier-unavailable');
  assert.equal(w.calls.some((x) => x.startsWith('acquire')), false);
});

test('code review M4: a task-local failure (a refused binding) moves on to the next task, at most three in a row', async () => {
  const w = world({ tasks: 5, bindAttempt: false });
  await w.loop.drive(RUN);
  assert.equal(w.calls.filter((c) => c === 'bindAttempt').length, 3);
  assert.equal(w.calls.includes('spawn'), false);
});

test('re-review L: an environment-wide launch refusal (no model table) ends the drive at the first task instead of parking three', async () => {
  const w = world({ tasks: 5, startCode: 'models' });
  assert.equal((await w.loop.drive(RUN)).code, 'models');
  assert.equal(w.calls.filter((c) => c === 'spawn').length, 1);
});

test('T15h: the review outcome verified, ready or parked moves on; any other review code ends the drive', async () => {
  const a = world({ tasks: 2, reviewCode: 'ready' });
  await a.loop.drive(RUN);
  assert.equal(a.calls.filter((c) => c.startsWith('reviewer:')).length, 2);
  const b = world({ tasks: 2, reviewCode: 'contract-changed' });
  assert.equal((await b.loop.drive(RUN)).code, 'contract-changed');
  assert.equal(b.calls.filter((c) => c === 'spawn').length, 1);
});
