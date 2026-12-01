// XAIBO-PROD-644 (V1M-T13; design .handoff/v1m-t13-design.md v2 and its review): conflict disposition and monotonic escalation
// with real git in temp repositories. A conflict parks even a verified task (never an integrator), its dependents park as blocked, the
// chain goes on with independent work; markers are refused; an unresolved package comes only from the checked, marker-free bytes; a
// resolution is small only inside both small tasks' claims, large is permanent, a failed resolution check latches large; escalation rows
// can never be changed or removed; questions from agent output always park; findings follow Q38. Synthetic repositories only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { resolveRepository } from '../../src/service/history/repository.ts';
import { resolveGit } from '../../src/service/worktrees/engine.ts';
import { freeze } from '../../src/service/missions/snapshot.ts';
import { createIntegration } from '../../src/service/missions/integration.ts';
import { acceptDefault, hasMarkers, resolutionTier, unresolvedPackage } from '../../src/service/missions/escalation.ts';
import { PRESETS, type Policy } from '../../src/service/missions/policy.ts';
import { CONTROLS } from '../../src/service/missions/containment.ts';
import type { CheckRunner } from '../../src/service/missions/verification.ts';
import type { TasksDoc } from '../../src/service/missions/tasks.ts';
import { tempDir } from '../helpers/tmp.ts';
import { approveWithGrant, bindFirst } from '../helpers/mission-grant.ts';

const GIT = resolveGit();
const skip = !GIT && 'no git on this machine';
let seq = 0;
const cmd = () => 'es-' + (++seq);
const G = 'c'.repeat(64);
const ok = <T extends { ok: boolean }>(r: T) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const POLICY = { ...PRESETS.balanced, tokens: 1000, costUsd: 10 } as Policy;
const CUR = { profileSha: 'a'.repeat(64), sandboxExecSha: 'b'.repeat(64), launcherSha: 'c'.repeat(64), macosBuild: '25A1' };
const REC = { ...CUR, at: 1, positive: true, controls: CONTROLS.map((name) => ({ name, denied: true, inverseAllowed: true })) };
const refusing: CheckRunner = async () => ({ exit: 1, signal: null, timedOut: false, output: 'Operation not permitted', cut: false, cleaned: true, stopped: true, refused: false, denied: true });
const sessionId = () => ['aaaaaaaa', '0000', '4000', '8000', String(++seq).padStart(12, '0')].join('-');
/** D-M-53 C1: every Xaibo integration call leaves the owner's index and HEAD byte for byte as they were just before it. */
async function untouched<R>(s: { ownerState: () => string[] }, f: () => Promise<R>): Promise<R> {
  const before = s.ownerState();
  const r = await f();
  assert.deepEqual(s.ownerState(), before, 'the owner index and HEAD are untouched');
  return r;
}

type T = { id: string; deps?: string[]; files: Record<string, string | null>; tier?: 'small' | 'large' }; // null: the file is deleted
async function setup(tasks: T[], o: { decisions?: { id: string; kind: string; qDigest: string; text: string }[] } = {}) {
  const dir = realpathSync(tempDir('xes-'));
  const env = { PATH: '/usr/bin:/bin', HOME: join(dir, 'home'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  mkdirSync(env.HOME);
  const g = (cwd: string, ...args: string[]) => execFileSync(GIT!, ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, env, encoding: 'utf8' }).trim();
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  g(repo, '-c', 'init.defaultBranch=main', 'init', '-q');
  for (const f of ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts']) writeFileSync(join(repo, f), f + '\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-qm', 'init');
  const base = g(repo, 'rev-parse', 'HEAD');
  const data = join(dir, 'data');
  mkdirSync(data, { mode: 0o700 });
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'backups') });
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly });
  const repoKey = (resolveRepository(repo) as { key: string }).key;
  const template = { repoKey, repoTop: repo, base, branchPrefix: 'mission/m1', root: join(dir, 'wts'), create: true as const };
  const inputsDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode(JSON.stringify({ schema: 1, seq: ++seq, decisions: o.decisions ?? [] })) })).value;
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey, root: 'docs/m1', taskIds: tasks.map((t) => t.id), inputsDigest })).value;
  const { grantDigest } = approveWithGrant(m, { runId, inputsDigest, cmd, repoKey });
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }));
  const doc = { tasks: tasks.map((t) => ({ id: t.id, title: 'Task ' + t.id, role: 'code', tier: t.tier ?? 'small', deps: t.deps ?? [], claims: Object.keys(t.files), acceptance: [], agent: null, tags: [], checks: [] })) } as unknown as TasksDoc;
  // XAIBO-PROD-687: a fresh engine over the same store and options, as after an app restart
  const mkInteg = () => createIntegration({ store: m, git: GIT!, dataDir: data, template, target: 'main', doc, allowedUids: [process.getuid!()], oidFormat: 'sha1', authorize: () => ({ ok: true }) });
  const integ = mkInteg();
  const worktree = (t: T, onBase: string) => {
    const wt = join(dir, 'wt-' + t.id + '-' + (++seq));
    mkdirSync(join(wt, 'src'), { recursive: true });
    writeFileSync(join(wt, '.git'), 'gitdir: /elsewhere\n');
    for (const f of ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts']) writeFileSync(join(wt, f), g(repo, 'show', onBase + ':' + f) + '\n');
    for (const [f, c] of Object.entries(t.files)) { if (c === null) rmSync(join(wt, f)); else writeFileSync(join(wt, f), c); }
    return wt;
  };
  const verified = (t: T, onBase = base, review = true, o: { writePaths?: string[] } = {}) => {
    const wt = worktree(t, onBase);
    const snaps = join(dir, 'snaps-' + (++seq));
    mkdirSync(snaps, { mode: 0o700 });
    const fz = freeze({ worktree: wt, into: snaps, allowedUids: [process.getuid!()], oidFormat: 'sha1' });
    assert.ok(fz.ok, JSON.stringify(fz));
    if (m.task(runId, t.id)?.state !== 'ready') ok(m.transitionTask({ commandId: cmd(), runId, taskId: t.id, to: 'ready', actor: 'service' }));
    ok(m.claim({ commandId: cmd(), runId, taskId: t.id, paths: Object.keys(t.files) }));
    const wid = 'w-' + t.id + '-' + (++seq);
    s.db.prepare("INSERT INTO mission_worktrees (id, run_id, task_id, repo_key, root, path, path_key, branch, branch_key, base, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'created', 1, 1)")
      .run(wid, runId, t.id, repoKey, dir, wt, 'k' + wid, 'b' + wid, 'bk' + wid, onBase);
    const scope = JSON.stringify({ schema: 1, base: onBase, worktreeId: wid, claimKeys: [], writePaths: o.writePaths ?? Object.keys(t.files) });
    const session = '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0');
    const a = ok(m.recordIntent({ commandId: cmd(), runId, taskId: t.id, principal: 'xaibo-author-1', worktree: wt, contractDigest: G, agent: 'codex', scope })).value.attemptId;
    ok(m.transitionTask({ commandId: cmd(), runId, taskId: t.id, to: 'running', actor: 'service' }));
    ok(m.transitionAttempt({ ...bindFirst(m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session }));
    ok(m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'ended', actor: 'supervisor' }));
    ok(m.transitionTask({ commandId: cmd(), runId, taskId: t.id, to: 'awaiting-evidence', actor: 'service' }));
    const check = ok(m.recordEvidence({ commandId: cmd(), attemptId: a, kind: 'check', digest: G, body: JSON.stringify({ snapshotDigest: fz.snapshot.digest }) })).value;
    if (review) {
      const r = ok(m.recordReviewIntent({ commandId: cmd(), runId, taskId: t.id, attemptId: a, principal: 'xaibo-reviewer-1', session: '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0'), contractDigest: G, snapshotDigest: fz.snapshot.digest, promptSha: G, diffSha: G, agent: 'claude-code' })).value;
      ok(m.transitionReview({ commandId: cmd(), reviewId: r, to: 'launched' }));
      const ev = ok(m.completeReview({ commandId: cmd(), reviewId: r, verdict: 'approve', findingsDigest: G, body: JSON.stringify({ reviewId: r, verdict: 'approve', snapshotDigest: fz.snapshot.digest, checkEvidenceId: check, sameFamily: false, q39: false }) })).value.evidenceId!;
      ok(m.transitionTask({ commandId: cmd(), runId, taskId: t.id, to: 'verified', actor: 'service', evidence: [check, ev] }));
    }
    return { wt, attemptId: a, session };
  };
  const side = (file: string, content: string) => { g(repo, 'checkout', '-qb', 'side' + (++seq)); writeFileSync(join(repo, file), content); g(repo, 'commit', '-qam', 'side'); const h = g(repo, 'rev-parse', 'HEAD'); g(repo, 'checkout', '-q', 'main'); return h; };
  const ownerState = () => [readFileSync(join(repo, '.git', 'index')).toString('hex'), readFileSync(join(repo, '.git', 'HEAD'), 'utf8')];
  return { dir, repo, base, data, m, s, integ, mkInteg, runId, repoKey, doc, g, verified, side, worktree, grantDigest, ownerState };
}

test('a conflict parks even a verified task and its dependents (never an integrator); the chain goes on with independent work; the run is not complete and the owner cannot unpark a blocked dependent (review H1, L6)', { skip }, async () => {
  const x = await setup([{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }, { id: 'T3', files: { 'src/b.ts': 'b3\n' } }, { id: 'T4', files: { 'src/c.ts': 'c4\n' } }, { id: 'T5', deps: ['T3'], files: { 'src/d.ts': 'd5\n' } }]);
  x.verified({ id: 'T1', files: { 'src/a.ts': 'a2\n' } });
  x.verified({ id: 'T3', files: { 'src/b.ts': 'b3\n' } }, x.side('src/b.ts', 'side\n'));
  x.verified({ id: 'T4', files: { 'src/c.ts': 'c4\n' } });
  const b = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
  ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T1' })));
  assert.deepEqual(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T3' })), { ok: false, code: 'conflict' });
  assert.equal(x.m.task(x.runId, 'T3')?.state, 'parked');
  assert.equal(x.m.task(x.runId, 'T5')?.state, 'parked');
  const facts = new Map(x.m.taskFacts(x.runId).map((f) => [f.taskId, f.blocked]));
  assert.deepEqual([facts.get('T3'), facts.get('T5')], ['conflict', 'blocked-dependency']);
  const esc = x.m.escalations(x.runId);
  assert.ok(esc.some((e) => e.kind === 'conflict' && e.taskId === 'T3' && JSON.stringify(e.detail).includes('src/b.ts')));
  ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T4' })));
  const c = x.m.runCompletion(x.runId);
  assert.deepEqual([c.complete, c.escalated], [false, true]);
  assert.deepEqual(x.m.ownerTransitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T5', to: 'ready', approval: { approvalId: cmd(), grantDigest: x.grantDigest } }), { ok: false, code: 'blocked' }, 'blocked while its dependency is parked for a conflict');
  assert.equal(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T4', to: 'parked', actor: 'service', reason: 'stopped' }).ok, false, 'code review M1: verified work parks only through an escalation');
  ok(x.m.ownerTransitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T3', to: 'ready', approval: { approvalId: cmd(), grantDigest: x.grantDigest } }));
  ok(x.m.ownerTransitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T5', to: 'ready', approval: { approvalId: cmd(), grantDigest: x.grantDigest } })); // its dependency is no longer parked
  assert.equal(x.m.runCompletion(x.runId).escalated, true, 'unparking never clears the escalation');
});


test('V1M-T15a measured resolution (D-M-09 blocker, review H3/M4): the tier comes from diff-tree of the task worktree against the chain head the conflict recorded; outside the claims is large; the measured snapshot is stored and a later different check latches large', { skip }, async () => {
  const tasks: T[] = [{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }, { id: 'T3', files: { 'src/b.ts': 'b3\n' } }];
  const conflicted = async () => {
    const x = await setup(tasks);
    x.verified(tasks[0]!);
    const t3 = x.verified(tasks[1]!, x.side('src/b.ts', 'side\n'));
    const b = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
    const c1 = ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T1' }))).value;
    assert.deepEqual(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T3' })), { ok: false, code: 'conflict' });
    const conflict = x.m.escalations(x.runId).find((e) => e.kind === 'conflict' && e.taskId === 'T3')!;
    // code review 3: policy and mission root come from the store (stored grant, run row); the caller can only raise the tier
    const measure = (o: { securityFailed?: boolean } = {}) => untouched(x, () => x.integ.measureResolution({ runId: x.runId, taskId: 'T3', conflictId: conflict.id, ...o }));
    return { x, t3, c1, conflict, measure };
  };
  const a = await conflicted();
  assert.equal((a.conflict.detail as { chainHead?: string }).chainHead, a.c1, 'the store records the chain head the conflict was against');
  // the worktree still holds the side base: a.ts would revert T1's change, an edit outside T3's claims
  const big = ok(await a.measure()).value;
  assert.equal(big.tier, 'large');
  assert.ok(big.reasons.includes('outside-intersection'), JSON.stringify(big));
  assert.equal(a.x.m.tierLatched(a.x.runId, 'T3'), true, 'large is latched by the store');
  const b = await conflicted();
  writeFileSync(join(b.t3.wt, 'src', 'a.ts'), 'a2\n'); // the owner resolved onto the chain: only T3's own change remains
  const small = ok(await b.measure()).value;
  assert.deepEqual([small.tier, small.reasons], ['small', []]);
  assert.match(small.measured, /^[0-9a-f]{64}$/);
  assert.equal(b.x.m.tierLatched(b.x.runId, 'T3'), false);
  ok(b.x.m.recordEvidence({ commandId: cmd(), attemptId: b.t3.attemptId, kind: 'check', digest: G, body: JSON.stringify({ snapshotDigest: small.measured }) }));
  assert.equal(b.x.m.tierLatched(b.x.runId, 'T3'), false, 'a check of the measured bytes keeps small');
  ok(b.x.m.recordEvidence({ commandId: cmd(), attemptId: b.t3.attemptId, kind: 'check', digest: G, body: JSON.stringify({ snapshotDigest: 'd'.repeat(64) }) }));
  assert.equal(b.x.m.tierLatched(b.x.runId, 'T3'), true, 'other bytes than the measured ones latch large');
  const c = await conflicted();
  writeFileSync(join(c.t3.wt, 'src', 'a.ts'), 'a2\n');
  writeFileSync(join(c.t3.wt, 'src', 'b.ts'), Buffer.from([0, 1, 2, 0]));
  assert.equal(ok(await c.measure()).value.tier, 'large', 'binary content is large');
  assert.deepEqual(await untouched(c.x, () => c.x.integ.measureResolution({ runId: c.x.runId, taskId: 'T1', conflictId: c.conflict.id })), { ok: false, code: 'not-conflicted' }, 'the conflict row names its task');
  const d = await conflicted();
  writeFileSync(join(d.t3.wt, 'src', 'a.ts'), 'a2\n');
  assert.equal(ok(await d.measure({ securityFailed: true })).value.tier, 'large', 'a failed security check only raises');
  assert.throws(() => d.x.s.db.prepare('INSERT OR REPLACE INTO mission_resolutions (id, run_id, task_id, conflict_id, snapshot_digest, tier, created_at) SELECT id, run_id, task_id, conflict_id, snapshot_digest, \'small\', created_at FROM mission_resolutions LIMIT 1').run(), 'code review 8: resolutions are never replaced');
});

test('markers: refused on the candidate path and in an unresolved package; a package comes only from the checked, marker-free bytes (review M2, M3, L3)', { skip }, async () => {
  assert.equal(hasMarkers(Buffer.from('a\n<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> x\n')), true);
  assert.equal(hasMarkers(Buffer.from('a\r\n||||||| base\r\n')), true);
  assert.equal(hasMarkers(Buffer.from('a <<<<<<< not at line start\n')), false);
  assert.equal(hasMarkers(Buffer.from([0xff, 0xfe, 0x00])), true, 'non-UTF-8 fails closed');
  const x = await setup([{ id: 'T1', files: { 'src/a.ts': 'x\n<<<<<<< HEAD\ny\n' } }]);
  x.verified({ id: 'T1', files: { 'src/a.ts': 'x\n<<<<<<< HEAD\ny\n' } });
  const b = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
  assert.deepEqual(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T1' })), { ok: false, code: 'markers' });
  assert.ok(x.m.escalations(x.runId).some((e) => e.kind === 'escalate' && e.category === 'markers'));
  const y = await setup([{ id: 'T3', files: { 'src/b.ts': 'b3\n' } }]);
  const t3 = y.verified({ id: 'T3', files: { 'src/b.ts': 'b3\n' } });
  assert.deepEqual(await unresolvedPackage({ store: y.m, runId: y.runId, taskId: 'T3', allowedUids: [process.getuid!()], oidFormat: 'sha1', authorize: () => ({ ok: true }), slug: 'm1', reason: 'x' }), { ok: false, code: 'not-conflicted' }, 'code review M3: only a conflicted, parked task');
  ok(y.m.recordConflict({ commandId: cmd(), runId: y.runId, taskId: 'T3', integrationId: 'i-1', paths: ['src/b.ts'], against: [], dependents: [] }));
  const pkg = ok(await unresolvedPackage({ store: y.m, runId: y.runId, taskId: 'T3', allowedUids: [process.getuid!()], oidFormat: 'sha1', authorize: () => ({ ok: true }), slug: 'm1', reason: 'conflict with the target' })).value;
  assert.match(pkg.title, /^Unresolved/);
  assert.ok(pkg.body.includes(y.m.taskCheck(y.runId, 'T3')!.snapshotDigest), 'the package names the checked snapshot');
  writeFileSync(join(t3.wt, 'src', 'b.ts'), 'edited after the check\n');
  assert.deepEqual(await unresolvedPackage({ store: y.m, runId: y.runId, taskId: 'T3', allowedUids: [process.getuid!()], oidFormat: 'sha1', authorize: () => ({ ok: true }), slug: 'm1', reason: 'x' }), { ok: false, code: 'stale-evidence' });
});

test('resolution reasons are a closed set of short codes, so recordResolution takes them uncut (D-M-33 item 5)', () => {
  const KNOWN = ['contributing-large', 'outside-intersection', 'unmeasurable', 'declared', 'security', 'binary', 'mode', 'sensitive', 'test-weakened', 'lines', 'files'];
  const files = [{ path: '../x', added: 1, deleted: 0, mode: '100644', oldMode: '100644' }, { path: 'src/b.bin', added: 0, deleted: 0, binary: true, mode: '100755', oldMode: '100644' },
    { path: 'test/a.test.ts', added: 0, deleted: 400, removed: true, mode: null, oldMode: '100644' },
    ...Array.from({ length: 50 }, (_, i) => ({ path: 'src/f' + i + '.ts', added: 30, deleted: 0, mode: '100644', oldMode: '100644' }))];
  const r = resolutionTier({ files, contributing: [{ id: 'A', tier: 'large', claims: ['docs/'] }], policy: POLICY, missionRoot: 'docs/m1', securityCheck: 'fail' });
  assert.ok(r.reasons.length >= 8, JSON.stringify(r.reasons));
  assert.ok(r.reasons.every((x) => KNOWN.includes(x)), JSON.stringify(r.reasons));
});

test('resolution tier: small only when every contributing task is small and every edit is inside a claim of each; large is permanent, a failed resolution check latches it, the PR and merge eligibility follow the latch (review H2, H3, M1, M6, M7)', () => {
  const f = (p: string, added = 2) => ({ path: p, added, deleted: 0, mode: '100644', oldMode: '100644' });
  const small = { files: [f('src/shared.ts')], contributing: [{ id: 'A', tier: 'small' as const, claims: ['src/shared.ts', 'src/a.ts'] }, { id: 'B', tier: 'small' as const, claims: ['src/'] }], policy: POLICY, missionRoot: 'docs/m1', securityCheck: 'pass' as const };
  assert.equal(resolutionTier(small).tier, 'small');
  assert.equal(resolutionTier({ ...small, contributing: [small.contributing[0]!, { ...small.contributing[1]!, tier: 'large' }] }).tier, 'large');
  assert.equal(resolutionTier({ ...small, files: [f('src/other.ts')] }).tier, 'large', 'an edit outside a claim of each task');
  assert.equal(resolutionTier({ ...small, files: [f('src/shared.ts', 500)] }).tier, 'large', 'the full resolution diff over the small limit');
  assert.equal(resolutionTier({ ...small, securityCheck: 'fail' }).tier, 'large');
  assert.equal(resolutionTier({ ...small, files: [f('SRC/shared.ts')] }).tier, 'large', 'exact paths: a case variant is not inside');
});

test('the store latches large permanently, invalidates the resolved attempt, and refuses to lower it; escalation rows can never change or vanish (review H2, H3, M1, M7, L1; ceiling conflictPaths)', { skip }, async () => {
  const x = await setup([{ id: 'T3', files: { 'src/b.ts': 'b3\n' } }]);
  const t3 = x.verified({ id: 'T3', files: { 'src/b.ts': 'b3\n' } });
  const conflict = ok(x.m.recordConflict({ commandId: cmd(), runId: x.runId, taskId: 'T3', integrationId: 'i-0', paths: ['src/b.ts'], against: [], dependents: [] })).value.id;
  const r1 = ok(x.m.recordResolution({ commandId: cmd(), runId: x.runId, taskId: 'T3', conflictId: conflict, tier: 'large', reasons: ['outside-intersection'], measured: G })).value;
  assert.equal(r1.tier, 'large');
  assert.equal(x.m.evidenceValidity(t3.attemptId, 'check'), 'invalidated', 'a resolution is new content: old checks no longer count');
  assert.equal(ok(x.m.recordResolution({ commandId: cmd(), runId: x.runId, taskId: 'T3', conflictId: conflict, tier: 'small', reasons: [], measured: G })).value.tier, 'large', 'never lowered');
  assert.equal(x.m.tierLatched(x.runId, 'T3'), true);
  const y = await setup([{ id: 'T3', files: { 'src/b.ts': 'b3\n' } }]);
  y.verified({ id: 'T3', files: { 'src/b.ts': 'b3\n' } });
  ok(y.m.resolutionCheckFailed({ commandId: cmd(), runId: y.runId, taskId: 'T3' }));
  assert.equal(y.m.tierLatched(y.runId, 'T3'), true, 'a failed resolution check latches large');
  for (const sql of ['UPDATE mission_escalations SET kind = \'question\'', 'DELETE FROM mission_escalations', 'UPDATE mission_tier_latch SET reason = \'x\'', 'DELETE FROM mission_tier_latch'])
    assert.throws(() => x.s.db.prepare(sql).run(), sql);
  assert.throws(() => x.s.db.prepare("INSERT OR REPLACE INTO mission_tier_latch (run_id, task_id, reason, created_at) VALUES (?, 'T3', 'x', 1)").run(x.runId), 'latch REPLACE aborts');
  // code review H-1: a conflict with many long paths is recorded (paths cut to fit), never rolled back
  const many = Array.from({ length: 64 }, (_, i) => 'src/' + 'd'.repeat(90) + '/' + i + '.ts');
  const big = x.m.recordConflict({ commandId: cmd(), runId: x.runId, taskId: 'T3', integrationId: 'i-2', paths: many, pathsTotal: 100, against: [], dependents: [] });
  assert.ok(big.ok, JSON.stringify(big));
  assert.equal((x.m.escalations(x.runId).at(-1)?.detail as { pathsTotal?: number }).pathsTotal, 100, 'XAIBO-PROD-666: the paths integration could not record are counted');
  assert.equal((x.m.recordConflict({ commandId: cmd(), runId: x.runId, taskId: 'T3', integrationId: 'i-3', paths: ['src/b.ts'], pathsTotal: 0, against: [], dependents: [] }) as { code?: string }).code, 'invalid', 'a total below the recorded paths');
  assert.equal((x.m.recordConflict({ commandId: cmd(), runId: x.runId, taskId: 'T3', integrationId: 'i-4', paths: [...many, 'src/x.ts'], against: [], dependents: [] }) as { code?: string }).code, 'invalid', 'code review L4: 65 paths are refused (integration cuts to 64 and counts the rest)');
  assert.ok(JSON.stringify(x.m.escalations(x.runId).at(-1)?.detail).includes('truncated'));
  const row = x.s.db.prepare('SELECT * FROM mission_escalations LIMIT 1').get() as Record<string, unknown>;
  assert.throws(() => x.s.db.prepare('INSERT OR REPLACE INTO mission_escalations (id, run_id, task_id, kind, category, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(row.id as string, row.run_id as string, row.task_id as string, 'question', null, '{}', 1), 'INSERT OR REPLACE aborts');
});

test('questions from agent output always park and name the launched work to stop; a default only for an owner-approved question id; findings follow Q38 and bind to the session (review H4, M5, M8, L4, L7)', { skip }, async () => {
  const x = await setup([{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }, { id: 'T2', files: { 'src/b.ts': 'b2\n' } }]);
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T1', to: 'ready', actor: 'service' }));
  ok(x.m.claim({ commandId: cmd(), runId: x.runId, taskId: 'T1', paths: ['src/a.ts'] }));
  const a = ok(x.m.recordIntent({ commandId: cmd(), runId: x.runId, taskId: 'T1', principal: 'xaibo-author-1', worktree: 'w', contractDigest: G })).value.attemptId;
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T1', to: 'running', actor: 'service' }));
  const session = '00000000-0000-4000-8000-0000000000e1';
  ok(x.m.transitionAttempt({ ...bindFirst(x.m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session }));
  const q = ok(x.m.recordQuestion({ commandId: cmd(), runId: x.runId, taskId: 'T1', category: 'style', text: 'Use tabs?' })).value;
  assert.deepEqual(q.stop, [a], 'the caller stops this launch');
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T2', to: 'ready', actor: 'service' }));
  ok(x.m.claim({ commandId: cmd(), runId: x.runId, taskId: 'T2', paths: ['src/b.ts'] }));
  const pending = ok(x.m.recordIntent({ commandId: cmd(), runId: x.runId, taskId: 'T2', principal: 'xaibo-author-2', worktree: 'w2', contractDigest: G })).value.attemptId;
  assert.deepEqual(ok(x.m.recordQuestion({ commandId: cmd(), runId: x.runId, taskId: 'T2', category: 'secrets', text: 'Token?' })).value.stop, [pending], 'code review M2: a pending launch is stopped too');
  assert.equal((x.m.transitionAttempt({ ...bindFirst(x.m, pending), commandId: cmd(), attemptId: pending, to: 'launched', actor: 'supervisor', pid: 4243, pidStart: 1, session: '00000000-0000-4000-8000-0000000000e2' }) as { code?: string }).code, 'invalid', 'a parked task never launches');
  assert.equal(x.m.task(x.runId, 'T1')?.state, 'parked', 'a runtime question parks whatever its label');
  assert.equal(acceptDefault({ store: x.m, runId: x.runId, taskId: 'T2', questionId: 'q1', choice: 'tabs' }).ok, false, 'code review M6: only the approved inputs decide (none here)');
  const z = await setup([{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }], { decisions: [{ id: 'q1', kind: 'default', qDigest: 'd'.repeat(64), text: 'tabs' }] });
  assert.equal(acceptDefault({ store: z.m, runId: z.runId, taskId: 'T1', questionId: 'q1', choice: 'spaces' }).ok, false, 'another choice than approved');
  ok(acceptDefault({ store: z.m, runId: z.runId, taskId: 'T1', questionId: 'q1', choice: 'tabs' }));
  assert.equal(z.m.defaults(z.runId).length, 1);
  const y = await setup([{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }]);
  const t1 = y.verified({ id: 'T1', files: { 'src/a.ts': 'a2\n' } }, undefined, false);
  assert.equal(y.m.recordFinding({ commandId: cmd(), runId: y.runId, taskId: 'T1', rule: 'R2', session: 'other' }).ok, false, 'another session is ignored');
  assert.equal(ok(y.m.recordFinding({ commandId: cmd(), runId: y.runId, taskId: 'T1', rule: 'R2', session: t1.session })).value.action, 'retry');
  assert.equal(ok(y.m.recordFinding({ commandId: cmd(), runId: y.runId, taskId: 'T1', rule: 'R2', session: t1.session })).value.action, 'escalate');
  assert.ok(y.m.escalations(y.runId).some((e) => e.kind === 'finding' && e.category === 'R2'));
  assert.equal(ok(y.m.recordFinding({ commandId: cmd(), runId: y.runId, taskId: 'T1', rule: 'R1', session: t1.session })).value.action, 'pause', 'no declared expected-long work in v1-M');
  assert.equal(y.m.escalations(y.runId).filter((e) => e.category === 'R1').length, 0, 'a pause is not an escalation');
});

test('code review M5: a candidate check without a valid containment record writes a containment escalation', { skip }, async () => {
  const x = await setup([{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }]);
  x.verified({ id: 'T1', files: { 'src/a.ts': 'a2\n' } });
  const b = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
  ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T1' })));
  const cur = { profileSha: 'a'.repeat(64), sandboxExecSha: 'b'.repeat(64), launcherSha: 'c'.repeat(64), macosBuild: '25A1' };
  const r = await untouched(x, () => x.integ.checkCandidate({ runId: x.runId, integrationId: b, checks: [{ id: 'unit', timeoutSec: 60 }], canaries: [], run: async () => ({ exit: 0, signal: null, timedOut: false, output: '', cut: false, cleaned: true, stopped: true }), containment: { record: null, current: cur } }));
  assert.deepEqual(r, { ok: false, code: 'containment' });
  assert.ok(x.m.escalations(x.runId).some((e) => e.kind === 'containment'));
});

// D-M-53 cleanup C1: the T13 gaps, each integration call under untouched().
const T1: T = { id: 'T1', files: { 'src/a.ts': 'a2\n' } };
const T3: T = { id: 'T3', files: { 'src/b.ts': 'b3\n' } };

test('C1 (review H3): a failed candidate check latches large every step task under a conflict: T3 conflicts, the owner unparks it, it is verified again on the chain and integrated, then the check fails', { skip }, async () => {
  const x = await setup([T1, T3]);
  x.verified(T1);
  x.verified(T3, x.side('src/b.ts', 'side\n'));
  const b = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
  const c1 = ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T1' }))).value;
  assert.deepEqual(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T3' })), { ok: false, code: 'conflict' });
  ok(x.m.ownerTransitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T3', to: 'ready', approval: { approvalId: cmd(), grantDigest: x.grantDigest } }));
  x.verified(T3, c1); // resolved: T3's own change on the chain head
  ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T3' })));
  assert.equal(x.m.tierLatched(x.runId, 'T3'), false, 'control: not latched before the check');
  const failing: CheckRunner = async () => ({ exit: 1, signal: null, timedOut: false, output: 'fail', cut: false, cleaned: true, stopped: true });
  assert.deepEqual(await untouched(x, () => x.integ.checkCandidate({ runId: x.runId, integrationId: b, checks: [{ id: 'unit', timeoutSec: 60 }], canaries: [{ id: 'canary-net', timeoutSec: 10 }], run: failing, canaryRun: refusing,
    containment: { record: REC, current: CUR } })), { ok: false, code: 'check-failed' });
  assert.equal(x.m.tierLatched(x.runId, 'T3'), true);
  assert.equal((x.s.db.prepare('SELECT reason FROM mission_tier_latch WHERE run_id = ? AND task_id = ?').get(x.runId, 'T3') as { reason: string }).reason, 'failed-resolution-check');
  assert.equal(x.m.tierLatched(x.runId, 'T1'), false, 'a step task never under a conflict stays as it was');
});

test('C1 (review M3): conflict markers in the checked bytes of an unresolved package are refused as markers and no package is recorded', { skip }, async () => {
  const marked: T = { id: 'T3', files: { 'src/b.ts': 'b\n<<<<<<< HEAD\nx\n' } };
  const y = await setup([marked]);
  y.verified(marked);
  ok(y.m.recordConflict({ commandId: cmd(), runId: y.runId, taskId: 'T3', integrationId: 'i-1', paths: ['src/b.ts'], against: [], dependents: [] }));
  assert.deepEqual(await unresolvedPackage({ store: y.m, runId: y.runId, taskId: 'T3', allowedUids: [process.getuid!()], oidFormat: 'sha1', authorize: () => ({ ok: true }), slug: 'm1', reason: 'x' }), { ok: false, code: 'markers' });
  assert.deepEqual(y.m.packages(y.runId), []);
});

test('C1 (review M4): scope refusals during integration are escalations: a deletion and a change outside the write paths each return their code and write a scope row; the task parks', { skip }, async () => {
  const scoped = async (t: T, writePaths?: string[]) => {
    const x = await setup([t]);
    x.verified(t, x.base, true, { writePaths });
    const b = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
    const r = await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: t.id }));
    return { r, rows: x.m.escalations(x.runId).filter((e) => e.kind === 'scope').map((e) => [e.taskId, e.category]), state: x.m.task(x.runId, t.id)?.state };
  };
  assert.deepEqual(await scoped({ id: 'T1', files: { 'src/a.ts': 'a2\n', 'src/c.ts': null } }), { r: { ok: false, code: 'deletion' }, rows: [['T1', 'deletion']], state: 'parked' });
  assert.deepEqual(await scoped({ id: 'T1', files: { 'src/a.ts': 'a2\n', 'src/b.ts': 'b9\n' } }, ['src/a.ts']), { r: { ok: false, code: 'unclaimed-change' }, rows: [['T1', 'unclaimed-change']], state: 'parked' });
});

test('C1 (code review M7): a conflict returns the launched attempt of a dependent it parks, for the caller to stop', { skip }, async () => {
  const x = await setup([T1, T3, { id: 'T5', deps: ['T3'], files: { 'src/d.ts': 'd5\n' } }]);
  x.verified(T1);
  x.verified(T3, x.side('src/b.ts', 'side\n'));
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T5', to: 'ready', actor: 'service' }));
  ok(x.m.claim({ commandId: cmd(), runId: x.runId, taskId: 'T5', paths: ['src/d.ts'] }));
  const a = ok(x.m.recordIntent({ commandId: cmd(), runId: x.runId, taskId: 'T5', principal: 'xaibo-author-2', worktree: 'w5', contractDigest: G })).value.attemptId;
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T5', to: 'running', actor: 'service' }));
  ok(x.m.transitionAttempt({ ...bindFirst(x.m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4243, pidStart: 1, session: sessionId() }));
  const b = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
  ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T1' })));
  assert.deepEqual(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T3' })), { ok: false, code: 'conflict', stop: [a] });
  assert.equal(x.m.task(x.runId, 'T5')?.state, 'parked');
});

test('C1 (review M9): a question keeps only its length: the text is in no escalation or journal detail; a category outside the mandatory ones is recorded as runtime', { skip }, async () => {
  const x = await setup([T1]);
  const text = 'Should the zebra-marker-77 file use tabs?';
  ok(x.m.recordQuestion({ commandId: cmd(), runId: x.runId, taskId: 'T1', category: 'style', text }));
  const rows = x.s.db.prepare('SELECT category, detail FROM mission_escalations WHERE run_id = ?').all(x.runId) as { category: string; detail: string }[];
  assert.deepEqual(rows.map((r) => [r.category, JSON.parse(r.detail) as unknown]), [['runtime', { category: 'style', length: text.length }]]);
  ok(x.m.recordQuestion({ commandId: cmd(), runId: x.runId, taskId: 'T1', category: 'secrets', text: 'zebra-marker-77?' }));
  assert.equal(x.m.escalations(x.runId).at(-1)?.category, 'secrets', 'control: a mandatory category keeps its name');
  const journal = x.s.db.prepare('SELECT detail, result FROM mission_journal').all() as { detail: string | null; result: string }[];
  assert.ok(journal.length > 0);
  assert.ok(!journal.some((r) => (r.detail ?? '').includes('zebra') || r.result.includes('zebra')), 'the text is never journaled');
  assert.ok(!(x.s.db.prepare('SELECT detail FROM mission_escalations').all() as { detail: string }[]).some((r) => r.detail.includes('zebra')));
});

test('C1 (Q38): R5 pauses and parks; after an R2 escalation a third R2 still escalates with no second row; the count stops at 1000', { skip }, async () => {
  const y = await setup([T1]);
  const t1 = y.verified(T1, undefined, false);
  const find = (rule: 'R2' | 'R4' | 'R5') => ok(y.m.recordFinding({ commandId: cmd(), runId: y.runId, taskId: 'T1', rule, session: t1.session })).value;
  assert.deepEqual(find('R5'), { action: 'pause', count: 1 });
  assert.equal(y.m.task(y.runId, 'T1')?.state, 'parked');
  assert.deepEqual([find('R2'), find('R2'), find('R2')], [{ action: 'retry', count: 1 }, { action: 'escalate', count: 2 }, { action: 'escalate', count: 3 }]);
  assert.equal(y.m.escalations(y.runId).filter((e) => e.kind === 'finding' && e.category === 'R2').length, 1);
  let last = find('R4');
  for (let i = 1; i < 1001; i++) last = find('R4');
  assert.deepEqual(last, { action: 'escalate', count: 1000 });
});

test('C1 (review H3/M4): measureResolution of a conflict row whose integration belongs to another run is unmeasurable', { skip }, async () => {
  const x = await setup([T1, T3]);
  x.verified(T1);
  x.verified(T3, x.side('src/b.ts', 'side\n'));
  const b = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
  ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T1' })));
  assert.deepEqual(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T3' })), { ok: false, code: 'conflict' });
  ok(x.integ.fail({ integrationId: b, reason: 'test' })); // frees the repository for the other run
  const inputsDigest = ok(x.m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('other' + seq) })).value;
  const { runId: other } = ok(x.m.createRun({ commandId: cmd(), repoKey: x.repoKey, root: 'docs/m2', taskIds: ['T1'], inputsDigest })).value;
  approveWithGrant(x.m, { runId: other, inputsDigest, cmd, repoKey: x.repoKey });
  ok(x.m.transitionRun({ commandId: cmd(), runId: other, to: 'running', actor: 'service' }));
  const foreign = ok(x.m.beginIntegration({ commandId: cmd(), runId: other, repoKey: x.repoKey, target: 'main', targetHead: x.base, ref: 'mission/m2/_integration-x' })).value;
  const conflictId = ok(x.m.recordConflict({ commandId: cmd(), runId: x.runId, taskId: 'T3', integrationId: foreign, paths: ['src/b.ts'], against: [], dependents: [] })).value.id;
  assert.deepEqual(await untouched(x, () => x.integ.measureResolution({ runId: x.runId, taskId: 'T3', conflictId })), { ok: false, code: 'unmeasurable' });
  assert.equal(x.m.tierLatched(x.runId, 'T3'), false, 'nothing measured, nothing latched');
});

test('XAIBO-PROD-687 ceiling conflictPathChars: a 1500-character conflict path is recorded cut with a marker and the task parks', { skip }, async () => {
  const x = await setup([{ id: 'T3', files: { 'src/b.ts': 'b3\n' } }]);
  x.verified({ id: 'T3', files: { 'src/b.ts': 'b3\n' } });
  const long = 'src/' + 'p'.repeat(1493) + '.ts';
  assert.equal(long.length, 1500);
  const r = x.m.recordConflict({ commandId: cmd(), runId: x.runId, taskId: 'T3', integrationId: 'i-0', paths: [long], against: [], dependents: [] });
  assert.ok(r.ok, JSON.stringify(r));
  const stored = (x.m.escalations(x.runId).find((e) => e.kind === 'conflict')?.detail as { paths: string[] }).paths[0]!;
  assert.equal(stored.length, 1023);
  assert.ok(stored.endsWith('…'), 'the cut is marked');
  assert.equal(x.m.task(x.runId, 'T3')?.state, 'parked');
});

test('XAIBO-PROD-687 ceiling conflictAgainst: 64 contributing ids keep 16 plus againstTotal; a small resolution is recorded large', { skip }, async () => {
  const x = await setup([{ id: 'T3', files: { 'src/b.ts': 'b3\n' } }]);
  x.verified({ id: 'T3', files: { 'src/b.ts': 'b3\n' } });
  const against = Array.from({ length: 64 }, (_, i) => 'T' + 'a'.repeat(70) + String(i).padStart(2, '0'));
  const r = x.m.recordConflict({ commandId: cmd(), runId: x.runId, taskId: 'T3', integrationId: 'i-0', paths: ['src/b.ts'], against, dependents: [] });
  assert.ok(r.ok, JSON.stringify(r));
  const det = x.m.escalations(x.runId).find((e) => e.kind === 'conflict')?.detail as { against: string[]; againstTotal: number };
  assert.deepEqual([det.against.length, det.againstTotal], [16, 64]);
  // the contributing set is no longer known in full, so the store cannot prove every task is small
  assert.equal(ok(x.m.recordResolution({ commandId: cmd(), runId: x.runId, taskId: 'T3', conflictId: r.value.id, tier: 'small', reasons: [], measured: G })).value.tier, 'large');
  assert.equal(x.m.tierLatched(x.runId, 'T3'), true);
});

test('XAIBO-PROD-687 review: a resolution made large only by the cut contributing list says contributing-cut in the latch and the escalation', { skip }, async () => {
  const x = await setup([{ id: 'T3', files: { 'src/b.ts': 'b3\n' } }]);
  x.verified({ id: 'T3', files: { 'src/b.ts': 'b3\n' } });
  const against = Array.from({ length: 64 }, (_, i) => 'T' + String(i).padStart(2, '0'));
  const r = ok(x.m.recordConflict({ commandId: cmd(), runId: x.runId, taskId: 'T3', integrationId: 'i-0', paths: ['src/b.ts'], against, dependents: [] }));
  assert.equal(ok(x.m.recordResolution({ commandId: cmd(), runId: x.runId, taskId: 'T3', conflictId: r.value.id, tier: 'small', reasons: [], measured: G })).value.tier, 'large');
  const reason = (x.s.db.prepare('SELECT reason FROM mission_tier_latch WHERE run_id = ? AND task_id = ?').get(x.runId, 'T3') as { reason: string }).reason;
  assert.ok(reason.includes('contributing-cut'), 'the latch says why: ' + reason);
  const esc = x.m.escalations(x.runId).find((e) => e.kind === 'large-resolution')?.detail as { reasons: string[] };
  assert.ok(esc.reasons.includes('contributing-cut'), 'the escalation says why: ' + JSON.stringify(esc));
});

test('XAIBO-PROD-687 review: a conflict path cut next to an emoji never splits the surrogate pair', { skip }, async () => {
  const x = await setup([{ id: 'T3', files: { 'src/b.ts': 'b3\n' } }]);
  x.verified({ id: 'T3', files: { 'src/b.ts': 'b3\n' } });
  const long = 'a'.repeat(1021) + String.fromCodePoint(0x1F600) + 'b'.repeat(100);
  ok(x.m.recordConflict({ commandId: cmd(), runId: x.runId, taskId: 'T3', integrationId: 'i-0', paths: [long], against: [], dependents: [] }));
  const stored = (x.m.escalations(x.runId).find((e) => e.kind === 'conflict')?.detail as { paths: string[] }).paths[0]!;
  assert.ok(stored.endsWith('…'), 'the cut is marked');
  assert.ok(stored.length <= 1023, String(stored.length));
  const last = stored.charCodeAt(stored.length - 2);
  assert.ok(stored.isWellFormed() && !(last >= 0xD800 && last <= 0xDBFF), 'no lone surrogate before the marker');
});

test('XAIBO-PROD-687 measureResolution on a freshly created engine (restart) measures', { skip }, async () => {
  const x = await setup([T1, T3]);
  x.verified(T1);
  x.verified(T3, x.side('src/b.ts', 'side\n'));
  const b = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
  ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T1' })));
  assert.deepEqual(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: b, taskId: 'T3' })), { ok: false, code: 'conflict' });
  const conflict = x.m.escalations(x.runId).find((e) => e.kind === 'conflict' && e.taskId === 'T3')!;
  const fresh = x.mkInteg();
  ok(await untouched(x, () => fresh.measureResolution({ runId: x.runId, taskId: 'T3', conflictId: conflict.id })));
});
