-- Nightly pool audit + validated analytics counters.
-- pool_days records each nightly computation so tomorrow's rollover
-- can be capped at yesterday's base funding (never compounding).
-- analytics_counters holds aggregate counters only: no prompts, code,
-- paths, or per-user rows ever land here (queue consumer validates).
CREATE TABLE pool_days (
  day TEXT PRIMARY KEY,             -- UTC day the pool applies to
  pool_usd_micros INTEGER NOT NULL,
  base_pool_usd_micros INTEGER NOT NULL, -- excluding rollover
  yesterday_revenue_usd_micros INTEGER,
  credits_allotted_usd_micros INTEGER,
  fixed_infra_usd_micros INTEGER,
  rollover_usd_micros INTEGER NOT NULL DEFAULT 0,
  computed_at TEXT NOT NULL
);
CREATE TABLE analytics_counters (
  day TEXT NOT NULL,
  event TEXT NOT NULL,
  tier TEXT NOT NULL,
  route TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, event, tier, route, model)
);
