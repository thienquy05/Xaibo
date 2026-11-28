-- XAIBO-PROD-641 (V1M-T10; design .handoff/v1m-t10-design.md and its security review): one write-once usage row per launch that
-- really launched (attempt with a pid, review with launched_at), recorded after it exited; the agent of every attempt and review,
-- write-once, so the store recomputes family (unknown = same); review rows: a verdict exactly when ended, and ended or abandoned
-- rows never change; an attempt session is unique.
CREATE TABLE mission_usage (
  launch_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  launch_kind TEXT NOT NULL CHECK (launch_kind IN ('attempt', 'review')),
  tokens TEXT NOT NULL CHECK (length(tokens) <= 512),
  token_coverage TEXT NOT NULL CHECK (token_coverage IN ('full', 'partial', 'unavailable')),
  amount_usd REAL CHECK (amount_usd IS NULL OR amount_usd >= 0),
  basis TEXT NOT NULL CHECK (basis IN ('agent_reported', 'token_table')),
  coverage TEXT NOT NULL CHECK (coverage IN ('full', 'partial', 'unavailable')),
  gaps TEXT NOT NULL CHECK (length(gaps) <= 1024),
  messages INTEGER NOT NULL CHECK (messages >= 0),
  price_revision_id INTEGER,
  exit_code INTEGER,
  exit_signal TEXT CHECK (exit_signal IS NULL OR length(exit_signal) <= 32),
  recorded_at INTEGER NOT NULL,
  CHECK ((coverage = 'unavailable') = (amount_usd IS NULL))
);
CREATE INDEX mission_usage_run ON mission_usage (run_id);
CREATE TRIGGER mission_usage_once BEFORE UPDATE ON mission_usage
  BEGIN SELECT RAISE(ABORT, 'mission usage is write-once'); END;
CREATE TRIGGER mission_usage_kept BEFORE DELETE ON mission_usage
  BEGIN SELECT RAISE(ABORT, 'mission usage cannot be deleted'); END;
ALTER TABLE mission_attempts ADD COLUMN agent TEXT CHECK (agent IS NULL OR length(agent) <= 64);
CREATE TRIGGER mission_attempts_agent_once BEFORE UPDATE OF agent ON mission_attempts
  WHEN NEW.agent IS NOT OLD.agent BEGIN SELECT RAISE(ABORT, 'mission attempt agent is write-once'); END;
CREATE UNIQUE INDEX mission_attempts_session ON mission_attempts (session) WHERE session IS NOT NULL;
ALTER TABLE mission_reviews ADD COLUMN agent TEXT CHECK (agent IS NULL OR length(agent) <= 64);
ALTER TABLE mission_reviews ADD COLUMN launched_at INTEGER;
CREATE TRIGGER mission_reviews_verdict_insert BEFORE INSERT ON mission_reviews
  WHEN (NEW.state = 'ended') <> (NEW.verdict IS NOT NULL) BEGIN SELECT RAISE(ABORT, 'a review has a verdict exactly when ended'); END;
CREATE TRIGGER mission_reviews_verdict_update BEFORE UPDATE ON mission_reviews
  WHEN (NEW.state = 'ended') <> (NEW.verdict IS NOT NULL) BEGIN SELECT RAISE(ABORT, 'a review has a verdict exactly when ended'); END;
CREATE TRIGGER mission_reviews_final BEFORE UPDATE ON mission_reviews
  WHEN OLD.state IN ('ended', 'abandoned') BEGIN SELECT RAISE(ABORT, 'an ended or abandoned review never changes'); END;
CREATE TRIGGER mission_reviews_fixed BEFORE UPDATE ON mission_reviews
  WHEN NEW.agent IS NOT OLD.agent OR (OLD.launched_at IS NOT NULL AND NEW.launched_at IS NOT OLD.launched_at)
  BEGIN SELECT RAISE(ABORT, 'review agent and launch time are write-once'); END;
