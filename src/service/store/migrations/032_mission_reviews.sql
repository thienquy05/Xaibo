-- XAIBO-PROD-640 (V1M-T08; design .handoff/v1m-t08-design.md, review H3/M3/L4): a fresh review is a journaled launch of its own,
-- with identities from the store, one verdict per (attempt, snapshot) unless abandoned, and adverse verdicts kept here (never as evidence).
CREATE TABLE mission_reviews (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL REFERENCES mission_attempts(id),
  principal TEXT NOT NULL,
  session TEXT NOT NULL,
  contract_digest TEXT NOT NULL,
  snapshot_digest TEXT NOT NULL,
  prompt_sha TEXT NOT NULL,
  diff_sha TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('intent', 'launched', 'ended', 'abandoned')),
  verdict TEXT CHECK (verdict IN ('approve', 'changes', 'escalate')),
  findings_digest TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX mission_reviews_once ON mission_reviews (attempt_id, snapshot_digest) WHERE state != 'abandoned';
CREATE INDEX mission_reviews_task ON mission_reviews (run_id, task_id);
CREATE TRIGGER mission_reviews_no_delete BEFORE DELETE ON mission_reviews BEGIN SELECT RAISE(ABORT, 'mission reviews cannot be deleted'); END;
CREATE TRIGGER mission_reviews_identity_once BEFORE UPDATE OF id, run_id, task_id, attempt_id, principal, session, contract_digest, snapshot_digest, prompt_sha, diff_sha ON mission_reviews
  BEGIN SELECT RAISE(ABORT, 'mission review identity is write-once'); END;
