-- XAIBO-PROD-674 (V1M-T17f3; design .handoff/v1m-t17f3-design.md and its review): Q41 retention is scheduled. A run's retention age
-- grows by at most a day per pass, so a clock set ahead adds at most a day; a run expires only after 45 days of retention age and
-- 45 days after its end row. No run starts aged or expired; the age never decreases, never resets and grows only on an ended run.
ALTER TABLE mission_runs ADD COLUMN retention_aged_ms INTEGER;
CREATE TRIGGER mission_runs_retention_new BEFORE INSERT ON mission_runs
  WHEN NEW.retention_aged_ms IS NOT NULL OR NEW.expired_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'a new run has no retention age or expiry'); END;
CREATE TRIGGER mission_runs_retention_age BEFORE UPDATE OF retention_aged_ms ON mission_runs
  WHEN NEW.retention_aged_ms IS NOT OLD.retention_aged_ms AND (NEW.state NOT IN ('completed', 'failed', 'stopped') OR NEW.retention_aged_ms IS NULL
    OR NEW.retention_aged_ms < coalesce(OLD.retention_aged_ms, 0) OR NEW.retention_aged_ms - coalesce(OLD.retention_aged_ms, 0) > 86400000)
  BEGIN SELECT RAISE(ABORT, 'retention age grows by at most a day, only on an ended run'); END;
CREATE TRIGGER mission_runs_retention_expiry BEFORE UPDATE OF expired_at ON mission_runs
  WHEN NEW.expired_at IS NOT NULL AND OLD.expired_at IS NULL AND (NEW.state NOT IN ('completed', 'failed', 'stopped')
    OR NEW.retention_aged_ms IS NULL OR NEW.retention_aged_ms < 3888000000
    OR coalesce(NEW.expired_at - (SELECT max(at) FROM mission_journal WHERE run_id = NEW.id AND kind = 'run' AND to_state IN ('completed', 'failed', 'stopped')), -1) < 3888000000)
  BEGIN SELECT RAISE(ABORT, 'a run expires only after 45 days of retention age and 45 days after it ended'); END;
