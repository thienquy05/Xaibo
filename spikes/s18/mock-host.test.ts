// S18-T2/T9: the loopback hosting mock: scoped fake tokens, head-pinned merges with a passing check, no duplicate on a repeated
// intent, reconciliation after a lost reply, loopback only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addRepo, startMock, type Mock } from './mock-host.ts';

const call = async (m: Mock, token: string, method: string, p: string, body?: object) => {
  try {
    const r = await fetch(m.url + p, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() as Record<string, unknown> };
  } catch { return { status: 0, body: {} }; }
};
const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);

test('S18 mock host: loopback only; tokens scoped by repo, operation and expiry', async () => {
  let t = 1_000;
  const m = await startMock(() => t);
  try {
    assert.match(m.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    addRepo(m, 'synthetic', A); addRepo(m, 'other', A);
    m.tokens.set('w', { repo: 'synthetic', ops: ['push', 'pr'], expires: 2_000 });
    assert.equal((await call(m, 'nope', 'POST', '/repos/synthetic/branches', { intent: 'i0', branch: 'x', sha: B })).status, 401);
    assert.equal((await call(m, 'w', 'POST', '/repos/other/branches', { intent: 'i1', branch: 'x', sha: B })).status, 403, 'another repository');
    assert.equal((await call(m, 'w', 'POST', '/repos/synthetic/checks', { intent: 'i2', sha: B, state: 'success' })).status, 403, 'a worker cannot report checks');
    assert.equal((await call(m, 'w', 'POST', '/repos/synthetic/branches', { intent: 'i3', branch: 'x', sha: B })).status, 200);
    t = 2_000;
    assert.equal((await call(m, 'w', 'POST', '/repos/synthetic/branches', { intent: 'i4', branch: 'y', sha: B })).status, 401, 'expired');
  } finally { await m.close(); }
});

test('S18 mock host: merge needs the expected head and base and a passing check on that head; a repeated intent never applies twice', async () => {
  const m = await startMock();
  try {
    addRepo(m, 'synthetic', A);
    m.tokens.set('i', { repo: 'synthetic', ops: ['push', 'pr', 'merge'], expires: Infinity });
    m.tokens.set('v', { repo: 'synthetic', ops: ['checks'], expires: Infinity });
    await call(m, 'i', 'POST', '/repos/synthetic/branches', { intent: 'p1', branch: 'task', sha: B });
    const pr = await call(m, 'i', 'POST', '/repos/synthetic/pulls', { intent: 'pr1', branch: 'task', base: 'main' });
    assert.equal(pr.status, 201);
    const merge = (intent: string, head: string, base = A) => call(m, 'i', 'POST', '/repos/synthetic/pulls/1/merge', { intent, expectedHead: head, expectedBase: base });
    assert.deepEqual((await merge('m1', B)).body, { error: 'checks' }, 'no passing check on the head');
    await call(m, 'v', 'POST', '/repos/synthetic/checks', { intent: 'c1', sha: B, state: 'success' });
    assert.deepEqual((await merge('m2', C)).body, { error: 'head-changed' }, 'a stale expected head');
    assert.deepEqual((await merge('m3', B, C)).body, { error: 'base-changed' }, 'the target moved');
    const ok = await merge('m4', B);
    assert.deepEqual(ok.body, { merged: true, sha: B });
    assert.deepEqual((await merge('m4', B)).body, ok.body, 'same intent: the recorded outcome');
    assert.equal(m.repos.get('synthetic')!.branches.get('main'), B);
    assert.equal(m.log.filter((l) => l.path.endsWith('/merge') && l.status === 200).length, 2, 'two replies, one merge applied');
  } finally { await m.close(); }
});

test('S18 mock host: a reply lost after the change is reconciled by intent; a drop before it applied nothing', async () => {
  const m = await startMock();
  try {
    addRepo(m, 'synthetic', A);
    m.tokens.set('i', { repo: 'synthetic', ops: ['push'], expires: Infinity });
    m.fault = { op: 'push', when: 'after' };
    assert.equal((await call(m, 'i', 'POST', '/repos/synthetic/branches', { intent: 'lost', branch: 'task', sha: B })).status, 0, 'the client sees an error');
    assert.deepEqual((await call(m, 'i', 'GET', '/repos/synthetic/intents/lost')).body, { known: true, status: 200, body: { branch: 'task', sha: B } }, 'but the host applied it');
    m.fault = { op: 'push', when: 'before' };
    assert.equal((await call(m, 'i', 'POST', '/repos/synthetic/branches', { intent: 'early', branch: 'task2', sha: C })).status, 0);
    assert.deepEqual((await call(m, 'i', 'GET', '/repos/synthetic/intents/early')).body, { known: false });
    assert.equal(m.repos.get('synthetic')!.branches.has('task2'), false);
  } finally { await m.close(); }
});
