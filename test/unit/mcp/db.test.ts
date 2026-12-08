// V1C-T03 (XAIBO-PROD-751; plan V1C-T03 record A "Database (H)", D-C-03; security review 2026-12-08 #7-#9): the xaibo-mcp DB
// handle is read-only (a write fails), every call is one read transaction that checks user_version strictly before any query,
// rolls back on a throw, and an absent, symlinked or non-regular file is "unavailable".
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { readDb, SCHEMA_VERSION } from '../../../src/mcp/db.ts';
import { loadMigrations } from '../../../src/service/store/db.ts';

function store(version = SCHEMA_VERSION) {
  const dir = mkdtempSync(path.join(tmpdir(), 'xaibo-mcp-db-'));
  const file = path.join(dir, 'xaibo.db');
  const w = new DatabaseSync(file);
  w.exec(`PRAGMA journal_mode = WAL; CREATE TABLE t (a INTEGER); INSERT INTO t VALUES (1); PRAGMA user_version = ${version}`);
  return { dir, file, w };
}

test('the pinned schema version is the newest bundled migration', () => {
  assert.equal(SCHEMA_VERSION, Math.max(...loadMigrations().map((m) => m.version)));
});

test('a read sees committed rows; a concurrent writer commit is seen by the next call', () => {
  const s = store();
  const db = readDb(s.file);
  const count = () => db.read((h) => ({ ...h.prepare('SELECT count(*) AS n FROM t').get() })); // rows have no prototype
  assert.deepEqual(count(), { ok: true, value: { n: 1 } });
  s.w.exec('INSERT INTO t VALUES (2)');
  assert.deepEqual(count(), { ok: true, value: { n: 2 } });
  db.close();
  s.w.close();
});

test('a write through the handle fails and changes nothing', () => {
  const s = store();
  const db = readDb(s.file);
  const r = db.read((h) => { try { h.exec('INSERT INTO t VALUES (9)'); return 'wrote'; } catch (e) { return (e as Error).message; } });
  assert.equal(r.ok, true);
  assert.match(String((r as { value: unknown }).value), /readonly/);
  assert.deepEqual({ ...s.w.prepare('SELECT count(*) AS n FROM t').get() }, { n: 1 });
  db.close();
  s.w.close();
});

test('a version mismatch (newer, older, or changed after open) runs no query', () => {
  for (const v of [SCHEMA_VERSION + 1, SCHEMA_VERSION - 1]) {
    const s = store(v);
    let ran = 0;
    assert.deepEqual(readDb(s.file).read(() => { ran++; }), { ok: false, error: 'version' });
    assert.equal(ran, 0);
    s.w.close();
  }
  const s = store();
  const db = readDb(s.file);
  assert.equal(db.read(() => 1).ok, true);
  s.w.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`); // the app migrated while xaibo-mcp kept its handle
  let ran = 0;
  assert.deepEqual(db.read(() => { ran++; }), { ok: false, error: 'version' });
  assert.equal(ran, 0);
  db.close();
  s.w.close();
});

test('a throwing query rolls back; the next call succeeds', () => {
  const s = store();
  const db = readDb(s.file);
  assert.deepEqual(db.read(() => { throw new Error('synthetic'); }), { ok: false, error: 'failed' });
  assert.deepEqual(db.read((h) => h.isTransaction), { ok: true, value: true });
  assert.deepEqual(db.read(() => 'again'), { ok: true, value: 'again' });
  db.close();
  s.w.close();
});

test('missing, symlinked, directory or non-database files are "unavailable"', () => {
  const s = store();
  const dir = mkdtempSync(path.join(tmpdir(), 'xaibo-mcp-db-'));
  const link = path.join(dir, 'link.db');
  symlinkSync(s.file, link);
  const folder = path.join(dir, 'folder.db');
  mkdirSync(folder);
  for (const f of [path.join(dir, 'absent.db'), link, folder]) assert.deepEqual(readDb(f).read(() => 1), { ok: false, error: 'unavailable' }, f);
  s.w.close();
});
