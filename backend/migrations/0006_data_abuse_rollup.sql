-- DATA lane: abuse audit rows + telemetry daily aggregates.
-- D1/SQLite adaptation of Space abuse_actions.sql /
-- telemetry_rollup.sql (Postgres originals). Codes+numbers only:
-- no IP, content, prompt, path, repo, identity, or free-text column
-- exists in either table. Counters/buckets deliberately have no
-- table (transient limiter state, src/abuse/rate-limit.ts).
-- Next migration number checked against main 219163b (0005 last).

CREATE TABLE abuse_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  account_id TEXT NOT NULL
    CHECK (length(account_id) BETWEEN 8 AND 64
      AND account_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  device_id TEXT NOT NULL
    CHECK (length(device_id) BETWEEN 8 AND 64
      AND device_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  signal_code TEXT NOT NULL CHECK (signal_code IN (
    'velocity', 'token_burn', 'concurrency', 'abort_rate',
    'retry_replay', 'ad_ratio', 'impression_velocity',
    'device_churn', 'cohort_cap', 'network_velocity')),
  action_code TEXT NOT NULL CHECK (action_code IN (
    'watch', 'throttle', 'suspend', 'reinstate')),
  observed_value INTEGER NOT NULL CHECK (observed_value >= 0),
  threshold_value INTEGER NOT NULL CHECK (threshold_value >= 0),
  window_seconds INTEGER NOT NULL CHECK (window_seconds >= 0),
  expires_at TEXT,
  actor TEXT NOT NULL CHECK (actor IN ('system', 'operator')),
  -- Watch/throttle rows always expire; only suspend may be open-ended.
  CHECK (action_code = 'suspend' OR expires_at IS NOT NULL)
);
CREATE INDEX idx_abuse_actions_account_created
  ON abuse_actions(account_id, created_at);
CREATE INDEX idx_abuse_actions_expires ON abuse_actions(expires_at);

-- Daily telemetry aggregates (src/telemetry-rollup.ts). Open cells
-- carry count >= 25 (suppression k floor); suppressed cells are one
-- marker row per (day, event_type) with NULL count and no dimensions,
-- so the exact small count is never stored.
CREATE TABLE telemetry_daily_aggregates (
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'cli_session_started', 'cli_session_ended', 'turn_completed',
    'turn_failed', 'ad_impression', 'ad_click', 'pool_refusal_seen',
    'fallback_chosen', 'byok_attested_summary')),
  dimension_key TEXT NOT NULL CHECK (length(dimension_key) BETWEEN 1 AND 512),
  suppressed INTEGER NOT NULL CHECK (suppressed IN (0, 1)),
  event_count INTEGER CHECK (event_count IS NULL OR event_count >= 25),
  dimensions_json TEXT NOT NULL CHECK (length(dimensions_json) <= 2048),
  PRIMARY KEY (day, event_type, dimension_key),
  CHECK (
    (suppressed = 1 AND event_count IS NULL AND dimension_key = 'suppressed')
    OR (suppressed = 0 AND event_count >= 25 AND dimension_key <> 'suppressed')
  )
);
CREATE INDEX idx_telemetry_daily_day ON telemetry_daily_aggregates(day);
