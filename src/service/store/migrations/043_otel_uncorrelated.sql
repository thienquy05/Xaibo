-- XAIBO-PROD-735 (V1B-T05c; design §6.16.4, .handoff/v1b-t05-design.md §10, diff review M1): log records stored with and without a
-- native session id, per registration, for the Session correlation fact (logs only: Codex metrics never carry a conversation id, and a
-- registration that sent no log record claims nothing).
ALTER TABLE otel_receipts ADD COLUMN uncorrelated_logs INTEGER NOT NULL DEFAULT 0;
ALTER TABLE otel_receipts ADD COLUMN correlated_logs INTEGER NOT NULL DEFAULT 0;
