// XAIBO-PROD-643 (V1M-T12; design .handoff/v1m-t12-design.md v2 and its security review): serial local integration and PR
// preparation with real git in temp repositories. One active integration per repository; the candidate chain is built from the
// checked bytes only, deterministically, on a private index (the owner's index and HEAD never change); a target that moved, a later
// edit or a conflicting base refuses; the candidate is materialized, proven equal to its tree, checked and reviewed bound to its head
// and snapshot; PR text is prepared locally. No merge, push, fetch, remote, pull or rebase is ever run. Synthetic repositories only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { resolveRepository } from '../../src/service/history/repository.ts';
import { resolveGit } from '../../src/service/worktrees/engine.ts';
import { freeze } from '../../src/service/missions/snapshot.ts';
import { createIntegration, INTEGRATION_GIT } from '../../src/service/missions/integration.ts';
import { renderReport, reportFacts } from '../../src/service/missions/report.ts';
import { createViews } from '../../src/service/missions/views.ts';
import type { CheckRunner } from '../../src/service/missions/verification.ts';
import type { TasksDoc } from '../../src/service/missions/tasks.ts';
import { CONTROLS } from '../../src/service/missions/containment.ts';
import { run as realRun } from '../../src/service/spawn.ts';
import { tempDir } from '../helpers/tmp.ts';
import { approveWithGrant, bindFirst } from '../helpers/mission-grant.ts';

const GIT = resolveGit();
const skip = !GIT && 'no git on this machine';
let seq = 0;
const cmd = () => 'ig-' + (++seq);
const G = 'c'.repeat(64);
const ok = <T extends { ok: boolean }>(r: T) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const passing: CheckRunner = async () => ({ exit: 0, signal: null, timedOut: false, output: 'ok', cut: false, cleaned: true, stopped: true });
const refusing: CheckRunner = async () => ({ exit: 1, signal: null, timedOut: false, output: 'Operation not permitted', cut: false, cleaned: true, stopped: true, refused: false, denied: true });
const CUR = { profileSha: 'a'.repeat(64), sandboxExecSha: 'b'.repeat(64), launcherSha: 'c'.repeat(64), macosBuild: '25A1' };
const REC = { ...CUR, at: 1, positive: true, controls: CONTROLS.map((name) => ({ name, denied: true, inverseAllowed: true })) };
const FORBIDDEN = ['merge', 'push', 'fetch', 'remote', 'pull', 'rebase', 'clone', 'archive', 'checkout', 'switch', 'reset', 'commit', 'gc'];

async function setup(o: { tasks?: { id: string; deps?: string[]; files: Record<string, string> }[] } = {}) {
  const dir = realpathSync(tempDir('xig-'));
  const env = { PATH: '/usr/bin:/bin', HOME: join(dir, 'home'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  mkdirSync(env.HOME);
  const g = (cwd: string, ...args: string[]) => execFileSync(GIT!, ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, env, encoding: 'utf8' }).trim();
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  g(repo, '-c', 'init.defaultBranch=main', 'init', '-q');
  for (const f of ['src/a.ts', 'src/b.ts', 'src/c.ts']) writeFileSync(join(repo, f), f + '\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-qm', 'init');
  const base = g(repo, 'rev-parse', 'HEAD');
  const data = join(dir, 'data');
  mkdirSync(data, { mode: 0o700 });
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'backups') });
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly });
  const repoKey = (resolveRepository(repo) as { key: string }).key;
  const template = { repoKey, repoTop: repo, base, branchPrefix: 'mission/m1', root: join(dir, 'wts'), create: true as const };
  const tasks = o.tasks ?? [{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }, { id: 'T2', deps: ['T1'], files: { 'src/b.ts': 'b2\n' } }];
  const inputsDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('in' + seq) })).value;
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey, root: 'docs/m1', taskIds: tasks.map((t) => t.id), inputsDigest })).value;
  const { grantDigest } = approveWithGrant(m, { runId, inputsDigest, cmd, repoKey });
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }));
  const calls: string[][] = [];
  const failOn = { cmd: null as string | null };
  /** One-shot: the output of the next git call naming `match` is rewritten by `fn` (the command itself really runs). */
  const rewrite = { match: null as string | null, fn: (b: Buffer) => b };
  const auth = { ok: true }; // a mutable authority, read at every authorize()
  const spy: typeof realRun = (file, args, ro) => {
    calls.push([...args]);
    if (failOn.cmd && args.includes(failOn.cmd)) { failOn.cmd = null; return Promise.resolve({ code: 1, signal: null, stdout: Buffer.alloc(0), timedOut: false, overflow: false, error: false }); }
    if (rewrite.match && args.includes(rewrite.match)) { const fn = rewrite.fn; rewrite.match = null; return realRun(file, args, ro).then((r) => ({ ...r, stdout: fn(r.stdout) })); }
    return realRun(file, args, ro);
  };
  const doc = { tasks: tasks.map((t) => ({ id: t.id, title: 'Task ' + t.id, role: 'code', tier: 'small', deps: t.deps ?? [], claims: Object.keys(t.files), acceptance: [], agent: null, tags: [], checks: [] })) } as unknown as TasksDoc;
  const integ = createIntegration({ store: m, git: GIT!, dataDir: data, template, target: 'main', doc, run: spy, allowedUids: [process.getuid!()], oidFormat: 'sha1', authorize: () => ({ ok: auth.ok }) });
  /** A verified task whose worktree holds base content plus its edits; check evidence binds the frozen digest. */
  const verified = (t: { id: string; files: Record<string, string> }, onBase = base, o: { claims?: string[] } = {}) => {
    const wt = join(dir, 'wt-' + t.id);
    mkdirSync(join(wt, 'src'), { recursive: true });
    writeFileSync(join(wt, '.git'), 'gitdir: /elsewhere\n');
    for (const f of ['src/a.ts', 'src/b.ts', 'src/c.ts']) writeFileSync(join(wt, f), g(repo, 'show', onBase + ':' + f) + '\n');
    for (const [f, c] of Object.entries(t.files)) writeFileSync(join(wt, f), c);
    const snaps = join(dir, 'snaps-' + t.id + '-' + seq);
    mkdirSync(snaps, { mode: 0o700 });
    const fz = freeze({ worktree: wt, into: snaps, allowedUids: [process.getuid!()], oidFormat: 'sha1' });
    assert.ok(fz.ok, JSON.stringify(fz));
    if (m.task(runId, t.id)?.state !== 'ready') ok(m.transitionTask({ commandId: cmd(), runId, taskId: t.id, to: 'ready', actor: 'service' }));
    ok(m.claim({ commandId: cmd(), runId, taskId: t.id, paths: o.claims ?? Object.keys(t.files) }));
    // the scheduler's manifest row and write-once scope (T06): integration takes base, worktree and write paths only from these
    s.db.prepare("INSERT INTO mission_worktrees (id, run_id, task_id, repo_key, root, path, path_key, branch, branch_key, base, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'created', 1, 1)")
      .run('w-' + t.id + '-' + seq, runId, t.id, repoKey, dir, wt, 'k-' + t.id + seq, 'b-' + t.id, 'bk-' + t.id + seq, onBase);
    const scope = JSON.stringify({ schema: 1, base: onBase, worktreeId: 'w-' + t.id + '-' + seq, claimKeys: [], writePaths: Object.keys(t.files) });
    const a = ok(m.recordIntent({ commandId: cmd(), runId, taskId: t.id, principal: 'xaibo-author-1', worktree: wt, contractDigest: G, agent: 'codex', scope })).value.attemptId;
    ok(m.transitionTask({ commandId: cmd(), runId, taskId: t.id, to: 'running', actor: 'service' }));
    ok(m.transitionAttempt({ ...bindFirst(m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0') }));
    ok(m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'ended', actor: 'supervisor' }));
    ok(m.transitionTask({ commandId: cmd(), runId, taskId: t.id, to: 'awaiting-evidence', actor: 'service' }));
    const check = ok(m.recordEvidence({ commandId: cmd(), attemptId: a, kind: 'check', digest: G, body: JSON.stringify({ snapshotDigest: fz.snapshot.digest }) })).value;
    const r = ok(m.recordReviewIntent({ commandId: cmd(), runId, taskId: t.id, attemptId: a, principal: 'xaibo-reviewer-1', session: '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0'), contractDigest: G, snapshotDigest: fz.snapshot.digest, promptSha: G, diffSha: G, agent: 'claude-code' })).value;
    ok(m.transitionReview({ commandId: cmd(), reviewId: r, to: 'launched' }));
    const ev = ok(m.completeReview({ commandId: cmd(), reviewId: r, verdict: 'approve', findingsDigest: G, body: JSON.stringify({ reviewId: r, verdict: 'approve', snapshotDigest: fz.snapshot.digest, checkEvidenceId: check, sameFamily: false, q39: false }) })).value.evidenceId!;
    ok(m.transitionTask({ commandId: cmd(), runId, taskId: t.id, to: 'verified', actor: 'service', evidence: [check, ev] }));
    return { wt, attemptId: a, check, writePaths: Object.keys(t.files), base: onBase };
  };
  /** V1M-T15a: a candidate review is a journaled launch (intent, launched, verdict from the row). */
  const candReview = (integrationId: string, head: string, chk: { checkId: string; snapshotDigest: string }, o: { principal?: string; session?: string; verdict?: 'approve' | 'changes' | 'escalate'; diffSha?: string } = {}) => {
    const r = m.recordCandidateReviewIntent({ commandId: cmd(), runId, integrationId, candidateHead: head, snapshotDigest: chk.snapshotDigest, checkId: chk.checkId, principal: o.principal ?? 'xaibo-reviewer-2',
      session: o.session ?? '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0'), contractDigest: G, promptSha: G, diffSha: G });
    if (!r.ok) return r;
    const l = m.transitionCandidateReview({ commandId: cmd(), reviewId: r.value, to: 'launched' });
    if (!l.ok) return l;
    return m.recordCandidateReview({ commandId: cmd(), reviewId: r.value, integrationId, candidateHead: head, snapshotDigest: chk.snapshotDigest, checkId: chk.checkId, diffSha: o.diffSha ?? G, verdict: o.verdict ?? 'approve', findingsDigest: G });
  };
  const ownerState = () => [readFileSync(join(repo, '.git', 'index')).toString('hex'), readFileSync(join(repo, '.git', 'HEAD'), 'utf8')];
  return { dir, repo, base, grantDigest, candReview, data, m, s, integ, runId, repoKey, template, g, calls, tasks, verified, ownerState, doc, spy, failOn, rewrite, auth };
}
type S = Awaited<ReturnType<typeof setup>>;
/** D-M-53 C1: every Xaibo integration call leaves the owner's index and HEAD byte for byte as they were just before it. */
async function untouched<T>(s: { ownerState: () => string[] }, f: () => Promise<T>): Promise<T> {
  const before = s.ownerState();
  const r = await f();
  assert.deepEqual(s.ownerState(), before, 'the owner index and HEAD are untouched');
  return r;
}
const noForbidden = (s: S) => {
  for (const c of s.calls) {
    const sub = c.find((a, i) => i > 0 && !a.startsWith('-') && c[i - 1] !== '-c' && c[i - 1] !== '-C' && c[i - 1] !== '--git-dir');
    assert.ok(sub === undefined || INTEGRATION_GIT.includes(sub), 'only allowlisted plumbing: ' + c.join(' '));
    assert.ok(!FORBIDDEN.includes(String(sub)), 'never ' + sub);
    assert.ok(!c.some((a) => a === '--remote' || a.startsWith('--exec') || a === '-o'), c.join(' '));
  }
};

test('a deterministic chain from the checked bytes: two dependent tasks, integratedBase follows the chain, the owner index and HEAD never change, only allowlisted plumbing runs', { skip }, async () => {
  const s = await setup();
  const before = s.ownerState();
  const t1 = s.verified(s.tasks[0]!);
  const b = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  assert.equal(s.integ.integratedBase(s.runId, ['T1']), null, 'nothing integrated yet');
  const c1 = ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T1' }))).value;
  const head1 = s.integ.integratedBase(s.runId, ['T1']);
  assert.equal(head1, c1);
  assert.equal(s.g(s.repo, 'show', c1 + ':src/a.ts'), 'a2', 'the checked bytes');
  assert.equal(s.g(s.repo, 'log', '-1', '--format=%an <%ae> %s', c1), 'Xaibo Mission <mission@example.invalid> mission ' + s.runId.slice(0, 8) + ': T1');
  const t2 = s.verified(s.tasks[1]!, c1);
  const c2 = ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T2' }))).value;
  assert.equal(s.g(s.repo, 'rev-parse', c2 + '^'), c1);
  assert.deepEqual(s.ownerState(), before, 'the owner index and HEAD are untouched');
  assert.equal(s.g(s.repo, 'rev-parse', 'main'), s.base, 'the target branch is untouched');
  ok(s.integ.fail({ integrationId: b, reason: 'test-rerun' }));
  const b2 = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  const r1 = ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b2, taskId: 'T1' }))).value;
  assert.equal(r1, c1, 'the same inputs give the same commit');
  noForbidden(s);
});

test('V1M-T17f4b (owner: report only): a superseded integration branch that was written is listed under Needs you; the latest never; Xaibo deletes no branch', { skip }, async () => {
  const s = await setup();
  s.verified(s.tasks[0]!);
  const b = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T1' })));
  const ref1 = s.m.integration(b)!.ref;
  ok(s.integ.fail({ integrationId: b, reason: 'test-rerun' }));
  const nostep = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  ok(s.integ.fail({ integrationId: nostep, reason: 'test-rerun' })); // code review 5: no step, so no branch was written
  const b2 = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b2, taskId: 'T1' })));
  const f = reportFacts(s.m, s.runId, { decisions: [] });
  assert.ok(!('unavailable' in f));
  const g = f as Exclude<typeof f, { unavailable: true }>;
  assert.deepEqual(g.leftoverBranches, [ref1], 'only the superseded branch, never the latest');
  assert.equal((createViews({ store: s.m }).view(s.runId) as { details: { branches: number } }).details.branches, 1, 'V1M-T17f6 code review 7: the mission page counts it');
  const md = renderReport(g, { slug: 'm1', now: 1 });
  const needs = md.slice(md.indexOf('## Needs you'), md.indexOf('## Outcome'));
  assert.ok(needs.includes('integration branch \x60 ' + ref1 + ' \x60 is no longer used by this run: check it, then delete it if you do not need it'), needs);
  assert.equal(s.g(s.repo, 'rev-parse', 'refs/heads/' + ref1).length, 40, 'the branch is still there');
  noForbidden(s);

  // code review 1: a branch that holds a commit Xaibo did not write (ref-foreign) is never offered for deletion
  const x = await setup();
  x.verified(x.tasks[0]!);
  const xb = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
  const xc1 = ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: xb, taskId: 'T1' }))).value;
  const xref = x.m.integration(xb)!.ref;
  const owner = x.g(x.repo, 'commit-tree', xc1 + '^{tree}', '-p', xc1, '-m', 'owner work');
  x.g(x.repo, 'update-ref', 'refs/heads/' + xref, owner);
  x.verified(x.tasks[1]!, xc1);
  assert.deepEqual(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: xb, taskId: 'T2' })), { ok: false, code: 'ref-foreign' });
  ok(await untouched(x, () => x.integ.begin({ runId: x.runId })));
  const xf = reportFacts(x.m, x.runId, { decisions: [] }) as Exclude<ReturnType<typeof reportFacts>, { unavailable: true }>;
  assert.deepEqual(xf.leftoverBranches, [], 'a branch with commits Xaibo did not write is not listed');
});

test('refusals: a target that moved before begin, a later edit (evidence invalidated), a conflicting base, a second active integration on the repo, a wrong repository before any git call', { skip }, async () => {
  const s = await setup({ tasks: [{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }, { id: 'T3', files: { 'src/b.ts': 'b3\n' } }] });
  // a stale side commit where src/b.ts differs from the target: T3 was built on it
  s.g(s.repo, 'checkout', '-qb', 'side');
  writeFileSync(join(s.repo, 'src', 'b.ts'), 'side\n');
  s.g(s.repo, 'commit', '-qam', 'side');
  const side = s.g(s.repo, 'rev-parse', 'HEAD');
  s.g(s.repo, 'checkout', '-q', 'main');
  const t1 = s.verified(s.tasks[0]!);
  const t3 = s.verified(s.tasks[1]!, side);
  writeFileSync(join(s.repo, 'src', 'c.ts'), 'moved\n');
  s.g(s.repo, 'commit', '-qam', 'move');
  assert.deepEqual(await untouched(s, () => s.integ.begin({ runId: s.runId })), { ok: false, code: 'target-moved' });
  s.g(s.repo, 'reset', '-q', '--hard', s.base);
  const b = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T1' })));
  assert.deepEqual(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T3' })), { ok: false, code: 'conflict' }, 'review H1: never a silent revert');
  writeFileSync(join(t1.wt, 'src', 'a.ts'), 'edited later\n');
  const s2 = await setup();
  const u1 = s2.verified(s2.tasks[0]!);
  writeFileSync(join(u1.wt, 'src', 'a.ts'), 'edited later\n');
  const b2 = ok(await untouched(s2, () => s2.integ.begin({ runId: s2.runId }))).value;
  assert.deepEqual(await untouched(s2, () => s2.integ.integrateNext({ runId: s2.runId, integrationId: b2, taskId: 'T1' })), { ok: false, code: 'stale-evidence' });
  assert.equal(s2.m.evidenceValidity(u1.attemptId, 'check'), 'invalidated');
  assert.deepEqual(await untouched(s, () => s.integ.begin({ runId: s.runId })), { ok: false, code: 'busy' }, 'one active integration per repository');
  const wrong = createIntegration({ store: s2.m, git: GIT!, dataDir: s2.data, template: { ...s2.template, repoKey: 'repo:other' }, target: 'main', doc: s2.doc, run: (f, a, r) => { s2.calls.push(['WRONG', ...a]); return realRun(f, a, r); }, allowedUids: [process.getuid!()], oidFormat: 'sha1', authorize: () => ({ ok: true }) });
  const n = s2.calls.length;
  assert.deepEqual(await untouched(s2, () => wrong.begin({ runId: s2.runId })), { ok: false, code: 'identity' });
  assert.equal(s2.calls.length, n, 'refused before any git call');
  noForbidden(s); noForbidden(s2);
});

test('candidate: materialized, proven equal to its tree, checked, reviewed bound to head and snapshot, then prepared; an adverse or stale review or a moved target blocks; integratedBase stops after invalidation', { skip }, async () => {
  const s = await setup();
  const t1 = s.verified(s.tasks[0]!);
  const b = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  const c1 = ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T1' }))).value;
  const t2 = s.verified(s.tasks[1]!, c1);
  const head = ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T2' }))).value;
  const opts = { runId: s.runId, integrationId: b, checks: [{ id: 'unit', timeoutSec: 60 }], canaries: [{ id: 'canary-net', timeoutSec: 10 }], run: passing, canaryRun: refusing,
    containment: { record: REC, current: CUR } };
  const chk = ok(await untouched(s, () => s.integ.checkCandidate(opts))).value;
  assert.equal(s.candReview(b, head, { ...chk, snapshotDigest: 'f'.repeat(64) }).ok, false, 'review H4: bound to the checked snapshot');
  assert.equal(s.candReview(b, head, chk, { principal: 'xaibo-author-1' }).ok, false, 'review M7: never an author of the chain');
  ok(s.candReview(b, head, chk));
  const pr = ok(await untouched(s, () => s.integ.prepare({ runId: s.runId, integrationId: b, slug: 'm1', notes: null }))).value;
  assert.match(pr.title, /^Mission m1/);
  assert.ok(pr.body.includes('merge disabled'), pr.body);
  assert.equal(s.g(s.repo, 'rev-parse', 'refs/heads/mission/m1/_integration-' + s.runId.slice(0, 8)), head, 'a local branch at the candidate');
  assert.equal(s.m.task(s.runId, 'T1')?.publication, 'prepared');
  // adverse review and moved target on fresh fixtures
  const x = await setup({ tasks: [{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }] });
  const xt = x.verified(x.tasks[0]!);
  const xb = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
  const xh = ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: xb, taskId: 'T1' }))).value;
  const xc = ok(await untouched(x, () => x.integ.checkCandidate({ ...opts, runId: x.runId, integrationId: xb }))).value;
  ok(x.candReview(xb, xh, xc, { verdict: 'changes' }));
  assert.deepEqual(await untouched(x, () => x.integ.prepare({ runId: x.runId, integrationId: xb, slug: 'm1', notes: null })), { ok: false, code: 'adverse-review' }, 'an adverse review blocks');
  assert.equal(x.integ.integratedBase(x.runId, ['T1']), null, 'review H3: nothing answers after invalidation');
  const y = await setup({ tasks: [{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }] });
  const yt = y.verified(y.tasks[0]!);
  const yb = ok(await untouched(y, () => y.integ.begin({ runId: y.runId }))).value;
  const yh = ok(await untouched(y, () => y.integ.integrateNext({ runId: y.runId, integrationId: yb, taskId: 'T1' }))).value;
  const yc = ok(await untouched(y, () => y.integ.checkCandidate({ ...opts, runId: y.runId, integrationId: yb }))).value;
  ok(y.candReview(yb, yh, yc));
  writeFileSync(join(y.repo, 'src', 'c.ts'), 'moved\n');
  y.g(y.repo, 'commit', '-qam', 'move');
  assert.deepEqual(await untouched(y, () => y.integ.prepare({ runId: y.runId, integrationId: yb, slug: 'm1', notes: null })), { ok: false, code: 'target-moved' });
  noForbidden(s); noForbidden(x); noForbidden(y);
});


const USAGE = { tokens: { uncachedInput: 10, cacheRead: 0, cacheWrite: 0, output: 5 }, tokenCoverage: 'full' as const, amountUsd: 0.01, basis: 'agent_reported' as const, coverage: 'full' as const, gaps: [], messages: 1 };

test('V1M-T15a candidate reviews are journaled launches: identity only from a launched row bound to integration, head, snapshot, check and diffSha; grant principal and contract; no author session; spend, loss, resume and restart see them (D-M-08, review H1, M5, L11)', { skip }, async () => {
  const s = await setup({ tasks: [{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }, { id: 'T9', files: { 'src/c.ts': 'c9\n' } }] });
  s.verified(s.tasks[0]!);
  const b = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  const head = ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T1' }))).value;
  const opts = { runId: s.runId, integrationId: b, checks: [{ id: 'unit', timeoutSec: 60 }], canaries: [{ id: 'canary-net', timeoutSec: 10 }], run: passing, canaryRun: refusing, containment: { record: REC, current: CUR } };
  const chk = ok(await untouched(s, () => s.integ.checkCandidate(opts))).value;
  const intent = (o: Record<string, unknown> = {}) => s.m.recordCandidateReviewIntent({ commandId: cmd(), runId: s.runId, integrationId: b, candidateHead: head, snapshotDigest: chk.snapshotDigest, checkId: chk.checkId,
    principal: 'xaibo-reviewer-2', session: '00000000-0000-4000-8000-00000000fa01', contractDigest: G, promptSha: G, diffSha: G, ...o });
  assert.equal(intent({ principal: 'xaibo-reviewer-9' }).ok, false, 'a principal the grant does not name');
  assert.equal(intent({ contractDigest: 'd'.repeat(64) }).ok, false, 'a contract the grant does not name');
  assert.equal(intent({ checkId: 'other' }).ok, false, 'bound to the recorded check');
  assert.equal(intent({ runId: 'another-run' }).ok, false, 'code review 4: charged only to the integration\'s own run');
  assert.equal(intent({ snapshotDigest: 'f'.repeat(64) }).ok, false, 'bound to the checked snapshot');
  const authorSession = (s.s.db.prepare('SELECT session FROM mission_attempts WHERE session IS NOT NULL LIMIT 1').get() as { session: string }).session;
  assert.equal(intent({ session: authorSession }).ok, false, 'never an author session');
  const r = ok(intent()).value;
  assert.throws(() => s.s.db.prepare("UPDATE mission_candidate_reviews SET state = 'ended', verdict = 'approve' WHERE id = ?").run(r), 'code review 8: the state machine holds in SQL too');
  // code review 6: an author never reuses a candidate reviewer's session
  ok(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T9', to: 'ready', actor: 'service' }));
  ok(s.m.claim({ commandId: cmd(), runId: s.runId, taskId: 'T9', paths: ['src/c.ts'] }));
  const t9 = ok(s.m.recordIntent({ commandId: cmd(), runId: s.runId, taskId: 'T9', principal: 'xaibo-author-2', worktree: 'w-t9', contractDigest: G })).value.attemptId;
  ok(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T9', to: 'running', actor: 'service' }));
  assert.equal((s.m.transitionAttempt({ ...bindFirst(s.m, t9), commandId: cmd(), attemptId: t9, to: 'launched', actor: 'supervisor', pid: 4243, pidStart: 1, session: '00000000-0000-4000-8000-00000000fa01' }) as { code?: string }).code, 'conflict');
  const verdict = (o: Record<string, unknown> = {}) => s.m.recordCandidateReview({ commandId: cmd(), reviewId: r, integrationId: b, candidateHead: head, snapshotDigest: chk.snapshotDigest, checkId: chk.checkId, diffSha: G, verdict: 'approve', findingsDigest: G, ...o });
  assert.equal(verdict().ok, false, 'a review that never launched has no verdict');
  ok(s.m.transitionCandidateReview({ commandId: cmd(), reviewId: r, to: 'launched' }));
  assert.equal(s.m.runSpend(s.runId).running, 1, 'review H1: a running candidate review counts in spend');
  assert.equal(verdict({ diffSha: 'd'.repeat(64) }).ok, false, 'bound to the reviewed diff');
  assert.equal(verdict({ integrationId: 'other' }).ok, false);
  assert.equal(ok(verdict()).value.sameFamily, false, 'the agent comes from the reviewer contract (claude-code), never the caller; the author is codex');
  assert.equal(verdict().ok, false, 'an ended review never takes a second verdict');
  assert.equal(s.m.integration(b)?.state, 'reviewed');
  ok(s.m.endReview({ commandId: cmd(), reviewId: r, exit: { code: 0, signal: null }, usage: USAGE }));
  assert.equal(s.m.runSpend(s.runId).running, 0);
  // a queued candidate review is dropped on authority loss
  const z = await setup({ tasks: [{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }] });
  z.verified(z.tasks[0]!);
  const zb = ok(await untouched(z, () => z.integ.begin({ runId: z.runId }))).value;
  const zh = ok(await untouched(z, () => z.integ.integrateNext({ runId: z.runId, integrationId: zb, taskId: 'T1' }))).value;
  const zc = ok(await untouched(z, () => z.integ.checkCandidate({ ...opts, runId: z.runId, integrationId: zb }))).value;
  const queued = ok(z.m.recordCandidateReviewIntent({ commandId: cmd(), runId: z.runId, integrationId: zb, candidateHead: zh, snapshotDigest: zc.snapshotDigest, checkId: zc.checkId, principal: 'xaibo-reviewer-2', session: '00000000-0000-4000-8000-00000000fb01', contractDigest: G, promptSha: G, diffSha: G })).value;
  assert.ok(ok(z.m.loseAuthorityJournal({ commandId: cmd(), runId: z.runId, reason: 'threshold', inflight: [] })).value.dropped.includes(queued));
  // a launched one blocks resume and is abandoned at restart with an unknown-spend usage row
  const y = await setup({ tasks: [{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }] });
  y.verified(y.tasks[0]!);
  const yb = ok(await untouched(y, () => y.integ.begin({ runId: y.runId }))).value;
  const yh = ok(await untouched(y, () => y.integ.integrateNext({ runId: y.runId, integrationId: yb, taskId: 'T1' }))).value;
  const yc = ok(await untouched(y, () => y.integ.checkCandidate({ ...opts, runId: y.runId, integrationId: yb }))).value;
  const flying = ok(y.m.recordCandidateReviewIntent({ commandId: cmd(), runId: y.runId, integrationId: yb, candidateHead: yh, snapshotDigest: yc.snapshotDigest, checkId: yc.checkId, principal: 'xaibo-reviewer-2', session: '00000000-0000-4000-8000-00000000fc01', contractDigest: G, promptSha: G, diffSha: G })).value;
  ok(y.m.transitionCandidateReview({ commandId: cmd(), reviewId: flying, to: 'launched' }));
  ok(y.m.loseAuthorityJournal({ commandId: cmd(), runId: y.runId, reason: 'threshold', inflight: [flying] }));
  assert.deepEqual(y.m.resumeRun({ commandId: cmd(), runId: y.runId, approval: { approvalId: cmd(), grantDigest: y.grantDigest }, check: () => ({ ok: true }) }), { ok: false, code: 'busy' }, 'a launched candidate review blocks resume');
  ok(y.m.reconcileLaunches({ commandId: cmd(), confirmedRuns: [y.runId], leasesUnavailable: false, activePrincipals: [] }));
  assert.ok(y.s.db.prepare("SELECT 1 FROM mission_candidate_reviews WHERE id = ? AND state = 'abandoned'").get(flying), 'abandoned at restart');
  assert.ok(y.s.db.prepare("SELECT 1 FROM mission_usage WHERE launch_id = ? AND coverage = 'unavailable'").get(flying), 'its spend is unknown, never zero');
  noForbidden(s); noForbidden(y); noForbidden(z);
});

test('restart: an active integration of a run that is not running is failed as interrupted, freeing the repository; a foreign ref at the integration name fails', { skip }, async () => {
  const s = await setup({ tasks: [{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }] });
  const t1 = s.verified(s.tasks[0]!);
  const b = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  s.m.reconcileOnStart();
  assert.equal(s.m.reconcileIntegrations(), 1);
  assert.equal(s.m.integration(b)?.state, 'failed');
  ok(s.m.ownerTransitionRun({ commandId: cmd(), runId: s.runId, to: 'running', approval: { approvalId: cmd(), grantDigest: s.grantDigest } }));
  const b2 = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value; // the repository is free again
  ok(s.integ.fail({ integrationId: b2, reason: 'test' }));
  // T15j review M6: each integration has its own ref (the third is "-3"); a foreign branch at that name is still never adopted
  s.g(s.repo, 'branch', 'mission/m1/_integration-' + s.runId.slice(0, 8) + '-3', s.base);
  assert.deepEqual(await untouched(s, () => s.integ.begin({ runId: s.runId })), { ok: false, code: 'ref-foreign' }, 'review M4: never adopt a ref the journal did not write');
  assert.ok(t1.wt);
  noForbidden(s);
});

test('review H3: a dependent whose worktree was built on an invalidated chain commit parks as base-invalidated', { skip }, async () => {
  const s = await setup({ tasks: [{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }, { id: 'T2', deps: ['T1'], files: { 'src/b.ts': 'b2\n' } }] });
  const t1 = s.verified(s.tasks[0]!);
  const b = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  const c1 = ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T1' }))).value;
  ok(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T2', to: 'ready', actor: 'service' }));
  s.s.db.prepare("INSERT INTO mission_worktrees (id, run_id, task_id, repo_key, root, path, path_key, branch, branch_key, base, state, created_at, updated_at) VALUES ('w-dep', ?, 'T2', ?, '/r', '/r/w', 'kd', 'bd', 'bkd', ?, 'created', 1, 1)").run(s.runId, s.repoKey, c1);
  ok(s.integ.fail({ integrationId: b, reason: 'target-moved' }));
  assert.equal(s.m.task(s.runId, 'T2')?.state, 'parked');
  assert.equal(s.m.taskFacts(s.runId).find((f) => f.taskId === 'T2')?.blocked, 'base-invalidated');
});

test('code review H-1/M-1/M-2: a refused task never leaks into the next commit; Stop refuses a step; the store checks the step bytes itself', { skip }, async () => {
  const s = await setup({ tasks: [{ id: 'A9', files: { 'src/c.ts': 'unverified\n' } }, { id: 'T1', files: { 'src/a.ts': 'a2\n' } }] });
  const t1 = s.verified(s.tasks[1]!);
  // A9 has a valid check but no review: never verified
  ok(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'A9', to: 'ready', actor: 'service' }));
  const b = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  assert.deepEqual(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'A9' })), { ok: false, code: 'evidence' });
  assert.deepEqual(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T1' })), { ok: false, code: 'order' }, 'review M6: topological order, earlier tasks first');
  ok(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'A9', to: 'parked', actor: 'service' }));
  const c1 = ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T1' }))).value;
  assert.equal(s.g(s.repo, 'show', c1 + ':src/c.ts'), 'src/c.ts', 'the refused task left nothing behind');
  assert.equal(s.m.integrateTask({ commandId: cmd(), integrationId: b, taskId: 'T1', parent: c1, commit: c1, snapshotDigest: 'f'.repeat(64), deps: [] }).ok, false, 'the store checks the bytes');
  s.m.requestStop(s.runId, 'owner');
  const st = s.m.recordCandidateCheck({ commandId: cmd(), integrationId: b, candidateHead: c1, targetHead: s.base, snapshotDigest: 'e'.repeat(64), ok: true, body: '{}' });
  assert.deepEqual(st, { ok: false, code: 'stopped' });
  assert.ok(t1.wt);
});

test('code review M-4/M-5/M-7: a checked-out integration branch is never moved; a repoTop that is not the template repository is refused; restart parks dependents', { skip }, async () => {
  const s = await setup();
  const t1 = s.verified(s.tasks[0]!);
  const b = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  const c1 = ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T1' }))).value;
  s.g(s.repo, 'checkout', '-q', 'mission/m1/_integration-' + s.runId.slice(0, 8));
  const t2 = s.verified(s.tasks[1]!, c1);
  assert.deepEqual(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T2' })), { ok: false, code: 'ref-checked-out' });
  assert.equal(s.m.integrationSteps(b).length, 1, 're-review 1: caught before the step is journaled');
  s.g(s.repo, 'checkout', '-q', 'main');
  const other = join(s.dir, 'other');
  mkdirSync(other);
  s.g(other, 'init', '-q');
  const imposter = createIntegration({ store: s.m, git: GIT!, dataDir: s.data, template: { ...s.template, repoTop: other }, target: 'main', doc: s.doc, run: s.spy, allowedUids: [process.getuid!()], oidFormat: 'sha1', authorize: () => ({ ok: true }) });
  assert.deepEqual(await untouched(s, () => imposter.begin({ runId: s.runId })), { ok: false, code: 'identity' });
  const x = await setup();
  const xt = x.verified(x.tasks[0]!);
  const xb = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
  const xc = ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: xb, taskId: 'T1' }))).value;
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T2', to: 'ready', actor: 'service' }));
  x.s.db.prepare("INSERT INTO mission_worktrees (id, run_id, task_id, repo_key, root, path, path_key, branch, branch_key, base, state, created_at, updated_at) VALUES ('w-dep', ?, 'T2', ?, '/r', '/r/w', 'kd', 'bd', 'bkd', ?, 'created', 1, 1)").run(x.runId, x.repoKey, xc);
  x.m.reconcileOnStart();
  assert.equal(x.m.reconcileIntegrations(), 1);
  assert.equal(x.m.taskFacts(x.runId).find((f) => f.taskId === 'T2')?.blocked, 'base-invalidated');
  assert.ok(t1.wt && t2.wt && xt.wt);
});

test('re-review: a step that failed after writing the private index leaves nothing in the next task commit (the H-1 reset)', { skip }, async () => {
  const s = await setup({ tasks: [{ id: 'A1', files: { 'src/c.ts': 'from A1\n' } }, { id: 'T1', files: { 'src/a.ts': 'a2\n' } }] });
  const a1 = s.verified(s.tasks[0]!);
  s.verified(s.tasks[1]!);
  const b = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  s.failOn.cmd = 'write-tree';
  assert.deepEqual(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'A1' })), { ok: false, code: 'git-failed' });
  // A1's bytes were written to the private index; then A1 drops out (its check is invalidated, the owner parks it)
  const ev = s.m.taskCheck(s.runId, 'A1')!;
  ok(s.m.invalidateEvidence({ commandId: cmd(), evidenceId: ev.checkId, reason: 'later-edit' }));
  ok(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'A1', to: 'parked', actor: 'service' }));
  const c1 = ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T1' }))).value;
  assert.equal(s.g(s.repo, 'show', c1 + ':src/c.ts'), 'src/c.ts', 'nothing of A1 reached the T1 commit');
  assert.ok(a1.wt);
});

test('XAIBO-PROD-651 code review M4: a launcher refusal in checkCandidate is refused and records nothing, so a later run with the setup fixed can still pass', { skip }, async () => {
  const x = await setup({ tasks: [{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }] });
  x.verified(x.tasks[0]!);
  const xb = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
  ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: xb, taskId: 'T1' })));
  const opts = { runId: x.runId, integrationId: xb, checks: [{ id: 'unit', timeoutSec: 60 }], canaries: [{ id: 'canary-net', timeoutSec: 10 }], canaryRun: refusing, containment: { record: REC, current: CUR } };
  const refusedRun: CheckRunner = async () => ({ exit: 2, signal: null, timedOut: false, output: '', cut: false, cleaned: true, stopped: true, refused: true, denied: false });
  assert.deepEqual(await untouched(x, () => x.integ.checkCandidate({ ...opts, run: refusedRun })), { ok: false, code: 'refused' });
  ok(await untouched(x, () => x.integ.checkCandidate({ ...opts, run: passing })));
});

test('XAIBO-PROD-651 re-review L-A: a refused result after a run that changed the executed snapshot is snapshot-modified (rehash before the refusal)', { skip }, async () => {
  const x = await setup({ tasks: [{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }] });
  x.verified(x.tasks[0]!);
  const xb = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
  ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: xb, taskId: 'T1' })));
  const writer: CheckRunner = async (c) => { writeFileSync(join(c.snapshotDir, 'planted.txt'), 'x'); return { exit: 2, signal: null, timedOut: false, output: '', cut: false, cleaned: true, stopped: true, refused: true, denied: false }; };
  assert.deepEqual(await untouched(x, () => x.integ.checkCandidate({ runId: x.runId, integrationId: xb, checks: [{ id: 'unit', timeoutSec: 60 }], canaries: [{ id: 'canary-net', timeoutSec: 10 }], canaryRun: refusing, run: writer, containment: { record: REC, current: CUR } })),
    { ok: false, code: 'snapshot-modified' });
});

// XAIBO-PROD-655 (V1M-T15j; design .handoff/v1m-t15j-design.md v2 and its security review): the candidate check split in two halves (the
// service freezes into the check runner's folder; main runs the checks; the service records), per-integration refs, the completion guard.
async function built(s: S) {
  const a = s.verified(s.tasks[0]!), b = s.verified(s.tasks[1]!);
  void a; void b;
  const id = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: id, taskId: 'T1' })));
  ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: id, taskId: 'T2' })));
  return id;
}
const clean = (id: string) => ({ id, exit: 0, signal: null, timedOut: false, cleaned: true, stopped: true, refused: false });
const canaryOk = [{ id: 'canary-run', expect: 'run' as const, timeoutSec: 10, result: { exit: 0, signal: null, timedOut: false, output: '', cut: false, cleaned: true, stopped: true, refused: false, denied: false } },
  { id: 'canary-write', timeoutSec: 10, result: { exit: 1, signal: null, timedOut: false, output: 'Operation not permitted', cut: false, cleaned: true, stopped: true, refused: false, denied: true } },
  { id: 'canary-read', timeoutSec: 10, result: { exit: 1, signal: null, timedOut: false, output: 'Operation not permitted', cut: false, cleaned: true, stopped: true, refused: false, denied: true } }];

test('T15j prepareCandidate freezes the chain head into a 32-hex folder under the given snapshots folder; recordCandidate records a clean full list as checked', { skip }, async () => {
  const s = await setup();
  const id = await built(s);
  const into = join(s.dir, 'mroot', 'snapshots');
  mkdirSync(into, { recursive: true, mode: 0o700 });
  const p = ok(await untouched(s, () => s.integ.prepareCandidate({ runId: s.runId, integrationId: id, into, containment: { record: REC, current: CUR } }))).value;
  assert.equal(dirname(p.dir), into);
  assert.match(basename(p.dir), /^[0-9a-f]{32}$/);
  assert.match(p.snapshotDigest, /^[0-9a-f]{64}$/);
  const r = ok(await untouched(s, () => s.integ.recordCandidate({ runId: s.runId, integrationId: id, dir: p.dir, snapshotDigest: p.snapshotDigest, checks: ['unit', 'lint'], canaries: canaryOk, results: [clean('unit'), clean('lint')] }))).value;
  assert.match(r.checkId, /./);
  assert.equal(s.m.integration(id)?.state, 'checked');
});

test('T15j recordCandidate refuses a folder or digest other than the pending one, a modified snapshot, results that are not a prefix, a canary not held; nothing is recorded', { skip }, async () => {
  const s = await setup();
  const id = await built(s);
  const into = join(s.dir, 'mroot', 'snapshots');
  mkdirSync(into, { recursive: true, mode: 0o700 });
  const p = ok(await untouched(s, () => s.integ.prepareCandidate({ runId: s.runId, integrationId: id, into, containment: { record: REC, current: CUR } }))).value;
  const base = { runId: s.runId, integrationId: id, dir: p.dir, snapshotDigest: p.snapshotDigest, checks: ['unit', 'lint'], canaries: canaryOk };
  assert.equal((await untouched(s, () => s.integ.recordCandidate({ ...base, dir: join(into, 'f'.repeat(32)), results: [clean('unit'), clean('lint')] })) as { code?: string }).code, 'invalid');
  assert.equal((await untouched(s, () => s.integ.recordCandidate({ ...base, results: [clean('lint'), clean('unit')] })) as { code?: string }).code, 'invalid', 'out of order');
  assert.equal((await untouched(s, () => s.integ.recordCandidate({ ...base, results: [clean('unit')] })) as { code?: string }).code, 'invalid', 'a clean prefix is not a verdict');
  assert.equal((await untouched(s, () => s.integ.recordCandidate({ ...base, canaries: [{ ...canaryOk[1]!, result: { ...canaryOk[1]!.result, denied: false } }], results: [clean('unit'), clean('lint')] })) as { code?: string }).code, 'canary');
  writeFileSync(join(p.dir, 'src', 'a.ts'), 'tampered\n');
  assert.equal((await untouched(s, () => s.integ.recordCandidate({ ...base, results: [clean('unit'), clean('lint')] })) as { code?: string }).code, 'snapshot-modified');
  assert.equal(s.m.integration(id)?.state, 'building');
});

test('T15j a prefix ending at the first unclean result records a failed check (invalidated) with a candidate-check escalation', { skip }, async () => {
  const s = await setup();
  const id = await built(s);
  const into = join(s.dir, 'mroot', 'snapshots');
  mkdirSync(into, { recursive: true, mode: 0o700 });
  const p = ok(await untouched(s, () => s.integ.prepareCandidate({ runId: s.runId, integrationId: id, into, containment: { record: REC, current: CUR } }))).value;
  const r = await untouched(s, () => s.integ.recordCandidate({ runId: s.runId, integrationId: id, dir: p.dir, snapshotDigest: p.snapshotDigest, checks: ['unit', 'lint'], canaries: canaryOk, results: [{ ...clean('unit'), exit: 1 }] })) as { ok: boolean; code?: string };
  assert.equal(r.ok, false);
  assert.equal(r.code, 'check-failed');
  assert.equal(s.m.integration(id)?.state, 'invalidated');
  assert.ok(JSON.stringify(s.m.journal(s.runId)).includes('candidate-check'));
});

test('T15j completion: every task verified is not enough; the run completes only when its latest integration is prepared and covers every task', { skip }, async () => {
  const s = await setup();
  const id = await built(s);
  assert.equal(s.m.transitionRun({ commandId: cmd(), runId: s.runId, to: 'completed', actor: 'service' }).ok, false, 'no prepared integration');
  const into = join(s.dir, 'mroot', 'snapshots');
  mkdirSync(into, { recursive: true, mode: 0o700 });
  const p = ok(await untouched(s, () => s.integ.prepareCandidate({ runId: s.runId, integrationId: id, into, containment: { record: REC, current: CUR } }))).value;
  const chk = ok(await untouched(s, () => s.integ.recordCandidate({ runId: s.runId, integrationId: id, dir: p.dir, snapshotDigest: p.snapshotDigest, checks: ['unit'], canaries: canaryOk, results: [clean('unit')] }))).value;
  ok(s.candReview(id, s.m.integration(id)!.chainHead, { checkId: chk.checkId, snapshotDigest: p.snapshotDigest }));
  ok(await untouched(s, () => s.integ.prepare({ runId: s.runId, integrationId: id, slug: 'm1', notes: null })));
  ok(s.m.transitionRun({ commandId: cmd(), runId: s.runId, to: 'completed', actor: 'service' }));
});

test('T15j a later integration of the same run uses its own ref, never the branch an earlier one named; snapshot load matches the freeze digest', { skip }, async () => {
  const s = await setup();
  const id = await built(s);
  s.m.endIntegration({ commandId: cmd(), integrationId: id, to: 'failed', reason: 'test' });
  const id2 = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  assert.equal(s.m.integration(id2)?.ref, 'mission/m1/_integration-' + s.runId.slice(0, 8) + '-2');
  const { load, freeze: fz, manifestDigest } = await import('../../src/service/missions/snapshot.ts');
  const snaps = join(s.dir, 'loadtest');
  mkdirSync(snaps, { mode: 0o700 });
  const wt = join(s.dir, 'wt-T1');
  const f = fz({ worktree: wt, into: snaps, allowedUids: [process.getuid!()], oidFormat: 'sha1' });
  assert.ok(f.ok);
  const l = load(f.ok ? f.snapshot.dir : '', 'sha1');
  assert.ok(l && manifestDigest(l.entries) === (f.ok ? f.snapshot.digest : ''));
});

test('T15j security review H1: while a candidate is pending, no step moves the chain; the record binds the frozen head', { skip }, async () => {
  const s = await setup();
  s.verified(s.tasks[0]!); s.verified(s.tasks[1]!);
  const id = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
  ok(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: id, taskId: 'T1' })));
  const into = join(s.dir, 'mroot', 'snapshots');
  mkdirSync(into, { recursive: true, mode: 0o700 });
  ok(await untouched(s, () => s.integ.prepareCandidate({ runId: s.runId, integrationId: id, into, containment: { record: REC, current: CUR } })));
  assert.equal((await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: id, taskId: 'T2' })) as { code?: string }).code, 'busy');
  assert.equal((await untouched(s, () => s.integ.prepareCandidate({ runId: s.runId, integrationId: id, into, containment: { record: REC, current: CUR } })) as { ok: boolean }).ok, true, 'a re-prepare replaces the pending one');
});

test('EC-124: an untracked file and an ignored file added after a passed check each invalidate the evidence; integration refuses as stale', { skip }, async () => {
  for (const [what, extra] of [['untracked', 'notes.txt'], ['ignored', 'build.log']] as const) {
    // the worktree ignores build.log through its own .gitignore, part of the checked bytes
    const s = await setup({ tasks: [{ id: 'T1', files: { 'src/a.ts': 'a2\n', '.gitignore': 'build.log\n' } }] });
    const t1 = s.verified(s.tasks[0]!);
    writeFileSync(join(t1.wt, extra), 'added after the check\n');
    const b = ok(await untouched(s, () => s.integ.begin({ runId: s.runId }))).value;
    assert.deepEqual(await untouched(s, () => s.integ.integrateNext({ runId: s.runId, integrationId: b, taskId: 'T1' })), { ok: false, code: 'stale-evidence' }, what);
    assert.equal(s.m.evidenceValidity(t1.attemptId, 'check'), 'invalidated', what);
    assert.equal(s.integ.integratedBase(s.runId, ['T1']), null, what + ': nothing integrated');
    noForbidden(s);
  }
});

// Gate M round 1 (XAIBO-PROD-680, Codex c2): retention purged the candidate evidence, so the page never says PR ready or Review PR
test('GM-1 c2: an expired run\'s prepared integration is neither PR ready nor a Review PR need in list or view', { skip }, async () => {
  const s = await setup();
  const id = await built(s);
  const into = join(s.dir, 'mroot', 'snapshots');
  mkdirSync(into, { recursive: true, mode: 0o700 });
  const p = ok(await untouched(s, () => s.integ.prepareCandidate({ runId: s.runId, integrationId: id, into, containment: { record: REC, current: CUR } }))).value;
  const chk = ok(await untouched(s, () => s.integ.recordCandidate({ runId: s.runId, integrationId: id, dir: p.dir, snapshotDigest: p.snapshotDigest, checks: ['unit'], canaries: canaryOk, results: [clean('unit')] }))).value;
  ok(s.candReview(id, s.m.integration(id)!.chainHead, { checkId: chk.checkId, snapshotDigest: p.snapshotDigest }));
  ok(await untouched(s, () => s.integ.prepare({ runId: s.runId, integrationId: id, slug: 'm1', notes: null })));
  const live = createViews({ store: s.m }).view(s.runId) as { summary: { prepared: number }; needs: { kind: string }[] };
  assert.equal(live.summary.prepared, 1, 'control: not expired, PR ready');
  assert.equal((createViews({ store: s.m }).list({ cursor: null, limit: 10 }) as { items: { runId: string; prepared: number }[] }).items.find((i) => i.runId === s.runId)!.prepared, 1, 'code review 5: list control');
  assert.ok(live.needs.some((n) => n.kind === 'review-pr'));
  const expired = createViews({ store: Object.create(s.m, { expiredAt: { value: () => 1 } }) as typeof s.m });
  const v = expired.view(s.runId) as { summary: { prepared: number; needsYou: number }; needs: { kind: string }[] };
  assert.equal(v.summary.prepared, 0);
  assert.ok(!v.needs.some((n) => n.kind === 'review-pr'), JSON.stringify(v.needs));
  const l = expired.list({ cursor: null, limit: 10 }) as { items: { runId: string; prepared: number; needsYou: number }[] };
  const row = l.items.find((i) => i.runId === s.runId)!;
  assert.equal(row.prepared, 0);
  assert.equal(row.needsYou, v.summary.needsYou);
});

// GM-1 code review 4: after a restart (a fresh integration instance that never ran begin) the prepared-branch check opens the git dir itself
test('GM-1: candidateIntact on a fresh integration instance (no begin in this process) reads the live branch: intact, then moved', { skip }, async () => {
  const s = await setup();
  const id = await built(s);
  const fresh = createIntegration({ store: s.m, git: GIT!, dataDir: s.data, template: s.template, target: 'main', doc: s.doc, run: s.spy, allowedUids: [process.getuid!()], oidFormat: 'sha1', authorize: () => ({ ok: true }) });
  assert.deepEqual(await untouched(s, () => fresh.candidateIntact(id)), { ok: true, value: true });
  s.g(s.repo, 'branch', '-f', s.m.integration(id)!.ref, s.base);
  assert.deepEqual(await untouched(s, () => fresh.candidateIntact(id)), { ok: true, value: false });
});

// GM-7 review 1: a git failure while reading a ref is its own code, never "the branch is missing/moved"
test('GM-7 review: candidateIntact reports git-failed when reading the target times out', { skip }, async () => {
  const s = await setup();
  const id = await built(s);
  const run: typeof realRun = (file, args, ro) => (args.includes('refs/heads/main^{commit}')
    ? Promise.resolve({ code: null, signal: 'SIGKILL', stdout: Buffer.alloc(0), timedOut: true, overflow: false, error: false }) : realRun(file, args, ro));
  const fresh = createIntegration({ store: s.m, git: GIT!, dataDir: s.data, template: s.template, target: 'main', doc: s.doc, run, allowedUids: [process.getuid!()], oidFormat: 'sha1', authorize: () => ({ ok: true }) });
  assert.deepEqual(await untouched(s, () => fresh.candidateIntact(id)), { ok: false, code: 'git-failed' });
});

// GM-7 re-review: a git failure reading the integration branch is git-failed everywhere, and the step that hit it ends the integration
const timingOut = (match: string, after = 0): typeof realRun => { let n = 0; return (file, args, ro) => (args.some((a) => a === match) && ++n > after
  ? Promise.resolve({ code: null, signal: 'SIGKILL', stdout: Buffer.alloc(0), timedOut: true, overflow: false, error: false }) : realRun(file, args, ro)); };
test('GM-7 re-review: prepare reports git-failed (not ref-moved) when reading the integration branch times out', { skip }, async () => {
  const s = await setup();
  const id = await built(s);
  const into = join(s.dir, 'mroot', 'snapshots');
  mkdirSync(into, { recursive: true, mode: 0o700 });
  const p = ok(await untouched(s, () => s.integ.prepareCandidate({ runId: s.runId, integrationId: id, into, containment: { record: REC, current: CUR } }))).value;
  const chk = ok(await untouched(s, () => s.integ.recordCandidate({ runId: s.runId, integrationId: id, dir: p.dir, snapshotDigest: p.snapshotDigest, checks: ['unit'], canaries: canaryOk, results: [clean('unit')] }))).value;
  ok(s.candReview(id, s.m.integration(id)!.chainHead, { checkId: chk.checkId, snapshotDigest: p.snapshotDigest }));
  const fresh = createIntegration({ store: s.m, git: GIT!, dataDir: s.data, template: s.template, target: 'main', doc: s.doc, run: timingOut('refs/heads/' + s.m.integration(id)!.ref + '^{commit}'), allowedUids: [process.getuid!()], oidFormat: 'sha1', authorize: () => ({ ok: true }) });
  assert.deepEqual(await untouched(s, () => fresh.prepare({ runId: s.runId, integrationId: id, slug: 'm1', notes: null })), { ok: false, code: 'git-failed' });
});

test('GM-7 re-review: a step whose branch read times out after the journal moved ends the integration failed git-failed', { skip }, async () => {
  const s = await setup();
  s.verified(s.tasks[0]!);
  const ref = 'mission/m1/_integration-' + s.runId.slice(0, 8);
  const fresh = createIntegration({ store: s.m, git: GIT!, dataDir: s.data, template: s.template, target: 'main', doc: s.doc, run: timingOut('refs/heads/' + ref + '^{commit}', 1), allowedUids: [process.getuid!()], oidFormat: 'sha1', authorize: () => ({ ok: true }) });
  const id = ok(await untouched(s, () => fresh.begin({ runId: s.runId }))).value; // begin's own read of the branch is the first, answered
  assert.deepEqual(await untouched(s, () => fresh.integrateNext({ runId: s.runId, integrationId: id, taskId: 'T1' })), { ok: false, code: 'git-failed' });
  assert.deepEqual([s.m.integration(id)!.state, s.m.integration(id)!.reason], ['failed', 'git-failed'], 'never left building with the branch behind the journal');
});

// D-M-53 cleanup C1: the refusals by their exact codes, each call under untouched().
const mk = (s: S, over: Partial<Parameters<typeof createIntegration>[0]> = {}) => createIntegration({ store: s.m, git: GIT!, dataDir: s.data, template: s.template, target: 'main', doc: s.doc,
  run: s.spy, allowedUids: [process.getuid!()], oidFormat: 'sha1', authorize: () => ({ ok: true }), ...over });
const checkOpts = (s: S, integrationId: string) => ({ runId: s.runId, integrationId, checks: [{ id: 'unit', timeoutSec: 60 }], canaries: [{ id: 'canary-net', timeoutSec: 10 }], run: passing, canaryRun: refusing,
  containment: { record: REC, current: CUR } });

test('C1 begin refusals by code: not-found, authority, ref-name (a .. target, a prefix nested in the target), ref-collision (a packed case variant), stopped, not-running', { skip }, async () => {
  const s = await setup();
  assert.deepEqual(await untouched(s, () => s.integ.begin({ runId: 'no-such-run' })), { ok: false, code: 'not-found' });
  s.auth.ok = false;
  assert.deepEqual(await untouched(s, () => s.integ.begin({ runId: s.runId })), { ok: false, code: 'authority' });
  s.auth.ok = true;
  assert.deepEqual(await untouched(s, () => mk(s, { target: 'main..x' }).begin({ runId: s.runId })), { ok: false, code: 'ref-name' });
  assert.deepEqual(await untouched(s, () => mk(s, { template: { ...s.template, branchPrefix: 'main' } }).begin({ runId: s.runId })), { ok: false, code: 'ref-name' }, 'the integration branch nests in the target');
  // packed, so the lookup of the real name misses it (a loose case variant on a case-insensitive volume reads as the branch itself: ref-foreign)
  s.g(s.repo, 'branch', 'MISSION/m1/_integration-' + s.runId.slice(0, 8), s.base);
  s.g(s.repo, 'pack-refs', '--all');
  assert.deepEqual(await untouched(s, () => s.integ.begin({ runId: s.runId })), { ok: false, code: 'ref-collision' });
  assert.equal(s.m.integrationsOf(s.runId).length, 0, 'nothing journaled');
  const x = await setup();
  x.m.requestStop(x.runId, 'owner');
  assert.deepEqual(await untouched(x, () => x.integ.begin({ runId: x.runId })), { ok: false, code: 'stopped' });
  const y = await setup();
  y.m.reconcileOnStart(); // a restart pauses the running run
  assert.deepEqual(await untouched(y, () => y.integ.begin({ runId: y.runId })), { ok: false, code: 'not-running' });
  noForbidden(s); noForbidden(x); noForbidden(y);
});

test('C1 integrateNext refusals by code: deps, empty, case-collision, bytes-changed, ref-update (the integration fails), busy, invalid (another run, an ended integration)', { skip }, async () => {
  const d = await setup(); // T2 needs T1, which is parked and never reached the chain
  ok(d.m.transitionTask({ commandId: cmd(), runId: d.runId, taskId: 'T1', to: 'ready', actor: 'service' }));
  ok(d.m.transitionTask({ commandId: cmd(), runId: d.runId, taskId: 'T1', to: 'parked', actor: 'service' }));
  d.verified(d.tasks[1]!);
  const db = ok(await untouched(d, () => d.integ.begin({ runId: d.runId }))).value;
  assert.deepEqual(await untouched(d, () => d.integ.integrateNext({ runId: d.runId, integrationId: db, taskId: 'T2' })), { ok: false, code: 'deps' });

  const e = await setup({ tasks: [{ id: 'T1', files: { 'src/a.ts': 'src/a.ts\n' } }] }); // the base bytes again
  e.verified(e.tasks[0]!);
  const eb = ok(await untouched(e, () => e.integ.begin({ runId: e.runId }))).value;
  assert.deepEqual(await untouched(e, () => e.integ.integrateNext({ runId: e.runId, integrationId: eb, taskId: 'T1' })), { ok: false, code: 'empty' });

  const c = await setup({ tasks: [{ id: 'T1', files: { 'src/D.ts': 'upper\n' } }, { id: 'T2', files: { 'src/d.ts': 'lower\n' } }] });
  c.verified(c.tasks[0]!);
  c.verified(c.tasks[1]!, c.base, { claims: ['src/e.ts'] }); // a claim that never meets T1's; its write paths still list src/d.ts
  const cb = ok(await untouched(c, () => c.integ.begin({ runId: c.runId }))).value;
  ok(await untouched(c, () => c.integ.integrateNext({ runId: c.runId, integrationId: cb, taskId: 'T1' })));
  assert.deepEqual(await untouched(c, () => c.integ.integrateNext({ runId: c.runId, integrationId: cb, taskId: 'T2' })), { ok: false, code: 'case-collision' });
  assert.equal(c.m.integrationSteps(cb).length, 1);

  const one = [{ id: 'T1', files: { 'src/a.ts': 'a2\n' } }];
  const h = await setup({ tasks: one });
  h.verified(h.tasks[0]!);
  const hb = ok(await untouched(h, () => h.integ.begin({ runId: h.runId }))).value;
  h.rewrite.match = 'hash-object';
  h.rewrite.fn = () => Buffer.from('f'.repeat(40) + '\n');
  assert.deepEqual(await untouched(h, () => h.integ.integrateNext({ runId: h.runId, integrationId: hb, taskId: 'T1' })), { ok: false, code: 'bytes-changed' });
  assert.equal(h.m.integrationSteps(hb).length, 0, 'nothing journaled');

  const u = await setup({ tasks: one });
  u.verified(u.tasks[0]!);
  const ub = ok(await untouched(u, () => u.integ.begin({ runId: u.runId }))).value;
  u.failOn.cmd = 'update-ref';
  assert.deepEqual(await untouched(u, () => u.integ.integrateNext({ runId: u.runId, integrationId: ub, taskId: 'T1' })), { ok: false, code: 'ref-update' });
  assert.deepEqual([u.m.integration(ub)!.state, u.m.integration(ub)!.reason], ['failed', 'ref-update']);

  const b = await setup();
  b.verified(b.tasks[0]!);
  const bb = ok(await untouched(b, () => b.integ.begin({ runId: b.runId }))).value;
  const step = () => b.integ.integrateNext({ runId: b.runId, integrationId: bb, taskId: 'T1' });
  const both = await untouched(b, () => Promise.all([step(), step()]));
  assert.deepEqual(both.map((r) => (r.ok ? 'ok' : r.code)).sort(), ['busy', 'ok'], 'one builder per integration');
  assert.deepEqual(await untouched(b, () => b.integ.integrateNext({ runId: 'another-run', integrationId: bb, taskId: 'T2' })), { ok: false, code: 'invalid' });
  assert.deepEqual(await untouched(b, () => b.integ.integrateNext({ runId: b.runId, integrationId: bb, taskId: 'T2' })), { ok: false, code: 'evidence' }, 'control: T2 is not verified');
  ok(b.integ.fail({ integrationId: bb, reason: 'test' }));
  assert.deepEqual(await untouched(b, () => b.integ.integrateNext({ runId: b.runId, integrationId: bb, taskId: 'T2' })), { ok: false, code: 'invalid' }, 'an ended integration');
  noForbidden(d); noForbidden(e); noForbidden(c); noForbidden(h); noForbidden(u); noForbidden(b);
});

test('XAIBO-PROD-687 DL-8 integrateNext: a folder-level case-fold collision (Docs/a.md on the chain, docs/b.md next) is case-collision', { skip }, async () => {
  const c = await setup({ tasks: [{ id: 'T1', files: { 'Docs/a.md': 'a\n' } }, { id: 'T2', files: { 'docs/b.md': 'b\n' } }] });
  mkdirSync(join(c.dir, 'wt-T1', 'Docs'), { recursive: true });
  mkdirSync(join(c.dir, 'wt-T2', 'docs'), { recursive: true });
  c.verified(c.tasks[0]!);
  c.verified(c.tasks[1]!);
  const cb = ok(await untouched(c, () => c.integ.begin({ runId: c.runId }))).value;
  ok(await untouched(c, () => c.integ.integrateNext({ runId: c.runId, integrationId: cb, taskId: 'T1' })));
  assert.deepEqual(await untouched(c, () => c.integ.integrateNext({ runId: c.runId, integrationId: cb, taskId: 'T2' })), { ok: false, code: 'case-collision' });
  assert.equal(c.m.integrationSteps(cb).length, 1);
  noForbidden(c);
});

test('XAIBO-PROD-687 review: a repo that already holds Docs/x.md and docs/y.md (case-sensitive origin) integrates a task editing only Docs/x.md', { skip }, async () => {
  const c = await setup({ tasks: [{ id: 'T1', files: { 'Docs/x.md': 'x2\n' } }] });
  // B0 = base + Docs/x.md; main = B1 = B0 + docs/y.md, written with plumbing so a case-insensitive volume can hold both names
  mkdirSync(join(c.repo, 'Docs'));
  writeFileSync(join(c.repo, 'Docs', 'x.md'), 'x\n');
  c.g(c.repo, 'add', 'Docs/x.md');
  c.g(c.repo, 'commit', '-qm', 'docs x');
  const b0 = c.g(c.repo, 'rev-parse', 'HEAD');
  const y = join(c.dir, 'y.md');
  writeFileSync(y, 'y\n');
  const yOid = c.g(c.repo, 'hash-object', '-w', '--', y);
  c.g(c.repo, '-c', 'core.ignorecase=false', 'update-index', '--add', '--cacheinfo', '100644,' + yOid + ',docs/y.md');
  const b1 = c.g(c.repo, 'commit-tree', c.g(c.repo, 'write-tree'), '-p', b0, '-m', 'docs y');
  c.g(c.repo, 'update-ref', 'refs/heads/main', b1);
  assert.deepEqual(c.g(c.repo, 'ls-tree', '-r', '--name-only', b1).split('\n').filter((p) => p.endsWith('.md')), ['Docs/x.md', 'docs/y.md'], 'control: the base holds both names');
  mkdirSync(join(c.dir, 'wt-T1', 'Docs'), { recursive: true });
  c.verified(c.tasks[0]!, b0); // the task worktree is on B0, so this volume never has to hold both names on disk
  const integ = createIntegration({ store: c.m, git: GIT!, dataDir: c.data, template: { ...c.template, base: b1 }, target: 'main', doc: c.doc, run: c.spy, allowedUids: [process.getuid!()], oidFormat: 'sha1', authorize: () => ({ ok: true }) });
  const cb = ok(await untouched(c, () => integ.begin({ runId: c.runId }))).value;
  ok(await untouched(c, () => integ.integrateNext({ runId: c.runId, integrationId: cb, taskId: 'T1' })));
  assert.equal(c.m.integrationSteps(cb).length, 1);
  noForbidden(c);
});

test('C1 candidate refusals by code: too-large and unsupported-entry trees, candidate-mismatch bytes, a chain changed under the pending candidate, no checks, an authority lost during the canaries', { skip }, async () => {
  const s = await setup();
  const id = await built(s);
  const into = join(s.dir, 'mroot', 'snapshots');
  mkdirSync(into, { recursive: true, mode: 0o700 });
  const prep = () => untouched(s, () => s.integ.prepareCandidate({ runId: s.runId, integrationId: id, into, containment: { record: REC, current: CUR } }));
  s.rewrite.match = 'ls-tree';
  s.rewrite.fn = (b) => Buffer.from(b.toString('utf8').replace(/ +\d+\t/, ' 99999999999\t'));
  assert.deepEqual(await prep(), { ok: false, code: 'too-large' });
  s.rewrite.match = 'ls-tree';
  s.rewrite.fn = (b) => Buffer.from(b.toString('utf8').replace(/^100644 /, '120000 '));
  assert.deepEqual(await prep(), { ok: false, code: 'unsupported-entry' });
  s.rewrite.match = 'blob';
  s.rewrite.fn = () => Buffer.from('tampered\n');
  assert.deepEqual(await prep(), { ok: false, code: 'candidate-mismatch' });
  const p = ok(await prep()).value;
  assert.deepEqual(await untouched(s, () => s.integ.recordCandidate({ runId: s.runId, integrationId: id, dir: p.dir, snapshotDigest: p.snapshotDigest, checks: [], canaries: canaryOk, results: [] })), { ok: false, code: 'no-checks' });
  const flip: CheckRunner = async (a) => { s.auth.ok = false; return refusing(a); };
  assert.deepEqual(await untouched(s, () => s.integ.checkCandidate({ ...checkOpts(s, id), canaryRun: flip })), { ok: false, code: 'interrupted' });
  s.auth.ok = true;
  assert.equal(s.m.integration(id)?.state, 'building', 'nothing recorded');

  const x = await setup();
  x.verified(x.tasks[0]!);
  x.verified(x.tasks[1]!);
  const xb = ok(await untouched(x, () => x.integ.begin({ runId: x.runId }))).value;
  const c1 = ok(await untouched(x, () => x.integ.integrateNext({ runId: x.runId, integrationId: xb, taskId: 'T1' }))).value;
  mkdirSync(join(x.dir, 'snaps-c1'), { mode: 0o700 });
  const xp = ok(await untouched(x, () => x.integ.prepareCandidate({ runId: x.runId, integrationId: xb, into: join(x.dir, 'snaps-c1'), containment: { record: REC, current: CUR } }))).value;
  ok(x.m.integrateTask({ commandId: cmd(), integrationId: xb, taskId: 'T2', parent: c1, commit: 'e'.repeat(40), snapshotDigest: x.m.taskCheck(x.runId, 'T2')!.snapshotDigest, deps: ['T1'] }));
  assert.deepEqual(await untouched(x, () => x.integ.recordCandidate({ runId: x.runId, integrationId: xb, dir: xp.dir, snapshotDigest: xp.snapshotDigest, checks: ['unit'], canaries: canaryOk, results: [clean('unit')] })),
    { ok: false, code: 'changed' });
  noForbidden(s); noForbidden(x);
});

test('C1 prepare refusals by code: invalid before the review, authority, ref-moved; the store refuses another target head and ending a failed integration; candidateIntact of an unknown id', { skip }, async () => {
  const s = await setup();
  const id = await built(s);
  const chk = ok(await untouched(s, () => s.integ.checkCandidate(checkOpts(s, id)))).value;
  const prep = () => untouched(s, () => s.integ.prepare({ runId: s.runId, integrationId: id, slug: 'm1', notes: null }));
  assert.deepEqual(await prep(), { ok: false, code: 'invalid' }, 'checked, not yet reviewed');
  ok(s.candReview(id, s.m.integration(id)!.chainHead, chk));
  s.auth.ok = false;
  assert.deepEqual(await prep(), { ok: false, code: 'authority' });
  s.auth.ok = true;
  assert.deepEqual(s.m.prepareIntegration({ commandId: cmd(), integrationId: id, prDigest: 'd'.repeat(64), targetHead: 'e'.repeat(40) }), { ok: false, code: 'conflict' }, 'bound to the pinned target head');
  s.g(s.repo, 'update-ref', 'refs/heads/' + s.m.integration(id)!.ref, s.base); // the owner moves the integration branch after the review
  assert.deepEqual(await prep(), { ok: false, code: 'ref-moved' });
  assert.equal(s.m.integration(id)?.state, 'reviewed', 'nothing prepared');
  ok(s.integ.fail({ integrationId: id, reason: 'test' }));
  assert.deepEqual(s.m.endIntegration({ commandId: cmd(), integrationId: id, to: 'invalidated', reason: 'test' }), { ok: false, code: 'invalid' }, 'an ended integration never ends again');
  assert.deepEqual(await untouched(s, () => s.integ.candidateIntact('no-such-integration')), { ok: false, code: 'not-found' });
  noForbidden(s);
});

test('C1 (T13 review M4): a candidate review that escalates records a candidate-review escalation, invalidates the integration as adverse-review and marks the run escalated', { skip }, async () => {
  const s = await setup();
  const id = await built(s);
  const chk = ok(await untouched(s, () => s.integ.checkCandidate(checkOpts(s, id)))).value;
  assert.equal(s.m.runCompletion(s.runId).escalated, false, 'control: no escalation yet');
  ok(s.candReview(id, s.m.integration(id)!.chainHead, chk, { verdict: 'escalate' }));
  assert.ok(s.m.escalations(s.runId).some((e) => e.kind === 'escalate' && e.category === 'candidate-review'), JSON.stringify(s.m.escalations(s.runId)));
  assert.deepEqual([s.m.integration(id)!.state, s.m.integration(id)!.reason], ['invalidated', 'adverse-review']);
  assert.equal(s.m.runCompletion(s.runId).escalated, true);
  assert.deepEqual(await untouched(s, () => s.integ.prepare({ runId: s.runId, integrationId: id, slug: 'm1', notes: null })), { ok: false, code: 'adverse-review' });
});

test('C1 (T13 review M1): the PR tier follows the latch: all tasks small gives a small PR; T1 latched by a failed resolution check gives a large one', { skip }, async () => {
  const small = [{ id: 'T1', title: 'Task T1', tier: 'small' as const }, { id: 'T2', title: 'Task T2', tier: 'small' as const }];
  const body = async (latch: boolean) => {
    const s = await setup();
    const id = await built(s);
    if (latch) ok(s.m.resolutionCheckFailed({ commandId: cmd(), runId: s.runId, taskId: 'T1' }));
    const chk = ok(await untouched(s, () => s.integ.checkCandidate(checkOpts(s, id)))).value;
    ok(s.candReview(id, s.m.integration(id)!.chainHead, chk));
    return ok(await untouched(s, () => s.integ.prepare({ runId: s.runId, integrationId: id, slug: 'm1', notes: null, tasks: small }))).value.body;
  };
  const plain = await body(false);
  assert.ok(plain.includes('## Small change'), plain);
  const latched = await body(true);
  assert.ok(latched.includes('## Large change'), latched);
});
