-- XAIBO-PROD-702/703 (V1A-T09/T10; design .handoff/v1a-t09-t10-design.md and its security review): interactive (launch) worktrees.
-- The mission manifest has a foreign key to mission tasks, so an owner's own worktree gets its own manifest: the same identity
-- columns, states, edges, partial unique keys and write-once triggers, journaled (pending) before git runs; command_id makes a
-- replayed create a no-op. removal_id is the single-use removal confirmation. Copy rows journal each ignored-file copy or link
-- (intended before it is made); they and the recorded launches are pruned once the worktree is removed (review L6). Reasons are
-- codes only (review M9).
CREATE TABLE launch_worktrees (
  id TEXT PRIMARY KEY,
  command_id TEXT NOT NULL UNIQUE,
  repo_key TEXT NOT NULL,
  repo_top TEXT NOT NULL,
  root TEXT NOT NULL,
  path TEXT NOT NULL,
  path_key TEXT NOT NULL,
  branch TEXT NOT NULL,
  branch_key TEXT NOT NULL,
  base TEXT NOT NULL,
  digest TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'created', 'failed', 'partial', 'removing', 'removed')),
  head TEXT,
  reason TEXT CHECK (reason GLOB '[a-z]*' AND length(reason) <= 64),
  removal_id TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX launch_worktrees_path ON launch_worktrees (path_key) WHERE state NOT IN ('failed', 'removed');
CREATE UNIQUE INDEX launch_worktrees_branch ON launch_worktrees (repo_key, branch_key) WHERE state NOT IN ('failed', 'removed');
CREATE TRIGGER launch_worktrees_no_replace BEFORE INSERT ON launch_worktrees WHEN EXISTS (SELECT 1 FROM launch_worktrees WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'launch worktrees cannot be replaced'); END;
CREATE TRIGGER launch_worktrees_no_delete BEFORE DELETE ON launch_worktrees BEGIN SELECT RAISE(ABORT, 'launch worktrees cannot be deleted'); END;
CREATE TRIGGER launch_worktrees_identity_once BEFORE UPDATE OF id, command_id, repo_key, repo_top, root, path, path_key, branch, branch_key, base, digest, created_at ON launch_worktrees
  WHEN NEW.id IS NOT OLD.id OR NEW.command_id IS NOT OLD.command_id OR NEW.repo_key IS NOT OLD.repo_key OR NEW.repo_top IS NOT OLD.repo_top
    OR NEW.root IS NOT OLD.root OR NEW.path IS NOT OLD.path OR NEW.path_key IS NOT OLD.path_key OR NEW.branch IS NOT OLD.branch
    OR NEW.branch_key IS NOT OLD.branch_key OR NEW.base IS NOT OLD.base OR NEW.digest IS NOT OLD.digest OR NEW.created_at IS NOT OLD.created_at
  BEGIN SELECT RAISE(ABORT, 'launch worktree identity is write-once'); END;
CREATE TABLE launch_worktree_copies (
  worktree_id TEXT NOT NULL REFERENCES launch_worktrees(id),
  seq INTEGER NOT NULL,
  rel TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'dir', 'link')),
  policy TEXT NOT NULL CHECK (policy IN ('clone-or-copy', 'clone', 'copy', 'hardlink', 'symlink')),
  state TEXT NOT NULL CHECK (state IN ('intended', 'done', 'skipped', 'failed', 'uncertain')),
  reason TEXT CHECK (reason GLOB '[a-z]*' AND length(reason) <= 64),
  fallback TEXT CHECK (fallback IN ('copy')),
  bytes INTEGER NOT NULL DEFAULT 0,
  src_dev TEXT,
  src_ino TEXT,
  dst_ino TEXT,
  dst_size TEXT,
  dst_mtime_ns TEXT,
  dst_ctime_ns TEXT,
  PRIMARY KEY (worktree_id, seq)
);
CREATE TABLE launch_worktree_launches (
  worktree_id TEXT NOT NULL REFERENCES launch_worktrees(id),
  key TEXT NOT NULL,
  native_id TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY (worktree_id, key)
);
