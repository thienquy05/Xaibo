// V1C-T03 (XAIBO-PROD-751; plan V1C-T03 record A "Database (H)", D-C-03; security review 2026-12-08 #7-#9): the xaibo-mcp read
// handle on <dataDir>/xaibo.db. Opened read-only (query_only, untrusted schema off, temp in memory) only when the path is a regular
// file of this user (never a symlink); every call is one read transaction whose first statement checks user_version against the
// schema this build was made for (strict equality: a newer or older store runs no query), always rolled back, never held across an
// await. The only file side effect is SQLite's own -shm for a WAL store.
import { lstatSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/** The newest bundled migration (test/unit/mcp/db.test.ts keeps it equal to src/service/store/migrations). */
export const SCHEMA_VERSION = 44;

export type ReadResult<T> = { ok: true; value: T } | { ok: false; error: 'unavailable' | 'version' | 'failed' };
export interface ReadDb {
  read<T>(fn: (db: DatabaseSync) => T): ReadResult<T>;
  close(): void;
}

function open(file: string): DatabaseSync | null {
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.uid !== process.getuid?.()) return null;
    const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY');
    return db;
  } catch {
    return null;
  }
}

export function readDb(file: string): ReadDb {
  let db: DatabaseSync | null = null;
  return {
    read(fn) {
      db ??= open(file);
      if (!db) return { ok: false, error: 'unavailable' };
      try {
        db.exec('BEGIN');
        const v = Object.values(db.prepare('PRAGMA user_version').get() ?? {})[0];
        if (v !== SCHEMA_VERSION) return { ok: false, error: 'version' };
        return { ok: true, value: fn(db) };
      } catch {
        return { ok: false, error: 'failed' };
      } finally {
        try { if (db.isTransaction) db.exec('ROLLBACK'); } catch { /* the outcome above stands */ }
      }
    },
    close() { db?.close(); db = null; },
  };
}
