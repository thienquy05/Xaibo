// V1C-T04 (XAIBO-PROD-752, run 391; plan V1C-T04 EC-75, setup record E/F, record B r3): the MCP grant file, the --registration
// selector, the per-call grant check before any DB access, filters that only narrow, the MCP credential verifier and the
// revision-checked writer. Integration (migrated store, hand-written expectations): test/integration/mcp/grants.test.ts.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { GRANTS_FILE, loadGrant, narrow, readGrants, registrationArg, type Grant } from '../../../src/mcp/grants.ts';
import { mcpTools } from '../../../src/mcp/tools.ts';
import type { ReadDb } from '../../../src/mcp/db.ts';
import { createGrant, GrantError, mcpVerifier, revokeGrant, updateGrant } from '../../../src/service/mcp-grants.ts';
const verifyMcp = (dir: string, id: string, credential: string) => mcpVerifier(dir).verify(id, credential);
import { addRegistration } from '../../../src/service/receivers/registrations.ts';

const ID = '00000000-0000-4000-8000-000000000041', ID2 = '00000000-0000-4000-8000-000000000042';
const CRED = 'A'.repeat(43), CRED2 = 'B'.repeat(43);
const UID = 'a'.repeat(32);
const sessions = { profiles: [{ agent: 'claude', profile: 'p1' }, { agent: 'codex', profile: 'p2' }],
  projects: [{ kind: 'project', uid: UID }, { kind: 'repo', key: '/tmp/xaibo-fixture/r/.git' }, { kind: 'cwd', path: '/tmp/xaibo-fixture/plain' }] };
const rec = (o: Record<string, unknown> = {}) => ({ id: ID, client: { agent: 'claude', profile: 'p1' }, credential: CRED, revision: 1, created_at: 1,
  sessions, usage: [], control: false, ...o });
const dirOf = () => mkdtempSync(path.join(tmpdir(), 'xaibo-mcp-grants-'));
function put(dir: string, body: unknown, mode = 0o600) {
  const f = path.join(dir, GRANTS_FILE);
  writeFileSync(f, typeof body === 'string' ? body : JSON.stringify(body), { mode });
  chmodSync(f, mode);
  return f;
}
const file = (regs: unknown[]) => ({ version: 1, registrations: regs });

describe('the grant file', () => {
  test('absent -> no records; a valid file reads back', () => {
    const dir = dirOf();
    assert.deepEqual(readGrants(dir), []);
    put(dir, file([rec(), rec({ id: ID2, credential: CRED2, sessions: null, usage: ['["p1","codex","e1",null]'] })]));
    assert.equal(readGrants(dir)?.length, 2);
    assert.equal(loadGrant(dir, ID)?.revision, 1);
    assert.equal(loadGrant(dir, '00000000-0000-4000-8000-000000000043'), null);
  });

  const invalid: [string, (dir: string) => void][] = [
    ['mode 0644', (d) => put(d, file([rec()]), 0o644)],
    ['mode 0640', (d) => put(d, file([rec()]), 0o640)],
    ['a symlink', (d) => { const real = path.join(d, 'real.json'); writeFileSync(real, JSON.stringify(file([rec()])), { mode: 0o600 }); symlinkSync(real, path.join(d, GRANTS_FILE)); }],
    ['over 1 MiB', (d) => put(d, JSON.stringify(file([rec()])).padEnd((1 << 20) + 1, ' '))],
    ['not JSON', (d) => put(d, '{')],
    ['wrong version', (d) => put(d, { version: 2, registrations: [rec()] })],
    ['an unknown top key', (d) => put(d, { ...file([rec()]), extra: 1 })],
    ['an unknown record key', (d) => put(d, file([{ ...rec(), extra: 1 }]))],
    ['a missing record key', (d) => { const r: Record<string, unknown> = rec(); delete r.control; put(d, file([r])); }],
    ['a __proto__ key', (d) => put(d, `{"version":1,"registrations":[${JSON.stringify(rec()).slice(0, -1)},"__proto__":{}}]}`)],
    ['a duplicate id', (d) => put(d, file([rec(), rec({ credential: CRED2 })]))],
    ['65 records', (d) => put(d, file(Array.from({ length: 65 }, (_, i) => rec({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` }))))],
    ['a bad id', (d) => put(d, file([rec({ id: 'not-a-uuid' })]))],
    ['a short credential', (d) => put(d, file([rec({ credential: 'A'.repeat(42) })]))],
    ['revision 0', (d) => put(d, file([rec({ revision: 0 })]))],
    ['control without sessions', (d) => put(d, file([rec({ sessions: null, control: true })]))],
    ['empty profiles', (d) => put(d, file([rec({ sessions: { ...sessions, profiles: [] } })]))],
    ['empty projects', (d) => put(d, file([rec({ sessions: { ...sessions, projects: [] } })]))],
    ['a duplicate profile', (d) => put(d, file([rec({ sessions: { ...sessions, profiles: [sessions.profiles[0], sessions.profiles[0]] } })]))],
    ['an unknown project kind', (d) => put(d, file([rec({ sessions: { ...sessions, projects: [{ kind: 'folder', id: 1 }] } })]))],
    ['a project by integer id', (d) => put(d, file([rec({ sessions: { ...sessions, projects: [{ kind: 'project', id: 1 }] } })]))],
    ['an uppercase uid', (d) => put(d, file([rec({ sessions: { ...sessions, projects: [{ kind: 'project', uid: 'A'.repeat(32) }] } })]))],
    ['an empty cwd', (d) => put(d, file([rec({ sessions: { ...sessions, projects: [{ kind: 'cwd', path: '' }] } })]))],
    ['a bad agent', (d) => put(d, file([rec({ sessions: { ...sessions, profiles: [{ agent: 'Claude!', profile: 'p1' }] } })]))],
    ['a non-string usage scope', (d) => put(d, file([rec({ usage: [1] })]))],
    ['a duplicate usage scope', (d) => put(d, file([rec({ usage: ['k', 'k'] })]))],
    ['control not boolean', (d) => put(d, file([rec({ control: 1 })]))],
  ];
  for (const [name, make] of invalid) {
    test(`invalid (${name}): every registration is denied, never read as "no grants"`, () => {
      const dir = dirOf();
      make(dir);
      assert.equal(readGrants(dir), null);
      assert.equal(loadGrant(dir, ID), null);
    });
  }
});

describe('the --registration selector', () => {
  test('exactly --registration <uuid>; anything else is refused', () => {
    assert.equal(registrationArg(['--registration', ID]), ID);
    for (const bad of [[], ['--registration'], [ID], ['--registration', 'x'], [`--registration=${ID}`], ['--registration', ID, 'extra'],
      ['--registration', ID.replace(/0/g, 'A')], ['--other', ID], ['--registration', ID, '--registration', ID2]]) assert.equal(registrationArg(bad), null, bad.join(' '));
  });
});

describe('filters narrow, never widen', () => {
  const g = rec() as unknown as Grant;
  test('no filter = the whole grant', () => {
    assert.deepEqual(narrow(g, {}), { profiles: sessions.profiles, projects: sessions.projects });
  });
  test('a subset narrows', () => {
    assert.deepEqual(narrow(g, { agents: ['codex'] }), { profiles: [{ agent: 'codex', profile: 'p2' }], projects: sessions.projects });
    assert.deepEqual(narrow(g, { profiles: [{ agent: 'claude', profile: 'p1' }], projects: [{ kind: 'cwd', path: '/tmp/xaibo-fixture/plain' }] }),
      { profiles: [{ agent: 'claude', profile: 'p1' }], projects: [{ kind: 'cwd', path: '/tmp/xaibo-fixture/plain' }] });
  });
  const outside: [string, Parameters<typeof narrow>[1]][] = [
    ['an ungranted agent', { agents: ['gemini'] }],
    ['a granted and an ungranted agent', { agents: ['claude', 'gemini'] }],
    ['an ungranted profile of a granted agent', { profiles: [{ agent: 'claude', profile: 'p9' }] }],
    ['a granted profile under another agent', { profiles: [{ agent: 'codex', profile: 'p1' }] }],
    ['an ungranted project uid', { projects: [{ kind: 'project', uid: 'b'.repeat(32) }] }],
    ['a granted repo key as a cwd', { projects: [{ kind: 'cwd', path: '/tmp/xaibo-fixture/r/.git' }] }],
    ['a parent of a granted cwd', { projects: [{ kind: 'cwd', path: '/tmp/xaibo-fixture' }] }],
    ['an ungranted repo', { projects: [{ kind: 'repo', key: '/tmp/xaibo-fixture/other/.git' }] }],
    ['an empty agents array', { agents: [] }],
    ['an empty profiles array', { profiles: [] }],
    ['an empty projects array', { projects: [] }],
  ];
  for (const [name, f] of outside) test(`${name} -> outside`, () => assert.equal(narrow(g, f), 'outside'));
  test('malformed filters (tool arguments) are refused, never coerced', () => {
    for (const f of [{ agents: 'claude' }, { agents: [1] }, { profiles: [{ agent: 'claude' }] }, { profiles: [{ agent: 'claude', profile: 'p1', x: 1 }] },
      { projects: [{ kind: 'folder', path: '/tmp/xaibo-fixture/plain' }] }, { projects: [{ kind: 'cwd', path: 1 }] }, { projects: {} }, { agents: Array(257).fill('claude') }]) {
      assert.equal(narrow(g, f as never), 'outside', JSON.stringify(f).slice(0, 80));
    }
  });
  test('no session grant -> denied', () => {
    assert.equal(narrow({ ...g, sessions: null }, {}), 'denied');
    assert.equal(narrow({ ...g, sessions: null }, { agents: ['claude'] }), 'denied');
  });
});

describe('the grant is checked before any DB access', () => {
  const spy = () => { const s = { reads: 0 }; const db: ReadDb = { read: (fn) => { s.reads++; try { return { ok: true, value: fn(null as never) }; } catch { return { ok: false, error: 'failed' }; } }, close() {} }; /* as readDb: a throw is 'failed' */ return { s, db }; };
  type R = ReturnType<ReturnType<typeof mcpTools>['call']>;
  const sync = (r: R) => r as Exclude<R, Promise<unknown>>; // no live source: every result is synchronous (V1C-T06)
  const text = (r: R) => sync(r)?.content[0]?.text;
  test('no record, an invalid file or a revoked record -> denied with no read', () => {
    for (const g of [null]) {
      const { s, db } = spy();
      const t = mcpTools({ db, grant: () => g });
      for (const n of ['sessions', 'session', 'search', 'usage']) {
        const r = t.call(n, {});
        assert.equal(sync(r)?.isError, true);
        assert.equal(text(r), 'Xaibo access not granted');
      }
      assert.equal(s.reads, 0);
      assert.deepEqual(t.list().map((d) => d.name), ['sessions', 'session', 'search', 'usage']);
    }
  });
  test('session tools need a session grant; usage alone allows only usage', () => {
    const { s, db } = spy();
    const usageOnly = { ...(rec() as unknown as Grant), sessions: null, usage: ['["p1","codex","e1",null]'] };
    const t = mcpTools({ db, grant: () => usageOnly });
    for (const n of ['sessions', 'session', 'search']) assert.equal(text(t.call(n, {})), 'Xaibo access not granted');
    assert.equal(s.reads, 0);
    assert.notEqual(text(t.call('usage', { kind: 'scopes' })), 'Xaibo access not granted'); // reached the store (answers: usage.test.ts)
    assert.equal(s.reads, 1);
    const none = { ...usageOnly, usage: [] };
    assert.equal(text(mcpTools({ db, grant: () => none }).call('usage', {})), 'Xaibo access not granted');
    assert.equal(s.reads, 1);
  });
  test('the grant is re-read on every call: revocation applies to the next call', () => {
    const { s, db } = spy();
    let g: Grant | null = rec() as unknown as Grant;
    const t = mcpTools({ db, grant: () => g });
    assert.notEqual(text(t.call('sessions', {})), 'Xaibo access not granted'); // reached the store (what it answers is tools.test.ts)
    g = null;
    assert.equal(text(t.call('sessions', {})), 'Xaibo access not granted');
    assert.equal(s.reads, 1);
  });
  test('control is listed and callable only while the current record enables it', () => {
    const { db } = spy();
    let g: Grant = { ...(rec() as unknown as Grant), control: true };
    const t = mcpTools({ db, grant: () => g });
    assert.deepEqual(t.list().map((d) => d.name), ['sessions', 'session', 'search', 'usage', 'control']);
    assert.equal(sync(t.call('control', {}))?.isError, true);
    g = { ...g, control: false };
    assert.deepEqual(t.list().map((d) => d.name), ['sessions', 'session', 'search', 'usage']);
    assert.equal(t.call('control', {}), null); // unlisted -> protocol error
  });
});

describe('the MCP credential (mcpVerifier)', () => {
  test('only the registration\'s own credential verifies; other channels\' tokens never do', () => {
    const dir = dirOf();
    const a = createGrant(dir, { client: { agent: 'claude', profile: 'p1' } });
    const b = createGrant(dir, { client: { agent: 'codex', profile: 'p2' } });
    const stored = JSON.parse(readFileSync(path.join(dir, GRANTS_FILE), 'utf8')) as { registrations: { id: string; credential: string }[] };
    const cred = (id: string) => stored.registrations.find((r) => r.id === id)!.credential;
    assert.equal(verifyMcp(dir, a.id, cred(a.id))?.id, a.id);
    assert.equal(verifyMcp(dir, a.id, cred(b.id)), null, 'substitution: another registration\'s credential');
    assert.equal(verifyMcp(dir, b.id, cred(a.id)), null);
    const report = addRegistration(dir, { agent: 'claude', profileKey: 'p1' });
    const otlp = addRegistration(dir, { agent: 'claude', profileKey: 'p1', channel: 'otlp' });
    for (const token of [report.token, otlp.token, 'install-token-synthetic', '', CRED, 1 as never, null as never]) assert.equal(verifyMcp(dir, a.id, token), null);
    assert.equal(verifyMcp(dir, report.registration.id, report.token), null, 'a report registration is not an MCP registration');
    revokeGrant(dir, a.id, 1);
    assert.equal(verifyMcp(dir, a.id, cred(a.id)), null, 'revoked');
    put(dir, '{');
    assert.equal(verifyMcp(dir, b.id, cred(b.id)), null, 'malformed file');
  });
});

describe('the writer', () => {
  test('create returns the id only; the file is 0600 with a fresh credential and an empty grant', () => {
    const dir = dirOf();
    const r = createGrant(dir, { client: { agent: 'claude', profile: 'p1' } });
    assert.deepEqual(Object.keys(r), ['id']);
    assert.equal(statSync(path.join(dir, GRANTS_FILE)).mode & 0o777, 0o600);
    const g = loadGrant(dir, r.id)!;
    assert.deepEqual([g.revision, g.sessions, g.usage, g.control], [1, null, [], false]);
    assert.match(g.credential, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(loadGrant(dir, createGrant(dir, { client: { agent: 'claude', profile: 'p1' } }).id)!.credential, g.credential);
  });
  test('update needs the current revision; revoke too', () => {
    const dir = dirOf();
    const { id } = createGrant(dir, { client: { agent: 'claude', profile: 'p1' } });
    assert.deepEqual(updateGrant(dir, id, 1, { sessions, usage: [], control: true } as never), { revision: 2 });
    assert.equal(loadGrant(dir, id)!.control, true);
    assert.throws(() => updateGrant(dir, id, 1, { sessions: null, usage: [], control: false }), (e: GrantError) => e.code === 'stale');
    assert.throws(() => revokeGrant(dir, id, 1), (e: GrantError) => e.code === 'stale');
    assert.notEqual(loadGrant(dir, id), null, 'a stale revoke removes nothing');
    revokeGrant(dir, id, 2);
    assert.equal(loadGrant(dir, id), null);
    assert.throws(() => updateGrant(dir, id, 2, { sessions: null, usage: [], control: false }), (e: GrantError) => e.code === 'revoked');
    assert.throws(() => revokeGrant(dir, id, 2), (e: GrantError) => e.code === 'revoked');
  });
  test('an invalid new grant is refused and nothing is written', () => {
    const dir = dirOf();
    const { id } = createGrant(dir, { client: { agent: 'claude', profile: 'p1' } });
    const before = readFileSync(path.join(dir, GRANTS_FILE), 'utf8');
    for (const bad of [{ sessions: null, usage: [], control: true }, { sessions: { ...sessions, projects: [] }, usage: [], control: false }]) {
      assert.throws(() => updateGrant(dir, id, 1, bad as never), (e: GrantError) => e.code === 'invalid');
    }
    assert.equal(readFileSync(path.join(dir, GRANTS_FILE), 'utf8'), before);
  });
  test('a file over the reader\'s limits is never written (full)', () => {
    const dir = dirOf();
    const big = { ...sessions, projects: Array.from({ length: 256 }, (_, i) => ({ kind: 'cwd', path: `/tmp/xaibo-fixture/${String(i).padStart(4, '0')}/${'x'.repeat(8000)}` })) };
    const ids = [createGrant(dir, { client: { agent: 'claude', profile: 'p1' } }).id];
    assert.throws(() => updateGrant(dir, ids[0]!, 1, { sessions: big, usage: [], control: false } as never), (e: GrantError) => e.code === 'full');
    assert.notEqual(readGrants(dir), null, 'the file stays readable');
    for (let i = 1; i < 64; i++) createGrant(dir, { client: { agent: 'claude', profile: 'p1' } });
    assert.throws(() => createGrant(dir, { client: { agent: 'claude', profile: 'p1' } }), (e: GrantError) => e.code === 'full');
    assert.equal(readGrants(dir)?.length, 64);
  });
  test('never overwrites a file it cannot read as ours', () => {
    const dir = dirOf();
    const f = put(dir, '{');
    assert.throws(() => createGrant(dir, { client: { agent: 'claude', profile: 'p1' } }), (e: GrantError) => e.code === 'unreadable');
    assert.equal(readFileSync(f, 'utf8'), '{');
  });
});
