// XAIBO-PROD-653 (V1M-T15h; design .handoff/v1m-t15h-design.md v2 and its security review): main's review step over fakes, with an
// injected launchReview. Order: review inputs (snapshot digest bound) -> no protected change -> reviewer lease of a granted reviewer -> read
// ACEs on the frozen snapshot -> claimed base blobs -> launchReview (reviewer contract, cwd = the snapshot, no write paths) -> bounded wait
// for the fully settled end -> stop -> snapshot removed -> revoke -> reviewed. Every exit removes the snapshot and stops the lease.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createMainReviewer } from '../../src/main/missions/loop.ts';
import { CONTRACT_IDS } from '../../src/main/missions/claude.ts';
import { createLiveSpend, createPendingEnds } from '../../src/main/missions/authority.ts';
import { gitBlobId } from '../../src/service/missions/snapshot.ts';
import { tempDir } from '../helpers/tmp.ts';

const RUN = 'r-1', ATT = 'att-1';
function world(o: { leaseUser?: string; digest?: string; finish?: boolean; launchCode?: string; revoke?: boolean; changedPath?: string; stopClean?: boolean; reviewed?: string } = {}) {
  const dir = tempDir('xrv-');
  const snapDir = join(dir, 'snapshots', 'a'.repeat(32));
  mkdirSync(join(snapDir, 'src'), { recursive: true });
  const p = o.changedPath ?? 'src/a.ts';
  mkdirSync(join(snapDir, p, '..'), { recursive: true });
  writeFileSync(join(snapDir, p), 'a2\n');
  const baseBlob = Buffer.from('a\n');
  const snapshot = { dir: snapDir, digest: 'f'.repeat(64), entries: [{ path: p, kind: 'file' as const, size: 3, sha256: 'x', oid: gitBlobId(Buffer.from('a2\n'), 'sha1') }] };
  const baseTree = [{ mode: '100644', oid: gitBlobId(baseBlob, 'sha1'), path: p }];
  const calls: string[] = [];
  const port = {
    reviewInputs: async () => { calls.push('reviewInputs'); return { ok: true, taskId: 'T1', checkEvidenceId: 'ev1', snapshotDigest: o.digest ?? snapshot.digest, base: 'a'.repeat(40), head: 'a'.repeat(40), acceptance: [{ id: 'A1', text: 't' }],
      checks: [{ id: 'm0000000000000001', exit: 0 }], contractDigest: 'd'.repeat(64), reviewerPrincipals: ['xaibo-reviewer-1'], managed: 'none', scopeSha: 's'.repeat(64), worktreeId: 'w1' }; },
    readBase: async (c: { oid: string }) => { calls.push('readBase'); return c.oid === baseTree[0]!.oid ? { ok: true, base64: baseBlob.toString('base64') } : { ok: false, code: 'not-found' }; },
    reviewed: async () => { calls.push('reviewed'); return { ok: true, state: o.reviewed ?? 'verified' }; },
    authorize: async () => ({ ok: true, limits: { attempt: { turns: 30, minutes: 30 } } }),
  };
  const lease = { id: 'R1', user: o.leaseUser ?? 'xaibo-reviewer-1', role: 'reviewer' as const, runId: RUN, slot: 0, state: 'active' as const, at: 1 };
  const sup = {
    acquire: async (c: { role: string }) => { calls.push('acquire:' + c.role); return { ok: true as const, lease }; },
    stop: async (_id: string, why: string) => { calls.push('stop:' + why); return { ok: true as const, value: { stopped: o.stopClean !== false, elapsedMs: 1, survivors: o.stopClean === false ? ['/bin/sleep'] : [] as string[] } }; },
    leases: () => [lease], blocked: () => false, blockRun: () => {}, inflight: () => [], stopRun: async () => [],
  };
  const aces = {
    pending: () => false,
    grantRead: async (c: { dir: string; user: string }) => { calls.push('grantRead:' + c.user + ':' + (c.dir === snapDir)); return { ok: true as const }; },
    revoke: async () => { calls.push('revoke:' + existsSync(snapDir)); return o.revoke ?? true; },
  };
  const launched: Record<string, unknown>[] = [];
  const launch = async (c: Record<string, unknown> & { onFinished?: () => void; readBase: (oid: string) => Buffer | null; bind: (p: string) => unknown }) => {
    calls.push('launch');
    launched.push(c);
    assert.equal(c.readBase(baseTree[0]!.oid)?.toString(), 'a\n', 'blobs were fetched before the launch');
    c.bind('prompt');
    if (o.launchCode) return { ok: false, code: o.launchCode };
    if (o.finish !== false) setTimeout(() => { calls.push('finished'); c.onFinished?.(); }, 5);
    return { ok: true, value: 'rev-1' };
  };
  const binds: Record<string, unknown>[] = [];
  const reviewer = createMainReviewer({
    port: port as never, supervisor: () => sup as never, aces: aces as never, launch: launch as never,
    start: (() => ({ ok: true })) as never, startOptions: () => ({ configPath: '/cfg' }),
    bind: (c: Record<string, unknown>) => { binds.push(c); calls.push('bind'); return { ok: true, digest: 'e'.repeat(64) }; },
    pending: createPendingEnds(tempDir('xrvp-')), live: createLiveSpend(), now: Date.now, newSession: () => '00000000-0000-4000-8000-000000000002', endWaitMs: () => 100, settleMs: 50,
  });
  const go = () => reviewer({ runId: RUN, attemptId: ATT, verified: { snapshot, baseTree, checkInputsTouched: [], oidFormat: 'sha1' as const } });
  return { go, calls, launched, binds, snapDir };
}
const at = (c: string[], p: string) => c.findIndex((x) => x.startsWith(p));

test('order: inputs -> reviewer lease -> read ACEs on the snapshot -> base blobs -> launch (reviewer contract, cwd the snapshot, no paths) -> settled end -> stop -> snapshot removed -> revoke -> reviewed', async () => {
  const w = world();
  assert.deepEqual(await w.go(), { code: 'verified' });
  const c = w.calls;
  for (const [a, b] of [['reviewInputs', 'acquire:reviewer'], ['acquire:reviewer', 'grantRead:'], ['grantRead:', 'readBase'], ['readBase', 'launch'], ['launch', 'finished'], ['finished', 'stop:'], ['stop:', 'revoke:'], ['revoke:', 'reviewed']] as const)
    assert.ok(at(c, a) >= 0 && at(c, a) < at(c, b), a + ' before ' + b + ': ' + c.join(' '));
  assert.ok(c.includes('grantRead:xaibo-reviewer-1:true'));
  assert.ok(c.includes('revoke:false'), 'M2: the snapshot is removed before the revoke');
  const l = w.launched[0]!;
  const so = l.startOptions as Record<string, unknown>;
  assert.equal(so.contract, CONTRACT_IDS.reviewer);
  assert.equal(CONTRACT_IDS.reviewer, 'claude-reviewer');
  assert.equal(so.cwd, w.snapDir);
  assert.deepEqual(so.paths, []);
  assert.equal(so.approvedManaged, 'none');
  assert.equal(l.principal, 'xaibo-reviewer-1');
  assert.equal(l.contractDigest, 'd'.repeat(64));
  assert.deepEqual(l.target, { kind: 'task', runId: RUN, taskId: 'T1', attemptId: ATT, checkEvidenceId: 'ev1' });
  assert.equal((w.binds[0]!.binding as { principal: string }).principal, 'xaibo-reviewer-1');
  assert.equal(w.binds[0]!.cwd, w.snapDir);
});

test('refusals before any lease or ACE: a snapshot digest that differs from the check evidence, a protected changed path; the snapshot is removed', async () => {
  const a = world({ digest: '0'.repeat(64), reviewed: 'parked' });
  assert.equal((await a.go()).code, 'parked', 'code review M2: the task\'s own refusal is decided by reviewed() (parked review-failed)');
  assert.ok(a.calls.includes('reviewed'));
  assert.equal(a.calls.some((x) => x.startsWith('acquire')), false);
  assert.equal(existsSync(a.snapDir), false);
  const b = world({ changedPath: '.github/workflows/ci.yml', reviewed: 'parked' });
  assert.equal((await b.go()).code, 'parked');
  assert.equal(b.calls.some((x) => x.startsWith('acquire')), false);
  assert.equal(existsSync(b.snapDir), false);
});

test('a reviewer outside the grant is stopped before any ACE; a refused launch ends without reviewed() (the task stays for the sweep); the lease is always stopped', async () => {
  const a = world({ leaseUser: 'xaibo-reviewer-9' });
  assert.equal((await a.go()).code, 'principal');
  assert.equal(a.calls.some((x) => x.startsWith('grantRead')), false);
  assert.ok(a.calls.some((x) => x.startsWith('stop:')));
  const b = world({ launchCode: 'contract-changed' });
  assert.equal((await b.go()).code, 'contract-changed');
  assert.equal(b.calls.includes('reviewed'), false);
  assert.ok(b.calls.some((x) => x.startsWith('stop:')) && b.calls.some((x) => x.startsWith('revoke:')));
  assert.equal(existsSync(b.snapDir), false);
});

test('code review M1/M2: a refused launch followed by a failed revoke reports acl-unrevoked; a refusal that is the task\'s own (missing context) parks it through reviewed() and the drive moves on', async () => {
  const a = world({ launchCode: 'prompt', revoke: false });
  assert.equal((await a.go()).code, 'acl-unrevoked');
  const b = world({ launchCode: 'missing-context', reviewed: 'parked' });
  assert.equal((await b.go()).code, 'parked');
  assert.ok(b.calls.includes('reviewed'));
  assert.ok(b.calls.indexOf('reviewed') > b.calls.findIndex((x) => x.startsWith('revoke:')), 'reviewed after the cleanup');
});

test('re-review M-1: an environment launch failure (spawn) ends the drive without reviewed(); the task waits for the sweep', async () => {
  const w = world({ launchCode: 'spawn' });
  assert.equal((await w.go()).code, 'spawn');
  assert.equal(w.calls.includes('reviewed'), false);
});

test('H1/M6: a review that never settles is stopped, waited for (bounded), revoked, and reviewed() decides; a failed revoke or an unclean stop ends the drive', async () => {
  const h = world({ finish: false, reviewed: 'parked' });
  assert.equal((await h.go()).code, 'parked');
  assert.ok(h.calls.includes('reviewed'));
  const r = world({ revoke: false });
  assert.equal((await r.go()).code, 'acl-unrevoked');
  assert.equal(r.calls.includes('reviewed'), false);
  const s = world({ stopClean: false });
  assert.equal((await s.go()).code, 'review-survivors');
});
