// XAIBO-PROD-652 (V1M-T15g; design .handoff/v1m-t15g-design.md v2 and its security review): the service dispatch operations with real
// git in temp repositories and the mission store. Everything is rebuilt from the stored, approved state: the grant, its template snapshot,
// the approved tasks doc and the stored policy. An approved run starts only under a valid, unexpired grant; the next attempt is an intent
// under the grant's author contract for a granted principal; stale work of the run is swept (never stuck claimed or running); verifier
// inputs come in pages with the task's check ids; check evidence is checked against the run's own rows. Synthetic repositories only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { resolveRepository } from '../../src/service/history/repository.ts';
import { createWorktreeEngine, resolveGit } from '../../src/service/worktrees/engine.ts';
import { createInProcessPort } from '../../src/service/missions/port.ts';
import { checkIds } from '../../src/service/missions/checks.ts';
import { canon } from '../../src/service/missions/policy.ts';
import { ADMISSION, GLOBAL, approveWithGrant } from '../helpers/mission-grant.ts';
import { tempDir } from '../helpers/tmp.ts';

const GIT = resolveGit();
const skip = GIT === null ? 'no usable git on this machine' : false;
let seq = 0;
const cmd = () => 'dp-' + (++seq);
const sha = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');
const AUTHOR = 'c'.repeat(64), CHECKD = '9'.repeat(64);
const CHECK = { executable: 'npm', args: ['test'], cwd: '.', timeoutSec: 600 };
const CANARY_IDS = ['canary-run', 'canary-write', 'canary-read'];
const task = (id: string, o: Record<string, unknown> = {}) => ({ id, title: 'Task ' + id, role: 'code', tier: 'small', deps: [], claims: ['src/' + id.toLowerCase() + '.ts'], acceptance: ['AC-1'],
  agent: 'claude-code', tags: [], checks: [CHECK], ...o });

async function setup(o: { expired?: boolean; chain?: boolean; ids?: [string, string]; t2?: Record<string, unknown> } = {}) {
  const [I1, I2] = o.ids ?? ['T1', 'T2'];
  const dir = realpathSync(tempDir('xdp-'));
  const env = { PATH: '/usr/bin:/bin', HOME: join(dir, 'home'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  mkdirSync(env.HOME);
  const g = (cwd: string, ...a: string[]) => execFileSync(GIT!, ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], { cwd, env, encoding: 'utf8' }).trim();
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  g(repo, '-c', 'init.defaultBranch=main', 'init', '-q');
  for (const f of ['src/t1.ts', 'src/t2.ts', 'README.md']) writeFileSync(join(repo, f), f + '\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-qm', 'init');
  const base = g(repo, 'rev-parse', 'HEAD');
  const root = join(dir, 'mroot');
  mkdirSync(root, { mode: 0o700 });
  const data = join(dir, 'data');
  mkdirSync(data, { mode: 0o700 });
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'backups') });
  const clock = { t: 100_000_000 }; // the expired fixture's issue time stays positive
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now: () => clock.t });
  const denied = [join(dir, 'agent-store'), data];
  const engine = createWorktreeEngine({ store: m, dataDir: data, denied });
  const repoKey = (resolveRepository(repo) as { key: string }).key;
  const template = { repoKey, repoTop: repo, base, branchPrefix: 'mission/m1-tasks', root, create: true as const };
  const tasks = JSON.stringify({ schemaVersion: 1, acceptance: [{ id: 'AC-1', text: 'works' }], questions: [], tasks: [task(I1, { claims: ['src/t1.ts'] }), task(I2, { claims: ['src/t2.ts'], ...(o.chain ? { deps: [I1] } : {}), ...(o.t2 ?? {}) })] });
  const snap = { schema: 1, profile: 'claude-code', repoKey, worktree: repo, slug: 'm1', root: 'docs/missions/m1', prd: '# PRD\n', plan: '# Plan\n', tasks, digests: {}, decisions: [] };
  const inputsDigest = (m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode(JSON.stringify(snap)) }) as { value: string }).value;
  const templateDigest = (m.putSnapshot({ commandId: cmd(), kind: 'policy', content: new TextEncoder().encode(JSON.stringify(canon(template))) }) as { value: string }).value;
  const { runId } = (m.createRun({ commandId: cmd(), repoKey, root: 'docs/missions/m1', taskIds: [I1, I2], inputsDigest }) as { value: { runId: string } }).value;
  const { grant } = approveWithGrant(m, { runId, inputsDigest, cmd, repoKey, now: o.expired ? clock.t - 9 * 3600_000 : clock.t,
    grant: { template: templateDigest, contracts: { author: AUTHOR, reviewer: 'd'.repeat(64), check: CHECKD } } });
  const port = createInProcessPort({ store: m, admission: ADMISSION, global: () => GLOBAL, verify: () => ({ ok: true }), now: () => clock.t, engine: () => engine, denied,
    finish: { git: () => GIT, dataDir: data, uid: process.getuid!() } });
  return { dir, repo, base, root, m, port, runId, grant, clock, engine, g };
}
type S = Awaited<ReturnType<typeof setup>>;
const ok = <T extends { ok: boolean }>(r: T, what = '') => { assert.equal(r.ok, true, what + ': ' + JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
async function launched(s: S, principal = 'xaibo-author-1') {
  const n = ok(await s.port.nextAttempt({ runId: s.runId, principal }) as { ok: boolean } & Record<string, unknown>, 'next') as unknown as { attemptId: string; taskId: string; cwd: string; head: string; base: string; writePaths: string[]; scopeSha: string; prompt: string; root: string; managed: string };
  ok(await s.port.bindAttempt({ attemptId: n.attemptId, bindingDigest: 'b'.repeat(64) }));
  ok(await s.port.launched({ attemptId: n.attemptId, pid: 4242, pidStart: 1, session: '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0') }));
  ok(await s.port.taskLaunched(n.attemptId), 'taskLaunched');
  return n;
}
const end = (s: S, attemptId: string) => ok(s.m.transitionAttempt({ commandId: cmd(), attemptId, to: 'ended', actor: 'supervisor' }));
const body = (s: S, n: { attemptId: string; base: string; writePaths: string[] }, o: Record<string, unknown> = {}) => JSON.stringify({
  profileSha: 'a'.repeat(64), sandboxExecSha: 'b'.repeat(64), launcherSha: 'd'.repeat(64), macosBuild: '27C55', principal: 'xaibo-check-1',
  schema: 1, attemptId: n.attemptId, base: n.base, head: n.base, snapshotDigest: 'e'.repeat(64),
  scopeSha: sha(JSON.stringify([...n.writePaths].sort())), effectiveChecksDigest: sha(JSON.stringify([{ id: checkIds(CHECK).cmd, timeoutSec: 600 }])),
  canaries: CANARY_IDS, commands: [{ id: checkIds(CHECK).cmd, exit: 0, signal: null, timedOut: false, ms: 1, cut: false }], checkInputsTouched: [], ok: true, reason: 'passed', ...o });

test('startRun: an approved run starts under its valid grant (once; a repeat is a duplicate); a draft or an expired grant never starts', { skip }, async () => {
  const s = await setup();
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  assert.equal(await s.port.runState(s.runId), 'running');
  ok(await s.port.startRun(s.runId) as { ok: boolean }, 'repeat');
  const e = await setup({ expired: true });
  const r = await e.port.startRun(e.runId) as { ok: boolean; code?: string };
  assert.equal(r.ok, false);
  assert.equal(r.code, 'expired');
  assert.equal(await e.port.runState(e.runId), 'approved');
  assert.equal(((await s.port.startRun('missing-run')) as { ok: boolean }).ok, false);
});

test('checkPlan: every task\'s effective check ids under the stored policy, the grant\'s check digest and managed state', { skip }, async () => {
  const s = await setup();
  const p = ok(await s.port.checkPlan(s.runId) as { ok: boolean } & Record<string, unknown>) as unknown as { ids: string[]; checkDigest: string; managed: string };
  assert.deepEqual(p.ids, [checkIds(CHECK).cmd]);
  assert.equal(p.checkDigest, CHECKD);
  assert.equal(p.managed, 'none');
});

test('nextAttempt: an intent under the grant\'s author contract for a granted principal, from the stored template, with the live head and the persisted scope; a principal outside the grant or a run not running never dispatches', { skip }, async () => {
  const s = await setup();
  const before = await s.port.nextAttempt({ runId: s.runId, principal: 'xaibo-author-1' }) as { ok: boolean; code?: string };
  assert.equal(before.ok, false, 'approved, not running');
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  const bad = await s.port.nextAttempt({ runId: s.runId, principal: 'xaibo-author-9' }) as { ok: boolean; code?: string };
  assert.equal(bad.code, 'principal');
  const n = ok(await s.port.nextAttempt({ runId: s.runId, principal: 'xaibo-author-1' }) as { ok: boolean } & Record<string, unknown>) as unknown as Record<string, unknown> & { attemptId: string; cwd: string; writePaths: string[]; scopeSha: string; prompt: string };
  const a = s.m.attempt(n.attemptId)!;
  assert.equal(a.state, 'intent');
  assert.equal(a.principal, 'xaibo-author-1');
  assert.equal(a.contractDigest, AUTHOR);
  assert.equal(a.bindingDigest, null);
  assert.equal(n.taskId, 'T1');
  assert.ok(n.cwd.startsWith(s.root + '/'), 'the worktree is under the template root');
  assert.equal(n.root, s.root);
  assert.equal(n.head, s.base);
  assert.equal(n.base, s.base);
  assert.deepEqual(n.writePaths, ['src/t1.ts']);
  assert.equal(n.scopeSha, sha(a.scope!));
  assert.equal(n.managed, 'none');
  assert.equal((JSON.parse(n.prompt) as { task: { id: string } }).task.id, 'T1');
  assert.equal(s.m.task(s.runId, 'T1')?.state, 'claimed');
});

test('sweep: an intent that never launched parks its task launch-failed (claims released) and the next task dispatches; a running task whose attempt ended without check evidence parks verify-restart', { skip }, async () => {
  const s = await setup();
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  const first = ok(await s.port.nextAttempt({ runId: s.runId, principal: 'xaibo-author-1' }) as { ok: boolean } & Record<string, unknown>) as unknown as { attemptId: string };
  const second = ok(await s.port.nextAttempt({ runId: s.runId, principal: 'xaibo-author-1' }) as { ok: boolean } & Record<string, unknown>) as unknown as { attemptId: string; taskId: string };
  assert.equal(s.m.attempt(first.attemptId)?.state, 'abandoned');
  assert.equal(s.m.task(s.runId, 'T1')?.state, 'parked');
  assert.deepEqual(s.m.activeClaims(s.runId, 'T1'), []);
  assert.equal(second.taskId, 'T2');
  ok(await s.port.bindAttempt({ attemptId: second.attemptId, bindingDigest: 'b'.repeat(64) }));
  ok(await s.port.launched({ attemptId: second.attemptId, pid: 1, pidStart: 1, session: '00000000-0000-4000-8000-00000000abcd' }));
  ok(await s.port.taskLaunched(second.attemptId));
  assert.equal(s.m.task(s.runId, 'T2')?.state, 'running');
  end(s, second.attemptId);
  const idle = await s.port.nextAttempt({ runId: s.runId, principal: 'xaibo-author-1' }) as { ok: boolean; code?: string };
  assert.equal(idle.ok, false);
  assert.equal(idle.code, 'idle');
  assert.equal(s.m.task(s.runId, 'T2')?.state, 'parked');
});

test('verifyInputs: only for an ended attempt of a running task; pages of the base tree with object ids, the task\'s check ids, the grant\'s check digest and principals', { skip }, async () => {
  const s = await setup();
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  const n = await launched(s);
  const live = await s.port.verifyInputs({ attemptId: n.attemptId, cursor: 0 }) as { ok: boolean; code?: string };
  assert.equal(live.ok, false, 'the attempt still runs');
  end(s, n.attemptId);
  const v = ok(await s.port.verifyInputs({ attemptId: n.attemptId, cursor: 0 }) as { ok: boolean } & Record<string, unknown>) as unknown as
    { worktree: string; base: string; head: string; oidFormat: string; writePaths: string[]; checks: { id: string; timeoutSec: number }[]; checkDigest: string; checkPrincipals: string[]; entries: { path: string; oid: string; mode: string }[]; next: number | null };
  assert.equal(v.worktree, n.cwd);
  assert.equal(v.head, s.base);
  assert.equal(v.oidFormat, 'sha1');
  assert.deepEqual(v.writePaths, ['src/t1.ts']);
  assert.deepEqual(v.checks, [{ id: checkIds(CHECK).cmd, timeoutSec: 600 }]);
  assert.equal(v.checkDigest, CHECKD);
  assert.deepEqual(v.checkPrincipals, ['xaibo-check-1']);
  assert.deepEqual(v.entries.map((e) => e.path).sort(), ['README.md', 'src/t1.ts', 'src/t2.ts']);
  assert.ok(v.entries.every((e) => /^[0-9a-f]{40}$/.test(e.oid) && e.mode === '100644'));
  assert.equal(v.next, null);
});

test('recordCheckEvidence: the service checks the body against its own rows (digest, attempt, passed, base and head, scope, checks, the three canaries); checked moves the task to awaiting-evidence', { skip }, async () => {
  const s = await setup();
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  const n = await launched(s);
  end(s, n.attemptId);
  const good = body(s, n);
  for (const bad of [body(s, n, { canaries: ['canary-run'] }), body(s, n, { ok: false }), body(s, n, { reason: 'x' }), body(s, n, { head: 'f'.repeat(40) }), body(s, n, { scopeSha: '0'.repeat(64) }),
    body(s, n, { effectiveChecksDigest: '0'.repeat(64) }), body(s, n, { attemptId: 'other' }), body(s, n, { commands: [] }),
    body(s, n, { commands: [{ id: checkIds(CHECK).cmd, exit: 1, signal: null, timedOut: false, ms: 1, cut: false }] })])
    assert.equal(((await s.port.recordCheckEvidence({ attemptId: n.attemptId, digest: sha(bad), body: bad })) as { ok: boolean }).ok, false, bad);
  assert.equal(((await s.port.recordCheckEvidence({ attemptId: n.attemptId, digest: '0'.repeat(64), body: good })) as { ok: boolean }).ok, false, 'digest mismatch');
  const r = await s.port.recordCheckEvidence({ attemptId: n.attemptId, digest: sha(good), body: good }) as { ok: boolean; value?: string };
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(String(r.value), /./);
  assert.equal(s.m.evidenceValidity(n.attemptId, 'check'), 'valid');
  ok(await s.port.checked(n.attemptId) as { ok: boolean });
  assert.equal(s.m.task(s.runId, 'T1')?.state, 'awaiting-evidence');
});

test('verifyFailed parks the task verify-<reason>; a malformed reason or a task no longer running is refused', { skip }, async () => {
  const s = await setup();
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  const n = await launched(s);
  end(s, n.attemptId);
  assert.equal(((await s.port.verifyFailed({ attemptId: n.attemptId, reason: 'Bad Reason' })) as { ok: boolean }).ok, false);
  ok(await s.port.verifyFailed({ attemptId: n.attemptId, reason: 'check-failed' }) as { ok: boolean });
  assert.equal(s.m.task(s.runId, 'T1')?.state, 'parked');
  assert.equal(((await s.port.verifyFailed({ attemptId: n.attemptId, reason: 'check-failed' })) as { ok: boolean }).ok, false, 'no longer running');
});

test('code review L7: a claimed task whose attempt launched and ended (taskLaunched lost) is judged as running work: no evidence parks it verify-restart, never launch-failed', { skip }, async () => {
  const s = await setup();
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  const n = ok(await s.port.nextAttempt({ runId: s.runId, principal: 'xaibo-author-1' }) as { ok: boolean } & Record<string, unknown>) as unknown as { attemptId: string };
  ok(await s.port.bindAttempt({ attemptId: n.attemptId, bindingDigest: 'b'.repeat(64) }));
  ok(await s.port.launched({ attemptId: n.attemptId, pid: 1, pidStart: 1, session: '00000000-0000-4000-8000-00000000beef' }));
  end(s, n.attemptId);
  assert.equal(s.m.task(s.runId, 'T1')?.state, 'claimed');
  await s.port.nextAttempt({ runId: s.runId, principal: 'xaibo-author-1' });
  assert.equal(s.m.task(s.runId, 'T1')?.state, 'parked');
  const j = JSON.stringify(s.m.journal(s.runId));
  assert.ok(j.includes('verify-restart') && !j.includes('launch-failed'), 'parked as unverified work');
});

async function checkedTask(s: S) {
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  const n = await launched(s);
  end(s, n.attemptId);
  const good = body(s, n);
  ok(await s.port.recordCheckEvidence({ attemptId: n.attemptId, digest: sha(good), body: good }) as { ok: boolean });
  ok(await s.port.checked(n.attemptId) as { ok: boolean });
  return n;
}
function approve(s: S, attemptId: string) {
  const session = '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0');
  const id = ok(s.m.recordReviewIntent({ commandId: cmd(), runId: s.runId, taskId: 'T1', attemptId, principal: 'xaibo-reviewer-1', session, contractDigest: 'd'.repeat(64),
    snapshotDigest: 'e'.repeat(64), promptSha: 'a'.repeat(64), diffSha: 'b'.repeat(64), bindingDigest: 'c'.repeat(64) })).value;
  ok(s.m.transitionReview({ commandId: cmd(), reviewId: id, to: 'launched' }));
  const checkId = s.m.taskCheck(s.runId, 'T1')!.checkId;
  const sameFamily = s.m.reviewFamily(id) ?? true;
  ok(s.m.completeReview({ commandId: cmd(), reviewId: id, verdict: 'approve', findingsDigest: 'f'.repeat(64), body: JSON.stringify({ reviewId: id, verdict: 'approve', snapshotDigest: 'e'.repeat(64), checkEvidenceId: checkId, sameFamily, q39: false }) }));
  return id;
}

test('T15h reviewInputs: only for an awaiting-evidence task with valid check evidence: the check evidence and its snapshot, live head, the task acceptance and checks, the reviewer contract, principals and managed state', { skip }, async () => {
  const s = await setup();
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  const n0 = await launched(s);
  assert.equal(((await s.port.reviewInputs(n0.attemptId)) as { ok: boolean }).ok, false, 'running, not awaiting evidence');
  end(s, n0.attemptId);
  const good = body(s, n0);
  ok(await s.port.recordCheckEvidence({ attemptId: n0.attemptId, digest: sha(good), body: good }) as { ok: boolean });
  ok(await s.port.checked(n0.attemptId) as { ok: boolean });
  const r = ok(await s.port.reviewInputs(n0.attemptId) as { ok: boolean } & Record<string, unknown>) as unknown as Record<string, unknown>;
  assert.equal(r.checkEvidenceId, s.m.taskCheck(s.runId, 'T1')!.checkId);
  assert.equal(r.snapshotDigest, 'e'.repeat(64));
  assert.equal(r.taskId, 'T1');
  assert.equal(r.head, s.base);
  assert.deepEqual(r.acceptance, [{ id: 'AC-1', text: 'works' }]);
  assert.deepEqual(r.checks, [{ id: checkIds(CHECK).cmd, exit: 0 }]);
  assert.equal(r.contractDigest, 'd'.repeat(64));
  assert.deepEqual(r.reviewerPrincipals, ['xaibo-reviewer-1', 'xaibo-reviewer-2']);
  assert.equal(r.managed, 'none');
});

test('T15h readBase: only the base blob of a claimed path, base64, bounded; any other object is refused', { skip }, async () => {
  const s = await setup();
  const n = await checkedTask(s);
  const claimed = s.g(s.repo, 'rev-parse', s.base + ':src/t1.ts');
  const other = s.g(s.repo, 'rev-parse', s.base + ':README.md');
  const r = ok(await s.port.readBase({ attemptId: n.attemptId, oid: claimed }) as { ok: true; base64: string } | { ok: false });
  assert.equal(Buffer.from(r.base64!, 'base64').toString(), 'src/t1.ts\n');
  assert.equal(((await s.port.readBase({ attemptId: n.attemptId, oid: other })) as { ok: boolean }).ok, false, 'not a claimed path');
  assert.equal(((await s.port.readBase({ attemptId: n.attemptId, oid: s.base })) as { ok: boolean }).ok, false, 'a commit, not a blob of the tree');
});

test('T15h reviewed: approve evidence makes the task verified; no verdict parks it review-failed', { skip }, async () => {
  const s = await setup();
  const n = await checkedTask(s);
  approve(s, n.attemptId);
  const r = ok(await s.port.reviewed(n.attemptId) as { ok: true; state: string } | { ok: false });
  assert.equal(r.state, 'verified');
  assert.equal(s.m.task(s.runId, 'T1')?.state, 'verified');
  const s2 = await setup();
  const n2 = await checkedTask(s2);
  const r2 = ok(await s2.port.reviewed(n2.attemptId) as { ok: true; state: string } | { ok: false });
  assert.equal(r2.state, 'parked');
  assert.ok(JSON.stringify(s2.m.journal(s2.runId)).includes('review-failed'));
});

test('T15h sweep: an awaiting-evidence task with check and review evidence becomes verified; without a review it parks review-restart; checkPlan carries the contracts', { skip }, async () => {
  const s = await setup();
  const n = await checkedTask(s);
  approve(s, n.attemptId);
  await s.port.nextAttempt({ runId: s.runId, principal: 'xaibo-author-1' });
  assert.equal(s.m.task(s.runId, 'T1')?.state, 'verified');
  const s2 = await setup();
  await checkedTask(s2);
  await s2.port.nextAttempt({ runId: s2.runId, principal: 'xaibo-author-1' });
  assert.equal(s2.m.task(s2.runId, 'T1')?.state, 'parked');
  assert.ok(JSON.stringify(s2.m.journal(s2.runId)).includes('review-restart'));
  const p = ok(await s.port.checkPlan(s.runId) as { ok: boolean } & Record<string, unknown>) as unknown as { contracts: { author: string; reviewer: string } };
  assert.deepEqual(p.contracts, { author: AUTHOR, reviewer: 'd'.repeat(64) });
});

// XAIBO-PROD-655 (V1M-T15j code review M6): the service finish ops end to end through the port, from stored state, with real git
test('T15j finish: integrate (idle, one verified task), freeze and record the candidate, review inputs and claimed base blobs, no verdict ends it, the rejection refuses a rebuild, the report runs and the run stays (a task is parked)', { skip }, async () => {
  const s = await setup();
  s.g(s.repo, 'branch', 'mission/m1'); // the target branch the grant names (Xaibo never creates it)
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  const n = await launched(s);
  assert.equal(((await s.port.integrate(s.runId)) as { code?: string }).code, 'not-idle');
  writeFileSync(join(n.cwd, 'src', 't1.ts'), 'src/t1.ts changed\n');
  end(s, n.attemptId);
  const { freeze: fz } = await import('../../src/service/missions/snapshot.ts');
  const snaps = join(s.dir, 'probe-snaps');
  mkdirSync(snaps, { mode: 0o700 });
  const f = fz({ worktree: n.cwd, into: snaps, allowedUids: [process.getuid!()], oidFormat: 'sha1' });
  assert.ok(f.ok, JSON.stringify(f));
  const digest = f.ok ? f.snapshot.digest : '';
  const good = body(s, n, { snapshotDigest: digest });
  ok(await s.port.recordCheckEvidence({ attemptId: n.attemptId, digest: sha(good), body: good }) as { ok: boolean });
  ok(await s.port.checked(n.attemptId) as { ok: boolean });
  const session = '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0');
  const rid = ok(s.m.recordReviewIntent({ commandId: cmd(), runId: s.runId, taskId: 'T1', attemptId: n.attemptId, principal: 'xaibo-reviewer-1', session, contractDigest: 'd'.repeat(64), snapshotDigest: digest, promptSha: 'a'.repeat(64), diffSha: 'b'.repeat(64), bindingDigest: 'c'.repeat(64) })).value;
  ok(s.m.transitionReview({ commandId: cmd(), reviewId: rid, to: 'launched' }));
  ok(s.m.completeReview({ commandId: cmd(), reviewId: rid, verdict: 'approve', findingsDigest: 'f'.repeat(64), body: JSON.stringify({ reviewId: rid, verdict: 'approve', snapshotDigest: digest, checkEvidenceId: s.m.taskCheck(s.runId, 'T1')!.checkId, sameFamily: s.m.reviewFamily(rid) ?? true, q39: false }) }));
  assert.equal((await s.port.reviewed(n.attemptId) as { state?: string }).state, 'verified');
  const t2 = s.m.task(s.runId, 'T2')!.state;
  ok(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T2', to: 'parked', actor: 'service', reason: 'test' }), 'park T2 from ' + t2);
  const it = ok(await s.port.integrate(s.runId) as { ok: boolean } & Record<string, unknown>) as unknown as { integrationId: string; state: string };
  assert.equal(it.state, 'building');
  mkdirSync(join(s.root, 'snapshots'), { mode: 0o700 });
  const { CONTROLS } = await import('../../src/service/missions/containment.ts');
  const CUR = { profileSha: 'a'.repeat(64), sandboxExecSha: 'b'.repeat(64), launcherSha: 'd'.repeat(64), macosBuild: '27C55' };
  const REC = { ...CUR, at: 1, positive: true, controls: CONTROLS.map((name) => ({ name, denied: true, inverseAllowed: true })) };
  const p = ok(await s.port.candidatePrepare({ runId: s.runId, integrationId: it.integrationId, containment: { record: REC, current: CUR } }) as { ok: boolean } & Record<string, unknown>) as unknown as { dir: string; snapshotDigest: string; checks: { id: string }[] };
  assert.ok(p.dir.startsWith(join(s.root, 'snapshots') + '/'));
  assert.deepEqual(p.checks.map((k) => k.id), [checkIds(CHECK).cmd]);
  const res = (denied: boolean, exit: number) => ({ exit, signal: null, timedOut: false, output: '', cut: false, cleaned: true, stopped: true, refused: false, denied });
  const canaries = [{ id: 'canary-run', expect: 'run', timeoutSec: 10, result: res(false, 0) }, { id: 'canary-write', timeoutSec: 10, result: res(true, 1) }, { id: 'canary-read', timeoutSec: 10, result: res(true, 1) }];
  assert.equal(((await s.port.candidateRecord({ runId: s.runId, integrationId: it.integrationId, dir: p.dir, snapshotDigest: p.snapshotDigest, canaries: canaries.slice(0, 1) as never, results: [] })) as { code?: string }).code, 'canary', 'code review L7: exactly the three canaries');
  ok(await s.port.candidateRecord({ runId: s.runId, integrationId: it.integrationId, dir: p.dir, snapshotDigest: p.snapshotDigest, canaries: canaries as never,
    results: [{ id: checkIds(CHECK).cmd, exit: 0, signal: null, timedOut: false, cleaned: true, stopped: true, refused: false }] }) as { ok: boolean });
  const ri = ok(await s.port.candidateReviewInputs({ runId: s.runId, integrationId: it.integrationId, cursor: 0 }) as { ok: boolean } & Record<string, unknown>) as unknown as { checkId: string; entries: { path: string }[] };
  assert.match(ri.checkId, /./);
  assert.ok(ri.entries.some((e) => e.path === 'src/t1.ts'));
  ok(await s.port.candidateReadBase({ runId: s.runId, integrationId: it.integrationId, oid: s.g(s.repo, 'rev-parse', s.base + ':src/t1.ts') }) as { ok: boolean });
  assert.equal(((await s.port.candidateReadBase({ runId: s.runId, integrationId: it.integrationId, oid: s.g(s.repo, 'rev-parse', s.base + ':README.md') })) as { ok: boolean }).ok, false);
  assert.equal((await s.port.candidateReviewed({ runId: s.runId, integrationId: it.integrationId }) as { state?: string }).state, 'failed', 'no verdict ends the integration');
  assert.equal(((await s.port.integrate(s.runId)) as { code?: string }).code, 'candidate-rejected', 'security review M3: no rebuild while nothing changed');
  const fin = ok(await s.port.finishRun(s.runId) as { ok: boolean } & Record<string, unknown>) as unknown as { state: string; report: string };
  assert.equal(fin.state, 'running', 'a parked task: the run stays');
});

// T15j re-review M: a candidate left pending by an interrupted finish never blocks adding a newly verified task
async function verifyNext(s: S, file: string) {
  const n = await launched(s);
  writeFileSync(join(n.cwd, file), file + ' changed\n');
  end(s, n.attemptId);
  const { freeze: fz } = await import('../../src/service/missions/snapshot.ts');
  const snaps = join(s.dir, 'probe-' + (++seq));
  mkdirSync(snaps, { mode: 0o700 });
  const f = fz({ worktree: n.cwd, into: snaps, allowedUids: [process.getuid!()], oidFormat: 'sha1' });
  assert.ok(f.ok, JSON.stringify(f));
  const digest = f.ok ? f.snapshot.digest : '';
  const good = body(s, n, { snapshotDigest: digest });
  ok(await s.port.recordCheckEvidence({ attemptId: n.attemptId, digest: sha(good), body: good }) as { ok: boolean });
  ok(await s.port.checked(n.attemptId) as { ok: boolean });
  const a = s.m.attempt(n.attemptId)!;
  const rid = ok(s.m.recordReviewIntent({ commandId: cmd(), runId: s.runId, taskId: a.taskId, attemptId: n.attemptId, principal: 'xaibo-reviewer-1', session: '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0'),
    contractDigest: 'd'.repeat(64), snapshotDigest: digest, promptSha: 'a'.repeat(64), diffSha: 'b'.repeat(64), bindingDigest: 'c'.repeat(64) })).value;
  ok(s.m.transitionReview({ commandId: cmd(), reviewId: rid, to: 'launched' }));
  ok(s.m.completeReview({ commandId: cmd(), reviewId: rid, verdict: 'approve', findingsDigest: 'f'.repeat(64), body: JSON.stringify({ reviewId: rid, verdict: 'approve', snapshotDigest: digest, checkEvidenceId: s.m.taskCheck(s.runId, a.taskId)!.checkId, sameFamily: s.m.reviewFamily(rid) ?? true, q39: false }) }));
  assert.equal((await s.port.reviewed(n.attemptId) as { state?: string }).state, 'verified');
  return a.taskId;
}
test('T15j re-review: a stale pending candidate is released when a newly verified task joins the building integration', { skip }, async () => {
  const s = await setup();
  s.g(s.repo, 'branch', 'mission/m1');
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  assert.equal(await verifyNext(s, 'src/t1.ts'), 'T1');
  ok(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T2', to: 'parked', actor: 'service', reason: 'test' }));
  const it = ok(await s.port.integrate(s.runId) as { ok: boolean } & Record<string, unknown>) as unknown as { integrationId: string };
  mkdirSync(join(s.root, 'snapshots'), { mode: 0o700 });
  const { CONTROLS } = await import('../../src/service/missions/containment.ts');
  const CUR = { profileSha: 'a'.repeat(64), sandboxExecSha: 'b'.repeat(64), launcherSha: 'd'.repeat(64), macosBuild: '27C55' };
  ok(await s.port.candidatePrepare({ runId: s.runId, integrationId: it.integrationId, containment: { record: { ...CUR, at: 1, positive: true, controls: CONTROLS.map((name) => ({ name, denied: true, inverseAllowed: true })) }, current: CUR } }) as { ok: boolean });
  // the finish was interrupted here (main returned before recording); the owner unparks T2 and it is verified
  const run = s.m.run(s.runId) as { grantDigest: string };
  ok(s.m.ownerTransitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T2', to: 'ready', approval: { approvalId: cmd(), grantDigest: run.grantDigest } }));
  assert.equal(await verifyNext(s, 'src/t2.ts'), 'T2');
  const again = await s.port.integrate(s.runId) as { ok: boolean; code?: string; state?: string };
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.deepEqual(s.m.integrationSteps(it.integrationId).map((x) => x.taskId), ['T1', 'T2']);
});

// Gate M round 1 (XAIBO-PROD-680, Codex b1): a task that depends on verified tasks gets its dependency-integrated base
test('GM-1 b1: T2 depends on verified T1: dispatch builds the local integration chain (building, no candidate) and dispatches T2 on its head; the idle integrate appends T2 to the same chain', { skip }, async () => {
  const s = await setup({ chain: true });
  s.g(s.repo, 'branch', 'mission/m1');
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  assert.equal(await verifyNext(s, 'src/t1.ts'), 'T1');
  assert.equal(s.m.task(s.runId, 'T2')?.state, 'pending', 'no base yet');
  assert.equal(((await s.port.integrate(s.runId)) as { code?: string }).code, 'not-idle', 'main can never ask for a build-only integration');
  assert.equal(await verifyNext(s, 'src/t2.ts'), 'T2');
  const ints = s.m.integrationsOf(s.runId);
  assert.equal(ints.length, 1);
  assert.equal(ints[0]!.state, 'building', 'build only: no candidate was frozen or checked');
  const it = ok(await s.port.integrate(s.runId) as { ok: boolean } & Record<string, unknown>) as unknown as { integrationId: string; state: string };
  assert.equal(it.integrationId, ints[0]!.id, 'the same chain');
  const steps = s.m.integrationSteps(it.integrationId);
  assert.deepEqual(steps.map((x) => x.taskId), ['T1', 'T2']);
  assert.equal(steps[1]!.parent, steps[0]!.commit, 'T2 was built on the T1 chain commit');
  assert.equal(s.m.worktrees(s.runId).find((w) => w.task_id === 'T2')!.base, steps[0]!.commit, 'code review 3: T2 was dispatched on the chain head');
});

// Gate M round 1 (XAIBO-PROD-680, Codex b3): a prepared integration is reused only while its candidate branch is where the journal put it
async function toPrepared(s: S) {
  s.g(s.repo, 'branch', 'mission/m1');
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  await verifyNext(s, 'src/t1.ts');
  if (s.m.task(s.runId, 'T2')?.state !== 'parked') ok(s.m.transitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T2', to: 'parked', actor: 'service', reason: 'test' }));
  const it = ok(await s.port.integrate(s.runId) as { ok: boolean } & Record<string, unknown>) as unknown as { integrationId: string };
  mkdirSync(join(s.root, 'snapshots'), { recursive: true, mode: 0o700 });
  const { CONTROLS } = await import('../../src/service/missions/containment.ts');
  const CUR = { profileSha: 'a'.repeat(64), sandboxExecSha: 'b'.repeat(64), launcherSha: 'd'.repeat(64), macosBuild: '27C55' };
  const REC = { ...CUR, at: 1, positive: true, controls: CONTROLS.map((name) => ({ name, denied: true, inverseAllowed: true })) };
  const p = ok(await s.port.candidatePrepare({ runId: s.runId, integrationId: it.integrationId, containment: { record: REC, current: CUR } }) as { ok: boolean } & Record<string, unknown>) as unknown as { dir: string; snapshotDigest: string };
  const res = (denied: boolean, exit: number) => ({ exit, signal: null, timedOut: false, output: '', cut: false, cleaned: true, stopped: true, refused: false, denied });
  const canaries = [{ id: 'canary-run', expect: 'run', timeoutSec: 10, result: res(false, 0) }, { id: 'canary-write', timeoutSec: 10, result: res(true, 1) }, { id: 'canary-read', timeoutSec: 10, result: res(true, 1) }];
  const chk = ok(await s.port.candidateRecord({ runId: s.runId, integrationId: it.integrationId, dir: p.dir, snapshotDigest: p.snapshotDigest, canaries: canaries as never,
    results: [{ id: checkIds(CHECK).cmd, exit: 0, signal: null, timedOut: false, cleaned: true, stopped: true, refused: false }] }) as { ok: boolean } & Record<string, unknown>) as unknown as { checkId: string };
  const head = s.m.integration(it.integrationId)!.chainHead;
  const rid = ok(s.m.recordCandidateReviewIntent({ commandId: cmd(), runId: s.runId, integrationId: it.integrationId, candidateHead: head, snapshotDigest: p.snapshotDigest, checkId: chk.checkId, principal: 'xaibo-reviewer-2',
    session: '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0'), contractDigest: 'd'.repeat(64), promptSha: 'a'.repeat(64), diffSha: 'b'.repeat(64) })).value;
  ok(s.m.transitionCandidateReview({ commandId: cmd(), reviewId: rid, to: 'launched' }));
  ok(s.m.recordCandidateReview({ commandId: cmd(), reviewId: rid, integrationId: it.integrationId, candidateHead: head, snapshotDigest: p.snapshotDigest, checkId: chk.checkId, diffSha: 'b'.repeat(64), verdict: 'approve', findingsDigest: 'f'.repeat(64) }));
  ok(await s.port.integrationPrepare({ runId: s.runId, integrationId: it.integrationId }) as { ok: boolean });
  assert.equal(s.m.integration(it.integrationId)!.state, 'prepared');
  return { id: it.integrationId, ref: s.m.integration(it.integrationId)!.ref };
}

test('GM-1 b3: a prepared integration whose candidate branch was deleted or moved is not reused: integrate rebuilds on a new integration ref', { skip }, async () => {
  for (const change of ['delete', 'move'] as const) {
    const s = await setup();
    const p = await toPrepared(s);
    assert.equal((ok(await s.port.integrate(s.runId) as { ok: boolean } & Record<string, unknown>) as unknown as { state: string }).state, 'prepared', change + ': untouched, reused');
    if (change === 'delete') s.g(s.repo, 'branch', '-D', p.ref); else s.g(s.repo, 'branch', '-f', p.ref, s.base);
    const r = ok(await s.port.integrate(s.runId) as { ok: boolean } & Record<string, unknown>) as unknown as { integrationId: string; state: string };
    assert.notEqual(r.integrationId, p.id, change + ': not the stale prepared integration');
    assert.equal(r.state, 'building', change);
    assert.notEqual(s.m.integration(r.integrationId)!.ref, p.ref, change + ': a new integration ref');
    // GM-1 code review 2 / security review 1: the stale prepared row is not PR ready any more (only the run's latest integration counts)
    const { createViews } = await import('../../src/service/missions/views.ts');
    const v = createViews({ store: s.m }).view(s.runId) as { summary: { prepared: number }; needs: { kind: string }[] };
    assert.equal(v.summary.prepared, 0, change + ': the stale prepared integration is not counted');
    assert.ok(!v.needs.some((n) => n.kind === 'review-pr'), change + ': no Review PR for a branch that moved or is gone');
  }
});

// Gate M round 1 (XAIBO-PROD-683, Codex d2): routing applies at dispatch; no silent fallback to Claude (FR-63)
test('GM-4 d2: a task whose suggested agent is not effective parks agent-disabled before dispatch and never runs as Claude', { skip }, async () => {
  const s = await setup({ t2: { agent: 'codex' } });
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  const n = ok(await s.port.nextAttempt({ runId: s.runId, principal: 'xaibo-author-1' }) as { ok: boolean } & Record<string, unknown>) as unknown as { taskId: string };
  assert.equal(n.taskId, 'T1');
  assert.equal(s.m.task(s.runId, 'T2')?.state, 'parked');
  assert.ok(JSON.stringify(s.m.journal(s.runId)).includes('agent-disabled'));
});

// Gate M round 1 (XAIBO-PROD-683, Codex a1): composite command ids with a 64-character task id fit the command-id bound
test('GM-4 a1: a task with a 64-character id dispatches (intent recorded)', { skip }, async () => {
  const long = 'T' + 'x'.repeat(63);
  const s = await setup({ ids: [long, 'T2'] });
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  const n = ok(await s.port.nextAttempt({ runId: s.runId, principal: 'xaibo-author-1' }) as { ok: boolean } & Record<string, unknown>) as unknown as { taskId: string };
  assert.equal(n.taskId, long);
});

// GM-4 review M1: an owner unpark of a routing-parked task must not let a replayed park leave it ready (it would run as Claude)
test('GM-4 review M1: a routing-parked task the owner returns to ready is parked again by the next dispatch, never dispatched as Claude', { skip }, async () => {
  const s = await setup({ t2: { agent: 'codex' } });
  ok(await s.port.startRun(s.runId) as { ok: boolean });
  ok(await s.port.nextAttempt({ runId: s.runId, principal: 'xaibo-author-1' }) as { ok: boolean });
  assert.equal(s.m.task(s.runId, 'T2')?.state, 'parked');
  const run = s.m.run(s.runId) as { grantDigest: string };
  ok(s.m.ownerTransitionTask({ commandId: cmd(), runId: s.runId, taskId: 'T2', to: 'ready', approval: { approvalId: cmd(), grantDigest: run.grantDigest } }));
  const r = await s.port.nextAttempt({ runId: s.runId, principal: 'xaibo-author-1' }) as { ok: boolean; taskId?: string; parked?: { id: string; reason: string }[] };
  assert.notEqual(r.taskId, 'T2');
  assert.equal(s.m.task(s.runId, 'T2')?.state, 'parked', 'parked again');
  assert.ok((r.parked ?? []).some((p) => p.id === 'T2' && p.reason === 'agent-disabled'), 'review L1: reported to main: ' + JSON.stringify(r));
});

// Gate M round 2 (XAIBO-PROD-685, Codex b3 remainder): reuse needs the target where it was pinned too, not only the candidate branch
test('GM-7 b3: a prepared integration whose target branch moved or was deleted is not reused: integrate refuses target-moved', { skip }, async () => {
  for (const change of ['move', 'delete'] as const) {
    const s = await setup();
    const p = await toPrepared(s);
    assert.equal((ok(await s.port.integrate(s.runId) as { ok: boolean } & Record<string, unknown>) as unknown as { state: string }).state, 'prepared', change + ': untouched, reused');
    if (change === 'move') { s.g(s.repo, 'commit', '--allow-empty', '-qm', 'owner work'); s.g(s.repo, 'branch', '-f', 'mission/m1', 'HEAD'); } else s.g(s.repo, 'branch', '-D', 'mission/m1');
    const r = await s.port.integrate(s.runId) as { ok: boolean; code?: string; state?: string };
    assert.deepEqual([r.ok, r.code], [false, 'target-moved'], change + ': ' + JSON.stringify(r));
    assert.equal(s.m.integration(p.id)!.state, 'prepared', change + ': the old PR text stays as it was');
  }
});
