// XAIBO-PROD-655 (V1M-T15j; design .handoff/v1m-t15j-design.md v2 and its security review): main's run finish over fakes. Order: integrate
// -> (building) candidatePrepare -> canaries then checks through the runner (snapshot re-hashed after each, stop at the first unclean) ->
// candidateRecord -> (checked) candidate review -> (reviewed) prepare -> finishRun. A failed check skips review and prepare but still
// finishes (report); the candidate folder is removed only when it is <root>/snapshots/<32 hex>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMainFinisher } from '../../src/main/missions/loop.ts';
import { freeze } from '../../src/service/missions/snapshot.ts';
import { tempDir } from '../helpers/tmp.ts';

const RUN = 'r-1', INT = 'int-1';
function world(o: { canaryLeak?: boolean; gate?: boolean; state?: 'building' | 'checked' | 'reviewed'; failAt?: string; integrate?: { ok: false; code: string }; badDir?: boolean; reviewCode?: string; tamper?: boolean; files?: Record<string, string>; entries?: { mode: string; oid: string; path: string }[] } = {}) {
  const root = tempDir('xfin-');
  const snaps = join(root, 'snapshots');
  mkdirSync(snaps, { mode: 0o700 });
  const src = join(root, 'cand');
  mkdirSync(join(src, 'src'), { recursive: true });
  writeFileSync(join(src, 'src', 'a.ts'), 'a2\n');
  for (const [p, c] of Object.entries(o.files ?? {})) writeFileSync(join(src, p), c);
  const f = freeze({ worktree: src, into: snaps, allowedUids: [process.getuid!()], oidFormat: 'sha1' });
  assert.ok(f.ok);
  const snap = f.ok ? f.snapshot : null!;
  const calls: string[] = [];
  const recorded: Record<string, unknown>[] = [];
  const reviewed: { checkInputsTouched: string[] }[] = [];
  const port = {
    integrate: async () => { calls.push('integrate'); return o.integrate ?? { ok: true, integrationId: INT, state: o.state ?? 'building' }; },
    candidatePrepare: async () => { calls.push('candidatePrepare'); return { ok: true, dir: o.badDir ? join(root, 'elsewhere', 'a'.repeat(32)) : snap.dir, snapshotDigest: snap.digest, candidateHead: 'c'.repeat(40), oidFormat: 'sha1',
      checks: [{ id: 'm0000000000000001', timeoutSec: 60 }, { id: 'm0000000000000002', timeoutSec: 60 }], checkPrincipals: ['xaibo-check-1'] }; },
    candidateRecord: async (c: Record<string, unknown>) => { calls.push('candidateRecord'); recorded.push(c); const res = c.results as { exit: number }[]; return res.every((r) => r.exit === 0) && res.length === 2 ? { ok: true, checkId: 'chk1' } : { ok: false, code: 'check-failed' }; },
    candidateReviewInputs: async () => ({ ok: true, entries: o.entries ?? [{ mode: '100644', oid: 'b'.repeat(40), path: 'src/a.ts' }], next: null }),
    integrationPrepare: async () => { calls.push('integrationPrepare'); return { ok: true, title: 't', branch: 'b', head: 'c'.repeat(40) }; },
    finishRun: async () => { calls.push('finishRun'); return { ok: true, report: 'written', state: 'completed' }; },
  };
  const runner = async (c: { id: string; snapshotDir: string }) => {
    calls.push('check:' + c.id);
    if (o.tamper && c.id === 'm0000000000000001') writeFileSync(join(snap.dir, 'src', 'a.ts'), 'tampered\n');
    const denied = (c.id === 'canary-write' && !o.canaryLeak) || c.id === 'canary-read';
    const exit = denied ? 1 : c.id === o.failAt ? 1 : 0;
    return { exit, signal: null, timedOut: false, output: denied ? 'Operation not permitted' : '', cut: false, cleaned: true, stopped: true, refused: false, denied };
  };
  const finish = createMainFinisher({ port: port as never, root, makeRunner: () => runner as never, readyRunner: async () => null, gate: async () => o.gate !== false,
    containment: async () => ({ record: null, current: null }) as never,
    reviewer: (async (c: { kind: string; integrationId: string; verified: { checkInputsTouched: string[] } }) => { calls.push('review:' + c.kind + ':' + c.integrationId); reviewed.push(c.verified); return { code: o.reviewCode ?? 'reviewed' }; }) as never });
  return { finish, calls, recorded, reviewed, snap };
}
const at = (c: string[], p: string) => c.findIndex((x) => x.startsWith(p));

test('order: integrate -> prepare -> canaries then checks -> record -> candidate review -> prepare -> finishRun; the candidate folder is removed', async () => {
  const w = world();
  assert.deepEqual(await w.finish(RUN), { code: 'completed' });
  const c = w.calls;
  for (const [a, b] of [['integrate', 'candidatePrepare'], ['candidatePrepare', 'check:canary-run'], ['check:canary-read', 'check:m0000000000000001'], ['check:m0000000000000002', 'candidateRecord'], ['candidateRecord', 'review:candidate:' + INT], ['review:', 'integrationPrepare'], ['integrationPrepare', 'finishRun']] as const)
    assert.ok(at(c, a) >= 0 && at(c, a) < at(c, b), a + ' before ' + b + ': ' + c.join(' '));
  const r = w.recorded[0]!;
  assert.equal((r.canaries as unknown[]).length, 3, 'review L12: the canary results go to the service, which applies canaryHeld');
  assert.equal(existsSync(w.snap.dir), false);
});

test('a failed check stops at the first unclean result, skips review and prepare, and still finishes (report)', async () => {
  const w = world({ failAt: 'm0000000000000001' });
  await w.finish(RUN);
  assert.equal(w.calls.includes('check:m0000000000000002'), false, 'stops at the first unclean check');
  assert.equal(((w.recorded[0]!.results) as unknown[]).length, 1, 'review M3: a prefix ending at the failure');
  assert.equal(w.calls.some((x) => x.startsWith('review:')), false);
  assert.equal(w.calls.includes('integrationPrepare'), false);
  assert.ok(w.calls.includes('finishRun'));
});

test('review L8: a snapshot changed by a check fails fast (snapshot-modified) before the next check; nothing is recorded as passed', async () => {
  const w = world({ tamper: true });
  const r = await w.finish(RUN);
  assert.equal(w.calls.includes('check:m0000000000000002'), false);
  assert.equal(w.calls.includes('candidateRecord'), false);
  assert.equal(r.code, 'snapshot-modified');
});

test('review M2: resume by state: checked goes to the review, reviewed straight to prepare; integrate refusals end with their code and no finish', async () => {
  const a = world({ state: 'checked' });
  await a.finish(RUN);
  assert.equal(a.calls.includes('candidateRecord'), false);
  assert.ok(a.calls.some((x) => x.startsWith('review:')));
  const b = world({ state: 'reviewed' });
  await b.finish(RUN);
  assert.equal(b.calls.some((x) => x.startsWith('review:') || x.startsWith('check:')), false);
  assert.ok(b.calls.includes('integrationPrepare'));
  const c = world({ integrate: { ok: false, code: 'candidate-rejected' } });
  assert.deepEqual(await c.finish(RUN), { code: 'candidate-rejected' });
  assert.equal(c.calls.includes('finishRun'), false);
});

test('review L9: a candidate folder outside <root>/snapshots is never checked or removed', async () => {
  const w = world({ badDir: true });
  assert.equal((await w.finish(RUN)).code, 'invalid');
  assert.equal(w.calls.some((x) => x.startsWith('check:')), false);
  assert.ok(existsSync(w.snap.dir));
});

test('T15j code review H2 / security M2: a canary that does not hold stops before any check; a lost authority interrupts before the next run', async () => {
  const a = world({ canaryLeak: true });
  assert.equal((await a.finish(RUN)).code, 'canary');
  assert.equal(a.calls.some((x) => x.startsWith('check:m')), false);
  assert.equal(a.calls.includes('candidateRecord'), false);
  const b = world({ gate: false });
  assert.equal((await b.finish(RUN)).code, 'interrupted');
  assert.equal(b.calls.some((x) => x.startsWith('check:')), false);
});

test('security review L5: canary results go to the service without their output', async () => {
  const w = world();
  await w.finish(RUN);
  const c = w.recorded[0]!.canaries as { result: { output: string } }[];
  assert.ok(c.every((k) => k.result.output === ''));
});

test('XAIBO-PROD-687 DL-14 the candidate review gets the check inputs the candidate changed', async () => {
  const w = world({ files: { 'package.json': '{}\n' } }); // the tree has src/a.ts with other bytes and no package.json
  assert.deepEqual(await w.finish(RUN), { code: 'completed' });
  assert.equal(w.reviewed.length, 1);
  assert.deepEqual(w.reviewed[0]!.checkInputsTouched, ['package.json']);
});

test('XAIBO-PROD-687 review: a base tree changes() cannot read (a gitlink) refuses the candidate review (fail closed), never an empty check-input list', async () => {
  const w = world({ entries: [{ mode: '100644', oid: 'b'.repeat(40), path: 'src/a.ts' }, { mode: '160000', oid: 'd'.repeat(40), path: 'vendor/lib' }] });
  assert.deepEqual(await w.finish(RUN), { code: 'inputs' });
  assert.equal(w.reviewed.length, 0, 'the reviewer is never launched');
  assert.equal(at(w.calls, 'integrationPrepare'), -1);
});
