-- XAIBO-PROD-640 (V1M-T08 code review M-1/M-3): the session an attempt was launched with is its own write-once column (native keeps
-- the native result); a reviewer session is never reused.
ALTER TABLE mission_attempts ADD COLUMN session TEXT CHECK (session IS NULL OR length(session) <= 64);
CREATE TRIGGER mission_attempts_session_once BEFORE UPDATE OF session ON mission_attempts
  WHEN OLD.session IS NOT NULL AND NEW.session IS NOT OLD.session
  BEGIN SELECT RAISE(ABORT, 'mission attempt session is write-once'); END;
CREATE UNIQUE INDEX mission_reviews_session ON mission_reviews (session);
