-- XAIBO-PROD-647 (V1M-T15b; D-M-12 and the T15b design review H1): the per-launch binding digest (bindLaunch over worktree, session,
-- attempt, contract line, executable, settings and prompt), written once beside the granted contract line digest: for an attempt by
-- bindAttempt while it is still an intent, for a review at its intent. A launch refuses any other binding.
ALTER TABLE mission_attempts ADD COLUMN binding_digest TEXT CHECK (binding_digest IS NULL OR length(binding_digest) = 64);
CREATE TRIGGER mission_attempts_binding_once BEFORE UPDATE OF binding_digest ON mission_attempts
  WHEN OLD.binding_digest IS NOT NULL OR OLD.state != 'intent' BEGIN SELECT RAISE(ABORT, 'an attempt binding is written once, before launch'); END;
ALTER TABLE mission_reviews ADD COLUMN binding_digest TEXT CHECK (binding_digest IS NULL OR length(binding_digest) = 64);
CREATE TRIGGER mission_reviews_binding_once BEFORE UPDATE OF binding_digest ON mission_reviews
  WHEN NEW.binding_digest IS NOT OLD.binding_digest BEGIN SELECT RAISE(ABORT, 'a review binding is write-once'); END;
ALTER TABLE mission_candidate_reviews ADD COLUMN binding_digest TEXT CHECK (binding_digest IS NULL OR length(binding_digest) = 64);
CREATE TRIGGER mission_candidate_reviews_binding_once BEFORE UPDATE OF binding_digest ON mission_candidate_reviews
  WHEN NEW.binding_digest IS NOT OLD.binding_digest BEGIN SELECT RAISE(ABORT, 'a review binding is write-once'); END;
