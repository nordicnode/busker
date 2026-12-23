-- Zero-loss funding model (ADR-0007, plan 5.6/9.5): the revenue ledger
-- and inference credits that fund the daily paid pool. Only money and
-- credits already received are recorded here; the nightly pool job
-- reads these tables and writes KV key "daily-paid-pool". Missing or
-- unreadable data means a $0 pool (fail closed).
CREATE TABLE revenue_ledger (
  id TEXT PRIMARY KEY,              -- ulid
  source TEXT NOT NULL,             -- sponsor|ads|plus|affiliate|other
  amount_usd_micros INTEGER NOT NULL, -- integer micro-dollars, > 0
  received_at TEXT NOT NULL,        -- when money actually arrived
  reference TEXT                    -- invoice/payout id, never card data
);
CREATE INDEX idx_revenue_received ON revenue_ledger(received_at);
CREATE TABLE credits (
  id TEXT PRIMARY KEY,              -- ulid
  provider TEXT NOT NULL,           -- e.g. deepseek|fireworks|cloudflare
  amount_usd_micros INTEGER NOT NULL, -- total credit granted, micro-dollars
  spent_usd_micros INTEGER NOT NULL DEFAULT 0,
  received_at TEXT NOT NULL,
  expires_at TEXT                   -- null = no expiry known
);
CREATE INDEX idx_credits_provider ON credits(provider, expires_at);
