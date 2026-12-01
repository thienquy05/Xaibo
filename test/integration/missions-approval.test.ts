// XAIBO-PROD-648 (V1M-T15c; design .handoff/v1m-t15c-design.md v2 and its security review): run approval composes the grant from the
// draft's approved inputs, Settings -> Autonomy, main's admission and main's facts (principals, contract line digests, managed state,
// mission root), pins the target, and binds exactly the offered digest, recomputed at confirm. Duplicate approvals reconcile to one grant;
// any change between offer and confirm writes nothing. The store refuses a launch without a binding. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore, type MissionStore } from '../../src/service/missions/journal.ts';
import { createIntake } from '../../src/service/missions/artifacts.ts';
import { checkPair, runCheckDigest } from '../../src/service/missions/checks.ts';
import { createApprovals, type ApprovalFacts } from '../../src/service/missions/approval.ts';
import { storedGrant } from '../../src/service/missions/grant.ts';
import { effectiveNow, policyBytes, type Policy } from '../../src/service/missions/policy.ts';
import { createWorktreeEngine, resolveGit } from '../../src/service/worktrees/engine.ts';
import { resolveRepository } from '../../src/service/history/repository.ts';
import { ADMISSION, GLOBAL } from '../helpers/mission-grant.ts';
import { tempDir } from '../helpers/tmp.ts';

let seq = 0;
const cmd = () => 'ap-' + (++seq);
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const ok = <T extends { ok: boolean }>(r: T, what = ''): Extract<T, { ok: true }> => { assert.equal(r.ok, true, what + ': ' + JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const BASE = 'a'.repeat(40);
const CHECK = { executable: 'npm', args: ['test'], cwd: '.', timeoutSec: 600 };
const PAIR = checkPair(CHECK, '/usr/local/bin/npm', 'e'.repeat(64)); // V1M-T15f: the owner-installed lines for the bare name
const task = (id: string, o: Record<string, unknown> = {}) => ({ id, title: 'Task ' + id, role: 'code', tier: 'small', deps: [], claims: ['src/' + id + '.ts'], acceptance: ['AC-1'],
  agent: 'claude-code', tags: ['ui'], checks: [CHECK], ...o });
const tasksJson = (o: Record<string, unknown> = {}) => JSON.stringify({ schemaVersion: 1, acceptance: [{ id: 'AC-1', text: 'Nav works' }], questions: [], tasks: [task('T1'), task('T2', { deps: ['T1'] })], ...o }, null, 2);

async function world(o: { slug?: string; tasks?: string; global?: Policy | null; denyRepo?: boolean } = {}) {
  const dir = realpathSync(tempDir('xap-'));
  const wt = join(dir, 'repo');
  mkdirSync(join(wt, '.git', 'objects'), { recursive: true });
  mkdirSync(join(wt, '.git', 'refs'));
  writeFileSync(join(wt, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const denied = [join(dir, 'agent-store'), join(dir, 'data')];
  const mroot = join(dir, 'mroot');
  mkdirSync(mroot, { mode: 0o700 });
  const s = await openStore({ file: join(dir, 'xaibo.db'), backupDir: join(dir, 'backups') });
  const clock = { t: 1_800_000_000_000 };
  const m: MissionStore = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now: () => clock.t });
  const slug = o.slug ?? 'm1';
  const intake = createIntake({ store: m, worktree: wt, slug, denied, profile: 'claude-code' });
  const p = ok(intake.prepare({ prd: '# PRD\n\nNavigation polish.\n', plan: '# Plan\n\nTwo tasks.\n', tasks: o.tasks ?? tasksJson() }), 'prepare');
  ok(intake.write(p.consent) as { ok: boolean }, 'write');
  const rv = ok(intake.review(), 'review');
  const { runId } = ok(intake.approve({ reviewedDigest: rv.reviewedDigest, commandId: cmd() }), 'inputs');
  const env = { global: (o.global === undefined ? GLOBAL : o.global) as Policy | null, admission: { ...ADMISSION }, base: BASE as string | null, pinned: [] as unknown[], hold: null as Promise<void> | null };
  const facts: ApprovalFacts = { principals: { author: ['xaibo-author-1'], reviewer: ['xaibo-reviewer-1'], check: ['xaibo-check-1'] },
    contracts: { author: '1'.repeat(64), reviewer: '2'.repeat(64), check: '3'.repeat(64) }, managed: 'none', root: mroot, caps: { author: 1, reviewer: 0.5 }, checks: [PAIR] };
  const approvals = createApprovals({ store: m, global: () => env.global, admission: () => env.admission, denied: () => (o.denyRepo ? [...denied, wt] : denied), now: () => clock.t,
    pin: async (c) => { env.pinned.push(c); const h = env.hold; env.hold = null; if (h) await h; return env.base ? { ok: true, base: env.base } : { ok: false, lock: 'target-missing' }; } });
  return { dir, wt, m, runId, clock, env, facts, approvals, slug, mroot };
}
const locks = (r: unknown) => (r as { locks?: string[] }).locks ?? [];

test('offer: a draft with configured Autonomy, admission and facts yields a digest, an issue time and a summary naming repo, slug, every policy key, checks and the pinned template', async () => {
  const w = await world();
  const r = ok(await w.approvals.offer({ runId: w.runId, facts: w.facts }));
  assert.match(r.digest, /^[0-9a-f]{64}$/);
  assert.equal(r.issuedAt, w.clock.t);
  const sm = r.summary;
  assert.equal(sm.slug, 'm1');
  assert.equal(typeof sm.repoKey, 'string');
  assert.equal(sm.tasks, 2);
  assert.equal(sm.limits.target, 'mission/m1');
  assert.deepEqual(w.env.pinned, [{ repoTop: realpathSync(w.wt), repoKey: sm.repoKey, target: 'mission/m1', prefix: 'mission/m1-tasks' }]);
  const keys = sm.policy.map((p: { key: string }) => p.key);
  assert.equal(sm.policy.find((p: { key: string }) => p.key === 'merge')?.changed, true, 'code review 3: a value narrowed from the preset is marked');
  assert.equal(sm.policy.find((p: { key: string }) => p.key === 'workers')?.changed, false);
  assert.equal(sm.limits.launchCapUsd, 1, 'V1M-T15e: the enforced contract cap (max of author and reviewer), not a share of the threshold');
  assert.equal(sm.managed, 'none');
  assert.deepEqual(sm.principals, { author: 1, reviewer: 1, check: 1 });
  for (const k of Object.keys(GLOBAL)) assert.ok(keys.includes(k), 'review 1: policy key shown: ' + k);
  assert.deepEqual(sm.checks, [CHECK]);
  assert.deepEqual(sm.worktree, { root: w.mroot, base: BASE, branchPrefix: 'mission/m1-tasks' });
  assert.ok(sm.wont.length > 0 && sm.may.length > 0);
  assert.ok(sm.contracts.every((c: { digest: string }) => /^[0-9a-f]{12}$/.test(c.digest)));
});

test('offer locks with named reasons: no Autonomy, nothing admitted, target missing, threshold too low, slug too long, inputs changed on disk; bad facts are unprovisioned; a non-draft run refuses', async () => {
  const a = await world({ global: null });
  assert.ok(locks(await a.approvals.offer({ runId: a.runId, facts: a.facts })).includes('not-configured'));
  const b = await world();
  b.env.admission = { authorSlots: 0, reviewerPrincipal: false, checkPrincipal: false, verified: [] };
  const lb = locks(await b.approvals.offer({ runId: b.runId, facts: b.facts }));
  assert.ok(lb.includes('no-author-slot') && lb.includes('no-reviewer-principal'), JSON.stringify(lb));
  const c = await world();
  c.env.base = null;
  assert.ok(locks(await c.approvals.offer({ runId: c.runId, facts: c.facts })).includes('target-missing'));
  const d = await world({ global: { ...GLOBAL, costUsd: 1 } as Policy }); // V1M-T15e: a threshold at or under the $1 launch cap
  assert.ok(locks(await d.approvals.offer({ runId: d.runId, facts: d.facts })).includes('threshold-too-low'));
  const e = await world({ slug: 'a'.repeat(59) });
  assert.ok(locks(await e.approvals.offer({ runId: e.runId, facts: e.facts })).includes('slug-too-long'), 'review 6');
  const f = await world();
  writeFileSync(join(f.wt, 'docs', 'missions', 'm1', 'plan.md'), '# Plan\n\nchanged\n');
  assert.ok(locks(await f.approvals.offer({ runId: f.runId, facts: f.facts })).includes('inputs-changed'));
  const g = await world();
  for (const bad of [{ ...g.facts, managed: 'x' }, { ...g.facts, contracts: { ...g.facts.contracts, author: 'nothex' } }, { ...g.facts, principals: { ...g.facts.principals, author: ['root'] } }, { ...g.facts, root: 'relative' }, { ...g.facts, caps: undefined }, { ...g.facts, caps: { author: 0, reviewer: 0.5 } }])
    assert.equal((await g.approvals.offer({ runId: g.runId, facts: bad as ApprovalFacts }) as { code?: string }).code, 'unprovisioned');
  assert.equal((await g.approvals.offer({ runId: 'missing-run', facts: g.facts }) as { code?: string }).code, 'unavailable');
});

test('approve writes exactly the offered grant: contract line digests, managed state, principals, template and a policy that round-trips through effectiveNow (review 7); the run is approved', async () => {
  const w = await world();
  w.facts.managed = 'd'.repeat(64);
  const o = ok(await w.approvals.offer({ runId: w.runId, facts: w.facts }));
  w.clock.t += 60_000;
  const r = ok(await w.approvals.approve({ runId: w.runId, digest: o.digest, issuedAt: o.issuedAt, facts: w.facts }));
  assert.equal(r.grantDigest, o.digest);
  const run = w.m.run(w.runId) as { state: string; grantDigest: string };
  assert.equal(run.state, 'approved');
  assert.equal(run.grantDigest, o.digest);
  const sg = storedGrant(w.m, w.runId);
  assert.ok(sg, 'the stored grant validates');
  assert.deepEqual(sg.grant.contracts, { ...w.facts.contracts, check: runCheckDigest(w.facts.contracts.check, [PAIR]) }, 'V1M-T15f: the run check digest binds the infra digest and the run lines');
  assert.equal(sg.grant.managed, 'd'.repeat(64));
  assert.deepEqual(sg.grant.principals, w.facts.principals);
  assert.equal(sg.grant.target, 'mission/m1');
  assert.equal(sg.grant.issuedAt, o.issuedAt);
  assert.ok(sg.grant.limits.launchCapUsd > 0 && sg.grant.limits.launchCapUsd < sg.grant.limits.costUsd);
  const now = effectiveNow({ approved: sg.policy, global: GLOBAL, admission: ADMISSION });
  assert.ok(now.ok);
  assert.equal(sha(policyBytes(now.policy)), sg.grant.policyDigest, 'an approved run never pauses policy-changed at its first check');
  const tpl = JSON.parse(new TextDecoder().decode(w.m.getSnapshot(sg.grant.template) as Uint8Array));
  assert.deepEqual(tpl, { base: BASE, branchPrefix: 'mission/m1-tasks', create: true, repoKey: sg.grant.repoKey, repoTop: realpathSync(w.wt), root: w.mroot });
});

test('duplicate approval reconciles to one grant; a different digest on an approved run is a conflict', async () => {
  const w = await world();
  const o = ok(await w.approvals.offer({ runId: w.runId, facts: w.facts }));
  ok(await w.approvals.approve({ runId: w.runId, digest: o.digest, issuedAt: o.issuedAt, facts: w.facts }));
  const again = ok(await w.approvals.approve({ runId: w.runId, digest: o.digest, issuedAt: o.issuedAt, facts: w.facts }));
  assert.equal(again.duplicate, true);
  assert.equal(again.grantDigest, o.digest);
  assert.equal(w.m.journal(w.runId).filter((e) => e.kind === 'run' && e.to_state === 'approved').length, 1);
  assert.equal((await w.approvals.approve({ runId: w.runId, digest: 'e'.repeat(64), issuedAt: o.issuedAt, facts: w.facts }) as { code?: string }).code, 'conflict');
});

test('anything that changes between offer and confirm writes nothing (changed): settings, admission, facts, target head; an old or future issue time is expired', async () => {
  const changes: [string, (w: Awaited<ReturnType<typeof world>>) => void][] = [
    ['settings', (w) => { w.env.global = { ...GLOBAL, costUsd: 9 } as Policy; }],
    ['admission', (w) => { w.env.admission = { ...ADMISSION, authorSlots: 1 }; }],
    ['facts', (w) => { w.facts.contracts = { ...w.facts.contracts, reviewer: '9'.repeat(64) }; }],
    ['target head', (w) => { w.env.base = 'b'.repeat(40); }],
  ];
  for (const [what, change] of changes) {
    const w = await world();
    const o = ok(await w.approvals.offer({ runId: w.runId, facts: w.facts }));
    change(w);
    assert.equal((await w.approvals.approve({ runId: w.runId, digest: o.digest, issuedAt: o.issuedAt, facts: w.facts }) as { code?: string }).code, 'changed', what);
    assert.equal((w.m.run(w.runId) as { state: string }).state, 'draft', what + ': still a draft');
    assert.equal(storedGrant(w.m, w.runId), null, what + ': no grant');
  }
  const w = await world();
  const o = ok(await w.approvals.offer({ runId: w.runId, facts: w.facts }));
  w.clock.t += 10 * 60_000 + 1;
  assert.equal((await w.approvals.approve({ runId: w.runId, digest: o.digest, issuedAt: o.issuedAt, facts: w.facts }) as { code?: string }).code, 'expired');
  assert.equal((await w.approvals.approve({ runId: w.runId, digest: o.digest, issuedAt: w.clock.t + 1, facts: w.facts }) as { code?: string }).code, 'expired');
  assert.equal((w.m.run(w.runId) as { state: string }).state, 'draft');
});

test('resume offer: only a paused run, with its grant digest', async () => {
  const w = await world();
  assert.equal((w.approvals.resumeOffer(w.runId) as { code?: string }).code, 'not-paused');
  const o = ok(await w.approvals.offer({ runId: w.runId, facts: w.facts }));
  ok(await w.approvals.approve({ runId: w.runId, digest: o.digest, issuedAt: o.issuedAt, facts: w.facts }));
  ok(w.m.transitionRun({ commandId: cmd(), runId: w.runId, to: 'running', actor: 'service' }));
  ok(w.m.transitionRun({ commandId: cmd(), runId: w.runId, to: 'paused', actor: 'service', reason: 'threshold' }));
  const r = ok(w.approvals.resumeOffer(w.runId));
  assert.equal(r.grantDigest, o.digest);
  assert.equal(r.pauseReason, 'threshold');
});

test('store: an attempt never becomes launched without a 64-hex binding digest (T15b code review 5)', async () => {
  const w = await world();
  const o = ok(await w.approvals.offer({ runId: w.runId, facts: w.facts }));
  ok(await w.approvals.approve({ runId: w.runId, digest: o.digest, issuedAt: o.issuedAt, facts: w.facts }));
  ok(w.m.transitionRun({ commandId: cmd(), runId: w.runId, to: 'running', actor: 'service' }));
  ok(w.m.transitionTask({ commandId: cmd(), runId: w.runId, taskId: 'T1', to: 'ready', actor: 'service' }));
  ok(w.m.claim({ commandId: cmd(), runId: w.runId, taskId: 'T1', paths: ['src/T1.ts'] }));
  const a = ok(w.m.recordIntent({ commandId: cmd(), runId: w.runId, taskId: 'T1', principal: 'xaibo-author-1', worktree: 'w1', contractDigest: '1'.repeat(64) })).value.attemptId;
  const launch = () => w.m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: '00000000-0000-4000-8000-000000000001' });
  assert.equal((launch() as { code?: string }).code, 'binding');
  ok(w.m.bindAttempt({ commandId: cmd(), attemptId: a, bindingDigest: 'b'.repeat(64) }));
  ok(launch());
});

test('engine pinTarget (real git): the target head, target-missing, branch-prefix-in-use, a repo identity mismatch (review 2, 6)', { skip: !resolveGit() && 'no git on this machine' }, async () => {
  const dir = realpathSync(tempDir('xpin-'));
  const env = { PATH: '/usr/bin:/bin', HOME: join(dir, 'home'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@example.invalid', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@example.invalid' };
  mkdirSync(env.HOME);
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const g = (...a: string[]) => execFileSync(resolveGit()!, a, { cwd: repo, env }).toString('utf8').trim();
  g('-c', 'init.defaultBranch=main', 'init', '-q');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  g('add', 'a.txt');
  g('commit', '-qm', 'init');
  const data = join(dir, 'data');
  mkdirSync(data, { mode: 0o700 });
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'backups') });
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now: () => 1 });
  const engine = createWorktreeEngine({ store: m, dataDir: data, denied: [data] });
  const repoKey = (resolveRepository(repo) as { key: string }).key;
  const pin = (target = 'mission/m1') => engine.pinTarget({ repoTop: repo, repoKey, target, prefix: target + '-tasks' });
  assert.deepEqual(await pin(), { ok: false, lock: 'target-missing' });
  g('branch', 'mission/m1');
  assert.deepEqual(await pin(), { ok: true, base: g('rev-parse', 'HEAD') });
  g('branch', 'mission/m1-tasks/T1');
  assert.deepEqual(await pin(), { ok: false, lock: 'branch-prefix-in-use' });
  assert.deepEqual(await engine.pinTarget({ repoTop: repo, repoKey: 'other', target: 'mission/m1', prefix: 'mission/m1-tasks' }), { ok: false, lock: 'identity' });
});

test('code review 1: a retry racing the first approve reports the one grant (duplicate), never not-draft', async () => {
  const w = await world();
  const o = ok(await w.approvals.offer({ runId: w.runId, facts: w.facts }));
  const p1 = w.approvals.approve({ runId: w.runId, digest: o.digest, issuedAt: o.issuedAt, facts: w.facts });
  let release: () => void = () => {};
  w.env.hold = new Promise<void>((r) => { release = r; });
  const p2 = w.approvals.approve({ runId: w.runId, digest: o.digest, issuedAt: o.issuedAt, facts: w.facts });
  ok(await p1);
  release();
  const second = ok(await p2);
  assert.equal(second.duplicate, true);
  assert.equal(second.grantDigest, o.digest);
});

test('re-review 1: a worktree under a denied root never reaches git (code review 8); the approval command id is the digest alone (code review 9)', async () => {
  const d = await world({ denyRepo: true });
  assert.ok(locks(await d.approvals.offer({ runId: d.runId, facts: d.facts })).includes('inputs-unavailable'));
  assert.deepEqual(d.env.pinned, [], 'no pin, so no git call');
  const w = await world();
  const o = ok(await w.approvals.offer({ runId: w.runId, facts: w.facts }));
  ok(await w.approvals.approve({ runId: w.runId, digest: o.digest, issuedAt: o.issuedAt, facts: w.facts }));
  const e = w.m.journal(w.runId).find((x) => x.kind === 'run' && x.to_state === 'approved');
  assert.equal(e?.command_id, 'approve:' + o.digest);
});

test('XAIBO-PROD-651 (V1M-T15f): a check that is not installed (no matching pair, a bare executable, a pair for other arguments) locks check-not-installed; malformed facts.checks are unprovisioned; a new executable hash changes the grant', async () => {
  const w = await world();
  assert.ok(locks(await w.approvals.offer({ runId: w.runId, facts: { ...w.facts, checks: [] } })).includes('check-not-installed'));
  assert.ok(locks(await w.approvals.offer({ runId: w.runId, facts: { ...w.facts, checks: [checkPair({ ...CHECK, args: ['other'] }, '/usr/local/bin/npm', 'e'.repeat(64))] } })).includes('check-not-installed'));
  const repo = { executable: 'scripts/test.sh', args: [], cwd: '.', timeoutSec: 600 };
  const b = await world({ tasks: tasksJson({ tasks: [task('T1', { checks: [repo] })] }) });
  assert.ok(locks(await b.approvals.offer({ runId: b.runId, facts: { ...b.facts, checks: [checkPair({ ...repo, executable: 'test.sh' }, '/usr/local/bin/test.sh', 'e'.repeat(64))] } })).includes('check-not-installed'), 'T09 M4: a repository executable is never installable');
  for (const checks of [undefined, 'x', [{ cmd: 1, exe: 'y' }], [{ cmd: PAIR.cmd, exe: PAIR.exe, extra: 1 }], Array.from({ length: 33 }, () => PAIR)])
    assert.equal((await w.approvals.offer({ runId: w.runId, facts: { ...w.facts, checks } as never }) as { code?: string }).code, 'unprovisioned', JSON.stringify(checks)?.slice(0, 60));
  const one = ok(await w.approvals.offer({ runId: w.runId, facts: w.facts }));
  const two = ok(await w.approvals.offer({ runId: w.runId, facts: { ...w.facts, checks: [checkPair(CHECK, '/usr/local/bin/npm', 'f'.repeat(64))] } }));
  assert.notEqual(one.digest, two.digest);
  assert.equal(one.summary.contracts.find((c) => c.role === 'check')!.digest, runCheckDigest(w.facts.contracts.check, [PAIR]).slice(0, 12));
});

test('XAIBO-PROD-651 security review L2: the summary names each check executable with its pinned real path and hash', async () => {
  const w = await world();
  const o = ok(await w.approvals.offer({ runId: w.runId, facts: w.facts }));
  assert.deepEqual(o.summary.pins, [{ name: 'npm', path: '/usr/local/bin/npm', sha: 'e'.repeat(64) }]);
});
