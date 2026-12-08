// V1C-T04 (XAIBO-PROD-752, run 391; plan V1C-T04 EC-75, setup record F/G, record B r3): the one session predicate over a migrated
// store, against hand-written expectations (never the service readers): the effective project (manual project by its never-reused
// uid, else repository, else exact cwd), granted agent/profile pairs, Trash, purging and uncleared suppressions excluded from rows,
// counts, detail and aggregates; usage history only for a granted verified scope; revocation honoured with no service running.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { readDb } from '../../../src/mcp/db.ts';
import { GRANT_FROM, grantWhere, loadGrant, narrow, usageAllowed, type Grant, type Project, type Scope } from '../../../src/mcp/grants.ts';
import { mcpTools } from '../../../src/mcp/tools.ts';
import { createGrant, revokeGrant, updateGrant } from '../../../src/service/mcp-grants.ts';
import { loadMigrations, openStore } from '../../../src/service/store/db.ts';

const R1 = '/tmp/xaibo-fixture/r1/.git', R2 = '/tmp/xaibo-fixture/r2/.git';
const PLAIN = '/tmp/xaibo-fixture/plain', PLAIN2 = '/tmp/xaibo-fixture/plain2';
const one = (db: DatabaseSync, sql: string, ...a: (string | number)[]) => Object.values(db.prepare(sql).get(...a) ?? {})[0];

async function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'xaibo-mcp-grants-i-'));
  const { db } = await openStore({ file: path.join(dir, 'xaibo.db'), backupDir: path.join(dir, 'backups') });
  for (const [id, agent] of [['p1', 'claude'], ['p2', 'codex'], ['p3', 'claude'], ['p4', 'gemini']]) {
    db.prepare("INSERT INTO profiles (id, agent, root, origin) VALUES (?, ?, ?, 'default')").run(id, agent, `/tmp/xaibo-fixture/${id}`);
  }
  const project = (name: string) => Number(db.prepare('INSERT INTO projects (name, created_at) VALUES (?, 1)').run(name).lastInsertRowid);
  const work = project('Work'), other = project('Other');
  const s: Record<number, number> = {};
  const ins = (n: number, profile: string, cwd: string | null, repo: string | null) => {
    const agent = String(one(db, 'SELECT agent FROM profiles WHERE id = ?', profile));
    s[n] = Number(db.prepare('INSERT INTO sessions (agent, profile_id, native_session_id, cwd, repo_key, worktree, last_activity) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(agent, profile, `n${n}`, cwd, repo, repo ? cwd : null, 1000 - n).lastInsertRowid);
  };
  const overlay = (n: number, col: 'project_id' | 'trashed_at', v: number | null) => db.prepare(`INSERT INTO overlays (agent, profile_id, native_session_id, ${col})
    SELECT agent, profile_id, native_session_id, ? FROM sessions WHERE id = ? ON CONFLICT DO UPDATE SET ${col} = excluded.${col}`).run(v, s[n]!);
  const suppress = (n: number, cleared: number | null, phase: string | null) => db.prepare(`INSERT INTO suppressions (agent, profile_id, native_session_id, reason, at, cleared_at, purge_phase)
    SELECT agent, profile_id, native_session_id, 'manual', 1, ?, ? FROM sessions WHERE id = ?`).run(cleared, phase, s[n]!);
  ins(1, 'p1', '/tmp/xaibo-fixture/r1', R1);           // granted repo, granted profile
  ins(2, 'p2', '/tmp/xaibo-fixture/r1', R1);           // codex in the granted repo
  ins(3, 'p3', '/tmp/xaibo-fixture/r1', R1);           // an ungranted profile of a granted agent
  ins(4, 'p1', '/tmp/xaibo-fixture/r1', R1); overlay(4, 'project_id', other); // moved out of the granted repo into an ungranted project
  ins(5, 'p1', '/tmp/xaibo-fixture/r2', R2); overlay(5, 'project_id', work);  // ungranted repo, moved into the granted project
  ins(6, 'p1', PLAIN, null);                            // granted exact cwd
  ins(7, 'p1', PLAIN2, null);                           // ungranted cwd
  ins(8, 'p1', '/tmp/xaibo-fixture/r1', R1); overlay(8, 'trashed_at', 5);     // Trash
  ins(9, 'p1', '/tmp/xaibo-fixture/r1', R1); suppress(9, null, null);         // uncleared suppression
  ins(10, 'p1', '/tmp/xaibo-fixture/r1', R1); suppress(10, 7, null);          // cleared suppression: visible again
  ins(11, 'p1', '/tmp/xaibo-fixture/r1', R1); suppress(11, 7, 'rows');        // being purged
  ins(12, 'p1', null, null);                            // cwd unavailable: never grantable
  ins(13, 'p4', '/tmp/xaibo-fixture/r1', R1);           // an ungranted agent in the granted repo
  ins(14, 'p1', '/tmp/xaibo-fixture/r2', R2);           // ungranted repo
  ins(15, 'p1', `${PLAIN}/sub`, null);                   // below the granted cwd: exact cwd only
  const uid = (id: number) => String(one(db, 'SELECT uid FROM projects WHERE id = ?', id));
  const scope: Scope = { profiles: [{ agent: 'claude', profile: 'p1' }, { agent: 'codex', profile: 'p2' }],
    projects: [{ kind: 'project', uid: uid(work) }, { kind: 'repo', key: R1 }, { kind: 'cwd', path: PLAIN }] };
  return { dir, db, s, scope, work, other, uid, overlay };
}

const visible = (db: DatabaseSync, scope: Scope) => {
  const w = grantWhere(db, scope);
  return (db.prepare(`SELECT s.id FROM ${GRANT_FROM} WHERE ${w.where.join(' AND ')} ORDER BY s.id`).all(...w.args) as { id: number }[]).map((r) => r.id);
};
const ns = (s: Record<number, number>, ...n: number[]) => n.map((i) => s[i]!);

test('rows, counts, detail and aggregates follow one predicate', async () => {
  const { db, s, scope } = await fixture();
  const want = ns(s, 1, 2, 5, 6, 10);
  assert.deepEqual(visible(db, scope), want);
  const w = grantWhere(db, scope);
  assert.equal(one(db, `SELECT count(*) FROM ${GRANT_FROM} WHERE ${w.where.join(' AND ')}`, ...w.args), want.length);
  assert.equal(one(db, `SELECT sum(s.id) FROM ${GRANT_FROM} WHERE ${w.where.join(' AND ')}`, ...w.args), want.reduce((a, b) => a + b, 0));
  for (const id of Object.values(s)) {
    assert.equal(one(db, `SELECT count(*) FROM ${GRANT_FROM} WHERE s.id = ? AND ${w.where.join(' AND ')}`, id, ...w.args), want.includes(id) ? 1 : 0, `detail ${id}`);
  }
});

test('an OR of grant entries never escapes the visibility and profile terms', async () => {
  const { db, s } = await fixture();
  // one repo entry only: its Trash, suppressed, purging, ungranted-profile and ungranted-agent sessions stay out
  assert.deepEqual(visible(db, { profiles: [{ agent: 'claude', profile: 'p1' }], projects: [{ kind: 'repo', key: R1 }] }), ns(s, 1, 10));
  assert.throws(() => grantWhere(db, { profiles: [], projects: [{ kind: 'repo', key: R1 }] }));
  assert.throws(() => grantWhere(db, { profiles: [{ agent: 'claude', profile: 'p1' }], projects: [] }));
});

test('narrowed filters are applied; a manual move changes authorization at the next query', async () => {
  const { db, s, scope, work, other, overlay } = await fixture();
  const g = { sessions: scope } as unknown as Grant;
  assert.deepEqual(visible(db, narrow(g, { agents: ['codex'] }) as Scope), ns(s, 2));
  assert.deepEqual(visible(db, narrow(g, { projects: [{ kind: 'cwd', path: PLAIN }] }) as Scope), ns(s, 6));
  overlay(1, 'project_id', other);   // a granted-repo session moved into an ungranted project
  overlay(4, 'project_id', work);    // an ungranted-project session moved into the granted project
  overlay(14, 'project_id', null);   // an overlay row with no project: automatic grouping (R2, ungranted)
  assert.deepEqual(visible(db, scope), ns(s, 2, 4, 5, 6, 10));
});

test('a deleted and recreated project (same id, name and created_at) does not inherit the grant', async () => {
  const { db, s, scope, work, uid } = await fixture();
  const old = uid(work);
  db.prepare('DELETE FROM projects WHERE id = ?').run(work); // s5 falls back to automatic grouping: R2, ungranted
  assert.deepEqual(visible(db, scope), ns(s, 1, 2, 6, 10));
  db.prepare("INSERT INTO projects (id, name, created_at) VALUES (?, 'Work', 1)").run(work);
  db.prepare('UPDATE overlays SET project_id = ? WHERE native_session_id = ?').run(work, 'n5');
  assert.notEqual(uid(work), old);
  assert.deepEqual(visible(db, scope), ns(s, 1, 2, 6, 10));
});

test('a search-shaped query: matches from a scan are kept only for granted, visible sessions; hidden matches add nothing', async () => {
  const { db, s, scope } = await fixture();
  // as an FTS scan yields them: (session, match) pairs, several per session, hidden sessions included
  const matches = [1, 1, 3, 4, 5, 8, 9, 11, 13, 14, 6].map((n, i) => [s[n]!, i + 1]);
  db.exec('CREATE TEMP TABLE m (session INTEGER, event INTEGER)');
  for (const [session, event] of matches) db.prepare('INSERT INTO m VALUES (?, ?)').run(session!, event!);
  const w = grantWhere(db, scope);
  const rows = db.prepare(`SELECT m.session AS session, count(*) AS n FROM m WHERE m.session IN (SELECT s.id FROM ${GRANT_FROM}
    WHERE ${w.where.join(' AND ')}) GROUP BY m.session ORDER BY m.session`).all(...w.args) as { session: number; n: number }[];
  assert.deepEqual(rows.map((r) => [r.session, r.n]), [[s[1]!, 2], [s[5]!, 1], [s[6]!, 1]]);
});

test('migration 045: existing projects get distinct uids; new ones get one; a uid never changes', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'xaibo-mcp-045-'));
  const file = path.join(dir, 'xaibo.db');
  const old = await openStore({ file, backupDir: path.join(dir, 'b'), migrations: loadMigrations().filter((m) => m.version <= 44) });
  for (const n of ['A', 'B', 'C']) old.db.prepare('INSERT INTO projects (name, created_at) VALUES (?, 1)').run(n);
  old.db.close();
  const { db } = await openStore({ file, backupDir: path.join(dir, 'b') });
  db.prepare("INSERT INTO projects (name, created_at) VALUES ('D', 1)").run();
  const uids = (db.prepare('SELECT uid FROM projects ORDER BY id').all() as { uid: string }[]).map((r) => r.uid);
  assert.equal(uids.length, 4);
  for (const u of uids) assert.match(u, /^[0-9a-f]{32}$/);
  assert.equal(new Set(uids).size, 4);
  assert.throws(() => db.prepare("UPDATE projects SET uid = ? WHERE name = 'A'").run('f'.repeat(32)));
  assert.throws(() => db.prepare("INSERT INTO projects (name, created_at, uid) VALUES ('E', 1, ?)").run(uids[0]!), /project uid is generated/);
  assert.throws(() => db.prepare("INSERT INTO projects (name, created_at, uid) VALUES ('F', 1, ?)").run('e'.repeat(32)), /project uid is generated/);
  assert.equal(one(db, "SELECT uid FROM projects WHERE name = 'A'"), uids[0]);
});

test('usage history: only a granted, verified scope', async () => {
  const { db, scope } = await fixture();
  const put = (key: string, verified: number) => db.prepare("INSERT INTO usage_scopes (scope_key, profile_id, agent, epoch, verified) VALUES (?, 'p2', 'codex', 'e', ?)").run(key, verified);
  put('k-granted', 1); put('k-other', 1); put('k-unverified', 0);
  const g = { sessions: scope, usage: ['k-granted', 'k-unverified', 'k-absent'] } as unknown as Grant;
  assert.equal(usageAllowed(db, g, 'k-granted'), true);
  assert.equal(usageAllowed(db, g, 'k-other'), false, 'another verified scope');
  assert.equal(usageAllowed(db, g, 'k-unverified'), false, 'unverified scopes are ambiguous');
  assert.equal(usageAllowed(db, g, 'k-absent'), false);
  assert.equal(usageAllowed(db, { ...g, usage: [] }, 'k-granted'), false, 'project grants never expose account history');
});

test('revocation while the app is quit: the next call is denied before the store is read', async () => {
  const { dir, db, scope } = await fixture();
  db.close();
  const { id } = createGrant(dir, { client: { agent: 'claude', profile: 'p1' } });
  updateGrant(dir, id, 1, { sessions: scope as { profiles: Grant['client'][]; projects: Project[] }, usage: [], control: false });
  const store = readDb(path.join(dir, 'xaibo.db'));
  const t = mcpTools({ db: store, grant: () => loadGrant(dir, id) });
  const ok = (await t.call('sessions', {}))!; // the grant check passed and the store was read (V1C-T05a: a real page)
  assert.equal(ok.isError, undefined);
  assert.ok(Array.isArray((JSON.parse(ok.content[0]!.text) as { items: unknown }).items));
  revokeGrant(dir, id, 2);
  assert.equal((await t.call('sessions', {}))?.content[0]?.text, 'Xaibo access not granted');
  store.close();
});
