-- XAIBO-PROD-733 (V1B-T05a; EC-89, D-B-08; design .handoff/v1b-t05-design.md r1): received OTLP telemetry, private. Identity
-- attributes are removed before a row is written; native_session_id is a verified native id (Claude session.id, Codex conversation.id)
-- or NULL (the uncorrelated coverage flag); correlation is a read-time join with sessions, never a write. attrs holds the stripped
-- attributes, log body and point value as JSON, received content included (P1). otel_receipts: first and last receipt per
-- registration (the first-data row) and the stored bytes of its current local day (the day budget).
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
CREATE INDEX otel_records_session ON otel_records (agent, profile_key, native_session_id) WHERE native_session_id IS NOT NULL;
CREATE INDEX otel_records_received ON otel_records (received_ts);
CREATE TABLE otel_receipts (
  registration_id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  profile_key TEXT NOT NULL,
  first_ts INTEGER NOT NULL,
  last_ts INTEGER NOT NULL,
  day TEXT NOT NULL,
  day_bytes INTEGER NOT NULL
) WITHOUT ROWID;
