-- Busker ads distributed rate limit D1 migration 0013
-- (Space 0003, renumbered to the main sequence).
--
-- Apply AFTER 0005/0012, before deploying code that wires
-- createDistributedAdsRateLimiter (distributed-limiter.mjs).
--
-- Why: the in-memory limiter (rate-limit.mjs) is single-isolate
-- and refuses multi-instance deployment rather than multiplying
-- its bound per isolate. This table moves the sliding window
-- into the one database every isolate shares, so the bound is
-- the bound regardless of isolate count. Admission is a single
-- conditional INSERT ... SELECT whose WHERE clause re-counts the
-- live window inside the same statement (see
-- distributed-limiter.mjs): SQLite serialises writers, so two
-- isolates racing the last slot cannot both be admitted, and no
-- read-then-write window exists to race.
--
-- Privacy: bucket_digest is the SHA-256 of "surface\0bucketKey"
-- computed in app code; raw bucket keys (installDayHash, network
-- buckets), prompts, code, paths and identity are never stored.
-- Rows are an abuse bound, not a ledger: expired rows are pruned
-- (per-bucket on each check, globally via prune()), unlike the
-- append-only house event tables. UPDATE is still aborted so a
-- stray write cannot move a stamp and reopen a window.
--
-- Placeholder state unchanged: servable 0, revenue zero, pool 0.
-- Rate limiting grants no eligibility and lifts no cap.
--
-- Apply (HAL, on landing): wrangler d1 migrations apply <DB_NAME>

CREATE TABLE IF NOT EXISTS ads_rate_limit_events (
  bucket_digest TEXT NOT NULL
    CHECK (length(bucket_digest) = 64
      AND bucket_digest NOT GLOB '*[^0-9a-f]*'),
  surface TEXT NOT NULL
    CHECK (surface IN ('next', 'impression', 'receipt', 'usage')),
  stamp_ms INTEGER NOT NULL CHECK (stamp_ms >= 0),
  cost INTEGER NOT NULL CHECK (cost >= 1 AND cost <= 10000)
);

-- Window count for one bucket+surface (the admission subquery).
CREATE INDEX IF NOT EXISTS ads_rate_limit_bucket_idx
  ON ads_rate_limit_events (bucket_digest, surface, stamp_ms);
-- Distinct-bucket capacity count and global prune by age.
CREATE INDEX IF NOT EXISTS ads_rate_limit_surface_idx
  ON ads_rate_limit_events (surface, stamp_ms);

-- Stamps are immutable once admitted; only expiry deletes rows.
CREATE TRIGGER IF NOT EXISTS ads_rate_limit_no_update
BEFORE UPDATE ON ads_rate_limit_events
BEGIN
  SELECT RAISE(ABORT, 'ads_rate_limit_events stamps are immutable');
END;
