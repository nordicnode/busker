-- Entitlement + ledger events (selective port of backend Space delta
-- 0008_entitlement, renumbered against main 75a24db: 0007 refresh
-- tokens last). Plus is mock/operator-comp only: the CHECKs make a
-- payment-source row unstoreable, free is absence of a row, and the
-- grant ref is identifier-charset only (never echoed by the API).
-- Ledger events are audit-only; Durable Objects remain the sole
-- admission authority. Integer micro-USD, paid bound $10.

CREATE TABLE entitlements (
  user_id TEXT PRIMARY KEY,
  plan TEXT NOT NULL CHECK (plan = 'plus'),
  source TEXT NOT NULL CHECK (source IN ('mock', 'operator_comp')),
  grant_ref TEXT CHECK (
    grant_ref IS NULL OR (
      length(grant_ref) BETWEEN 1 AND 128 AND
      grant_ref NOT GLOB '*[^A-Za-z0-9._-]*'
    )
  ),
  starts_at INTEGER NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER
);

CREATE TABLE ledger_events (
  event_id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('user', 'global')),
  kind TEXT NOT NULL CHECK (kind IN ('reserve', 'settle', 'release', 'expire', 'adjust')),
  funding TEXT NOT NULL CHECK (funding IN ('paid', 'promo', 'byok')),
  amount_usd_micros INTEGER NOT NULL,
  ceiling_usd_micros INTEGER NOT NULL CHECK (ceiling_usd_micros >= 0),
  actual_usd_micros INTEGER,
  day TEXT NOT NULL,
  provider_request_id TEXT,
  model TEXT,
  reason TEXT,
  ts TEXT NOT NULL
);
CREATE INDEX idx_ledger_events_request ON ledger_events(request_id, scope);
CREATE INDEX idx_ledger_events_day ON ledger_events(day, funding);
