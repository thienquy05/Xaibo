-- XAIBO-PROD-646 (V1M-T15a; design .handoff/v1m-t15a-design.md v2 and its security review): a candidate review is a journaled launch
-- of its own (identity write-once, never deleted, a verdict exactly when ended, ended or abandoned rows final, one live row per candidate
-- head and snapshot, sessions never reused); one view lists every review launch so spend, resume, authority loss and restart see both
-- kinds; a resolution records the snapshot the service measured, write-once, so other bytes can never ride on a small tier.
CREATE TABLE mission_candidate_reviews (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  integration_id TEXT NOT NULL REFERENCES mission_integrations(id),
  candidate_head TEXT NOT NULL CHECK (length(candidate_head) IN (40, 64)),
  snapshot_digest TEXT NOT NULL CHECK (length(snapshot_digest) = 64),
  check_id TEXT NOT NULL CHECK (length(check_id) BETWEEN 1 AND 128),
  diff_sha TEXT NOT NULL CHECK (length(diff_sha) = 64),
  prompt_sha TEXT NOT NULL CHECK (length(prompt_sha) = 64),
  contract_digest TEXT NOT NULL CHECK (length(contract_digest) = 64),
  principal TEXT NOT NULL CHECK (length(principal) BETWEEN 1 AND 128),
  session TEXT NOT NULL CHECK (length(session) BETWEEN 1 AND 64),
  agent TEXT NOT NULL CHECK (length(agent) BETWEEN 1 AND 64),
  state TEXT NOT NULL CHECK (state IN ('intent', 'launched', 'ended', 'abandoned')),
  verdict TEXT CHECK (verdict IN ('approve', 'changes', 'escalate')),
  findings_digest TEXT CHECK (findings_digest IS NULL OR length(findings_digest) = 64),
  launched_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((state = 'ended') = (verdict IS NOT NULL)),
  CHECK (state IN ('intent', 'abandoned') OR launched_at IS NOT NULL)
);
CREATE UNIQUE INDEX mission_candidate_reviews_once ON mission_candidate_reviews (integration_id, candidate_head, snapshot_digest) WHERE state != 'abandoned';
CREATE UNIQUE INDEX mission_candidate_reviews_session ON mission_candidate_reviews (session);
CREATE INDEX mission_candidate_reviews_run ON mission_candidate_reviews (run_id);
CREATE TRIGGER mission_candidate_reviews_kept BEFORE DELETE ON mission_candidate_reviews BEGIN SELECT RAISE(ABORT, 'candidate reviews cannot be deleted'); END;
CREATE TRIGGER mission_candidate_reviews_identity BEFORE UPDATE OF id, run_id, integration_id, candidate_head, snapshot_digest, check_id, diff_sha, prompt_sha, contract_digest, principal, session, agent, created_at ON mission_candidate_reviews
  BEGIN SELECT RAISE(ABORT, 'candidate review identity is write-once'); END;
CREATE TRIGGER mission_candidate_reviews_final BEFORE UPDATE ON mission_candidate_reviews
  WHEN OLD.state IN ('ended', 'abandoned') BEGIN SELECT RAISE(ABORT, 'an ended or abandoned review never changes'); END;
CREATE TRIGGER mission_candidate_reviews_states BEFORE UPDATE OF state ON mission_candidate_reviews
  WHEN NOT ((OLD.state = 'intent' AND NEW.state IN ('launched', 'abandoned')) OR (OLD.state = 'launched' AND NEW.state IN ('ended', 'abandoned')))
  BEGIN SELECT RAISE(ABORT, 'candidate review state change not allowed'); END;
CREATE TRIGGER mission_candidate_reviews_launched_once BEFORE UPDATE ON mission_candidate_reviews
  WHEN OLD.launched_at IS NOT NULL AND NEW.launched_at IS NOT OLD.launched_at BEGIN SELECT RAISE(ABORT, 'review launch time is write-once'); END;
CREATE TRIGGER mission_candidate_reviews_expired BEFORE INSERT ON mission_candidate_reviews
  WHEN (SELECT expired_at FROM mission_runs WHERE id = NEW.run_id) IS NOT NULL BEGIN SELECT RAISE(ABORT, 'an expired run takes no review'); END;
CREATE VIEW mission_review_launches AS
  SELECT id, run_id, state, launched_at, principal, 'task' AS kind FROM mission_reviews
  UNION ALL SELECT id, run_id, state, launched_at, principal, 'candidate' AS kind FROM mission_candidate_reviews;
CREATE TABLE mission_resolutions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT NOT NULL,
  conflict_id TEXT NOT NULL,
  snapshot_digest TEXT NOT NULL CHECK (length(snapshot_digest) = 64),
  tier TEXT NOT NULL CHECK (tier IN ('small', 'large')),
  created_at INTEGER NOT NULL
);
CREATE INDEX mission_resolutions_task ON mission_resolutions (run_id, task_id);
CREATE TRIGGER mission_resolutions_once BEFORE UPDATE ON mission_resolutions BEGIN SELECT RAISE(ABORT, 'resolutions are write-once'); END;
CREATE TRIGGER mission_resolutions_kept BEFORE DELETE ON mission_resolutions BEGIN SELECT RAISE(ABORT, 'resolutions are kept'); END;
CREATE TRIGGER mission_resolutions_no_replace BEFORE INSERT ON mission_resolutions WHEN EXISTS (SELECT 1 FROM mission_resolutions WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'resolutions are write-once'); END;
