-- XAIBO-PROD-643 (V1M-T12; design .handoff/v1m-t12-design.md v2): one active integration per repository (the repository-wide target
-- claim), its pinned target head, the deterministic chain of per-task commits (write-once steps), the candidate check and review bound
-- to the chain head and snapshot, and the local PR text digest. Ended integrations never change. No merge or publication state exists.
CREATE TABLE mission_integrations (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  repo_key TEXT NOT NULL,
  target TEXT NOT NULL CHECK (length(target) <= 200),
  target_head TEXT NOT NULL CHECK (length(target_head) IN (40, 64)),
  ref TEXT NOT NULL CHECK (length(ref) <= 256),
  state TEXT NOT NULL CHECK (state IN ('building', 'checked', 'reviewed', 'prepared', 'invalidated', 'failed')),
  chain_head TEXT NOT NULL CHECK (length(chain_head) IN (40, 64)),
  snapshot_digest TEXT,
  check_body TEXT CHECK (check_body IS NULL OR length(check_body) <= 4096),
  review_body TEXT CHECK (review_body IS NULL OR length(review_body) <= 4096),
  pr_digest TEXT,
  reason TEXT CHECK (reason IS NULL OR length(reason) <= 64),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX mission_integrations_active ON mission_integrations (repo_key) WHERE state IN ('building', 'checked', 'reviewed');
CREATE TRIGGER mission_integrations_final BEFORE UPDATE ON mission_integrations
  WHEN OLD.state IN ('prepared', 'invalidated', 'failed') BEGIN SELECT RAISE(ABORT, 'an ended integration never changes'); END;
CREATE TABLE mission_integration_steps (
  integration_id TEXT NOT NULL REFERENCES mission_integrations(id),
  seq INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  commit_id TEXT NOT NULL CHECK (length(commit_id) IN (40, 64)),
  parent TEXT NOT NULL CHECK (length(parent) IN (40, 64)),
  snapshot_digest TEXT NOT NULL,
  PRIMARY KEY (integration_id, seq),
  UNIQUE (integration_id, task_id)
);
CREATE TRIGGER mission_integration_steps_once BEFORE UPDATE ON mission_integration_steps
  BEGIN SELECT RAISE(ABORT, 'integration steps are write-once'); END;
-- code review L-10: nothing is deleted, and an integration's identity never changes
CREATE TRIGGER mission_integration_steps_kept BEFORE DELETE ON mission_integration_steps
  BEGIN SELECT RAISE(ABORT, 'integration steps are kept'); END;
CREATE TRIGGER mission_integrations_kept BEFORE DELETE ON mission_integrations
  BEGIN SELECT RAISE(ABORT, 'integrations are kept'); END;
CREATE TRIGGER mission_integrations_identity BEFORE UPDATE ON mission_integrations
  WHEN NEW.run_id IS NOT OLD.run_id OR NEW.repo_key IS NOT OLD.repo_key OR NEW.target IS NOT OLD.target OR NEW.target_head IS NOT OLD.target_head OR NEW.ref IS NOT OLD.ref
  BEGIN SELECT RAISE(ABORT, 'an integration identity never changes'); END;
