-- Busker D1 schema, plan section 7.1 verbatim. B-003.
CREATE TABLE users (
  id TEXT PRIMARY KEY,              -- ulid
  github_id INTEGER UNIQUE NOT NULL,
  github_login TEXT,
  github_created_at TEXT,           -- for account-age scoring
  email_hash TEXT,                  -- HMAC, never plaintext unless needed for billing
  tier TEXT NOT NULL DEFAULT 'free',-- guest|free|plus|byok|banned
  country TEXT,                     -- from CF-IPCountry at signup
  risk_score REAL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_seen_at TEXT
);
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  install_id_hmac TEXT NOT NULL,
  machine_id_hmac TEXT NOT NULL,
  first_seen_at TEXT, last_seen_at TEXT
);
CREATE INDEX idx_devices_machine ON devices(machine_id_hmac);
CREATE TABLE usage_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  route TEXT NOT NULL,              -- deepseek-direct|fireworks-flex|...
  model TEXT NOT NULL,
  input_tokens INTEGER, cached_input_tokens INTEGER, output_tokens INTEGER,
  cost_usd_micros INTEGER NOT NULL  -- integer micro-dollars
);
CREATE INDEX idx_ledger_user_day ON usage_ledger(user_id, ts);
CREATE TABLE ad_events (
  id TEXT PRIMARY KEY,
  user_id TEXT, ts TEXT NOT NULL,
  slot TEXT, source TEXT,           -- direct|gravity|ethicalads|house
  campaign_id TEXT, event TEXT,     -- impression|click|dismiss|nofill
  revenue_usd_micros INTEGER DEFAULT 0
);
CREATE TABLE campaigns (
  id TEXT PRIMARY KEY, advertiser TEXT, headline TEXT, body TEXT, url TEXT,
  tags TEXT,                        -- JSON array of context tags
  countries TEXT, cpm_usd_micros INTEGER, flat_usd_micros INTEGER,
  start_at TEXT, end_at TEXT, impressions_goal INTEGER, status TEXT
);
CREATE TABLE daily_rollup (
  day TEXT, country TEXT, tier TEXT,
  dau INTEGER, cost_usd_micros INTEGER, ad_rev_usd_micros INTEGER,
  affiliate_rev_usd_micros INTEGER, impressions INTEGER, clicks INTEGER,
  PRIMARY KEY (day, country, tier)
);
