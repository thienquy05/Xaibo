// V1C-T05 (record C r4): a migrated synthetic store and grant for the MCP tool tests. Synthetic data only.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { readDb } from '../../../src/mcp/db.ts';
import type { Grant, Scope } from '../../../src/mcp/grants.ts';
import { mcpTools } from '../../../src/mcp/tools.ts';
import type { ToolResult } from '../../../src/mcp/envelope.ts';
import { openStore } from '../../../src/service/store/db.ts';

export const R1 = '/tmp/xaibo-fixture/r1/.git', R2 = '/tmp/xaibo-fixture/r2/.git';

// every store and reader a test opens, closed and removed by closeAll (each test file registers after(closeAll))
const opened: (() => void)[] = [];
export function closeAll(): void {
  for (const f of opened.splice(0).reverse()) { try { f(); } catch { /* already closed */ } }
}

/** prefix: V1C-T06 socket tests use a short one (the run/xaibo.sock path stays under the macOS sun_path limit). */
export async function mcpStore(prefix = 'xaibo-mcp-tools-') {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  const file = path.join(dir, 'xaibo.db');
  const { db } = await openStore({ file, backupDir: path.join(dir, 'backups') });
  opened.push(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  for (const [id, agent] of [['p1', 'claude'], ['p2', 'codex'], ['p3', 'claude']]) {
    db.prepare("INSERT INTO profiles (id, agent, root, origin) VALUES (?, ?, ?, 'default')").run(id, agent, `/tmp/xaibo-fixture/${id}`);
  }
  let seq = 0;
  const session = (o: { profile?: string; native?: string; cwd?: string | null; repo?: string | null; at?: number | null; title?: string | null; model?: string | null } = {}) => {
    const profile = o.profile ?? 'p1';
    const agent = profile === 'p2' ? 'codex' : 'claude';
    return Number(db.prepare(`INSERT INTO sessions (agent, profile_id, native_session_id, cwd, repo_key, worktree, last_activity, started_at, title, current_model)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(agent, profile, o.native ?? `n${++seq}`, o.cwd === undefined ? '/tmp/xaibo-fixture/r1' : o.cwd,
      o.repo === undefined ? R1 : o.repo, null, o.at === undefined ? 1_000_000 - seq : o.at, 1, o.title ?? null, o.model ?? null).lastInsertRowid);
  };
  let ev = 0;
  const event = (sid: number, content: string | null, o: { kind?: string; role?: string; source?: string; sqlContent?: string } = {}) => {
    const sql = `INSERT INTO events (session_id, schema_version, source, confidence, native_id, kind, role, source_seq, source_ts, received_ts, content)
      VALUES (?, 1, ?, 'confirmed', ?, ?, ?, ?, ?, 1, ${o.sqlContent ?? '?'})`;
    const args: (string | number | null)[] = [sid, o.source ?? 'transcript', `e${++ev}`, o.kind ?? 'message', o.role ?? 'user', ev, 1000 + ev];
    if (o.sqlContent === undefined) args.push(content);
    const id = Number(db.prepare(sql).run(...args).lastInsertRowid);
    if (content !== null && o.sqlContent === undefined) db.prepare('INSERT INTO event_fts (rowid, content) VALUES (?, ?)').run(id, content); // as the writer indexes
    return id;
  };
  const overlay = (sid: number, col: 'project_id' | 'trashed_at', v: number | null) => db.prepare(`INSERT INTO overlays (agent, profile_id, native_session_id, ${col})
    SELECT agent, profile_id, native_session_id, ? FROM sessions WHERE id = ? ON CONFLICT DO UPDATE SET ${col} = excluded.${col}`).run(v, sid);
  const suppress = (sid: number) => db.prepare(`INSERT INTO suppressions (agent, profile_id, native_session_id, reason, at)
    SELECT agent, profile_id, native_session_id, 'manual', 1 FROM sessions WHERE id = ?`).run(sid);
  const project = (name: string) => {
    const id = Number(db.prepare('INSERT INTO projects (name, created_at) VALUES (?, 1)').run(name).lastInsertRowid);
    return { id, uid: String(Object.values(db.prepare('SELECT uid FROM projects WHERE id = ?').get(id) ?? {})[0]) };
  };
  return { dir, file, db, session, event, overlay, suppress, project };
}

export const scopeOf = (projects: Scope['projects'], profiles: Scope['profiles'] = [{ agent: 'claude', profile: 'p1' }, { agent: 'codex', profile: 'p2' }]): Scope => ({ profiles, projects });
export const grantOf = (sessions: Scope | null, usage: string[] = []): Grant => ({ id: '00000000-0000-4000-8000-000000000051', client: { agent: 'claude', profile: 'p1' },
  credential: 'A'.repeat(43), revision: 1, created_at: 1, sessions, usage, control: false });

export function toolsOn(file: string, grant: Grant | null) {
  const db = readDb(file);
  opened.push(() => db.close());
  const t = mcpTools({ db, grant: () => grant });
  const call = (name: string, args: Record<string, unknown> = {}) => {
    const r = t.call(name, args) as ToolResult;
    const text = r.content[0]!.text;
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* a fixed error string */ }
    return { r, text, json, bytes: Buffer.byteLength(JSON.stringify(r)) };
  };
  return { call, close: () => db.close() };
}

export const refsOf = (json: Record<string, unknown> | null) => ((json?.items ?? []) as { ref: string }[]).map((i) => i.ref);
export type Store = Awaited<ReturnType<typeof mcpStore>>;
export type { DatabaseSync };
