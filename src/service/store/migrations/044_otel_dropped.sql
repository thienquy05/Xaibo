-- XAIBO-PROD-741 (GB-1 a2; Gate B r1): records Xaibo's limits dropped (record and payload caps, the day budget) per registration, so
-- the Telemetry row can say its content is incomplete. Noise filtering and suppression-marker refusals are intended and never counted.
ALTER TABLE otel_receipts ADD COLUMN dropped INTEGER NOT NULL DEFAULT 0;
