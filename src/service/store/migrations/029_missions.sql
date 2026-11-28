-- XAIBO-PROD-632 (V1M-T01; plan v1-M, design .handoff/v1m-t01-design.md and its security review): private mission records.
-- Authority lives here, in the 0700 data dir, outside every worker-writable root. Run state, task state, attempt (native)
-- lifecycle, evidence validity and task publication are separate columns. Journal and snapshots are append-only/immutable,
-- evidence only invalidates, digests and attempt identity are write-once (BEFORE INSERT triggers also stop INSERT OR REPLACE).
CREATE TABLE missions (
  id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  repo_key TEXT NOT NULL,
  root TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE mission_runs (
  id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL REFERENCES missions(id),
  schema_version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('draft', 'approved', 'running', 'paused', 'stopping', 'stopped', 'completed', 'failed')),
  pause_reason TEXT CHECK (length(pause_reason) <= 256),
  inputs_digest TEXT,
  grant_digest TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE mission_tasks (
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'ready', 'claimed', 'running', 'awaiting-evidence', 'verified', 'parked', 'failed')),
  publication TEXT NOT NULL DEFAULT 'none' CHECK (publication IN ('none', 'prepared', 'unavailable')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, task_id)
);
CREATE TABLE mission_attempts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('intent', 'launched', 'ended', 'abandoned')),
  native TEXT CHECK (length(native) <= 64),
  principal TEXT NOT NULL,
  worktree TEXT NOT NULL,
  contract_digest TEXT NOT NULL,
  pid INTEGER,
  pid_start INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (run_id, task_id, n),
  FOREIGN KEY (run_id, task_id) REFERENCES mission_tasks(run_id, task_id)
);
CREATE TABLE mission_claims (
  id INTEGER PRIMARY KEY,
  repo_key TEXT NOT NULL,
  path TEXT NOT NULL,
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  released_at INTEGER,
  FOREIGN KEY (run_id, task_id) REFERENCES mission_tasks(run_id, task_id)
);
CREATE UNIQUE INDEX mission_claims_active ON mission_claims (repo_key, path) WHERE released_at IS NULL;
CREATE INDEX mission_claims_task ON mission_claims (run_id, task_id);
CREATE TABLE mission_evidence (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  attempt_id TEXT NOT NULL REFERENCES mission_attempts(id),
  kind TEXT NOT NULL CHECK (kind IN ('check', 'review', 'snapshot', 'ingest')),
  validity TEXT NOT NULL CHECK (validity IN ('valid', 'invalidated')),
  digest TEXT NOT NULL,
  body TEXT CHECK (length(body) <= 8192),
  created_at INTEGER NOT NULL,
  invalidated_at INTEGER
);
CREATE INDEX mission_evidence_attempt ON mission_evidence (attempt_id, kind);
CREATE TABLE mission_checkpoints (
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  seq INTEGER NOT NULL,
  digest TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('written', 'failed')),
  at INTEGER NOT NULL,
  PRIMARY KEY (run_id, seq)
);
CREATE TABLE mission_snapshots (
  digest TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('artifact', 'policy')),
  content BLOB NOT NULL CHECK (length(content) <= 1048576),
  created_at INTEGER NOT NULL
);
CREATE TABLE mission_journal (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  command_id TEXT NOT NULL UNIQUE,
  request_digest TEXT NOT NULL,
  approval_id TEXT UNIQUE,
  run_id TEXT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  subject TEXT NOT NULL,
  from_state TEXT,
  to_state TEXT,
  actor TEXT NOT NULL CHECK (actor IN ('owner', 'service', 'supervisor')),
  result TEXT CHECK (length(result) <= 1024),
  detail TEXT CHECK (length(detail) <= 4096)
);
CREATE INDEX mission_journal_run ON mission_journal (run_id, seq);
CREATE TRIGGER mission_journal_no_update BEFORE UPDATE ON mission_journal BEGIN SELECT RAISE(ABORT, 'mission journal is append-only'); END;
CREATE TRIGGER mission_journal_no_delete BEFORE DELETE ON mission_journal BEGIN SELECT RAISE(ABORT, 'mission journal is append-only'); END;
CREATE TRIGGER mission_journal_no_replace BEFORE INSERT ON mission_journal
  WHEN EXISTS (SELECT 1 FROM mission_journal WHERE command_id = NEW.command_id OR seq = NEW.seq OR approval_id = NEW.approval_id)
  BEGIN SELECT RAISE(ABORT, 'mission journal is append-only'); END;
CREATE TRIGGER mission_snapshots_no_update BEFORE UPDATE ON mission_snapshots BEGIN SELECT RAISE(ABORT, 'mission snapshots are immutable'); END;
CREATE TRIGGER mission_snapshots_no_delete BEFORE DELETE ON mission_snapshots BEGIN SELECT RAISE(ABORT, 'mission snapshots are immutable'); END;
CREATE TRIGGER mission_snapshots_no_replace BEFORE INSERT ON mission_snapshots
  WHEN EXISTS (SELECT 1 FROM mission_snapshots WHERE digest = NEW.digest)
  BEGIN SELECT RAISE(ABORT, 'mission snapshots are immutable'); END;
CREATE TRIGGER mission_evidence_no_replace BEFORE INSERT ON mission_evidence
  WHEN EXISTS (SELECT 1 FROM mission_evidence WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'mission evidence is write-once'); END;
CREATE TRIGGER mission_evidence_no_delete BEFORE DELETE ON mission_evidence BEGIN SELECT RAISE(ABORT, 'mission evidence is write-once'); END;
CREATE TRIGGER mission_evidence_only_invalidate BEFORE UPDATE ON mission_evidence
  WHEN NOT (OLD.validity = 'valid' AND NEW.validity = 'invalidated' AND OLD.invalidated_at IS NULL AND NEW.invalidated_at IS NOT NULL
    AND NEW.id = OLD.id AND NEW.run_id = OLD.run_id AND NEW.attempt_id = OLD.attempt_id AND NEW.kind = OLD.kind
    AND NEW.digest = OLD.digest AND NEW.body IS OLD.body AND NEW.created_at = OLD.created_at)
  BEGIN SELECT RAISE(ABORT, 'mission evidence only invalidates'); END;
CREATE TRIGGER missions_no_replace BEFORE INSERT ON missions WHEN EXISTS (SELECT 1 FROM missions WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'missions are write-once'); END;
CREATE TRIGGER missions_no_update BEFORE UPDATE ON missions BEGIN SELECT RAISE(ABORT, 'missions are write-once'); END;
CREATE TRIGGER missions_no_delete BEFORE DELETE ON missions BEGIN SELECT RAISE(ABORT, 'missions are write-once'); END;
CREATE TRIGGER mission_runs_no_replace BEFORE INSERT ON mission_runs WHEN EXISTS (SELECT 1 FROM mission_runs WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'mission runs cannot be replaced'); END;
CREATE TRIGGER mission_runs_no_delete BEFORE DELETE ON mission_runs BEGIN SELECT RAISE(ABORT, 'mission runs cannot be deleted'); END;
CREATE TRIGGER mission_attempts_no_replace BEFORE INSERT ON mission_attempts WHEN EXISTS (SELECT 1 FROM mission_attempts WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'mission attempts cannot be replaced'); END;
CREATE TRIGGER mission_attempts_no_delete BEFORE DELETE ON mission_attempts BEGIN SELECT RAISE(ABORT, 'mission attempts cannot be deleted'); END;
CREATE TRIGGER mission_runs_digests_once BEFORE UPDATE OF inputs_digest, grant_digest, mission_id, created_at ON mission_runs
  WHEN (OLD.inputs_digest IS NOT NULL AND NEW.inputs_digest IS NOT OLD.inputs_digest)
    OR (OLD.grant_digest IS NOT NULL AND NEW.grant_digest IS NOT OLD.grant_digest)
    OR NEW.mission_id IS NOT OLD.mission_id OR NEW.created_at IS NOT OLD.created_at
  BEGIN SELECT RAISE(ABORT, 'mission run digests are write-once'); END;
CREATE TRIGGER mission_attempts_identity_once BEFORE UPDATE OF id, run_id, task_id, n, principal, worktree, contract_digest, pid, pid_start ON mission_attempts
  WHEN NEW.id IS NOT OLD.id OR NEW.run_id IS NOT OLD.run_id OR NEW.task_id IS NOT OLD.task_id OR NEW.n IS NOT OLD.n
    OR NEW.principal IS NOT OLD.principal OR NEW.worktree IS NOT OLD.worktree OR NEW.contract_digest IS NOT OLD.contract_digest
    OR (OLD.pid IS NOT NULL AND NEW.pid IS NOT OLD.pid) OR (OLD.pid_start IS NOT NULL AND NEW.pid_start IS NOT OLD.pid_start)
  BEGIN SELECT RAISE(ABORT, 'mission attempt identity is write-once'); END;
