// XAIBO-PROD-637 (V1M-T06; design .handoff/v1m-t06-design.md and its review): the scheduler with real git in temp repositories
// and the mission store. Areas expand to exact regular files at the pinned base (links, gitlinks, globs, aliases, protected and
// unbounded areas block); claims are atomic across missions with ancestry; every exit from claimed releases claims; one
// worktree per attempt from a base that descends from the grant's; the scope is persisted write-once with the intent; crash
// windows reconcile without a duplicate launch. Synthetic repositories only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore, type MissionStore } from '../../src/service/missions/journal.ts';
import { resolveRepository } from '../../src/service/history/repository.ts';
import { createWorktreeEngine, resolveGit } from '../../src/service/worktrees/engine.ts';
import { createScheduler } from '../../src/service/missions/scheduler.ts';
import type { Task, TasksDoc } from '../../src/service/missions/tasks.ts';
import { tempDir } from '../helpers/tmp.ts';
import { canaries } from '../helpers/canary.ts';
import { approveWithGrant, bindFirst } from '../helpers/mission-grant.ts';
let sessSeq = 0; // V1M-T10 L7: attempt sessions are unique

const GIT = resolveGit();
const skip = GIT === null ? 'no usable git on this machine' : false;
let seq = 0;
const cmd = () => 'sc-' + (++seq);
const G = 'c'.repeat(64), H = 'd'.repeat(64), K = 'e'.repeat(64);
const task = (id: string, o: Partial<Task> = {}): Task => ({ id, title: 'Task ' + id, role: 'code', tier: 'small', deps: [], claims: ['src/'], acceptance: ['A1'],
  agent: 'claude-code', tags: [], checks: [{ executable: '/usr/bin/true', args: [], cwd: '.', timeoutSec: 60 }], ...o });
const doc = (tasks: Task[]): TasksDoc => ({ schemaVersion: 1, acceptance: [{ id: 'A1', text: 'works' }], questions: [], tasks });

async function setup() {
  const dir = realpathSync(tempDir('xs-'));
  const env = { PATH: '/usr/bin:/bin', HOME: join(dir, 'home'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  mkdirSync(env.HOME);
  const g = (cwd: string, ...args: string[]) => execFileSync(GIT!, ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, env, encoding: 'utf8' }).trim();
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  g(repo, '-c', 'init.defaultBranch=main', 'init', '-q');
  mkdirSync(join(repo, 'src', 'sub'), { recursive: true });
  for (const f of ['src/a.ts', 'src/b.ts', 'src/sub/c.ts', 'lib/x.ts']) { mkdirSync(join(repo, f, '..'), { recursive: true }); writeFileSync(join(repo, f), f + '\n'); }
  g(repo, 'add', '.');
  // tree entries a checkout could not hold on this disk, written straight into the index (synthetic)
  const entry = (mode: string, sha: string, p: string) => g(repo, 'update-index', '--add', '--cacheinfo', mode + ',' + sha + ',' + p);
  const blobOf = (s: string) => execFileSync(GIT!, ['hash-object', '-w', '--stdin'], { cwd: repo, env, input: s, encoding: 'utf8' }).trim();
  entry('120000', blobOf('../outside'), 'docs');
  entry('120000', blobOf('../x'), 'linkarea/l.ts');
  entry('100644', blobOf('ok\n'), 'linkarea/ok.ts');
  entry('100644', blobOf('g\n'), 'glob/[id].ts');
  entry('100644', blobOf('k1\n'), 'case/Foo.ts');
  entry('100644', blobOf('k2\n'), 'case/foo.ts');
  entry('100644', blobOf('c\n'), 'ctl/.github/workflows/ci.yml');
  entry('100644', blobOf('m\n'), 'mod/m.ts');
  entry('160000', 'f'.repeat(40), 'mod/sub'); // a gitlink (submodule pointer)
  for (let i = 0; i < 201; i++) entry('100644', blobOf('b' + i + '\n'), 'big/f' + i + '.ts');
  g(repo, 'commit', '-qm', 'init');
  const base = g(repo, 'rev-parse', 'HEAD');
  const root = join(dir, 'wts');
  mkdirSync(root, { mode: 0o700 });
  const data = join(dir, 'data');
  mkdirSync(data, { mode: 0o700 });
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'backups') });
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly });
  const engine = createWorktreeEngine({ store: m, dataDir: data, denied: [join(dir, 'agent-store'), data] });
  const repoKey = (resolveRepository(repo) as { key: string }).key;
  const template = { repoKey, repoTop: repo, base, branchPrefix: 'mission/m1', root, create: true as const };
  return { dir, repo, base, root, data, m, engine, template, g, repoKey };
}
type S = Awaited<ReturnType<typeof setup>>;

function startRun(s: S, d: TasksDoc, prefix = 'mission/m1') {
  const inputsDigest = (s.m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('inputs ' + seq) }) as { value: string }).value;
  const { runId } = (s.m.createRun({ commandId: cmd(), repoKey: s.repoKey, root: 'docs/missions/m1', taskIds: d.tasks.map((t) => t.id), inputsDigest }) as { value: { runId: string } }).value;
  approveWithGrant(s.m, { runId, inputsDigest, cmd, repoKey: s.repoKey, grant: { contracts: { author: G, reviewer: H, check: 'f'.repeat(64) } } });
  s.m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' });
  return runId;
}
function sched(s: S, runId: string, d: TasksDoc, o: { workers?: number; integratedBase?: (deps: string[]) => string | null; prefix?: string } = {}) {
  return createScheduler({ store: s.m, engine: s.engine, runId, doc: d, template: { ...s.template, branchPrefix: o.prefix ?? s.template.branchPrefix }, limits: { turns: 30, minutes: 30 },
    workers: o.workers ?? 4, integratedBase: o.integratedBase ?? (() => null) });
}
const ok = <T extends { ok: boolean }>(r: T) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const state = (s: S, runId: string, t: string) => s.m.task(runId, t)?.state;
/** V1M-T15a: owner approvals name the run's stored grant. */
const gd = (s: S, runId: string) => { const r = s.m.run(runId); return r && r !== 'unavailable' ? String(r.grantDigest) : ''; };
function verify(s: S, runId: string, t: string, attemptId: string) {
  ok(s.m.transitionTask({ commandId: cmd(), runId, taskId: t, to: 'running', actor: 'service' }));
  ok(s.m.transitionAttempt({ ...bindFirst(s.m, attemptId), commandId: cmd(), attemptId, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: '00000000-0000-4000-8000-' + String(++sessSeq).padStart(12, '0') })); // V1M-T10 L7: unique
  ok(s.m.transitionAttempt({ commandId: cmd(), attemptId, to: 'ended', actor: 'supervisor' }));
  ok(s.m.transitionTask({ commandId: cmd(), runId, taskId: t, to: 'awaiting-evidence', actor: 'service' }));
  const snap = '1'.repeat(64);
  const check = ok(s.m.recordEvidence({ commandId: cmd(), attemptId, kind: 'check', digest: H, body: JSON.stringify({ snapshotDigest: snap }) })).value;
  const reviewId = ok(s.m.recordReviewIntent({ commandId: cmd(), runId, taskId: t, attemptId, principal: 'xaibo-reviewer-1', session: '00000000-0000-4000-8000-0000000000b' + (++seq % 10), contractDigest: H, snapshotDigest: snap, promptSha: H, diffSha: H })).value;
  ok(s.m.transitionReview({ commandId: cmd(), reviewId, to: 'launched' }));
  const review = ok(s.m.completeReview({ commandId: cmd(), reviewId, verdict: 'approve', findingsDigest: H, body: JSON.stringify({ reviewId, verdict: 'approve', snapshotDigest: snap, checkEvidenceId: check, sameFamily: true, q39: false }) })).value.evidenceId!;
  ok(s.m.transitionTask({ commandId: cmd(), runId, taskId: t, to: 'verified', actor: 'service', evidence: [check, review] }));
}

test('prepare: area expanded to exact files at the base, claimed, worktree "1-T1" at that base; commitIntent persists the scope', { skip }, async () => {
  const s = await setup();
  const d = doc([task('T1')]);
  const runId = startRun(s, d);
  const sc = sched(s, runId, d);
  assert.deepEqual(ok(sc.promote(cmd())).value.ready, ['T1']);
  const p = ok(await sc.prepare({ prefix: cmd() }));
  assert.equal(p.taskId, 'T1');
  assert.deepEqual(p.writePaths, ['src/a.ts', 'src/b.ts', 'src/sub/c.ts']);
  assert.equal(p.branch, 'mission/m1/1-T1');
  assert.equal(p.base, s.base);
  assert.equal(state(s, runId, 'T1'), 'claimed');
  assert.deepEqual(s.m.activeClaims(runId, 'T1'), ['src/']);
  const brief = JSON.parse(p.brief);
  assert.deepEqual(brief.writePaths, p.writePaths);
  const scope = JSON.parse(p.scope);
  assert.deepEqual(scope, { schema: 1, base: s.base, worktreeId: p.worktreeId, claimKeys: ['src/'], writePaths: p.writePaths });
  const i = ok(sc.commitIntent({ prefix: cmd(), taskId: 'T1', worktreeId: p.worktreeId, scope: p.scope, principal: 'xaibo-author-1', contractDigest: K }));
  assert.equal(s.m.attemptScope(i.value.attemptId), p.scope, 'the exact allowlist is durable and write-once');
});

test('claims across missions: aliases and ancestry conflict both ways; siblings and wildcard characters do not (review M3)', { skip }, async () => {
  const s = await setup();
  const da = doc([task('A1', { claims: ['src/'] }), task('A2', { claims: ['a_b.ts'] }), task('A3', { claims: ['lib'] })]);
  const ra = startRun(s, da);
  for (const t of ['A1', 'A2', 'A3']) s.m.transitionTask({ commandId: cmd(), runId: ra, taskId: t, to: 'ready', actor: 'service' });
  ok(s.m.claim({ commandId: cmd(), runId: ra, taskId: 'A1', paths: ['src/'], repoKey: s.repoKey }));
  ok(s.m.claim({ commandId: cmd(), runId: ra, taskId: 'A2', paths: ['a_b.ts'], repoKey: s.repoKey }));
  ok(s.m.claim({ commandId: cmd(), runId: ra, taskId: 'A3', paths: ['lib'], repoKey: s.repoKey }));
  const ids = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7'];
  const db = doc(ids.map((id) => task(id)));
  const rb = startRun(s, db);
  for (const t of ids) s.m.transitionTask({ commandId: cmd(), runId: rb, taskId: t, to: 'ready', actor: 'service' });
  const tryClaim = (t: string, p: string) => { const r = s.m.claim({ commandId: cmd(), runId: rb, taskId: t, paths: [p], repoKey: s.repoKey }); return r.ok ? 'ok' : r.code; };
  assert.equal(tryClaim('B1', 'src/a.ts'), 'conflict', 'inside another mission\'s area');
  assert.equal(tryClaim('B2', 'src'), 'conflict', 'the area\'s own name as a file');
  assert.equal(tryClaim('B3', 'lib/x.ts'), 'conflict', 'below another mission\'s file');
  assert.equal(tryClaim('B4', 'src2/'), 'ok', 'a sibling with a common prefix');
  assert.equal(tryClaim('B5', 'axb.ts'), 'ok', '"_" is not a wildcard');
  assert.equal(tryClaim('B6', '//target/main'), 'invalid', 'target claims are reserved for integration (review L2)');
  assert.equal(s.m.claim({ commandId: cmd(), runId: rb, taskId: 'B7', paths: ['other.ts'], repoKey: 'repo:other' }).ok, false, 'review L5: the template repository must be the run\'s');
});

test('area and file expansion blocks: links, gitlinks, globs, case aliases, protected, empty and unbounded areas (review H3/M4/M5)', { skip }, async () => {
  const s = await setup();
  const cases: [string, string][] = [['linkarea/', 'claim-link'], ['mod/', 'claim-link'], ['glob/', 'claim-ambiguous'], ['case/', 'claim-ambiguous'],
    ['ctl/', 'claim-protected'], ['nothing/', 'claim-unbounded'], ['big/', 'claim-unbounded'], ['docs/notes.md', 'claim-link'], ['docs', 'claim-link'], ['.github/x.yml', 'claim-protected'],
    ['Docs/notes.md', 'claim-ambiguous'], ['DOCS', 'claim-ambiguous'], ['Src/a.ts', 'claim-ambiguous'], ['src/sub', 'claim-not-file'], ['AGENTS.override.md', 'claim-protected']];
  const d = doc(cases.map(([c], i) => task('T' + i, { claims: [c] })));
  const runId = startRun(s, d);
  const sc = sched(s, runId, d);
  ok(sc.promote(cmd()));
  const r = await sc.prepare({ prefix: cmd() });
  assert.equal(r.ok, false);
  const parked = (r as { parked: { id: string; reason: string }[] }).parked;
  assert.deepEqual(parked, cases.map(([, why], i) => ({ id: 'T' + i, reason: why })));
  for (let i = 0; i < cases.length; i++) assert.equal(state(s, runId, 'T' + i), 'parked');
  assert.deepEqual(s.m.worktrees(runId), [], 'no worktree for a blocked task');
});

test('dependencies: a failed dep parks its dependants while unrelated work proceeds; research deps park; review tasks are not scheduled here (review M11)', { skip }, async () => {
  const s = await setup();
  const d = doc([task('T1', { claims: ['src/a.ts'] }), task('T2', { deps: ['T1'], claims: ['src/b.ts'] }), task('T3', { claims: ['lib/x.ts'] }),
    task('R1', { role: 'research', claims: [] }), task('T4', { deps: ['R1'], claims: ['src/sub/c.ts'] }), task('V1', { role: 'review', claims: [] })]);
  const runId = startRun(s, d);
  const sc = sched(s, runId, d);
  const pr = ok(sc.promote(cmd())).value;
  assert.deepEqual(pr.ready, ['T1', 'T3']);
  assert.deepEqual(pr.parked, [{ id: 'T4', reason: 'dep-not-dispatchable' }, { id: 'V1', reason: 'review-role' }]);
  const p1 = ok(await sc.prepare({ prefix: cmd() }));
  assert.equal(p1.taskId, 'T1');
  ok(s.m.transitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'failed', actor: 'service' }));
  assert.deepEqual(s.m.activeClaims(runId, 'T1'), [], 'review H2: leaving claimed releases the claims in the same transaction');
  assert.deepEqual(ok(sc.promote(cmd())).value.parked, [{ id: 'T2', reason: 'dependency' }]);
  assert.equal(ok(await sc.prepare({ prefix: cmd() })).taskId, 'T3');
  assert.equal(state(s, runId, 'V1'), 'parked', 'V1M-T08 review L2: review-role tasks park (v1-M reviews attach to code/test attempts)');
});

test('a dependency is rechecked at claim time: an owner-unparked dependant of a failed task is never dispatched (review M7)', { skip }, async () => {
  const s = await setup();
  const d = doc([task('T1', { claims: ['src/a.ts'] }), task('T2', { deps: ['T1'], claims: ['src/b.ts'] })]);
  const runId = startRun(s, d);
  const sc = sched(s, runId, d);
  ok(sc.promote(cmd()));
  ok(s.m.transitionTask({ commandId: cmd(), runId, taskId: 'T2', to: 'parked', actor: 'service' }));
  ok(s.m.ownerTransitionTask({ commandId: cmd(), runId, taskId: 'T2', to: 'ready', approval: { approvalId: cmd(), grantDigest: gd(s, runId) } }));
  ok(s.m.transitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'parked', actor: 'service' }));
  const r = await sc.prepare({ prefix: cmd() });
  assert.equal(r.ok, false);
  assert.equal(state(s, runId, 'T2'), 'ready');
  assert.deepEqual(s.m.activeClaims(runId, 'T2'), []);
});

test('a dependant starts from its integrated base, which must descend from the grant base (review M6)', { skip }, async () => {
  const s = await setup();
  writeFileSync(join(s.repo, 'src', 'a.ts'), 'changed\n');
  s.g(s.repo, 'commit', '-qam', 'dep work');
  const integrated = s.g(s.repo, 'rev-parse', 'HEAD');
  s.g(s.repo, 'checkout', '-q', '--orphan', 'stray');
  s.g(s.repo, 'commit', '-q', '--allow-empty', '-m', 'unrelated');
  const stray = s.g(s.repo, 'rev-parse', 'HEAD');
  s.g(s.repo, 'checkout', '-q', 'main');
  const d = doc([task('T1', { claims: ['lib/x.ts'] }), task('T2', { deps: ['T1'], claims: ['src/a.ts'] })]);
  const runId = startRun(s, d);
  let base = integrated;
  const sc = sched(s, runId, d, { integratedBase: () => base });
  ok(sc.promote(cmd()));
  const p1 = ok(await sc.prepare({ prefix: cmd() }));
  const i1 = ok(sc.commitIntent({ prefix: cmd(), taskId: 'T1', worktreeId: p1.worktreeId, scope: p1.scope, principal: 'xaibo-author-1', contractDigest: K }));
  verify(s, runId, 'T1', i1.value.attemptId);
  assert.deepEqual(ok(sc.promote(cmd())).value.ready, ['T2']);
  const p2 = ok(await sc.prepare({ prefix: cmd() }));
  assert.equal(p2.base, integrated);
  assert.equal(s.m.worktree(p2.worktreeId)?.base, integrated);
  const d3 = doc([task('U1', { claims: ['src/b.ts'] })]);
  const r3 = startRun(s, d3);
  ok(s.m.transitionTask({ commandId: cmd(), runId: r3, taskId: 'U1', to: 'ready', actor: 'service' }));
  ok(s.m.claim({ commandId: cmd(), runId: r3, taskId: 'U1', paths: ['src/b.ts'], repoKey: s.repoKey }));
  base = stray;
  assert.equal((await s.engine.create({ commandId: cmd(), runId: r3, taskId: 'U1', template: s.template, label: '1-U1', base: stray }) as { code?: string }).code, 'base');
});

test('GM-EC121: overlapping claims inside one run serialize at prepare: the later task stays ready (never parked) and is prepared once the first one releases', { skip }, async () => {
  const s = await setup();
  const d = doc([task('T1', { claims: ['src/'] }), task('T2', { claims: ['src/a.ts'] })]);
  const runId = startRun(s, d);
  const sc = sched(s, runId, d);
  ok(sc.promote(cmd()));
  assert.equal(ok(await sc.prepare({ prefix: cmd() })).taskId, 'T1');
  const r = await sc.prepare({ prefix: cmd() });
  assert.ok(!r.ok || r.taskId !== 'T2', 'T2 overlaps T1: not prepared while T1 holds src/');
  assert.equal(state(s, runId, 'T2'), 'ready', 'waiting, not parked');
  ok(s.m.transitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'parked', actor: 'service' }));
  assert.equal(ok(await sc.prepare({ prefix: cmd() })).taskId, 'T2', 'prepared once T1 released its claims');
});

test('the worker bound is enforced in the claim transaction (review M9)', { skip }, async () => {
  const s = await setup();
  const d = doc([task('T1', { claims: ['src/a.ts'] }), task('T2', { claims: ['src/b.ts'] })]);
  const runId = startRun(s, d);
  const sc = sched(s, runId, d, { workers: 1 });
  ok(sc.promote(cmd()));
  ok(await sc.prepare({ prefix: cmd() }));
  const r = await sc.prepare({ prefix: cmd() });
  assert.deepEqual([r.ok, (r as { code?: string }).code], [false, 'busy']);
  assert.equal(state(s, runId, 'T2'), 'ready');
});

test('crash after the worktree, before the intent: reconcile releases; the next attempt gets a fresh label; a replayed claim is never "held" (review H1/M1)', { skip }, async () => {
  const s = await setup();
  const d = doc([task('T1', { claims: ['src/a.ts'] })]);
  const runId = startRun(s, d);
  const sc = sched(s, runId, d);
  ok(sc.promote(cmd()));
  const p1 = ok(await sc.prepare({ prefix: 'P' }));
  const again = sched(s, runId, d); // service restarted
  const rec = ok(again.reconcile({ prefix: 'R', alive: () => false })).value;
  assert.deepEqual(rec.released, ['T1']);
  assert.equal(state(s, runId, 'T1'), 'ready');
  assert.deepEqual(s.m.activeClaims(runId, 'T1'), []);
  const p2 = ok(await again.prepare({ prefix: 'P' })); // the same prefix after a restart
  assert.equal(p2.branch, 'mission/m1/2-T1');
  assert.notEqual(p2.worktreeId, p1.worktreeId);
  assert.deepEqual(s.m.activeClaims(runId, 'T1'), ['src/a.ts'], 'the claim is really held again');
  assert.equal(sc.commitIntent({ prefix: cmd(), taskId: 'T1', worktreeId: p1.worktreeId, scope: p1.scope, principal: 'xaibo-author-1', contractDigest: K }).ok, false, 'a stale scope is refused');
});

test('store: an intent needs active claims; claimed->parked releases; a terminal run releases all its claims (review H1/H2/M8)', { skip }, async () => {
  const s = await setup();
  const d = doc([task('T1', { claims: ['src/a.ts'] }), task('T2', { claims: ['src/b.ts'] })]);
  const runId = startRun(s, d);
  for (const t of ['T1', 'T2']) s.m.transitionTask({ commandId: cmd(), runId, taskId: t, to: 'ready', actor: 'service' });
  ok(s.m.claim({ commandId: cmd(), runId, taskId: 'T1', paths: ['src/a.ts'], repoKey: s.repoKey }));
  ok(s.m.transitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'parked', actor: 'service' }));
  assert.deepEqual(s.m.activeClaims(runId, 'T1'), []);
  ok(s.m.claim({ commandId: cmd(), runId, taskId: 'T2', paths: ['src/b.ts'], repoKey: s.repoKey }));
  ok(s.m.transitionRun({ commandId: cmd(), runId, to: 'stopping', actor: 'service' }));
  ok(s.m.transitionRun({ commandId: cmd(), runId, to: 'stopped', actor: 'service' }));
  assert.deepEqual(s.m.activeClaims(runId, 'T2'), [], 'a stopped run holds no claims');
});

test('reconcile never abandons an intent whose process may be alive; a duplicate launch acknowledgement is a duplicate (review M10)', { skip }, async () => {
  const s = await setup();
  const d = doc([task('T1', { claims: ['src/a.ts'] }), task('T2', { claims: ['src/b.ts'] })]);
  const runId = startRun(s, d);
  const sc = sched(s, runId, d);
  ok(sc.promote(cmd()));
  const p1 = ok(await sc.prepare({ prefix: cmd() }));
  const a1 = ok(sc.commitIntent({ prefix: cmd(), taskId: 'T1', worktreeId: p1.worktreeId, scope: p1.scope, principal: 'xaibo-author-1', contractDigest: K })).value.attemptId;
  const p2 = ok(await sc.prepare({ prefix: cmd() }));
  const a2 = ok(sc.commitIntent({ prefix: cmd(), taskId: 'T2', worktreeId: p2.worktreeId, scope: p2.scope, principal: 'xaibo-author-1', contractDigest: K })).value.attemptId;
  const rec = ok(sched(s, runId, d).reconcile({ prefix: cmd(), alive: (id) => (id === a1 ? true : id === a2 ? false : null) })).value;
  assert.deepEqual(rec.abandoned, [a2]);
  assert.equal(s.m.attempt(a1)?.state, 'intent');
  assert.deepEqual(s.m.activeClaims(runId, 'T1'), ['src/a.ts'], 'a possibly running attempt keeps its claims');
  assert.equal(state(s, runId, 'T2'), 'ready');
  const ack = { commandId: cmd(), attemptId: a1, to: 'launched' as const, actor: 'supervisor' as const, pid: 5151, pidStart: 7 };
  bindFirst(s.m, a1);
  ok(s.m.transitionAttempt(ack));
  assert.equal((s.m.transitionAttempt(ack) as { duplicate?: boolean }).duplicate, true);
  assert.equal(s.m.transitionAttempt({ ...ack, commandId: cmd(), pid: 5152 }).ok, false, 'a second, different acknowledgement is refused');
});

test('code review: an engine refusal through prepare parks the task and releases its claims; engine-level failures park nothing (L-3)', { skip }, async () => {
  const s = await setup();
  const d = doc([task('T1', { claims: ['src/a.ts'] })]);
  const runId = startRun(s, d);
  mkdirSync(join(s.root, runId.slice(0, 8) + '-1-T1')); // a foreign folder where the worktree would go
  const bad = sched(s, runId, d);
  ok(bad.promote(cmd()));
  const r = await bad.prepare({ prefix: cmd() });
  assert.deepEqual((r as { parked: unknown }).parked, [{ id: 'T1', reason: 'worktree-path-exists' }]);
  assert.deepEqual(s.m.activeClaims(runId, 'T1'), []);
  const d2 = doc([task('U1', { claims: ['src/b.ts'] })]);
  const r2 = startRun(s, d2);
  const nogit = createScheduler({ store: s.m, engine: createWorktreeEngine({ store: s.m, dataDir: s.data, denied: [s.data], git: null }), runId: r2, doc: d2, template: s.template, limits: { turns: 1, minutes: 1 }, workers: 2, integratedBase: () => null });
  ok(nogit.promote(cmd()));
  const r3 = await nogit.prepare({ prefix: cmd() });
  assert.deepEqual([r3.ok, (r3 as { code?: string }).code, (r3 as { parked?: unknown[] }).parked], [false, 'no-git', []]);
  assert.equal(state(s, r2, 'U1'), 'ready');
});

test('code review M-1: a task parked while its attempt runs releases its claims when the attempt ends; the owner cannot unpark a live task', { skip }, async () => {
  const s = await setup();
  const d = doc([task('T1', { claims: ['src/a.ts'] })]);
  const runId = startRun(s, d);
  const sc = sched(s, runId, d);
  ok(sc.promote(cmd()));
  const p = ok(await sc.prepare({ prefix: cmd() }));
  const a = ok(sc.commitIntent({ prefix: cmd(), taskId: 'T1', worktreeId: p.worktreeId, scope: p.scope, principal: 'xaibo-author-1', contractDigest: K })).value.attemptId;
  ok(s.m.transitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'running', actor: 'service' }));
  ok(s.m.transitionAttempt({ ...bindFirst(s.m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1 }));
  ok(s.m.transitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'parked', actor: 'service' }));
  assert.deepEqual(s.m.activeClaims(runId, 'T1'), ['src/a.ts'], 'held while the attempt is live');
  assert.equal(s.m.ownerTransitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'ready', approval: { approvalId: cmd(), grantDigest: gd(s, runId) } }).ok, false);
  ok(s.m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'ended', actor: 'supervisor' }));
  assert.deepEqual(s.m.activeClaims(runId, 'T1'), [], 'released with the attempt\'s end');
  ok(s.m.ownerTransitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'ready', approval: { approvalId: cmd(), grantDigest: gd(s, runId) } }));
  assert.equal(ok(await sc.prepare({ prefix: cmd() })).taskId, 'T1', 'claimable again');
});

test('code review M-2: a reused prefix never turns a park or release into a silent duplicate', { skip }, async () => {
  const s = await setup();
  const d = doc([task('T1', { claims: ['src/a.ts'] })]);
  const runId = startRun(s, d);
  const foreign = join(s.root, runId.slice(0, 8) + '-1-T1');
  mkdirSync(foreign); // the engine refuses before journaling a row, so both attempts hit it
  const bad = sched(s, runId, d);
  ok(bad.promote(cmd()));
  await bad.prepare({ prefix: 'P' });
  assert.equal(state(s, runId, 'T1'), 'parked');
  ok(s.m.ownerTransitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'ready', approval: { approvalId: cmd(), grantDigest: gd(s, runId) } }));
  await bad.prepare({ prefix: 'P' });
  assert.equal(state(s, runId, 'T1'), 'parked', 'parked again, not left claimed');
  assert.deepEqual(s.m.activeClaims(runId, 'T1'), []);
  ok(s.m.ownerTransitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'ready', approval: { approvalId: cmd(), grantDigest: gd(s, runId) } }));
  rmSync(foreign, { recursive: true });
  const sc = sched(s, runId, d);
  ok(await sc.prepare({ prefix: 'Q' }));
  ok(sc.reconcile({ prefix: 'R', alive: () => false }));
  ok(await sc.prepare({ prefix: 'Q' }));
  ok(sc.reconcile({ prefix: 'R', alive: () => false }));
  assert.equal(state(s, runId, 'T1'), 'ready', 'the second release with the same prefix really released');
  assert.deepEqual(s.m.activeClaims(runId, 'T1'), []);
});

test('code review: the scope is write-once in the database; commitIntent refuses write paths outside the claims; completed and failed runs release (L-1/L-6)', { skip }, async () => {
  const s = await setup();
  const d = doc([task('T1', { claims: ['src/a.ts'] }), task('T2', { claims: ['src/b.ts'] })]);
  const runId = startRun(s, d);
  const sc = sched(s, runId, d);
  ok(sc.promote(cmd()));
  const p = ok(await sc.prepare({ prefix: cmd() }));
  const forged = JSON.stringify({ ...JSON.parse(p.scope), writePaths: ['src/a.ts', 'lib/x.ts'] });
  assert.equal(sc.commitIntent({ prefix: cmd(), taskId: 'T1', worktreeId: p.worktreeId, scope: forged, principal: 'xaibo-author-1', contractDigest: K }).ok, false);
  const a = ok(sc.commitIntent({ prefix: cmd(), taskId: 'T1', worktreeId: p.worktreeId, scope: p.scope, principal: 'xaibo-author-1', contractDigest: K })).value.attemptId;
  const db = (s.m as unknown as { db?: unknown }).db;
  void db;
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(join(s.data, 'xaibo.db'));
  assert.throws(() => raw.prepare('UPDATE mission_attempts SET scope = ? WHERE id = ?').run('{}', a), /write-once/);
  raw.close();
  ok(s.m.transitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'running', actor: 'service' }));
  ok(s.m.transitionAttempt({ ...bindFirst(s.m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1 }));
  ok(s.m.transitionRun({ commandId: cmd(), runId, to: 'failed', actor: 'service' }));
  assert.deepEqual(s.m.activeClaims(runId, 'T1'), ['src/a.ts'], 'a failed run with a live attempt keeps that attempt\'s claims');
  ok(s.m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'ended', actor: 'supervisor' }));
  assert.deepEqual(s.m.activeClaims(runId, 'T1'), [], 're-review M-a: the ended run releases them with its last attempt');
});

test('re-review L-a: a task blocked before any claim, unparked by the owner, is parked again under a reused prefix', { skip }, async () => {
  const s = await setup();
  const d = doc([task('T1', { claims: ['docs'] }), task('T2', { claims: ['src/a.ts'] })]);
  const runId = startRun(s, d);
  const sc = sched(s, runId, d);
  ok(sc.promote(cmd()));
  assert.equal(ok(await sc.prepare({ prefix: 'P' })).taskId, 'T2');
  ok(s.m.ownerTransitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'ready', approval: { approvalId: cmd(), grantDigest: gd(s, runId) } }));
  const r = await sc.prepare({ prefix: 'P' });
  assert.deepEqual([r.ok, (r as { code?: string }).code, (r as { parked?: unknown }).parked], [false, 'none-ready', [{ id: 'T1', reason: 'claim-link' }]]);
  assert.equal(state(s, runId, 'T1'), 'parked');
});

test('V1M-T08: engine.readBlob returns a base blob through the isolated git, bounded', { skip }, async () => {
  const s = await setup();
  const listed = await s.engine.listFiles({ template: s.template, base: s.base, paths: ['src/a.ts'], recursive: false });
  assert.ok(listed.ok);
  const oid = listed.entries[0]!.oid;
  const r = await s.engine.readBlob({ template: s.template, oid, maxBytes: 1024 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.bytes.toString('utf8'), 'src/a.ts\n');
  assert.deepEqual(await s.engine.readBlob({ template: s.template, oid, maxBytes: 3 }), { ok: false, code: 'too-large' });
  assert.deepEqual(await s.engine.readBlob({ template: s.template, oid: 'not-an-oid', maxBytes: 1024 }), { ok: false, code: 'invalid' });
});

test('EC-131: canary credentials planted in repository file contents never reach the brief or the scope', { skip }, async () => {
  const s = await setup();
  const planted = canaries();
  writeFileSync(join(s.repo, 'src', 'a.ts'), Object.values(planted).join('\n') + '\n');
  writeFileSync(join(s.repo, 'src', 'sub', 'c.ts'), 'export const key = ' + JSON.stringify(planted['secret-aws']) + ';\n');
  writeFileSync(join(s.repo, 'lib', 'x.ts'), Object.values(planted).join('\n') + '\n');
  s.g(s.repo, 'commit', '-qam', 'planted');
  s.template.base = s.g(s.repo, 'rev-parse', 'HEAD');
  const d = doc([task('T1')]);
  const runId = startRun(s, d);
  const sc = sched(s, runId, d);
  ok(sc.promote(cmd()));
  const p = ok(await sc.prepare({ prefix: cmd() }));
  assert.deepEqual(p.writePaths, ['src/a.ts', 'src/b.ts', 'src/sub/c.ts']);
  for (const [id, c] of Object.entries(planted)) {
    assert.ok(!p.brief.includes(c), id + ' in the brief');
    assert.ok(!p.scope.includes(c), id + ' in the scope');
  }
});

// XAIBO-PROD-662 (V1M-T17a2, EC-131 defect found by V1M-T17a; D-M-29): credential-shaped repository file names never reach the brief
test('EC-131: a claimed area holding canary-shaped file names parks the task (claim-sensitive); no name reaches the prepare result, brief or scope', { skip }, async () => {
  const s = await setup();
  const planted = canaries();
  const names = { 'secret-aws': planted['secret-aws']!, 'secret-github': planted['secret-github']!, email: planted.email! };
  for (const n of Object.values(names)) writeFileSync(join(s.repo, 'src', n + '.ts'), 'x\n');
  s.g(s.repo, 'add', '.');
  s.g(s.repo, 'commit', '-qm', 'planted names');
  s.template.base = s.g(s.repo, 'rev-parse', 'HEAD');
  const d = doc([task('T1'), task('T2', { claims: ['lib/x.ts'] })]);
  const runId = startRun(s, d);
  const sc = sched(s, runId, d);
  ok(sc.promote(cmd()));
  const p = await sc.prepare({ prefix: cmd() });
  const out = JSON.stringify(p);
  for (const [id, c] of Object.entries(names)) assert.ok(!out.includes(c), id + ' reached the prepare result');
  assert.equal(state(s, runId, 'T1'), 'parked');
  assert.equal((p as { taskId?: string }).taskId, 'T2', 'other claims are unaffected');
  const d1 = doc([task('T1')]);
  const r1 = startRun(s, d1);
  const sc1 = sched(s, r1, d1);
  ok(sc1.promote(cmd()));
  const p1 = await sc1.prepare({ prefix: cmd() });
  assert.deepEqual((p1 as { parked?: unknown }).parked, [{ id: 'T1', reason: 'claim-sensitive', pattern: 'secret-aws' }], 'review LOW: the pattern id, never the name');
  for (const [id, c] of Object.entries(names)) assert.ok(!JSON.stringify(p1).includes(c), id + ' in the parked result');
});

test('EC-131 (review MEDIUM): only credential-shaped names park; @2x assets, pnpm patches and UUID-named files still dispatch', { skip }, async () => {
  const s = await setup();
  // built at runtime so the repository privacy scan never sees the literal shapes
  const [icon, patch, uuidName] = ['icon' + '@' + '2x.png', 'lodash' + '@' + '4.17.21.patch', ['3f2a9c1e', '1b2c', '4d5e', '8f90', '123456789abc'].join('-') + '.sql'];
  for (const n of [icon, patch, uuidName]) writeFileSync(join(s.repo, 'src', n), 'x\n');
  s.g(s.repo, 'add', '.');
  s.g(s.repo, 'commit', '-qm', 'ordinary names');
  s.template.base = s.g(s.repo, 'rev-parse', 'HEAD');
  const d = doc([task('T1')]);
  const runId = startRun(s, d);
  const sc = sched(s, runId, d);
  ok(sc.promote(cmd()));
  const p = ok(await sc.prepare({ prefix: cmd() }));
  assert.ok(p.writePaths.includes('src/' + icon) && p.writePaths.includes('src/' + uuidName));
});

test('EC-131 (re-review INFO 5): a task parked by prepare records its reason in the store, so the report can say why', { skip }, async () => {
  const s = await setup();
  const planted = canaries();
  writeFileSync(join(s.repo, 'src', planted['secret-aws']! + '.ts'), 'x\n');
  s.g(s.repo, 'add', '.');
  s.g(s.repo, 'commit', '-qm', 'planted name');
  s.template.base = s.g(s.repo, 'rev-parse', 'HEAD');
  const d = doc([task('T1'), task('T2', { claims: ['.github/x.yml'] })]);
  const runId = startRun(s, d);
  const sc = sched(s, runId, d);
  ok(sc.promote(cmd()));
  await sc.prepare({ prefix: cmd() });
  const blocked = Object.fromEntries(s.m.taskFacts(runId).map((t) => [t.taskId, t.blocked]));
  assert.deepEqual([blocked.T1, blocked.T2], ['claim-sensitive', 'claim-protected']);
});
