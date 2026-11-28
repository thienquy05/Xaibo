-- XAIBO-PROD-645 (V1M-T14; design .handoff/v1m-t14-design.md v2 and its security review): persisted ownership of the repo report and
-- decisions files (intent before every write, so a restart still recognizes its own file), and Q41 retention: a run expires 45 days after
-- it ended; only then may private evidence and integration check/review bodies be purged, and an expired run takes no new evidence or review.
CREATE TABLE mission_artifact_writes (
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  artifact TEXT NOT NULL CHECK (artifact IN ('report.md', 'decisions.md')),
  seq INTEGER NOT NULL,
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  outcome TEXT NOT NULL CHECK (outcome IN ('intent', 'written', 'failed', 'edited', 'removed')),
  at INTEGER NOT NULL,
  PRIMARY KEY (run_id, artifact, seq)
);
CREATE TRIGGER mission_artifact_writes_once BEFORE UPDATE ON mission_artifact_writes BEGIN SELECT RAISE(ABORT, 'artifact writes are write-once'); END;
CREATE TRIGGER mission_artifact_writes_kept BEFORE DELETE ON mission_artifact_writes BEGIN SELECT RAISE(ABORT, 'artifact writes are kept'); END;
CREATE TRIGGER mission_artifact_writes_no_replace BEFORE INSERT ON mission_artifact_writes
  WHEN EXISTS (SELECT 1 FROM mission_artifact_writes WHERE run_id = NEW.run_id AND artifact = NEW.artifact AND seq = NEW.seq)
  BEGIN SELECT RAISE(ABORT, 'artifact writes are write-once'); END;
ALTER TABLE mission_runs ADD COLUMN expired_at INTEGER;
CREATE TRIGGER mission_runs_expired_once BEFORE UPDATE OF expired_at ON mission_runs
  WHEN OLD.expired_at IS NOT NULL AND NEW.expired_at IS NOT OLD.expired_at BEGIN SELECT RAISE(ABORT, 'a run expires once'); END;
DROP TRIGGER mission_evidence_only_invalidate;
CREATE TRIGGER mission_evidence_only_invalidate BEFORE UPDATE ON mission_evidence
  WHEN NOT (
    (OLD.validity = 'valid' AND NEW.validity = 'invalidated' AND OLD.invalidated_at IS NULL AND NEW.invalidated_at IS NOT NULL
      AND NEW.id = OLD.id AND NEW.run_id = OLD.run_id AND NEW.attempt_id = OLD.attempt_id AND NEW.kind = OLD.kind
      AND NEW.digest = OLD.digest AND NEW.body IS OLD.body AND NEW.created_at = OLD.created_at)
    OR (EXISTS (SELECT 1 FROM mission_runs WHERE id = OLD.run_id AND expired_at IS NOT NULL) AND NEW.body IS NULL AND NEW.validity = 'invalidated'
      AND NEW.invalidated_at IS NOT NULL AND (OLD.invalidated_at IS NULL OR NEW.invalidated_at = OLD.invalidated_at)
      AND NEW.id = OLD.id AND NEW.run_id = OLD.run_id AND NEW.attempt_id = OLD.attempt_id AND NEW.kind = OLD.kind
      AND NEW.digest = OLD.digest AND NEW.created_at = OLD.created_at))
  BEGIN SELECT RAISE(ABORT, 'mission evidence only invalidates'); END;
CREATE TRIGGER mission_evidence_expired_run BEFORE INSERT ON mission_evidence
  WHEN EXISTS (SELECT 1 FROM mission_runs WHERE id = NEW.run_id AND expired_at IS NOT NULL) BEGIN SELECT RAISE(ABORT, 'the run has expired'); END;
CREATE TRIGGER mission_reviews_expired_run BEFORE INSERT ON mission_reviews
  WHEN EXISTS (SELECT 1 FROM mission_runs WHERE id = NEW.run_id AND expired_at IS NOT NULL) BEGIN SELECT RAISE(ABORT, 'the run has expired'); END;
DROP TRIGGER mission_integrations_final;
CREATE TRIGGER mission_integrations_final BEFORE UPDATE ON mission_integrations
  WHEN OLD.state IN ('prepared', 'invalidated', 'failed') AND NOT (
    EXISTS (SELECT 1 FROM mission_runs WHERE id = OLD.run_id AND expired_at IS NOT NULL) AND NEW.check_body IS NULL AND NEW.review_body IS NULL
      AND NEW.id = OLD.id AND NEW.created_at = OLD.created_at AND NEW.updated_at = OLD.updated_at
      AND NEW.state = OLD.state AND NEW.chain_head = OLD.chain_head AND NEW.snapshot_digest IS OLD.snapshot_digest AND NEW.pr_digest IS OLD.pr_digest
      AND NEW.reason IS OLD.reason)
  BEGIN SELECT RAISE(ABORT, 'an ended integration never changes'); END;
