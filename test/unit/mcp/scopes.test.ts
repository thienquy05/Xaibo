// V1C-T09a (XAIBO-PROD-762; plan V1C-T09 record G r4 sections 5, 7 R6/R7/R8/S4, 11 X7): MCP grant candidates and the saved grant, paged.
// Projects are the effective groupings of visible sessions (manual project, else repository, else exact cwd); usage scopes are verified
// scope keys; pages are <= 50 items and <= 64 KiB with a validated keyset cursor; the saved grant pages at one revision and marks
// identities that are no longer candidates unavailable.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { closeAll, mcpStore, R1, R2, grantOf, scopeOf } from './helpers.ts';
import { grantPage, isCandidate, mcpCandidates } from '../../../src/service/mcp-scopes.ts';
import { MCP_ID as MAX_ID, parseMcpCandidatesReply } from '../../../src/shared/ipc.ts';

after(closeAll);
const HOME = '/tmp/xaibo-home';
type Item = Record<string, unknown> & { kind: string };
const ident = (i: Item) => `${i.kind}:${String(i['uid'] ?? i['key'] ?? i['path'] ?? `${i['agent']}/${i['profile']}`)}`;
function all(db: Parameters<typeof mcpCandidates>[0], list: 'profiles' | 'projects' | 'usage', filter?: string) {
  const out: Item[] = [];
  let cursor: string | null = null, pages = 0;
  do {
    const r: NonNullable<ReturnType<typeof mcpCandidates>> = mcpCandidates(db, { home: HOME, list, cursor, ...(filter === undefined ? {} : { filter }) })!;
    assert.ok(r, 'a page');
    assert.ok(r.items.length <= 50);
    assert.ok(Buffer.byteLength(JSON.stringify(r)) <= 64 * 1024);
    out.push(...(r.items as Item[]));
    cursor = r.next;
    pages++;
  } while (cursor !== null && pages < 100);
  return { out, pages };
}

test('projects: effective groupings of visible sessions only, with Why grouped', async () => {
  const s = await mcpStore();
  s.session({ repo: R1 });
  s.session({ repo: null, cwd: '/tmp/xaibo-fixture/c1' });
  const alpha = s.project('Alpha');
  s.overlay(s.session({ repo: R1 }), 'project_id', alpha.id);
  s.overlay(s.session({ repo: R2 }), 'trashed_at', 5);
  s.suppress(s.session({ repo: null, cwd: '/tmp/xaibo-fixture/c2' }));
  s.session({ repo: null, cwd: null });
  const { out } = all(s.db, 'projects');
  assert.deepEqual(out.map(ident).sort(), [`cwd:/tmp/xaibo-fixture/c1`, `project:${alpha.uid}`, `repo:${R1}`].sort());
  for (const i of out) { assert.equal(typeof i['label'], 'string'); assert.ok(String(i['why']).length > 0); }
  assert.equal(out.find((i) => i.kind === 'project')!['label'], 'Alpha');
  assert.ok(isCandidate(s.db, { kind: 'project', project: { kind: 'repo', key: R1 } }));
  assert.ok(isCandidate(s.db, { kind: 'project', project: { kind: 'project', uid: alpha.uid } }));
  assert.ok(isCandidate(s.db, { kind: 'project', project: { kind: 'cwd', path: '/tmp/xaibo-fixture/c1' } }));
  assert.ok(!isCandidate(s.db, { kind: 'project', project: { kind: 'repo', key: R2 } }), 'trashed only');
  assert.ok(!isCandidate(s.db, { kind: 'project', project: { kind: 'cwd', path: '/tmp/xaibo-fixture/c2' } }), 'suppressed only');
  assert.ok(!isCandidate(s.db, { kind: 'project', project: { kind: 'cwd', path: '/tmp/xaibo-fixture/r1' } }), 'a repo session is not a cwd grouping');
});

test('R8/X7: pages of <= 50 with a keyset cursor cover every candidate once; the filter is literal; a bad cursor is refused', async () => {
  const s = await mcpStore();
  for (let i = 0; i < 123; i++) s.session({ repo: `/tmp/xaibo-fixture/many/r${String(i).padStart(3, '0')}/.git` });
  s.session({ repo: '/tmp/xaibo-fixture/50%off/.git' });
  const { out, pages } = all(s.db, 'projects');
  assert.equal(out.length, 124);
  assert.equal(new Set(out.map(ident)).size, 124);
  assert.equal(pages, 3);
  assert.deepEqual(all(s.db, 'projects', '%').out.map(ident), ['repo:/tmp/xaibo-fixture/50%off/.git'], 'LIKE wildcards are literal');
  assert.equal(all(s.db, 'projects', 'r00').out.length, 10);
  assert.equal(mcpCandidates(s.db, { home: HOME, list: 'projects', cursor: 'x'.repeat(5000) }), null);
  assert.equal(mcpCandidates(s.db, { home: HOME, list: 'projects', cursor: '{"no":1}' }), null);
  assert.equal(mcpCandidates(s.db, { home: HOME, list: 'projects', cursor: null, filter: 'f'.repeat(129) }), null);
});

test('profiles and verified usage scopes (one item per scope_key)', async () => {
  const s = await mcpStore();
  assert.deepEqual(all(s.db, 'profiles').out.map(ident).sort(), ['profile:claude/p1', 'profile:claude/p3', 'profile:codex/p2']);
  s.db.prepare("INSERT INTO usage_scopes (scope_key, profile_id, agent, verified) VALUES ('k1', 'p1', 'claude', 1), ('k0', 'p2', 'codex', 0)").run();
  const u = all(s.db, 'usage').out;
  assert.deepEqual(u.map((i) => i['key']), ['k1']);
  assert.equal(u[0]!['agent'], 'claude');
  assert.ok(isCandidate(s.db, { kind: 'usage', key: 'k1' }) && !isCandidate(s.db, { kind: 'usage', key: 'k0' }));
  assert.ok(isCandidate(s.db, { kind: 'profile', agent: 'codex', profile: 'p2' }) && !isCandidate(s.db, { kind: 'profile', agent: 'claude', profile: 'p2' }));
});

test('S4: the saved grant pages at one revision, marks unavailable identities, and reassembles a maximal grant within bounds', async () => {
  const s = await mcpStore();
  s.session({ repo: R1 });
  s.db.prepare("INSERT INTO usage_scopes (scope_key, profile_id, agent, verified) VALUES ('k1', 'p1', 'claude', 1)").run();
  const g = { ...grantOf(scopeOf([{ kind: 'repo', key: R1 }, { kind: 'repo', key: R2 }], [{ agent: 'claude', profile: 'p1' }, { agent: 'codex', profile: 'zz' }]), ['k1', 'k9']), revision: 7, control: true };
  const p = grantPage(s.db, { home: HOME, grant: g, cursor: null })!;
  assert.equal(p.revision, 7);
  assert.equal(p.control, true);
  const avail = Object.fromEntries((p.items as Item[]).map((i) => [ident(i), i['available']]));
  assert.deepEqual(avail, { 'profile:claude/p1': true, 'profile:codex/zz': false, [`repo:${R1}`]: true, [`repo:${R2}`]: false, 'usage:k1': true, 'usage:k9': false });
  const big = { ...grantOf(scopeOf(Array.from({ length: 256 }, (_, i) => ({ kind: 'cwd' as const, path: `/tmp/${'d'.repeat(900)}/${i}` })),
    Array.from({ length: 64 }, (_, i) => ({ agent: 'claude', profile: `p${i}` }))), Array.from({ length: 64 }, (_, i) => `key-${i}`)), revision: 3 };
  const seen: Item[] = [];
  let cursor: string | null = null, n = 0;
  do {
    const r: NonNullable<ReturnType<typeof grantPage>> = grantPage(s.db, { home: HOME, grant: big, cursor })!;
    assert.ok(r.items.length <= 50 && Buffer.byteLength(JSON.stringify(r)) <= 64 * 1024, `page ${n}`);
    assert.equal(r.revision, 3);
    seen.push(...(r.items as Item[]));
    cursor = r.next;
    n++;
  } while (cursor !== null && n < 100);
  assert.equal(seen.length, 256 + 64 + 64);
});

test('code reviews C2/S2: an identity over MAX_ID is not a candidate; every page and its cursor stay within bounds', async () => {
  const s = await mcpStore();
  const long = '/tmp/' + 'x'.repeat(MAX_ID);
  s.session({ repo: null, cwd: long });
  for (let i = 0; i < 60; i++) s.session({ repo: null, cwd: `/tmp/${String(i).padStart(2, '0')}${'y'.repeat(MAX_ID - 8)}` });
  const { out } = all(s.db, 'projects');
  assert.equal(out.length, 60);
  assert.ok(!out.some((i) => i['path'] === long));
  assert.ok(!isCandidate(s.db, { kind: 'project', project: { kind: 'cwd', path: long } }));
  let cursor: string | null = null;
  do {
    const r: NonNullable<ReturnType<typeof mcpCandidates>> = mcpCandidates(s.db, { home: HOME, list: 'projects', cursor })!;
    assert.ok(Buffer.byteLength(JSON.stringify(r)) <= 64 * 1024 && (r.next === null || r.next.length <= 2048));
    cursor = r.next;
  } while (cursor !== null);
});

test('b21: a visible folder of 600 astral characters (605 code points, 1219 UTF-16 units) never breaks a page: not a candidate, every page parses, the other folders are listed', async () => {
  const s = await mcpStore();
  const astral = '/tmp/xaibo-fixture/' + String.fromCodePoint(0x1f600).repeat(600);
  s.session({ repo: null, cwd: '/tmp/xaibo-fixture/a' });
  s.session({ repo: null, cwd: astral });
  s.session({ repo: null, cwd: '/tmp/xaibo-fixture/b' });
  let cursor: string | null = null, pages = 0;
  do {
    const r: NonNullable<ReturnType<typeof mcpCandidates>> = mcpCandidates(s.db, { home: HOME, list: 'projects', cursor })!;
    assert.ok(r, 'a page');
    assert.ok(parseMcpCandidatesReply({ status: 'page', ...r }), `page ${pages} crosses IPC`);
    cursor = r.next;
    pages++;
  } while (cursor !== null && pages < 10);
  assert.equal(cursor, null, 'paging ends');
  assert.deepEqual(all(s.db, 'projects').out.map(ident).sort(), ['cwd:/tmp/xaibo-fixture/a', 'cwd:/tmp/xaibo-fixture/b']);
  assert.ok(!isCandidate(s.db, { kind: 'project', project: { kind: 'cwd', path: astral } }));
});


// R2-1 (Codex round 2, XAIBO-PROD-781): eligibility is decided in SQL before LIMIT, so a page whose rows would all be left out never
// hides later valid candidates; an identity whose cursor would be over 2048 is left out too, and a valid non-ASCII one is still listed.
const E = String.fromCodePoint(0x1f600);
const dd = (i: number) => String(i).padStart(2, '0');
test('r2-1: 51 project ids of "/a/" + 1019 astral characters + 2 digits (1024 code points, 2043 UTF-16 units), then "/z": paging reaches "/z"', async () => {
  const s = await mcpStore();
  for (let i = 0; i < 51; i++) s.session({ repo: null, cwd: '/a/' + E.repeat(1019) + dd(i) });
  s.session({ repo: null, cwd: '/z' });
  assert.deepEqual(all(s.db, 'projects').out.map(ident), ['cwd:/z']);
});

test('r2-1: 51 over-long profile ids ahead of the others: paging reaches every listable profile', async () => {
  const s = await mcpStore();
  for (let i = 0; i < 51; i++) s.db.prepare("INSERT INTO profiles (id, agent, root, origin) VALUES (?, 'claude', ?, 'default')").run('/a/' + E.repeat(1019) + dd(i), `/tmp/xaibo-fixture/l${i}`);
  assert.deepEqual(all(s.db, 'profiles').out.map(ident), ['profile:claude/p1', 'profile:claude/p3', 'profile:codex/p2']);
});

test('r2-1: 51 usage keys of 2 digits + 1022 astral characters (1024 code points, cursor 2050 units) ahead of "k1": paging reaches "k1"', async () => {
  const s = await mcpStore();
  const ins = s.db.prepare("INSERT INTO usage_scopes (scope_key, profile_id, agent, verified) VALUES (?, 'p1', 'claude', 1)");
  for (let i = 0; i < 51; i++) ins.run(dd(i) + E.repeat(1022));
  ins.run('k1');
  assert.deepEqual(all(s.db, 'usage').out.map((i) => i['key']), ['k1']);
});

test('r2-1: an id within 1024 UTF-16 units whose JSON cursor is over 2048 (escaped control characters) is left out and paging moves on', async () => {
  const s = await mcpStore();
  s.session({ repo: null, cwd: '/a' });
  s.session({ repo: null, cwd: '/c/' + String.fromCharCode(1).repeat(400) });
  s.session({ repo: null, cwd: '/z' });
  assert.deepEqual(all(s.db, 'projects').out.map(ident), ['cwd:/a', 'cwd:/z']);
});

test('r2-1 pin: a valid non-ASCII id of 1024 UTF-16 units (2045 UTF-8 bytes) is still listed', async () => {
  const s = await mcpStore();
  const id = '/n/' + 'é'.repeat(1021);
  s.session({ repo: null, cwd: id });
  assert.deepEqual(all(s.db, 'projects').out.map(ident), [`cwd:${id}`]);
});
