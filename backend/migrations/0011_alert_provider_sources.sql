-- Per-provider alert sources (alerts/session, selective port of
-- backend Space delta PASS 245; migration 0011 after 0010).
-- Shared source 'provider' was unsafe: observe reconciles a whole
-- source, so observing deepseek resolved fireworks' standing
-- provider_cap_exceeded critical. New sources provider_deepseek /
-- provider_fireworks; legacy 'provider' rows stay storable and are
-- NOT resolved by the new observer. SQLite: recreate with widened
-- source CHECK, copy rows verbatim.

CREATE TABLE alert_state_new (
  alert_key TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN (
    'pool_status', 'cache', 'provider',
    'provider_deepseek', 'provider_fireworks'
  )),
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
INSERT INTO alert_state_new SELECT * FROM alert_state;
DROP TABLE alert_state;
ALTER TABLE alert_state_new RENAME TO alert_state;
CREATE INDEX idx_alert_state_active
  ON alert_state(source, resolved_at_ms, severity);
