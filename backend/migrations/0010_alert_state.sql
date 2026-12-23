-- Alert state (guest/completions/alert wiring, selective port of
-- backend Space delta PASS 238; migration 0010 after 0009 prepaid).
-- Dedupe/resolve/ack persistence for src/alerts.ts adapters: payload
-- is allowlisted money/token/bps metadata JSON only (adapters refuse
-- content fields whole), ack is hal|mikey with a bounded reason.
-- No external delivery is configured by this table.

CREATE TABLE alert_state (
  alert_key TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('pool_status', 'cache', 'provider')),
  kind TEXT NOT NULL CHECK (
    length(kind) BETWEEN 1 AND 64 AND kind NOT GLOB '*[^a-z0-9_]*'
  ),
  scope TEXT NOT NULL CHECK (
    length(scope) BETWEEN 1 AND 64 AND scope NOT GLOB '*[^a-z0-9_-]*'
  ),
  severity TEXT NOT NULL CHECK (severity IN ('warning', 'critical')),
  payload_json TEXT NOT NULL CHECK (length(payload_json) <= 1024),
  first_seen_ms INTEGER NOT NULL CHECK (first_seen_ms >= 0),
  last_seen_ms INTEGER NOT NULL CHECK (last_seen_ms >= first_seen_ms),
  resolved_at_ms INTEGER,
  ack_by TEXT CHECK (ack_by IS NULL OR ack_by IN ('hal', 'mikey')),
  ack_reason TEXT CHECK (
    ack_reason IS NULL OR length(ack_reason) BETWEEN 1 AND 200
  ),
  ack_at_ms INTEGER,
  CHECK ((ack_by IS NULL) = (ack_reason IS NULL)),
  CHECK ((ack_by IS NULL) = (ack_at_ms IS NULL))
);
CREATE INDEX idx_alert_state_active
  ON alert_state(source, resolved_at_ms, severity);
