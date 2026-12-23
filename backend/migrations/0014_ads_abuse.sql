-- Busker ads shared abuse guard D1 migration 0014 on main
-- (Space 0004; renumbered on landing, main already had 0013).
--
-- Apply AFTER 0001-0013, before deploying code that wires
-- createSharedAdsAbuseGuard (shared-abuse.mjs).
--
-- Why: the in-memory abuse guard (abuse.mjs) is single-isolate
-- and refuses multi-instance deployment rather than splitting
-- scores per isolate. These tables move the scoring window into
-- the one database every isolate shares, so a bucket's score and
-- cooldown are the same regardless of which isolate sees the
-- event. Per-bucket writes serialise through an optimistic
-- claim (version + claim_token on ads_abuse_buckets, see
-- shared-abuse.mjs): a writer whose claim fails re-reads and
-- recomputes, so concurrent isolates cannot lose signals or
-- double-count an event.
--
-- Privacy: bucket_digest / impression_digest are SHA-256
-- digests computed in app code; raw bucket keys (installDayHash,
-- network buckets), impression ids, prompts, code, paths and
-- identity are never stored. Rows are a short scoring window
-- (default 10 minutes) plus cooldown, pruned continuously --
-- not a ledger and not a cross-day profile. Event/signal rows
-- are immutable once recorded; only expiry deletes them.
--
-- Placeholder state unchanged: servable 0, revenue zero, pool 0.
-- The abuse guard grants no eligibility and lifts no cap.
--
-- Apply (HAL, on landing): wrangler d1 migrations apply <DB_NAME>

CREATE TABLE IF NOT EXISTS ads_abuse_buckets (
  bucket_digest TEXT PRIMARY KEY
    CHECK (length(bucket_digest) = 64
      AND bucket_digest NOT GLOB '*[^0-9a-f]*'),
  last_seen_ms INTEGER NOT NULL CHECK (last_seen_ms >= 0),
  suppressed_until_ms INTEGER NOT NULL DEFAULT 0
    CHECK (suppressed_until_ms >= 0),
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  claim_token TEXT
    CHECK (claim_token IS NULL
      OR (length(claim_token) = 64
        AND claim_token NOT GLOB '*[^0-9a-f]*'))
);

CREATE TABLE IF NOT EXISTS ads_abuse_events (
  bucket_digest TEXT NOT NULL
    CHECK (length(bucket_digest) = 64
      AND bucket_digest NOT GLOB '*[^0-9a-f]*'),
  stamp_ms INTEGER NOT NULL CHECK (stamp_ms >= 0),
  type TEXT NOT NULL CHECK (type IN (
    'next', 'served', 'viewable', 'clicked', 'receipt',
    'cap_refused', 'duplicate')),
  impression_digest TEXT
    CHECK (impression_digest IS NULL
      OR (length(impression_digest) = 64
        AND impression_digest NOT GLOB '*[^0-9a-f]*'))
);

CREATE TABLE IF NOT EXISTS ads_abuse_signals (
  bucket_digest TEXT NOT NULL
    CHECK (length(bucket_digest) = 64
      AND bucket_digest NOT GLOB '*[^0-9a-f]*'),
  stamp_ms INTEGER NOT NULL CHECK (stamp_ms >= 0),
  signal TEXT NOT NULL CHECK (signal IN (
    'click_without_viewable', 'viewable_without_served',
    'subsecond_viewable_claim', 'duplicate_storm',
    'click_ratio_anomaly', 'impression_burst', 'cap_probing',
    'receipt_replay', 'impossible_click_speed'))
);

CREATE TABLE IF NOT EXISTS ads_abuse_impressions (
  bucket_digest TEXT NOT NULL
    CHECK (length(bucket_digest) = 64
      AND bucket_digest NOT GLOB '*[^0-9a-f]*'),
  impression_digest TEXT NOT NULL
    CHECK (length(impression_digest) = 64
      AND impression_digest NOT GLOB '*[^0-9a-f]*'),
  served_at_ms INTEGER CHECK (served_at_ms IS NULL OR served_at_ms >= 0),
  viewable_at_ms INTEGER
    CHECK (viewable_at_ms IS NULL OR viewable_at_ms >= 0),
  clicked_at_ms INTEGER
    CHECK (clicked_at_ms IS NULL OR clicked_at_ms >= 0),
  receipt_at_ms INTEGER
    CHECK (receipt_at_ms IS NULL OR receipt_at_ms >= 0),
  last_at_ms INTEGER NOT NULL CHECK (last_at_ms >= 0),
  cnt_next INTEGER NOT NULL DEFAULT 0 CHECK (cnt_next >= 0),
  cnt_served INTEGER NOT NULL DEFAULT 0 CHECK (cnt_served >= 0),
  cnt_viewable INTEGER NOT NULL DEFAULT 0 CHECK (cnt_viewable >= 0),
  cnt_clicked INTEGER NOT NULL DEFAULT 0 CHECK (cnt_clicked >= 0),
  cnt_receipt INTEGER NOT NULL DEFAULT 0 CHECK (cnt_receipt >= 0),
  cnt_cap_refused INTEGER NOT NULL DEFAULT 0
    CHECK (cnt_cap_refused >= 0),
  cnt_duplicate INTEGER NOT NULL DEFAULT 0 CHECK (cnt_duplicate >= 0),
  PRIMARY KEY (bucket_digest, impression_digest)
);

-- Window reads for one bucket.
CREATE INDEX IF NOT EXISTS ads_abuse_events_bucket_idx
  ON ads_abuse_events (bucket_digest, stamp_ms);
CREATE INDEX IF NOT EXISTS ads_abuse_signals_bucket_idx
  ON ads_abuse_signals (bucket_digest, stamp_ms);
-- Global prune by age.
CREATE INDEX IF NOT EXISTS ads_abuse_events_stamp_idx
  ON ads_abuse_events (stamp_ms);
CREATE INDEX IF NOT EXISTS ads_abuse_signals_stamp_idx
  ON ads_abuse_signals (stamp_ms);
CREATE INDEX IF NOT EXISTS ads_abuse_impressions_last_idx
  ON ads_abuse_impressions (last_at_ms);

-- Recorded evidence is immutable; only expiry deletes rows.
CREATE TRIGGER IF NOT EXISTS ads_abuse_events_no_update
BEFORE UPDATE ON ads_abuse_events
BEGIN
  SELECT RAISE(ABORT, 'ads_abuse_events rows are immutable');
END;
CREATE TRIGGER IF NOT EXISTS ads_abuse_signals_no_update
BEFORE UPDATE ON ads_abuse_signals
BEGIN
  SELECT RAISE(ABORT, 'ads_abuse_signals rows are immutable');
END;
