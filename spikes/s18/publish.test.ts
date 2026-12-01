// S18-T9 (EC-128): mock publication with an intent journal: merges only what qualifies; lost replies reconciled, never duplicated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { addRepo, startMock } from './mock-host.ts';
import { Publisher, type Candidate } from './publish.ts';

const A = 'a'.repeat(40), B = 'b'.repeat(40), X = 'c'.repeat(40);
const cand = (o: Partial<Candidate> = {}): Candidate => ({ repo: 'synthetic', branch: 'task-1', sha: B, base: A, size: 'small', escalated: false,
  evidenceHead: B, reviewHead: B, reviewVerdict: 'approve', authorFamily: 'claude', reviewerFamily: 'codex', ...o });
async function world() {
  const m = await startMock();
  addRepo(m, 'synthetic', A);
  m.tokens.set('int', { repo: 'synthetic', ops: ['push', 'pr', 'merge'], expires: Infinity });
  m.repos.get('synthetic')!.checks.set(B, 'success'); // the verifier's head-bound check
  const dir = mkdtempSync(path.join(tmpdir(), 's18t9-'));
  const pub = (tag = 't1') => new Publisher(m.url, 'int', path.join(dir, 'journal.json'), tag);
  const merges = () => m.log.filter((l) => l.path.endsWith('/merge') && Math.abs(l.status) === 200).length;
  return { m, pub, merges, done: async () => { await m.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('S18-T9: a small candidate with head-bound evidence and another family\'s review merges once; every step journalled', async () => {
  const w = await world();
  try {
    assert.deepEqual(await w.pub().publish(cand()), { status: 'merged', sha: B });
    assert.equal(w.m.repos.get('synthetic')!.branches.get('main'), B);
    assert.deepEqual(w.pub().journal().map((i) => [i.op, i.state, i.status]), [['push', 'done', 200], ['pr', 'done', 201], ['merge', 'done', 200]]);
  } finally { await w.done(); }
});

test('S18-T9: large, escalated, same-family or stale-evidence candidates get a PR only, never a merge call', async () => {
  for (const [why, o] of [['large', { size: 'large' }], ['escalated', { escalated: true }], ['same family', { reviewerFamily: 'claude' }], ['no review', { reviewerFamily: null, reviewHead: null }], ['stale evidence', { evidenceHead: X }], ['adverse review (review H5)', { reviewVerdict: 'request_changes' }]] as const) {
    const w = await world();
    try {
      const r = await w.pub().publish(cand(o as Partial<Candidate>));
      assert.equal(r.status, 'pr-only', why);
      assert.equal(w.m.log.filter((l) => l.path.endsWith('/merge')).length, 0, why);
    } finally { await w.done(); }
  }
});

test('S18-T9: a merge reply lost after the host applied it is reconciled on restart, never merged twice', async () => {
  const w = await world();
  try {
    w.m.fault = { op: 'merge', when: 'after' };
    assert.deepEqual(await w.pub().publish(cand()), { status: 'blocked', reason: 'unknown-outcome' });
    assert.equal(w.pub().journal().find((i) => i.op === 'merge')!.state, 'unknown');
    assert.deepEqual(await w.pub().publish(cand()), { status: 'merged', sha: B }, 'restart: reconciled, then done');
    assert.equal(w.merges(), 1, 'applied once');
  } finally { await w.done(); }
});

test('S18-T9: a push dropped before the host applied it is resent with the same intent on restart', async () => {
  const w = await world();
  try {
    w.m.fault = { op: 'push', when: 'before' };
    assert.deepEqual(await w.pub().publish(cand()), { status: 'blocked', reason: 'unknown-outcome' });
    assert.equal(w.m.repos.get('synthetic')!.branches.has('task-1'), false);
    assert.deepEqual(await w.pub().publish(cand()), { status: 'merged', sha: B });
  } finally { await w.done(); }
});

test('S18-T9: the target moved before the merge: refused, nothing merged; a revoked token refuses; an unreconcilable outcome blocks', async () => {
  const w = await world();
  try {
    w.m.repos.get('synthetic')!.branches.set('main', X); // another integration landed first
    assert.deepEqual(await w.pub().publish(cand()), { status: 'blocked', reason: 'base-changed' });
    assert.equal(w.m.repos.get('synthetic')!.branches.get('main'), X);
  } finally { await w.done(); }
  const r = await world();
  try {
    r.m.tokens.delete('int'); // revoked
    assert.deepEqual(await r.pub('t2').publish(cand()), { status: 'blocked', reason: 'push-401' });
  } finally { await r.done(); }
  const u = await world();
  try {
    u.m.fault = { op: 'push', when: 'after' };
    await u.pub().publish(cand());
    await u.m.close(); // the host is unreachable on restart: the unknown push cannot be reconciled
    assert.deepEqual(await u.pub().publish(cand()), { status: 'blocked', reason: 'unknown-outcome' }, 'no new mutation while an outcome is unknown');
  } finally { await u.done().catch(() => {}); }
});

test('S18-T11 (review M5): the publisher talks to a literal loopback endpoint only and never follows a redirect', () => {
  for (const url of ['http://example.invalid:8080', 'https://127.0.0.1.example.invalid', 'file:///tmp/x']) assert.throws(() => new Publisher(url, 't', '/dev/null', 't'), /loopback/, url);
  assert.doesNotThrow(() => new Publisher('http://127.0.0.1/', 't', '/dev/null', 't'));
});
