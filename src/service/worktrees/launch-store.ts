// XAIBO-PROD-702/703 (V1A-T09/T10; design .handoff/v1a-t09-t10-design.md and its security review): the store of the owner's
// interactive (launch) worktrees, migration 041. Every write is one writer transaction. record journals the pending row before git
// runs and is idempotent by command id (a replay is reported duplicate and never runs git again, as mission M1); it refuses a path or
// branch key an open mission worktree holds (review L1). States and edges are the mission manifest's. ownerRemove enters removing
// once per removal id. Copy rows are written intended before the entries are made and settled after each batch; restart turns
// intended into uncertain. Launches into a worktree are recorded durably (review H1). Copy rows and launches are pruned once the
// worktree is removed (review L6). Refusals are results, never throws.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { WORKTREE_POLICIES } from '../../shared/ipc.ts';
import type { Writer } from '../store/writer.ts';
import { WT_EDGES, type WorktreeState } from '../missions/journal.ts';

export interface LaunchWorktreeRow { id: string; repo_key: string; repo_top: string; root: string; path: string; branch: string; base: string; state: WorktreeState; head: string | null; reason: string | null }
export type CopyKind = 'file' | 'dir' | 'link';
export type Policy = (typeof WORKTREE_POLICIES)[number];
export type CopyState = 'intended' | 'done' | 'skipped' | 'failed' | 'uncertain';
export interface CopyRow { seq: number; rel: string; kind: CopyKind; policy: Policy; state: CopyState; reason: string | null; fallback: 'copy' | null; bytes: number;
  srcDev: bigint | null; srcIno: bigint | null; dstIno: bigint | null; dstSize: bigint | null; dstMtimeNs: bigint | null; dstCtimeNs: bigint | null }
export interface CopyOutcome { state: Exclude<CopyState, 'intended' | 'uncertain'>; reason?: string; fallback?: 'copy'; dst?: { ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint } }
export type StoreResult<T> = { ok: true; value: T; duplicate?: true } | { ok: false; code: string };

const SELECT = 'SELECT id, repo_key, repo_top, root, path, branch, base, state, head, reason FROM launch_worktrees';
const OPEN = "('pending', 'partial', 'created', 'removing')";
const big = (x: unknown) => (typeof x === 'string' ? BigInt(x) : null);
const str = (x: bigint | undefined) => (x === undefined ? null : x.toString());

export function createLaunchWorktreeStore(o: { db: DatabaseSync; writer: Writer; readOnly?: boolean; now?: () => number; newId?: () => string }) {
  const { db, writer } = o;
  const now = o.now ?? Date.now, newId = o.newId ?? randomUUID;
  /** One writer transaction; a refusal or a storage error is a code. */
  const tx = <T>(fn: (d: DatabaseSync) => T | { refused: string }): StoreResult<T> => {
    if (o.readOnly) return { ok: false, code: 'unavailable' };
    try {
      const r = writer.transact(fn);
      return r && typeof r === 'object' && 'refused' in r ? { ok: false, code: r.refused } : { ok: true, value: r as T };
    } catch (e) { return { ok: false, code: /UNIQUE/.test(String((e as Error).message)) ? 'conflict' : 'failed' }; }
  };
  const read = <T>(fn: () => T, fallback: T): T => { try { return fn(); } catch { return fallback; } };
  return {
    record(c: { commandId: string; repoKey: string; repoTop: string; root: string; path: string; pathKey: string; branch: string; branchKey: string; base: string; digest: string }): StoreResult<string> {
      let duplicate = false;
      const r = tx((d) => {
        const prior = d.prepare('SELECT id, digest FROM launch_worktrees WHERE command_id = ?').get(c.commandId) as { id: string; digest: string } | undefined;
        if (prior) { duplicate = true; return prior.id; }
        // review L1: a mission worktree that holds this path or branch key (the unique indexes are per table)
        if (d.prepare(`SELECT 1 FROM mission_worktrees WHERE state IN ${OPEN} AND (path_key = ? OR (repo_key = ? AND branch_key = ?))`).get(c.pathKey, c.repoKey, c.branchKey)) return { refused: 'conflict' };
        const id = newId(), t = now();
        d.prepare(`INSERT INTO launch_worktrees (id, command_id, repo_key, repo_top, root, path, path_key, branch, branch_key, base, digest, state, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`).run(id, c.commandId, c.repoKey, c.repoTop, c.root, c.path, c.pathKey, c.branch, c.branchKey, c.base, c.digest, t, t);
        return id;
      });
      return r.ok && duplicate ? { ...r, duplicate: true } : r;
    },
    /** Service-observed outcomes; removing is entered only through ownerRemove. */
    transition(c: { worktreeId: string; to: WorktreeState; head?: string; reason?: string }): StoreResult<WorktreeState> {
      return tx((d) => {
        const w = d.prepare('SELECT state FROM launch_worktrees WHERE id = ?').get(c.worktreeId) as { state: WorktreeState } | undefined;
        if (!w) return { refused: 'not-found' };
        if (!WT_EDGES.has(`${w.state}>${c.to}`)) return { refused: 'invalid' };
        d.prepare('UPDATE launch_worktrees SET state = ?, head = coalesce(?, head), reason = ?, updated_at = ? WHERE id = ?').run(c.to, c.head ?? null, c.to === 'created' || c.to === 'removed' ? null : c.reason ?? null, now(), c.worktreeId);
        return c.to;
      });
    },
    /** The owner's confirmed removal: created or partial -> removing, once per removal id. */
    ownerRemove(c: { worktreeId: string; removalId: string }): StoreResult<'removing'> {
      return tx((d) => {
        const w = d.prepare('SELECT state FROM launch_worktrees WHERE id = ?').get(c.worktreeId) as { state: WorktreeState } | undefined;
        if (!w) return { refused: 'not-found' };
        if (w.state !== 'created' && w.state !== 'partial') return { refused: 'invalid' };
        d.prepare("UPDATE launch_worktrees SET state = 'removing', removal_id = ?, updated_at = ? WHERE id = ?").run(c.removalId, now(), c.worktreeId);
        return 'removing' as const;
      });
    },
    get: (id: string): LaunchWorktreeRow | null => read(() => (db.prepare(`${SELECT} WHERE id = ?`).get(id) as unknown as LaunchWorktreeRow | undefined) ?? null, null),
    /** Rows a restart reconciles and launch checks read (never failed or removed ones). */
    open: (): LaunchWorktreeRow[] => read(() => db.prepare(`${SELECT} WHERE state IN ${OPEN} ORDER BY created_at, rowid`).all() as unknown as LaunchWorktreeRow[], []),
    /** Review L-6: the same rows, or null when the store cannot be read (a launch is then refused, never acknowledged unrecorded).
     *  GA-6 R-S4: a store below schema 041 (no launch_worktrees table, read-only) has no worktrees. */
    openChecked: (): LaunchWorktreeRow[] | null => {
      try { return db.prepare(`${SELECT} WHERE state IN ${OPEN} ORDER BY created_at, rowid`).all() as unknown as LaunchWorktreeRow[]; }
      catch (e) { return /no such table: launch_worktrees\b/.test(String((e as Error).message)) ? [] : null; }
    },
    /** The newest 200 rows that are not removed. */
    list: (): LaunchWorktreeRow[] => read(() => db.prepare(`${SELECT} WHERE state != 'removed' ORDER BY created_at DESC, rowid DESC LIMIT 200`).all() as unknown as LaunchWorktreeRow[], []),

    /** Intended rows of one batch, written before any of its entries is made. */
    intend(worktreeId: string, rows: { seq: number; rel: string; kind: CopyKind; policy: Policy; bytes: number; srcDev: bigint; srcIno: bigint }[]): StoreResult<number> {
      return tx((d) => {
        const ins = d.prepare("INSERT INTO launch_worktree_copies (worktree_id, seq, rel, kind, policy, state, bytes, src_dev, src_ino) VALUES (?, ?, ?, ?, ?, 'intended', ?, ?, ?)");
        for (const r of rows) ins.run(worktreeId, r.seq, r.rel, r.kind, r.policy, r.bytes, r.srcDev.toString(), r.srcIno.toString());
        return rows.length;
      });
    },
    /** The outcomes of one batch. */
    settle(worktreeId: string, out: { seq: number; outcome: CopyOutcome }[]): StoreResult<number> {
      return tx((d) => {
        const up = d.prepare('UPDATE launch_worktree_copies SET state = ?, reason = ?, fallback = ?, dst_ino = ?, dst_size = ?, dst_mtime_ns = ?, dst_ctime_ns = ? WHERE worktree_id = ? AND seq = ?');
        for (const { seq, outcome: x } of out) up.run(x.state, x.reason ?? null, x.fallback ?? null, str(x.dst?.ino), str(x.dst?.size), str(x.dst?.mtimeNs), str(x.dst?.ctimeNs), worktreeId, seq);
        return out.length;
      });
    },
    /** Restart: intended rows become uncertain (review L5: the caller re-checks them). */
    uncertainCopies(): StoreResult<number> { return tx((d) => Number(d.prepare("UPDATE launch_worktree_copies SET state = 'uncertain' WHERE state = 'intended'").run().changes)); },
    /** L5: an uncertain entry whose destination is absent was never made. */
    absent(worktreeId: string, seq: number): StoreResult<number> {
      return tx((d) => Number(d.prepare("UPDATE launch_worktree_copies SET state = 'skipped', reason = 'absent' WHERE worktree_id = ? AND seq = ? AND state = 'uncertain'").run(worktreeId, seq).changes));
    },
    copies: (worktreeId: string): CopyRow[] => read(() => (db.prepare(`SELECT seq, rel, kind, policy, state, reason, fallback, bytes, src_dev, src_ino, dst_ino, dst_size, dst_mtime_ns, dst_ctime_ns
      FROM launch_worktree_copies WHERE worktree_id = ? ORDER BY seq`).all(worktreeId) as Record<string, unknown>[]).map((r) => ({
      seq: r.seq as number, rel: r.rel as string, kind: r.kind as CopyKind, policy: r.policy as Policy, state: r.state as CopyState, reason: r.reason as string | null,
      fallback: r.fallback as 'copy' | null, bytes: r.bytes as number, srcDev: big(r.src_dev), srcIno: big(r.src_ino), dstIno: big(r.dst_ino), dstSize: big(r.dst_size),
      dstMtimeNs: big(r.dst_mtime_ns), dstCtimeNs: big(r.dst_ctime_ns) })), []),
    /** Review H1: a launch whose cwd is inside this worktree, recorded before Terminal or the embedded terminal opens. */
    recordLaunch(worktreeId: string, key: string, nativeId: string | null): StoreResult<string> {
      return tx((d) => { d.prepare('INSERT OR IGNORE INTO launch_worktree_launches (worktree_id, key, native_id, at) VALUES (?, ?, ?, ?)').run(worktreeId, key, nativeId, now()); return worktreeId; });
    },
    /** GA-3 d4: a launch main proved never spawned no longer holds its worktree. */
    forgetLaunch(key: string): StoreResult<number> {
      return tx((d) => Number(d.prepare('DELETE FROM launch_worktree_launches WHERE key = ?').run(key).changes));
    },
    launches: (worktreeId: string): { key: string; nativeId: string | null; at: number }[] =>
      read(() => db.prepare('SELECT key, native_id AS nativeId, at FROM launch_worktree_launches WHERE worktree_id = ? ORDER BY at').all(worktreeId) as { key: string; nativeId: string | null; at: number }[], [{ key: '', nativeId: null, at: 0 }]), // unreadable: one unknown launch (in use)
    /** Review L6: once removed, its copy rows and launches go. */
    prune(worktreeId: string): StoreResult<number> {
      return tx((d) => {
        const w = d.prepare('SELECT state FROM launch_worktrees WHERE id = ?').get(worktreeId) as { state: WorktreeState } | undefined;
        if (w?.state !== 'removed') return { refused: 'invalid' };
        d.prepare('DELETE FROM launch_worktree_launches WHERE worktree_id = ?').run(worktreeId);
        return Number(d.prepare('DELETE FROM launch_worktree_copies WHERE worktree_id = ?').run(worktreeId).changes);
      });
    },
  };
}
export type LaunchWorktreeStore = ReturnType<typeof createLaunchWorktreeStore>;
