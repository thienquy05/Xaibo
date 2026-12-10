CREATE INDEX context_generation ON context_snapshots (session_id, generation);
CREATE TABLE context_snapshots (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  schema_version INTEGER NOT NULL,
  source TEXT NOT NULL,
  generation INTEGER NOT NULL,
  model_id TEXT,
  used_tokens INTEGER,
  window_tokens INTEGER,
  window_basis TEXT NOT NULL CHECK (window_basis IN ('reported', 'inferred', 'unavailable')),
  percentage REAL,
  source_locator TEXT,
  as_of INTEGER,
  observed_at INTEGER NOT NULL
);
CREATE TABLE cost_estimates (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  schema_version INTEGER NOT NULL,
  source TEXT NOT NULL,
  covered_scope TEXT NOT NULL,
  amount_usd REAL,
  basis TEXT NOT NULL CHECK (basis IN ('agent_reported', 'token_table', 'owner_fallback')),
  coverage TEXT,
  price_revision_id INTEGER REFERENCES price_revisions(id),
  applied_rates TEXT,
  unavailable_reason TEXT,
  as_of INTEGER, dirty INTEGER NOT NULL DEFAULT 0,
  UNIQUE (session_id, covered_scope)
);
CREATE INDEX cost_estimates_dirty ON cost_estimates (session_id) WHERE dirty = 1;
CREATE TABLE cwd_history (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  schema_version INTEGER NOT NULL,
  source TEXT NOT NULL,
  cwd TEXT NOT NULL,
  cwd_key TEXT,
  first_seen INTEGER,
  UNIQUE (session_id, cwd)
);
CREATE VIRTUAL TABLE event_fts USING fts5 (content, content = 'events', content_rowid = 'id', tokenize = 'unicode61');
CREATE TABLE 'event_fts_config'(k PRIMARY KEY, v) WITHOUT ROWID;
CREATE TABLE 'event_fts_data'(id INTEGER PRIMARY KEY, block BLOB);
CREATE TABLE 'event_fts_docsize'(id INTEGER PRIMARY KEY, sz BLOB);
CREATE TABLE 'event_fts_idx'(segid, term, pgno, PRIMARY KEY(segid, term)) WITHOUT ROWID;
CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  schema_version INTEGER NOT NULL,
  source TEXT NOT NULL,
  confidence TEXT NOT NULL,
  native_id TEXT NOT NULL,
  parent_native_id TEXT,
  message_id TEXT,
  kind TEXT NOT NULL,
  role TEXT,
  subagent_native_id TEXT,
  file_id INTEGER REFERENCES source_files(id),
  byte_offset INTEGER,
  source_seq INTEGER NOT NULL,
  source_ts INTEGER,
  file_mtime INTEGER,
  received_ts INTEGER NOT NULL,
  ingest_id TEXT,
  injected INTEGER NOT NULL DEFAULT 0,
  content TEXT,
  raw TEXT, revision_status TEXT NOT NULL DEFAULT 'current' CHECK (revision_status IN ('current', 'superseded', 'rewound')), sign_in_generation INTEGER NOT NULL DEFAULT 0 CHECK (sign_in_generation >= 0),
  UNIQUE (session_id, source, native_id)
);
CREATE INDEX events_current_seq ON events (session_id, source, source_seq) WHERE revision_status = 'current';
CREATE INDEX events_seq ON events (session_id, source_seq);
CREATE TABLE folders (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  UNIQUE (project_id, name)
);
CREATE TABLE hook_delivery (
  delivery_id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  profile_key TEXT NOT NULL,
  native_session_id TEXT,
  event TEXT NOT NULL,
  received_ts INTEGER NOT NULL,
  committed_ts INTEGER NOT NULL,
  unattributed TEXT CHECK (unattributed IN ('unknown-profile', 'no-session'))
);
CREATE INDEX hook_delivery_receipt ON hook_delivery (agent, profile_key, received_ts);
CREATE TABLE hook_gaps (
  id INTEGER PRIMARY KEY,
  reason TEXT NOT NULL CHECK (reason IN ('spool-overflow', 'spool-saturated', 'spool-torn', 'disk-full')),
  agent TEXT,
  native_session_id TEXT,
  from_ts INTEGER,
  to_ts INTEGER,
  count INTEGER,
  locator TEXT NOT NULL UNIQUE,
  recorded_at INTEGER NOT NULL
);
CREATE TABLE kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE launch_worktree_copies (
  worktree_id TEXT NOT NULL REFERENCES launch_worktrees(id),
  seq INTEGER NOT NULL,
  rel TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'dir', 'link')),
  policy TEXT NOT NULL CHECK (policy IN ('clone-or-copy', 'clone', 'copy', 'hardlink', 'symlink')),
  state TEXT NOT NULL CHECK (state IN ('intended', 'done', 'skipped', 'failed', 'uncertain')),
  reason TEXT CHECK (reason GLOB '[a-z]*' AND length(reason) <= 64),
  fallback TEXT CHECK (fallback IN ('copy')),
  bytes INTEGER NOT NULL DEFAULT 0,
  src_dev TEXT,
  src_ino TEXT,
  dst_ino TEXT,
  dst_size TEXT,
  dst_mtime_ns TEXT,
  dst_ctime_ns TEXT,
  PRIMARY KEY (worktree_id, seq)
);
CREATE TABLE launch_worktree_launches (
  worktree_id TEXT NOT NULL REFERENCES launch_worktrees(id),
  key TEXT NOT NULL,
  native_id TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY (worktree_id, key)
);
CREATE TABLE launch_worktrees (
  id TEXT PRIMARY KEY,
  command_id TEXT NOT NULL UNIQUE,
  repo_key TEXT NOT NULL,
  repo_top TEXT NOT NULL,
  root TEXT NOT NULL,
  path TEXT NOT NULL,
  path_key TEXT NOT NULL,
  branch TEXT NOT NULL,
  branch_key TEXT NOT NULL,
  base TEXT NOT NULL,
  digest TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'created', 'failed', 'partial', 'removing', 'removed')),
  head TEXT,
  reason TEXT CHECK (reason GLOB '[a-z]*' AND length(reason) <= 64),
  removal_id TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX launch_worktrees_branch ON launch_worktrees (repo_key, branch_key) WHERE state NOT IN ('failed', 'removed');
CREATE TRIGGER launch_worktrees_identity_once BEFORE UPDATE OF id, command_id, repo_key, repo_top, root, path, path_key, branch, branch_key, base, digest, created_at ON launch_worktrees
  WHEN NEW.id IS NOT OLD.id OR NEW.command_id IS NOT OLD.command_id OR NEW.repo_key IS NOT OLD.repo_key OR NEW.repo_top IS NOT OLD.repo_top
    OR NEW.root IS NOT OLD.root OR NEW.path IS NOT OLD.path OR NEW.path_key IS NOT OLD.path_key OR NEW.branch IS NOT OLD.branch
    OR NEW.branch_key IS NOT OLD.branch_key OR NEW.base IS NOT OLD.base OR NEW.digest IS NOT OLD.digest OR NEW.created_at IS NOT OLD.created_at
  BEGIN SELECT RAISE(ABORT, 'launch worktree identity is write-once'); END;
CREATE TRIGGER launch_worktrees_no_delete BEFORE DELETE ON launch_worktrees BEGIN SELECT RAISE(ABORT, 'launch worktrees cannot be deleted'); END;
CREATE TRIGGER launch_worktrees_no_replace BEFORE INSERT ON launch_worktrees WHEN EXISTS (SELECT 1 FROM launch_worktrees WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'launch worktrees cannot be replaced'); END;
CREATE UNIQUE INDEX launch_worktrees_path ON launch_worktrees (path_key) WHERE state NOT IN ('failed', 'removed');
CREATE TABLE mission_artifact_writes (
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  artifact TEXT NOT NULL CHECK (artifact IN ('report.md', 'decisions.md')),
  seq INTEGER NOT NULL,
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  outcome TEXT NOT NULL CHECK (outcome IN ('intent', 'written', 'failed', 'edited', 'removed')),
  at INTEGER NOT NULL,
  PRIMARY KEY (run_id, artifact, seq)
);
CREATE TRIGGER mission_artifact_writes_kept BEFORE DELETE ON mission_artifact_writes BEGIN SELECT RAISE(ABORT, 'artifact writes are kept'); END;
CREATE TRIGGER mission_artifact_writes_no_replace BEFORE INSERT ON mission_artifact_writes
  WHEN EXISTS (SELECT 1 FROM mission_artifact_writes WHERE run_id = NEW.run_id AND artifact = NEW.artifact AND seq = NEW.seq)
  BEGIN SELECT RAISE(ABORT, 'artifact writes are write-once'); END;
CREATE TRIGGER mission_artifact_writes_once BEFORE UPDATE ON mission_artifact_writes BEGIN SELECT RAISE(ABORT, 'artifact writes are write-once'); END;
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
  updated_at INTEGER NOT NULL, scope TEXT CHECK (scope IS NULL OR length(scope) <= 65536), session TEXT CHECK (session IS NULL OR length(session) <= 64), agent TEXT CHECK (agent IS NULL OR length(agent) <= 64), binding_digest TEXT CHECK (binding_digest IS NULL OR length(binding_digest) = 64),
  UNIQUE (run_id, task_id, n),
  FOREIGN KEY (run_id, task_id) REFERENCES mission_tasks(run_id, task_id)
);
CREATE TRIGGER mission_attempts_agent_once BEFORE UPDATE OF agent ON mission_attempts
  WHEN NEW.agent IS NOT OLD.agent BEGIN SELECT RAISE(ABORT, 'mission attempt agent is write-once'); END;
CREATE TRIGGER mission_attempts_binding_once BEFORE UPDATE OF binding_digest ON mission_attempts
  WHEN OLD.binding_digest IS NOT NULL OR OLD.state != 'intent' BEGIN SELECT RAISE(ABORT, 'an attempt binding is written once, before launch'); END;
CREATE TRIGGER mission_attempts_identity_once BEFORE UPDATE OF id, run_id, task_id, n, principal, worktree, contract_digest, pid, pid_start ON mission_attempts
  WHEN NEW.id IS NOT OLD.id OR NEW.run_id IS NOT OLD.run_id OR NEW.task_id IS NOT OLD.task_id OR NEW.n IS NOT OLD.n
    OR NEW.principal IS NOT OLD.principal OR NEW.worktree IS NOT OLD.worktree OR NEW.contract_digest IS NOT OLD.contract_digest
    OR (OLD.pid IS NOT NULL AND NEW.pid IS NOT OLD.pid) OR (OLD.pid_start IS NOT NULL AND NEW.pid_start IS NOT OLD.pid_start)
  BEGIN SELECT RAISE(ABORT, 'mission attempt identity is write-once'); END;
CREATE TRIGGER mission_attempts_no_delete BEFORE DELETE ON mission_attempts BEGIN SELECT RAISE(ABORT, 'mission attempts cannot be deleted'); END;
CREATE TRIGGER mission_attempts_no_replace BEFORE INSERT ON mission_attempts WHEN EXISTS (SELECT 1 FROM mission_attempts WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'mission attempts cannot be replaced'); END;
CREATE TRIGGER mission_attempts_scope_once BEFORE UPDATE OF scope ON mission_attempts
  WHEN OLD.scope IS NOT NULL OR NEW.scope IS NOT OLD.scope
  BEGIN SELECT RAISE(ABORT, 'mission attempt scope is write-once'); END;
CREATE UNIQUE INDEX mission_attempts_session ON mission_attempts (session) WHERE session IS NOT NULL;
CREATE TRIGGER mission_attempts_session_once BEFORE UPDATE OF session ON mission_attempts
  WHEN OLD.session IS NOT NULL AND NEW.session IS NOT OLD.session
  BEGIN SELECT RAISE(ABORT, 'mission attempt session is write-once'); END;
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
  updated_at INTEGER NOT NULL, binding_digest TEXT CHECK (binding_digest IS NULL OR length(binding_digest) = 64),
  CHECK ((state = 'ended') = (verdict IS NOT NULL)),
  CHECK (state IN ('intent', 'abandoned') OR launched_at IS NOT NULL)
);
CREATE TRIGGER mission_candidate_reviews_binding_once BEFORE UPDATE OF binding_digest ON mission_candidate_reviews
  WHEN NEW.binding_digest IS NOT OLD.binding_digest BEGIN SELECT RAISE(ABORT, 'a review binding is write-once'); END;
CREATE TRIGGER mission_candidate_reviews_expired BEFORE INSERT ON mission_candidate_reviews
  WHEN (SELECT expired_at FROM mission_runs WHERE id = NEW.run_id) IS NOT NULL BEGIN SELECT RAISE(ABORT, 'an expired run takes no review'); END;
CREATE TRIGGER mission_candidate_reviews_final BEFORE UPDATE ON mission_candidate_reviews
  WHEN OLD.state IN ('ended', 'abandoned') BEGIN SELECT RAISE(ABORT, 'an ended or abandoned review never changes'); END;
CREATE TRIGGER mission_candidate_reviews_identity BEFORE UPDATE OF id, run_id, integration_id, candidate_head, snapshot_digest, check_id, diff_sha, prompt_sha, contract_digest, principal, session, agent, created_at ON mission_candidate_reviews
  BEGIN SELECT RAISE(ABORT, 'candidate review identity is write-once'); END;
CREATE TRIGGER mission_candidate_reviews_kept BEFORE DELETE ON mission_candidate_reviews BEGIN SELECT RAISE(ABORT, 'candidate reviews cannot be deleted'); END;
CREATE TRIGGER mission_candidate_reviews_launched_once BEFORE UPDATE ON mission_candidate_reviews
  WHEN OLD.launched_at IS NOT NULL AND NEW.launched_at IS NOT OLD.launched_at BEGIN SELECT RAISE(ABORT, 'review launch time is write-once'); END;
CREATE UNIQUE INDEX mission_candidate_reviews_once ON mission_candidate_reviews (integration_id, candidate_head, snapshot_digest) WHERE state != 'abandoned';
CREATE INDEX mission_candidate_reviews_run ON mission_candidate_reviews (run_id);
CREATE UNIQUE INDEX mission_candidate_reviews_session ON mission_candidate_reviews (session);
CREATE TRIGGER mission_candidate_reviews_states BEFORE UPDATE OF state ON mission_candidate_reviews
  WHEN NOT ((OLD.state = 'intent' AND NEW.state IN ('launched', 'abandoned')) OR (OLD.state = 'launched' AND NEW.state IN ('ended', 'abandoned')))
  BEGIN SELECT RAISE(ABORT, 'candidate review state change not allowed'); END;
CREATE TABLE mission_checkpoints (
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  seq INTEGER NOT NULL,
  digest TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('written', 'failed')),
  at INTEGER NOT NULL,
  PRIMARY KEY (run_id, seq)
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
CREATE TABLE mission_defaults (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT NOT NULL,
  question_id TEXT NOT NULL CHECK (length(question_id) <= 128),
  choice TEXT NOT NULL CHECK (length(choice) <= 1024),
  created_at INTEGER NOT NULL
);
CREATE TRIGGER mission_defaults_kept BEFORE DELETE ON mission_defaults BEGIN SELECT RAISE(ABORT, 'defaults are kept'); END;
CREATE TRIGGER mission_defaults_no_replace BEFORE INSERT ON mission_defaults
  WHEN EXISTS (SELECT 1 FROM mission_defaults WHERE id = NEW.id) BEGIN SELECT RAISE(ABORT, 'defaults are write-once'); END;
CREATE TRIGGER mission_defaults_once BEFORE UPDATE ON mission_defaults BEGIN SELECT RAISE(ABORT, 'defaults are write-once'); END;
CREATE TABLE mission_escalations (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('conflict', 'question', 'escalate', 'rounds', 'large-resolution', 'finding', 'scope', 'containment', 'blocked-dependency')),
  category TEXT CHECK (category IS NULL OR length(category) <= 32),
  detail TEXT NOT NULL CHECK (length(detail) <= 4096),
  created_at INTEGER NOT NULL
);
CREATE TRIGGER mission_escalations_kept BEFORE DELETE ON mission_escalations BEGIN SELECT RAISE(ABORT, 'escalations are kept'); END;
CREATE TRIGGER mission_escalations_no_replace BEFORE INSERT ON mission_escalations
  WHEN EXISTS (SELECT 1 FROM mission_escalations WHERE id = NEW.id) BEGIN SELECT RAISE(ABORT, 'escalations are write-once'); END;
CREATE TRIGGER mission_escalations_once BEFORE UPDATE ON mission_escalations BEGIN SELECT RAISE(ABORT, 'escalations are write-once'); END;
CREATE INDEX mission_escalations_run ON mission_escalations (run_id);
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
CREATE TRIGGER mission_evidence_expired_run BEFORE INSERT ON mission_evidence
  WHEN EXISTS (SELECT 1 FROM mission_runs WHERE id = NEW.run_id AND expired_at IS NOT NULL) BEGIN SELECT RAISE(ABORT, 'the run has expired'); END;
CREATE TRIGGER mission_evidence_no_delete BEFORE DELETE ON mission_evidence BEGIN SELECT RAISE(ABORT, 'mission evidence is write-once'); END;
CREATE TRIGGER mission_evidence_no_replace BEFORE INSERT ON mission_evidence
  WHEN EXISTS (SELECT 1 FROM mission_evidence WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'mission evidence is write-once'); END;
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
CREATE TABLE mission_findings (
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT NOT NULL,
  rule TEXT NOT NULL CHECK (rule IN ('R1', 'R2', 'R3', 'R4', 'R5')),
  action TEXT NOT NULL CHECK (action IN ('pause', 'retry', 'escalate')),
  count INTEGER NOT NULL CHECK (count >= 1 AND count <= 1000),
  last_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, task_id, rule)
);
CREATE TRIGGER mission_findings_kept BEFORE DELETE ON mission_findings BEGIN SELECT RAISE(ABORT, 'findings are kept'); END;
CREATE TRIGGER mission_findings_monotonic BEFORE UPDATE ON mission_findings
  WHEN NEW.count < OLD.count OR (OLD.action = 'escalate' AND NEW.action != 'escalate') OR NEW.rule IS NOT OLD.rule OR NEW.task_id IS NOT OLD.task_id OR NEW.run_id IS NOT OLD.run_id
  BEGIN SELECT RAISE(ABORT, 'findings never step down'); END;
CREATE TRIGGER mission_findings_no_replace BEFORE INSERT ON mission_findings
  WHEN EXISTS (SELECT 1 FROM mission_findings WHERE run_id = NEW.run_id AND task_id = NEW.task_id AND rule = NEW.rule) BEGIN SELECT RAISE(ABORT, 'findings never step down'); END;
CREATE TABLE mission_integration_steps (
  integration_id TEXT NOT NULL REFERENCES mission_integrations(id),
  seq INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  commit_id TEXT NOT NULL CHECK (length(commit_id) IN (40, 64)),
  parent TEXT NOT NULL CHECK (length(parent) IN (40, 64)),
  snapshot_digest TEXT NOT NULL,
  PRIMARY KEY (integration_id, seq),
  UNIQUE (integration_id, task_id)
);
CREATE TRIGGER mission_integration_steps_kept BEFORE DELETE ON mission_integration_steps
  BEGIN SELECT RAISE(ABORT, 'integration steps are kept'); END;
CREATE TRIGGER mission_integration_steps_once BEFORE UPDATE ON mission_integration_steps
  BEGIN SELECT RAISE(ABORT, 'integration steps are write-once'); END;
CREATE TABLE mission_integrations (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  repo_key TEXT NOT NULL,
  target TEXT NOT NULL CHECK (length(target) <= 200),
  target_head TEXT NOT NULL CHECK (length(target_head) IN (40, 64)),
  ref TEXT NOT NULL CHECK (length(ref) <= 256),
  state TEXT NOT NULL CHECK (state IN ('building', 'checked', 'reviewed', 'prepared', 'invalidated', 'failed')),
  chain_head TEXT NOT NULL CHECK (length(chain_head) IN (40, 64)),
  snapshot_digest TEXT,
  check_body TEXT CHECK (check_body IS NULL OR length(check_body) <= 4096),
  review_body TEXT CHECK (review_body IS NULL OR length(review_body) <= 4096),
  pr_digest TEXT,
  reason TEXT CHECK (reason IS NULL OR length(reason) <= 64),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX mission_integrations_active ON mission_integrations (repo_key) WHERE state IN ('building', 'checked', 'reviewed');
CREATE TRIGGER mission_integrations_final BEFORE UPDATE ON mission_integrations
  WHEN OLD.state IN ('prepared', 'invalidated', 'failed') AND NOT (
    EXISTS (SELECT 1 FROM mission_runs WHERE id = OLD.run_id AND expired_at IS NOT NULL) AND NEW.check_body IS NULL AND NEW.review_body IS NULL
      AND NEW.id = OLD.id AND NEW.created_at = OLD.created_at AND NEW.updated_at = OLD.updated_at
      AND NEW.state = OLD.state AND NEW.chain_head = OLD.chain_head AND NEW.snapshot_digest IS OLD.snapshot_digest AND NEW.pr_digest IS OLD.pr_digest
      AND NEW.reason IS OLD.reason)
  BEGIN SELECT RAISE(ABORT, 'an ended integration never changes'); END;
CREATE TRIGGER mission_integrations_identity BEFORE UPDATE ON mission_integrations
  WHEN NEW.run_id IS NOT OLD.run_id OR NEW.repo_key IS NOT OLD.repo_key OR NEW.target IS NOT OLD.target OR NEW.target_head IS NOT OLD.target_head OR NEW.ref IS NOT OLD.ref
  BEGIN SELECT RAISE(ABORT, 'an integration identity never changes'); END;
CREATE TRIGGER mission_integrations_kept BEFORE DELETE ON mission_integrations
  BEGIN SELECT RAISE(ABORT, 'integrations are kept'); END;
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
CREATE TRIGGER mission_journal_no_delete BEFORE DELETE ON mission_journal BEGIN SELECT RAISE(ABORT, 'mission journal is append-only'); END;
CREATE TRIGGER mission_journal_no_replace BEFORE INSERT ON mission_journal
  WHEN EXISTS (SELECT 1 FROM mission_journal WHERE command_id = NEW.command_id OR seq = NEW.seq OR approval_id = NEW.approval_id)
  BEGIN SELECT RAISE(ABORT, 'mission journal is append-only'); END;
CREATE TRIGGER mission_journal_no_update BEFORE UPDATE ON mission_journal BEGIN SELECT RAISE(ABORT, 'mission journal is append-only'); END;
CREATE INDEX mission_journal_run ON mission_journal (run_id, seq);
CREATE TABLE mission_packages (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('unresolved')),
  snapshot_digest TEXT NOT NULL,
  pr_digest TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TRIGGER mission_packages_kept BEFORE DELETE ON mission_packages BEGIN SELECT RAISE(ABORT, 'packages are kept'); END;
CREATE TRIGGER mission_packages_no_replace BEFORE INSERT ON mission_packages
  WHEN EXISTS (SELECT 1 FROM mission_packages WHERE id = NEW.id) BEGIN SELECT RAISE(ABORT, 'packages are write-once'); END;
CREATE TRIGGER mission_packages_once BEFORE UPDATE ON mission_packages BEGIN SELECT RAISE(ABORT, 'packages are write-once'); END;
CREATE TABLE mission_resolutions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT NOT NULL,
  conflict_id TEXT NOT NULL,
  snapshot_digest TEXT NOT NULL CHECK (length(snapshot_digest) = 64),
  tier TEXT NOT NULL CHECK (tier IN ('small', 'large')),
  created_at INTEGER NOT NULL
);
CREATE TRIGGER mission_resolutions_kept BEFORE DELETE ON mission_resolutions BEGIN SELECT RAISE(ABORT, 'resolutions are kept'); END;
CREATE TRIGGER mission_resolutions_no_replace BEFORE INSERT ON mission_resolutions WHEN EXISTS (SELECT 1 FROM mission_resolutions WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'resolutions are write-once'); END;
CREATE TRIGGER mission_resolutions_once BEFORE UPDATE ON mission_resolutions BEGIN SELECT RAISE(ABORT, 'resolutions are write-once'); END;
CREATE INDEX mission_resolutions_task ON mission_resolutions (run_id, task_id);
CREATE VIEW mission_review_launches AS
  SELECT id, run_id, state, launched_at, principal, 'task' AS kind FROM mission_reviews
  UNION ALL SELECT id, run_id, state, launched_at, principal, 'candidate' AS kind FROM mission_candidate_reviews;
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
, agent TEXT CHECK (agent IS NULL OR length(agent) <= 64), launched_at INTEGER, binding_digest TEXT CHECK (binding_digest IS NULL OR length(binding_digest) = 64));
CREATE TRIGGER mission_reviews_binding_once BEFORE UPDATE OF binding_digest ON mission_reviews
  WHEN NEW.binding_digest IS NOT OLD.binding_digest BEGIN SELECT RAISE(ABORT, 'a review binding is write-once'); END;
CREATE TRIGGER mission_reviews_expired_run BEFORE INSERT ON mission_reviews
  WHEN EXISTS (SELECT 1 FROM mission_runs WHERE id = NEW.run_id AND expired_at IS NOT NULL) BEGIN SELECT RAISE(ABORT, 'the run has expired'); END;
CREATE TRIGGER mission_reviews_final BEFORE UPDATE ON mission_reviews
  WHEN OLD.state IN ('ended', 'abandoned') BEGIN SELECT RAISE(ABORT, 'an ended or abandoned review never changes'); END;
CREATE TRIGGER mission_reviews_fixed BEFORE UPDATE ON mission_reviews
  WHEN NEW.agent IS NOT OLD.agent OR (OLD.launched_at IS NOT NULL AND NEW.launched_at IS NOT OLD.launched_at)
  BEGIN SELECT RAISE(ABORT, 'review agent and launch time are write-once'); END;
CREATE TRIGGER mission_reviews_identity_once BEFORE UPDATE OF id, run_id, task_id, attempt_id, principal, session, contract_digest, snapshot_digest, prompt_sha, diff_sha ON mission_reviews
  BEGIN SELECT RAISE(ABORT, 'mission review identity is write-once'); END;
CREATE TRIGGER mission_reviews_no_delete BEFORE DELETE ON mission_reviews BEGIN SELECT RAISE(ABORT, 'mission reviews cannot be deleted'); END;
CREATE UNIQUE INDEX mission_reviews_once ON mission_reviews (attempt_id, snapshot_digest) WHERE state != 'abandoned';
CREATE UNIQUE INDEX mission_reviews_session ON mission_reviews (session);
CREATE INDEX mission_reviews_task ON mission_reviews (run_id, task_id);
CREATE TRIGGER mission_reviews_verdict_insert BEFORE INSERT ON mission_reviews
  WHEN (NEW.state = 'ended') <> (NEW.verdict IS NOT NULL) BEGIN SELECT RAISE(ABORT, 'a review has a verdict exactly when ended'); END;
CREATE TRIGGER mission_reviews_verdict_update BEFORE UPDATE ON mission_reviews
  WHEN (NEW.state = 'ended') <> (NEW.verdict IS NOT NULL) BEGIN SELECT RAISE(ABORT, 'a review has a verdict exactly when ended'); END;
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
, expired_at INTEGER, retention_aged_ms INTEGER);
CREATE TRIGGER mission_runs_digests_once BEFORE UPDATE OF inputs_digest, grant_digest, mission_id, created_at ON mission_runs
  WHEN (OLD.inputs_digest IS NOT NULL AND NEW.inputs_digest IS NOT OLD.inputs_digest)
    OR (OLD.grant_digest IS NOT NULL AND NEW.grant_digest IS NOT OLD.grant_digest)
    OR NEW.mission_id IS NOT OLD.mission_id OR NEW.created_at IS NOT OLD.created_at
  BEGIN SELECT RAISE(ABORT, 'mission run digests are write-once'); END;
CREATE TRIGGER mission_runs_expired_once BEFORE UPDATE OF expired_at ON mission_runs
  WHEN OLD.expired_at IS NOT NULL AND NEW.expired_at IS NOT OLD.expired_at BEGIN SELECT RAISE(ABORT, 'a run expires once'); END;
CREATE TRIGGER mission_runs_no_delete BEFORE DELETE ON mission_runs BEGIN SELECT RAISE(ABORT, 'mission runs cannot be deleted'); END;
CREATE TRIGGER mission_runs_no_replace BEFORE INSERT ON mission_runs WHEN EXISTS (SELECT 1 FROM mission_runs WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'mission runs cannot be replaced'); END;
CREATE TRIGGER mission_runs_retention_age BEFORE UPDATE OF retention_aged_ms ON mission_runs
  WHEN NEW.retention_aged_ms IS NOT OLD.retention_aged_ms AND (NEW.state NOT IN ('completed', 'failed', 'stopped') OR NEW.retention_aged_ms IS NULL
    OR NEW.retention_aged_ms < coalesce(OLD.retention_aged_ms, 0) OR NEW.retention_aged_ms - coalesce(OLD.retention_aged_ms, 0) > 86400000)
  BEGIN SELECT RAISE(ABORT, 'retention age grows by at most a day, only on an ended run'); END;
CREATE TRIGGER mission_runs_retention_expiry BEFORE UPDATE OF expired_at ON mission_runs
  WHEN NEW.expired_at IS NOT NULL AND OLD.expired_at IS NULL AND (NEW.state NOT IN ('completed', 'failed', 'stopped')
    OR NEW.retention_aged_ms IS NULL OR NEW.retention_aged_ms < 3888000000
    OR coalesce(NEW.expired_at - (SELECT max(at) FROM mission_journal WHERE run_id = NEW.id AND kind = 'run' AND to_state IN ('completed', 'failed', 'stopped')), -1) < 3888000000)
  BEGIN SELECT RAISE(ABORT, 'a run expires only after 45 days of retention age and 45 days after it ended'); END;
CREATE TRIGGER mission_runs_retention_new BEFORE INSERT ON mission_runs
  WHEN NEW.retention_aged_ms IS NOT NULL OR NEW.expired_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'a new run has no retention age or expiry'); END;
CREATE TABLE mission_snapshots (
  digest TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('artifact', 'policy')),
  content BLOB NOT NULL CHECK (length(content) <= 1048576),
  created_at INTEGER NOT NULL
);
CREATE TRIGGER mission_snapshots_no_delete BEFORE DELETE ON mission_snapshots BEGIN SELECT RAISE(ABORT, 'mission snapshots are immutable'); END;
CREATE TRIGGER mission_snapshots_no_replace BEFORE INSERT ON mission_snapshots
  WHEN EXISTS (SELECT 1 FROM mission_snapshots WHERE digest = NEW.digest)
  BEGIN SELECT RAISE(ABORT, 'mission snapshots are immutable'); END;
CREATE TRIGGER mission_snapshots_no_update BEFORE UPDATE ON mission_snapshots BEGIN SELECT RAISE(ABORT, 'mission snapshots are immutable'); END;
CREATE TABLE mission_tasks (
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'ready', 'claimed', 'running', 'awaiting-evidence', 'verified', 'parked', 'failed')),
  publication TEXT NOT NULL DEFAULT 'none' CHECK (publication IN ('none', 'prepared', 'unavailable')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, task_id)
);
CREATE TABLE mission_tier_latch (
  run_id TEXT NOT NULL REFERENCES mission_runs(id),
  task_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) <= 256),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, task_id)
);
CREATE TRIGGER mission_tier_latch_kept BEFORE DELETE ON mission_tier_latch BEGIN SELECT RAISE(ABORT, 'a latch is kept'); END;
CREATE TRIGGER mission_tier_latch_no_replace BEFORE INSERT ON mission_tier_latch
  WHEN EXISTS (SELECT 1 FROM mission_tier_latch WHERE run_id = NEW.run_id AND task_id = NEW.task_id) BEGIN SELECT RAISE(ABORT, 'a latch is write-once'); END;
CREATE TRIGGER mission_tier_latch_once BEFORE UPDATE ON mission_tier_latch BEGIN SELECT RAISE(ABORT, 'a latch is write-once'); END;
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
CREATE TRIGGER mission_usage_kept BEFORE DELETE ON mission_usage
  BEGIN SELECT RAISE(ABORT, 'mission usage cannot be deleted'); END;
CREATE TRIGGER mission_usage_once BEFORE UPDATE ON mission_usage
  BEGIN SELECT RAISE(ABORT, 'mission usage is write-once'); END;
CREATE INDEX mission_usage_run ON mission_usage (run_id);
CREATE TABLE mission_worktrees (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  repo_key TEXT NOT NULL,
  root TEXT NOT NULL,
  path TEXT NOT NULL,
  path_key TEXT NOT NULL,
  branch TEXT NOT NULL,
  branch_key TEXT NOT NULL,
  base TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'created', 'failed', 'partial', 'removing', 'removed')),
  head TEXT,
  reason TEXT CHECK (length(reason) <= 64),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (run_id, task_id) REFERENCES mission_tasks(run_id, task_id)
);
CREATE UNIQUE INDEX mission_worktrees_branch ON mission_worktrees (repo_key, branch_key) WHERE state NOT IN ('failed', 'removed');
CREATE TRIGGER mission_worktrees_identity_once BEFORE UPDATE OF id, run_id, task_id, repo_key, root, path, path_key, branch, branch_key, base, created_at ON mission_worktrees
  WHEN NEW.id IS NOT OLD.id OR NEW.run_id IS NOT OLD.run_id OR NEW.task_id IS NOT OLD.task_id OR NEW.repo_key IS NOT OLD.repo_key
    OR NEW.root IS NOT OLD.root OR NEW.path IS NOT OLD.path OR NEW.path_key IS NOT OLD.path_key OR NEW.branch IS NOT OLD.branch
    OR NEW.branch_key IS NOT OLD.branch_key OR NEW.base IS NOT OLD.base OR NEW.created_at IS NOT OLD.created_at
  BEGIN SELECT RAISE(ABORT, 'mission worktree identity is write-once'); END;
CREATE TRIGGER mission_worktrees_no_delete BEFORE DELETE ON mission_worktrees BEGIN SELECT RAISE(ABORT, 'mission worktrees cannot be deleted'); END;
CREATE TRIGGER mission_worktrees_no_replace BEFORE INSERT ON mission_worktrees WHEN EXISTS (SELECT 1 FROM mission_worktrees WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'mission worktrees cannot be replaced'); END;
CREATE UNIQUE INDEX mission_worktrees_path ON mission_worktrees (path_key) WHERE state NOT IN ('failed', 'removed');
CREATE INDEX mission_worktrees_run ON mission_worktrees (run_id);
CREATE TABLE missions (
  id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  repo_key TEXT NOT NULL,
  root TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TRIGGER missions_no_delete BEFORE DELETE ON missions BEGIN SELECT RAISE(ABORT, 'missions are write-once'); END;
CREATE TRIGGER missions_no_replace BEFORE INSERT ON missions WHEN EXISTS (SELECT 1 FROM missions WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'missions are write-once'); END;
CREATE TRIGGER missions_no_update BEFORE UPDATE ON missions BEGIN SELECT RAISE(ABORT, 'missions are write-once'); END;
CREATE TABLE monthly_quota_peaks (
  month TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  limit_id TEXT NOT NULL,
  window_minutes INTEGER NOT NULL, -- -1 = window length unknown
  verified INTEGER NOT NULL CHECK (verified IN (0, 1)),
  peak_percent REAL NOT NULL,
  observations INTEGER NOT NULL, agent TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (month, scope_key, limit_id, window_minutes)
) WITHOUT ROWID;
CREATE TABLE monthly_sessions (
  month TEXT NOT NULL,
  agent TEXT NOT NULL,
  profile_key TEXT NOT NULL,
  sessions INTEGER NOT NULL DEFAULT 0, -- distinct sessions across models
  PRIMARY KEY (month, agent, profile_key)
) WITHOUT ROWID;
CREATE TABLE monthly_usage (
  month TEXT NOT NULL,
  agent TEXT NOT NULL,
  profile_key TEXT NOT NULL,
  model_id TEXT NOT NULL,              -- '' = model unavailable
  sessions INTEGER NOT NULL DEFAULT 0, -- sessions that used this model in the month
  turns INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  uncached_input INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  token_gaps INTEGER NOT NULL DEFAULT 0, -- requests with a missing component (known subtotal kept)
  cost_micros INTEGER,                   -- known subtotal of per-request estimates in micro-USD (exact sums); NULL = none priced
  cost_full INTEGER NOT NULL DEFAULT 0,
  cost_partial INTEGER NOT NULL DEFAULT 0,
  cost_none INTEGER NOT NULL DEFAULT 0,
  cost_pending INTEGER NOT NULL DEFAULT 0,
  price_revisions TEXT NOT NULL DEFAULT '[]', -- price revision ids that priced the subtotal
  PRIMARY KEY (month, agent, profile_key, model_id)
) WITHOUT ROWID;
CREATE TABLE otel_receipts (
  registration_id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  profile_key TEXT NOT NULL,
  first_ts INTEGER NOT NULL,
  last_ts INTEGER NOT NULL,
  day TEXT NOT NULL,
  day_bytes INTEGER NOT NULL
, uncorrelated_logs INTEGER NOT NULL DEFAULT 0, correlated_logs INTEGER NOT NULL DEFAULT 0, dropped INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
CREATE TABLE otel_records (
  id INTEGER PRIMARY KEY,
  registration_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  profile_key TEXT NOT NULL,
  signal TEXT NOT NULL CHECK (signal IN ('logs', 'metrics', 'traces')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 256),
  native_session_id TEXT CHECK (native_session_id IS NULL OR length(native_session_id) BETWEEN 1 AND 256),
  dedup TEXT NOT NULL,
  source_ts INTEGER,
  received_ts INTEGER NOT NULL,
  attrs TEXT NOT NULL,
  UNIQUE (registration_id, dedup)
);
CREATE INDEX otel_records_received ON otel_records (received_ts);
CREATE INDEX otel_records_session ON otel_records (agent, profile_key, native_session_id) WHERE native_session_id IS NOT NULL;
CREATE TABLE overlays (
  agent TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  native_session_id TEXT NOT NULL,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  archived_at INTEGER,
  trashed_at INTEGER,
  keep INTEGER NOT NULL DEFAULT 0 CHECK (keep IN (0, 1)),
  PRIMARY KEY (agent, profile_id, native_session_id)
) WITHOUT ROWID;
CREATE INDEX overlays_project ON overlays (project_id, folder_id);
CREATE INDEX overlays_trashed ON overlays (trashed_at) WHERE trashed_at IS NOT NULL;
CREATE TABLE price_revisions (
  id INTEGER PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('bundled', 'override')),
  revision TEXT NOT NULL,
  prices_as_of TEXT,
  content_hash TEXT NOT NULL UNIQUE,
  body TEXT NOT NULL,
  accepted_at INTEGER NOT NULL
);
CREATE TRIGGER price_revisions_immutable BEFORE UPDATE ON price_revisions
BEGIN SELECT RAISE(ABORT, 'price_revisions is immutable'); END;
CREATE TABLE profile_sign_in (
  profile_id TEXT PRIMARY KEY REFERENCES profiles(id),
  revision INTEGER NOT NULL CHECK (revision >= 0),
  generation INTEGER NOT NULL CHECK (generation BETWEEN 0 AND 256),
  boundary_method TEXT NOT NULL CHECK (boundary_method IN ('subscription', 'api-key', 'cloud-provider', 'gateway', 'mixed', 'unknown')),
  boundary_at INTEGER,
  declared_method TEXT CHECK (declared_method IN ('subscription', 'api-key', 'cloud-provider', 'gateway', 'mixed', 'unknown')),
  declared_at INTEGER,
  output_method TEXT CHECK (output_method IN ('subscription', 'api-key', 'cloud-provider', 'gateway', 'mixed')),
  output_source TEXT CHECK (output_source IN ('claude-statusline', 'claude-transcript', 'codex-rollout', 'agy-transcript')),
  output_version TEXT CHECK (length(output_version) <= 64),
  output_rule_id TEXT CHECK (length(output_rule_id) <= 64),
  output_observed_at INTEGER,
  output_source_at INTEGER,
  output_order_at INTEGER,
  output_ambiguous INTEGER CHECK (output_ambiguous IN (0, 1)),
  CHECK ((declared_method IS NULL) = (declared_at IS NULL)),
  CHECK ((output_method IS NULL) = (output_source IS NULL) AND (output_method IS NULL) = (output_version IS NULL)
    AND (output_method IS NULL) = (output_rule_id IS NULL) AND (output_method IS NULL) = (output_observed_at IS NULL)
    AND (output_method IS NULL) = (output_source_at IS NULL) AND (output_method IS NULL) = (output_order_at IS NULL)
    AND (output_method IS NULL) = (output_ambiguous IS NULL))
);
CREATE TABLE "profiles" (
  id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  root TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('default', 'env', 'manual', 'registration')),
  UNIQUE (agent, root)
);
CREATE TABLE projects (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 200),
  created_at INTEGER NOT NULL
, uid TEXT CHECK (uid IS NULL OR (length(uid) = 32 AND uid NOT GLOB '*[^0-9a-f]*')));
CREATE UNIQUE INDEX projects_uid ON projects (uid);
CREATE TRIGGER projects_uid_fill AFTER INSERT ON projects WHEN NEW.uid IS NULL
BEGIN
  UPDATE projects SET uid = lower(hex(randomblob(16))) WHERE id = NEW.id;
END;
CREATE TRIGGER projects_uid_new BEFORE INSERT ON projects WHEN NEW.uid IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'project uid is generated');
END;
CREATE TRIGGER projects_uid_once BEFORE UPDATE OF uid ON projects WHEN OLD.uid IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'project uid is immutable');
END;
CREATE TABLE quarantine (
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL REFERENCES source_files(id),
  byte_offset INTEGER NOT NULL,
  reason TEXT NOT NULL,
  raw BLOB,
  received_ts INTEGER NOT NULL,
  UNIQUE (file_id, byte_offset)
);
CREATE TABLE report_content (
  registration_id TEXT NOT NULL,
  native_session_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  role TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'complete', 'incomplete')),
  chunks INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  content TEXT,
  updated_ts INTEGER NOT NULL,
  PRIMARY KEY (registration_id, native_session_id, item_id, revision)
);
CREATE TABLE report_delivery (
  registration_id TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  profile_key TEXT NOT NULL,
  native_session_id TEXT NOT NULL,
  event TEXT NOT NULL,
  producer_id TEXT NOT NULL,
  producer_seq INTEGER NOT NULL,
  received_ts INTEGER NOT NULL,
  committed_ts INTEGER NOT NULL,
  unattributed TEXT CHECK (unattributed IN ('unknown-profile')), has_model INTEGER NOT NULL DEFAULT 0 CHECK (has_model IN (0, 1)),
  PRIMARY KEY (registration_id, delivery_id)
);
CREATE INDEX report_delivery_receipt ON report_delivery (agent, profile_key, received_ts);
CREATE INDEX report_delivery_seq ON report_delivery (registration_id, producer_id, native_session_id, producer_seq) WHERE has_model = 1;
CREATE TABLE report_rejects (
  registration_id TEXT NOT NULL,
  code TEXT NOT NULL,
  count INTEGER NOT NULL,
  first_ts INTEGER NOT NULL,
  last_ts INTEGER NOT NULL,
  PRIMARY KEY (registration_id, code)
);
CREATE TABLE session_links (
  id INTEGER PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  source TEXT NOT NULL,
  from_session_id INTEGER NOT NULL REFERENCES sessions(id),
  to_session_id INTEGER NOT NULL REFERENCES sessions(id),
  kind TEXT NOT NULL,
  evidence TEXT,
  UNIQUE (from_session_id, to_session_id, kind)
);
CREATE TABLE sessions (
  id INTEGER PRIMARY KEY,
  agent TEXT NOT NULL,
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  native_session_id TEXT NOT NULL,
  cwd TEXT,
  cwd_key TEXT,
  entrypoint TEXT,
  interactive INTEGER,
  title TEXT,
  started_at INTEGER,
  last_activity INTEGER,
  native_available INTEGER NOT NULL DEFAULT 1,
  record_count INTEGER NOT NULL DEFAULT 0,
  unknown_count INTEGER NOT NULL DEFAULT 0,
  quarantined_count INTEGER NOT NULL DEFAULT 0,
  drift INTEGER NOT NULL DEFAULT 0, originator TEXT, source_kind TEXT, native_archived INTEGER NOT NULL DEFAULT 0, current_model TEXT, current_effort TEXT, current_model_ts INTEGER, account_epoch TEXT, repo_key TEXT, worktree TEXT, repo_reason TEXT, ai_title TEXT, excerpt TEXT,
  UNIQUE (agent, profile_id, native_session_id)
);
CREATE INDEX sessions_activity ON sessions (last_activity DESC, id);
CREATE INDEX sessions_agent_activity ON sessions (agent, last_activity DESC, id);
CREATE INDEX sessions_cwd ON sessions (repo_key, cwd);
CREATE INDEX sessions_repo ON sessions (repo_key, worktree);
CREATE TABLE settled_contributions (
  key TEXT PRIMARY KEY,
  month TEXT NOT NULL,
  utc_offset INTEGER NOT NULL,
  settled_at INTEGER NOT NULL,
  cleared INTEGER NOT NULL DEFAULT 0 CHECK (cleared IN (0, 1))
) WITHOUT ROWID;
CREATE TABLE sign_in_boundaries (
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  generation INTEGER NOT NULL CHECK (generation BETWEEN 1 AND 256),
  revision INTEGER NOT NULL CHECK (revision > 0),
  at INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('method', 'declared-account')),
  method TEXT NOT NULL CHECK (method IN ('subscription', 'api-key', 'cloud-provider', 'gateway', 'mixed', 'unknown')),
  PRIMARY KEY (profile_id, generation)
);
CREATE INDEX sign_in_boundaries_time ON sign_in_boundaries (profile_id, at, generation);
CREATE TABLE source_files (
  id INTEGER PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  session_id INTEGER REFERENCES sessions(id),
  path TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  dev INTEGER,
  ino INTEGER,
  size INTEGER NOT NULL DEFAULT 0,
  mtime INTEGER,
  offset INTEGER NOT NULL DEFAULT 0,
  head_hash TEXT,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'compressed_not_imported', 'gone', 'oversized'))
, epoch INTEGER NOT NULL DEFAULT 0);
CREATE TABLE status_evidence (
  id INTEGER PRIMARY KEY,
  agent TEXT NOT NULL,
  native_session_id TEXT NOT NULL,
  dedup TEXT NOT NULL,
  ts INTEGER NOT NULL,
  rank INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('confirmed', 'inferred')),
  ev TEXT NOT NULL, profile_id TEXT NOT NULL DEFAULT '', producer_id TEXT, producer_seq INTEGER,
  UNIQUE (agent, native_session_id, dedup)
);
CREATE TABLE subagents (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  native_id TEXT NOT NULL,
  file_id INTEGER REFERENCES source_files(id),
  agent_type TEXT, model_id TEXT,
  UNIQUE (session_id, native_id)
);
CREATE TABLE suppressions (
  agent TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  native_session_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('manual', 'retention')),
  at INTEGER NOT NULL,
  pending TEXT, files TEXT, cleared_at INTEGER, purge_phase TEXT, fresh_at INTEGER, settle_cursor TEXT,
  PRIMARY KEY (agent, profile_id, native_session_id)
) WITHOUT ROWID;
CREATE INDEX suppressions_pending ON suppressions (agent) WHERE pending IS NOT NULL;
CREATE TABLE tool_calls (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  schema_version INTEGER NOT NULL,
  sources TEXT NOT NULL,
  native_call_id TEXT NOT NULL,
  tool TEXT,
  server TEXT,
  args_event_id INTEGER REFERENCES events(id),
  result_event_id INTEGER REFERENCES events(id),
  approval_state TEXT,
  duration_ms INTEGER, tool_source TEXT,
  UNIQUE (session_id, native_call_id)
);
CREATE TABLE turns (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  schema_version INTEGER NOT NULL,
  source TEXT NOT NULL,
  native_turn_id TEXT NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  outcome TEXT,
  model_id TEXT,
  effort TEXT, utc_offset INTEGER,
  UNIQUE (session_id, native_turn_id)
);
CREATE INDEX turns_session ON turns (session_id);
CREATE INDEX turns_started ON turns (session_id, started_at);
CREATE TABLE usage (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  schema_version INTEGER NOT NULL,
  source TEXT NOT NULL,
  identity TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('message', 'turn', 'session')),
  segment INTEGER,
  event_id INTEGER REFERENCES events(id),
  model_id TEXT,
  uncached_input INTEGER,
  cache_read INTEGER,
  cache_write INTEGER,
  cache_write_classes TEXT,
  output INTEGER,
  raw TEXT,
  completeness TEXT,
  source_ts INTEGER, utc_offset INTEGER,
  UNIQUE (session_id, source, scope, identity)
);
CREATE TABLE usage_history (
  id INTEGER PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  usage_scope_id INTEGER NOT NULL REFERENCES usage_scopes(id),
  limit_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('sample', 'transition')),
  minute INTEGER NOT NULL,
  used_percent REAL,
  window_minutes INTEGER,
  resets_at INTEGER,
  plan TEXT,
  credits TEXT,
  as_of INTEGER,
  first_observed_at INTEGER NOT NULL,
  observed_at INTEGER NOT NULL,
  measured_at INTEGER NOT NULL,
  source TEXT NOT NULL,
  source_locator TEXT NOT NULL
, utc_offset INTEGER);
CREATE UNIQUE INDEX usage_history_minute ON usage_history (usage_scope_id, limit_id, kind, minute);
CREATE INDEX usage_history_stream ON usage_history (usage_scope_id, limit_id, measured_at);
CREATE TABLE usage_scopes (
  id INTEGER PRIMARY KEY,
  scope_key TEXT NOT NULL UNIQUE,
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  agent TEXT NOT NULL,
  epoch TEXT,
  session_id INTEGER REFERENCES sessions(id),
  verified INTEGER NOT NULL CHECK (verified IN (0, 1))
, sign_in_generation INTEGER NOT NULL DEFAULT 0 CHECK (sign_in_generation >= 0));
CREATE INDEX usage_session ON usage (session_id);
CREATE TABLE usage_snapshots (
  id INTEGER PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  agent TEXT NOT NULL,
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  session_id INTEGER REFERENCES sessions(id),
  source TEXT NOT NULL,
  source_locator TEXT NOT NULL,
  limit_id TEXT,
  plan TEXT,
  credits TEXT,
  windows TEXT,
  quality TEXT,
  as_of INTEGER,
  observed_at INTEGER NOT NULL,
  UNIQUE (profile_id, source, source_locator)
);
CREATE INDEX usage_snapshots_limit ON usage_snapshots (profile_id, limit_id, as_of);
