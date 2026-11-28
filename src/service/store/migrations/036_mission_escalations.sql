-- XAIBO-PROD-644 (V1M-T13; design .handoff/v1m-t13-design.md v2): monotonic escalation. Escalations, tier latches, accepted defaults
-- and unresolved packages are write-once and never deleted or replaced (a REPLACE on an existing id aborts before its implicit delete);
-- findings keep a bounded counter whose action never steps down from 'escalate'.
CREATE TABLE mission_escalations (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('conflict', 'question', 'escalate', 'rounds', 'large-resolution', 'finding', 'scope', 'containment', 'blocked-dependency')),
  category TEXT CHECK (category IS NULL OR length(category) <= 32),
  detail TEXT NOT NULL CHECK (length(detail) <= 4096),
  created_at INTEGER NOT NULL
);
CREATE INDEX mission_escalations_run ON mission_escalations (run_id);
CREATE TRIGGER mission_escalations_no_replace BEFORE INSERT ON mission_escalations
  WHEN EXISTS (SELECT 1 FROM mission_escalations WHERE id = NEW.id) BEGIN SELECT RAISE(ABORT, 'escalations are write-once'); END;
CREATE TRIGGER mission_escalations_once BEFORE UPDATE ON mission_escalations BEGIN SELECT RAISE(ABORT, 'escalations are write-once'); END;
CREATE TRIGGER mission_escalations_kept BEFORE DELETE ON mission_escalations BEGIN SELECT RAISE(ABORT, 'escalations are kept'); END;
CREATE TABLE mission_tier_latch (
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) <= 256),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, task_id)
);
CREATE TRIGGER mission_tier_latch_no_replace BEFORE INSERT ON mission_tier_latch
  WHEN EXISTS (SELECT 1 FROM mission_tier_latch WHERE run_id = NEW.run_id AND task_id = NEW.task_id) BEGIN SELECT RAISE(ABORT, 'a latch is write-once'); END;
CREATE TRIGGER mission_tier_latch_once BEFORE UPDATE ON mission_tier_latch BEGIN SELECT RAISE(ABORT, 'a latch is write-once'); END;
CREATE TRIGGER mission_tier_latch_kept BEFORE DELETE ON mission_tier_latch BEGIN SELECT RAISE(ABORT, 'a latch is kept'); END;
CREATE TABLE mission_defaults (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT NOT NULL,
  question_id TEXT NOT NULL CHECK (length(question_id) <= 128),
  choice TEXT NOT NULL CHECK (length(choice) <= 1024),
  created_at INTEGER NOT NULL
);
CREATE TRIGGER mission_defaults_no_replace BEFORE INSERT ON mission_defaults
  WHEN EXISTS (SELECT 1 FROM mission_defaults WHERE id = NEW.id) BEGIN SELECT RAISE(ABORT, 'defaults are write-once'); END;
CREATE TRIGGER mission_defaults_once BEFORE UPDATE ON mission_defaults BEGIN SELECT RAISE(ABORT, 'defaults are write-once'); END;
CREATE TRIGGER mission_defaults_kept BEFORE DELETE ON mission_defaults BEGIN SELECT RAISE(ABORT, 'defaults are kept'); END;
CREATE TABLE mission_findings (
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT NOT NULL,
  rule TEXT NOT NULL CHECK (rule IN ('R1', 'R2', 'R3', 'R4', 'R5')),
  action TEXT NOT NULL CHECK (action IN ('pause', 'retry', 'escalate')),
  count INTEGER NOT NULL CHECK (count >= 1 AND count <= 1000),
  last_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, task_id, rule)
);
CREATE TRIGGER mission_findings_monotonic BEFORE UPDATE ON mission_findings
  WHEN NEW.count < OLD.count OR (OLD.action = 'escalate' AND NEW.action != 'escalate') OR NEW.rule IS NOT OLD.rule OR NEW.task_id IS NOT OLD.task_id OR NEW.run_id IS NOT OLD.run_id
  BEGIN SELECT RAISE(ABORT, 'findings never step down'); END;
CREATE TRIGGER mission_findings_kept BEFORE DELETE ON mission_findings BEGIN SELECT RAISE(ABORT, 'findings are kept'); END;
CREATE TRIGGER mission_findings_no_replace BEFORE INSERT ON mission_findings
  WHEN EXISTS (SELECT 1 FROM mission_findings WHERE run_id = NEW.run_id AND task_id = NEW.task_id AND rule = NEW.rule) BEGIN SELECT RAISE(ABORT, 'findings never step down'); END;
CREATE TABLE mission_packages (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('unresolved')),
  snapshot_digest TEXT NOT NULL,
  pr_digest TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TRIGGER mission_packages_once BEFORE UPDATE ON mission_packages BEGIN SELECT RAISE(ABORT, 'packages are write-once'); END;
CREATE TRIGGER mission_packages_no_replace BEFORE INSERT ON mission_packages
  WHEN EXISTS (SELECT 1 FROM mission_packages WHERE id = NEW.id) BEGIN SELECT RAISE(ABORT, 'packages are write-once'); END;
CREATE TRIGGER mission_packages_kept BEFORE DELETE ON mission_packages BEGIN SELECT RAISE(ABORT, 'packages are kept'); END;
