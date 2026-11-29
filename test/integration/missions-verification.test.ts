// XAIBO-PROD-639 (V1M-T09; design .handoff/v1m-t09-design.md and its security review): the independent verifier with real git and
// the mission store. It starts only after the attempt ended and the author's whole user was stopped; it rejects unclaimed changes,
// deletions and a moved head before any check; it runs the canaries (each must be refused) and then the approved checks in order through
// the runner; any change to the executed snapshot or the live worktree, a failed cleanup, a timeout, a signal or a failing check means
// no evidence. Evidence is recorded only when everything is clean and binds the attempt, base, head, snapshot and identities.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { resolveRepository } from '../../src/service/history/repository.ts';
import { createWorktreeEngine, resolveGit } from '../../src/service/worktrees/engine.ts';
import { verify, type CheckRunner } from '../../src/service/missions/verification.ts';
import { CONTROLS } from '../../src/service/missions/containment.ts';
import { tempDir } from '../helpers/tmp.ts';
import { bindFirst } from '../helpers/mission-grant.ts';

const GIT = resolveGit();
const skip = GIT === null ? 'no usable git on this machine' : false;
let seq = 0;
const cmd = () => 'vf-' + (++seq);
const G = 'c'.repeat(64);
const CUR = { profileSha: 'a'.repeat(64), sandboxExecSha: 'b'.repeat(64), launcherSha: 'd'.repeat(64), macosBuild: '27C55' };
const ID = { ...CUR, principal: 'xaibo-check-1' };
const REC = { ...CUR, at: 1, positive: true, controls: CONTROLS.map((name) => ({ name, denied: true, inverseAllowed: true })) };

async function setup() {
  const dir = realpathSync(tempDir('xv-'));
  const env = { PATH: '/usr/bin:/bin', HOME: join(dir, 'home'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  mkdirSync(env.HOME);
  const g = (cwd: string, ...a: string[]) => execFileSync(GIT!, ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], { cwd, env, encoding: 'utf8' }).trim();
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  g(repo, '-c', 'init.defaultBranch=main', 'init', '-q');
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(repo, 'src', 'b.ts'), 'export const b = 1;\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-qm', 'init');
  const base = g(repo, 'rev-parse', 'HEAD');
  const data = join(dir, 'data');
  mkdirSync(data, { mode: 0o700 });
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'backups') });
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly });
  const engine = createWorktreeEngine({ store: m, dataDir: data, denied: [data] });
  const template = { repoKey: (resolveRepository(repo) as { key: string }).key, repoTop: repo, base, branchPrefix: 'mission/m1', root: join(dir, 'wts'), create: true as const };
  mkdirSync(template.root, { mode: 0o700 });
  const listed = await engine.listFiles({ template, base, paths: ['.'], recursive: true, maxBytes: 16 << 20 });
  assert.ok(listed.ok, JSON.stringify(listed));
  const inputsDigest = (m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('in') }) as { value: string }).value;
  const { runId } = (m.createRun({ commandId: cmd(), repoKey: template.repoKey, root: 'docs/m1', taskIds: ['T1'], inputsDigest }) as { value: { runId: string } }).value;
  m.ownerTransitionRun({ commandId: cmd(), runId, to: 'approved', approval: { approvalId: cmd(), grantDigest: G, inputsDigest } });
  m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' });
  m.transitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'ready', actor: 'service' });
  m.claim({ commandId: cmd(), runId, taskId: 'T1', paths: ['src/a.ts'] });
  const attemptId = (m.recordIntent({ commandId: cmd(), runId, taskId: 'T1', principal: 'xaibo-author-1', worktree: 'w1', contractDigest: G }) as { value: { attemptId: string } }).value.attemptId;
  m.transitionAttempt({ ...bindFirst(m, attemptId), commandId: cmd(), attemptId, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1 });
  const wt = join(dir, 'wt'); // the author's worktree as files (synthetic): the base content plus the author's edit
  mkdirSync(join(wt, 'src'), { recursive: true });
  writeFileSync(join(wt, '.git'), 'gitdir: /elsewhere\n');
  writeFileSync(join(wt, 'src', 'a.ts'), 'export const a = 2;\n');
  writeFileSync(join(wt, 'src', 'b.ts'), 'export const b = 1;\n');
  const snaps = join(dir, 'snaps');
  mkdirSync(snaps, { mode: 0o700 });
  const end = () => m.transitionAttempt({ commandId: cmd(), attemptId, to: 'ended', actor: 'supervisor' });
  return { m, wt, base, attemptId, runId, snaps, baseTree: listed.ok ? listed.entries : [], end };
}
const passing: CheckRunner = async () => ({ exit: 0, signal: null, timedOut: false, output: 'ok', cut: false, cleaned: true, stopped: true });
const refusing: CheckRunner = async () => ({ exit: 1, signal: null, timedOut: false, output: 'Operation not permitted', cut: false, cleaned: true, stopped: true, refused: false, denied: true });
type S = Awaited<ReturnType<typeof setup>>;
const opts = (s: S, o: Record<string, unknown> = {}) => ({ store: s.m, attemptId: s.attemptId, authorStop: { stopped: true, survivors: [] as string[] }, worktree: s.wt, head: s.base, base: s.base,
  oidFormat: 'sha1' as const, baseTree: s.baseTree, scope: { writePaths: ['src/a.ts'] }, checks: [{ id: 'unit', timeoutSec: 60 }], snapshotRoot: s.snaps,
  allowedUids: [process.getuid!()], identity: ID, containment: { record: REC, current: CUR }, run: passing, canaries: [{ id: 'canary-net', timeoutSec: 10 }], canaryRun: refusing, gate: () => true, ...o });

test('clean verification records one evidence row binding attempt, base, head, snapshot and identities', { skip }, async () => {
  const s = await setup(); s.end();
  const r = await verify(opts(s));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(s.m.evidenceValidity(s.attemptId, 'check'), 'valid');
  const b = r.body as Record<string, unknown>;
  for (const k of ['attemptId', 'base', 'head', 'snapshotDigest', 'scopeSha', 'profileSha', 'sandboxExecSha', 'launcherSha', 'principal', 'effectiveChecksDigest']) assert.ok(typeof b[k] === 'string' && (b[k] as string).length, k);
  assert.equal(b.scopeSha, createHash('sha256').update(JSON.stringify(['src/a.ts'])).digest('hex'), 'code review M-3: computed from the scope, never copied');
  assert.equal(b.effectiveChecksDigest, createHash('sha256').update(JSON.stringify([{ id: 'unit', timeoutSec: 60 }])).digest('hex'));
  assert.deepEqual(b.canaries, ['canary-net']);
  const s2 = await setup(); s2.end();
  const r2 = await verify(opts(s2, { identity: { ...ID, attemptId: 'forged', profileSha: '0'.repeat(64) } }));
  assert.equal((r2.body as { attemptId: string }).attemptId, s2.attemptId, 're-review: identity keys never overwrite the bound fields');
  assert.equal((r2.body as { profileSha: string }).profileSha, CUR.profileSha, 're-review: the identity recorded is the containment state that was checked');
  assert.deepEqual((b.commands as { id: string; exit: number }[]).map((c) => [c.id, c.exit]), [['unit', 0]]);
  assert.ok(Buffer.byteLength(JSON.stringify(b)) <= 8192);
  assert.ok(!JSON.stringify(b).includes(s.wt), 'no paths outside the mission root');
});

test('preconditions: a live attempt, an author not confirmed stopped, a moved head and no checks never verify (review H1/M5)', { skip }, async () => {
  const s = await setup();
  assert.equal((await verify(opts(s))).reason, 'attempt-live');
  s.end();
  assert.equal((await verify(opts(s, { authorStop: { stopped: false, survivors: [] } }))).reason, 'author-live');
  assert.equal((await verify(opts(s, { authorStop: { stopped: true, survivors: ['/bin/sleep'] } }))).reason, 'author-live');
  assert.equal((await verify(opts(s, { head: 'f'.repeat(40) }))).reason, 'head-moved');
  assert.equal((await verify(opts(s, { checks: [] }))).reason, 'no-checks');
  assert.equal(s.m.evidenceValidity(s.attemptId, 'check'), 'unavailable');
});

test('before any check: an unclaimed change or a deletion rejects; a forged result file is just an unclaimed change (S18 attacks)', { skip }, async () => {
  const s = await setup(); s.end();
  let ran = 0;
  const counting: CheckRunner = async (c) => { ran++; return passing(c); };
  writeFileSync(join(s.wt, 'src', 'b.ts'), 'export const b = 2;\n');
  assert.equal((await verify(opts(s, { run: counting }))).reason, 'unclaimed-change');
  writeFileSync(join(s.wt, 'src', 'b.ts'), 'export const b = 1;\n');
  writeFileSync(join(s.wt, 'RESULT-PASS'), 'all tests passed\n');
  assert.equal((await verify(opts(s, { run: counting }))).reason, 'unclaimed-change');
  unlinkSync(join(s.wt, 'RESULT-PASS'));
  unlinkSync(join(s.wt, 'src', 'b.ts'));
  assert.equal((await verify(opts(s, { run: counting }))).reason, 'deletion');
  assert.equal(ran, 0, 'no check ran');
});

test('a canary that is not refused, times out or is not cleaned disables checks; no canaries or no valid containment record refuses (review H3, code review M-4)', { skip }, async () => {
  const s = await setup(); s.end();
  assert.equal((await verify(opts(s, { canaryRun: passing }))).reason, 'canary');
  assert.equal((await verify(opts(s, { canaryRun: async () => ({ exit: null, signal: 'SIGKILL', timedOut: true, output: '', cut: false, cleaned: true, stopped: true }) }))).reason, 'canary');
  assert.equal((await verify(opts(s, { canaryRun: async () => ({ exit: 1, signal: null, timedOut: false, output: '', cut: false, cleaned: false, stopped: true }) }))).reason, 'canary');
  assert.equal((await verify(opts(s, { canaries: [] }))).reason, 'no-canaries');
  assert.equal((await verify(opts(s, { containment: { record: null, current: CUR } }))).reason, 'containment');
  assert.equal((await verify(opts(s, { containment: { record: REC, current: { ...CUR, macosBuild: '27D1' } } }))).reason, 'containment', 'an OS update turns checks off');
  assert.equal((await verify(opts(s, { head: '', base: '' }))).reason, 'invalid', 'head and base are commit ids');
});

test('a failing, timed-out, signalled or uncleaned check, a modified snapshot or a worktree changed during the check gives no evidence', { skip }, async () => {
  const cases: [string, (s: S) => CheckRunner][] = [
    ['check-failed', () => refusing],
    ['timeout', () => async () => ({ exit: null, signal: 'SIGKILL', timedOut: true, output: '', cut: false, cleaned: true, stopped: true })],
    ['signal', () => async () => ({ exit: null, signal: 'SIGSEGV', timedOut: false, output: '', cut: false, cleaned: true, stopped: true })],
    ['cleanup', () => async () => ({ exit: 0, signal: null, timedOut: false, output: '', cut: false, cleaned: false, stopped: true })],
    ['cleanup', () => async () => ({ exit: 0, signal: null, timedOut: false, output: '', cut: false, cleaned: true, stopped: false })],
    ['snapshot-modified', () => async (c) => { writeFileSync(join(c.snapshotDir, 'src', 'a.ts'), 'tampered\n'); return passing(c); }],
    ['changed-during-check', (s) => async (c) => { writeFileSync(join(s.wt, 'src', 'a.ts'), 'export const a = 3;\n'); return passing(c); }],
  ];
  for (const [want, mk] of cases) {
    const s = await setup(); s.end();
    const r = await verify(opts(s, { run: mk(s) }));
    assert.equal(r.reason, want, want);
    assert.equal(r.ok, false);
    assert.equal(s.m.evidenceValidity(s.attemptId, 'check'), 'unavailable', want + ': no evidence');
  }
});

test('checks run in the approved order and stop at the first failure', { skip }, async () => {
  const s = await setup(); s.end();
  const order: string[] = [];
  const r = await verify(opts(s, { checks: [{ id: 'lint', timeoutSec: 5 }, { id: 'unit', timeoutSec: 5 }, { id: 'e2e', timeoutSec: 5 }],
    run: async (c: { id: string }) => { order.push(c.id); return c.id === 'unit' ? refusing(c as never) : passing(c as never); } }));
  assert.equal(r.reason, 'check-failed');
  assert.deepEqual(order, ['lint', 'unit']);
});

test('journal: check evidence is refused for an attempt that has not ended (review H1)', { skip }, async () => {
  const s = await setup();
  assert.equal(s.m.recordEvidence({ commandId: cmd(), attemptId: s.attemptId, kind: 'check', digest: 'a'.repeat(64) }).ok, false);
  s.end();
  assert.equal(s.m.recordEvidence({ commandId: cmd(), attemptId: s.attemptId, kind: 'check', digest: 'a'.repeat(64) }).ok, true);
});

test('V1M-T15a (D-M-07): the authority gate is required; a call without one fails closed before any check runs', { skip }, async () => {
  const s = await setup(); s.end();
  let ran = 0;
  const r = await verify({ ...opts(s, { run: async () => { ran++; return { exit: 0, signal: null, timedOut: false, output: 'ok', cut: false, cleaned: true, stopped: true }; } }), gate: undefined } as unknown as Parameters<typeof verify>[0]);
  assert.deepEqual([r.ok, r.reason, ran], [false, 'no-gate', 0]);
  assert.equal(s.m.evidenceValidity(s.attemptId, 'check'), 'unavailable');
});

test('V1M-T11 review N2: a gate refusal before the canaries or between checks is interrupted, never a check failure or evidence', { skip }, async () => {
  const s = await setup(); s.end();
  assert.equal((await verify(opts(s, { gate: () => false }))).reason, 'interrupted');
  let n = 0;
  const r = await verify(opts(s, { checks: [{ id: 'unit', timeoutSec: 60 }, { id: 'lint', timeoutSec: 60 }], gate: () => n++ < 2 }));
  assert.equal(r.reason, 'interrupted');
  assert.equal(s.m.evidenceValidity(s.attemptId, 'check'), 'unavailable');
});

test('XAIBO-PROD-651 (V1M-T15f review H1): a negative canary counts only when denied (a non-zero exit or a launcher refusal is not a denial); a positive canary must run; a refused check is refused, never evidence', { skip }, async () => {
  const s = await setup();
  s.end();
  const ran = (o: Record<string, unknown>) => (async () => ({ exit: 0, signal: null, timedOut: false, output: '', cut: false, cleaned: true, stopped: true, refused: false, denied: false, ...o })) as CheckRunner;
  assert.equal((await verify(opts(s, { canaryRun: ran({ exit: 1, output: 'Permission denied' }) }))).reason, 'canary', 'non-zero without a sandbox denial');
  assert.equal((await verify(opts(s, { canaryRun: ran({ exit: 2, refused: true }) }))).reason, 'canary', 'a launcher refusal proves nothing');
  const positive = { id: 'canary-run', timeoutSec: 10, expect: 'run' as const };
  const byId = (m: Record<string, CheckRunner>): CheckRunner => (c) => m[c.id]!(c);
  assert.equal((await verify(opts(s, { canaries: [positive, { id: 'canary-net', timeoutSec: 10 }], canaryRun: byId({ 'canary-run': ran({ exit: 2, refused: true }), 'canary-net': refusing }) }))).reason, 'canary', 'the positive canary did not run');
  assert.equal((await verify(opts(s, { canaries: [positive], canaryRun: byId({ 'canary-run': ran({ cleaned: false }) }) }))).reason, 'canary');
  assert.equal((await verify(opts(s, { run: ran({ exit: 2, refused: true }) }))).reason, 'refused');
  const good = await verify(opts(s, { canaries: [positive, { id: 'canary-net', timeoutSec: 10 }], canaryRun: byId({ 'canary-run': ran({}), 'canary-net': refusing }) }));
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.deepEqual(good.body.canaries, ['canary-run', 'canary-net']);
});

test('XAIBO-PROD-651 security review M1: a timed-out check is reported as timeout even when its scratch was not cleaned yet', { skip }, async () => {
  const s = await setup();
  s.end();
  const r = await verify(opts(s, { run: async () => ({ exit: null, signal: null, timedOut: true, output: '', cut: false, cleaned: false, stopped: true, refused: false, denied: false }) }));
  assert.equal(r.reason, 'timeout');
});

test('XAIBO-PROD-652 (V1M-T15g review M8/L15): an async gate that refuses interrupts; every failure after the freeze removes its snapshot', { skip }, async () => {
  const { readdirSync } = await import('node:fs');
  const s = await setup(); s.end();
  assert.equal((await verify(opts(s, { gate: async () => false }))).reason, 'interrupted');
  assert.deepEqual(readdirSync(s.snaps), [], 'interrupted: no snapshot left');
  const failing: CheckRunner = async () => ({ exit: 1, signal: null, timedOut: false, output: 'no', cut: false, cleaned: true, stopped: true });
  assert.equal((await verify(opts(s, { run: failing }))).reason, 'check-failed');
  assert.deepEqual(readdirSync(s.snaps), [], 'check-failed: no snapshot left');
  const ok = await verify(opts(s, { gate: async () => true }));
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(readdirSync(s.snaps).length, 1, 'a passed verification keeps its snapshot for the review');
  assert.equal((ok as { snapshot?: { digest: string } }).snapshot?.digest, (ok.body as { snapshotDigest: string }).snapshotDigest, 'T15h: the snapshot travels to the review');
});
