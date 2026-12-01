-- XAIBO-PROD-635 (V1M-T04; plan v1-M, design .handoff/v1m-t04-design.md and its security review): the private worktree manifest.
-- A row is written (pending) in one durable transaction before git runs, so restart can reconcile a partial directory, ref and
-- worktree metadata. failed means git verifiably wrote nothing, so its path and branch keys are free again; partial keeps them.
-- Rows are never deleted; identity is write-once (BEFORE INSERT triggers also stop INSERT OR REPLACE).
CREATE TABLE mission_worktrees (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  repo_key TEXT NOT NULL,
  root TEXT NOT NULL,
  path TEXT NOT NULL,
  path_key TEXT NOT NULL,
  branch TEXT NOT NULL,
  branch_key TEXT NOT NULL,
  base TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'created', 'failed', 'partial', 'removing', 'removed')),
  head TEXT,
  reason TEXT CHECK (length(reason) <= 64),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (run_id, task_id) REFERENCES mission_tasks(run_id, task_id)
);
CREATE UNIQUE INDEX mission_worktrees_path ON mission_worktrees (path_key) WHERE state NOT IN ('failed', 'removed');
CREATE UNIQUE INDEX mission_worktrees_branch ON mission_worktrees (repo_key, branch_key) WHERE state NOT IN ('failed', 'removed');
CREATE INDEX mission_worktrees_run ON mission_worktrees (run_id);
CREATE TRIGGER mission_worktrees_no_replace BEFORE INSERT ON mission_worktrees WHEN EXISTS (SELECT 1 FROM mission_worktrees WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'mission worktrees cannot be replaced'); END;
CREATE TRIGGER mission_worktrees_no_delete BEFORE DELETE ON mission_worktrees BEGIN SELECT RAISE(ABORT, 'mission worktrees cannot be deleted'); END;
CREATE TRIGGER mission_worktrees_identity_once BEFORE UPDATE OF id, run_id, task_id, repo_key, root, path, path_key, branch, branch_key, base, created_at ON mission_worktrees
  WHEN NEW.id IS NOT OLD.id OR NEW.run_id IS NOT OLD.run_id OR NEW.task_id IS NOT OLD.task_id OR NEW.repo_key IS NOT OLD.repo_key
    OR NEW.root IS NOT OLD.root OR NEW.path IS NOT OLD.path OR NEW.path_key IS NOT OLD.path_key OR NEW.branch IS NOT OLD.branch
    OR NEW.branch_key IS NOT OLD.branch_key OR NEW.base IS NOT OLD.base OR NEW.created_at IS NOT OLD.created_at
  BEGIN SELECT RAISE(ABORT, 'mission worktree identity is write-once'); END;
