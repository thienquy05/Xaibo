-- XAIBO-PROD-637 (V1M-T06; design .handoff/v1m-t06-design.md, review H4): the attempt's exact write scope (base, worktree, claim
-- keys, write paths) is persisted with the launch intent and never changes afterwards.
ALTER TABLE mission_attempts ADD COLUMN scope TEXT CHECK (scope IS NULL OR length(scope) <= 65536);
CREATE TRIGGER mission_attempts_scope_once BEFORE UPDATE OF scope ON mission_attempts
  WHEN OLD.scope IS NOT NULL OR NEW.scope IS NOT OLD.scope
  BEGIN SELECT RAISE(ABORT, 'mission attempt scope is write-once'); END;
