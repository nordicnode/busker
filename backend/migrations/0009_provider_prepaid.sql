-- Provider prepaid topups + active-Free index (selective port of
-- backend Space delta 48 files PASS 233 tar 2b731aef; delta's own
-- 0009 was refresh revocation, already main 0007, so this takes
-- main's next slot 0009 after 0008 entitlement/ledger).
-- Auto-recharge is unstoreable: CHECK (auto_recharge = 0). Rows
-- are integer $0..$10 manual topups/clawbacks with evidence ref;
-- cumulative net <= $10 and dual control at >= $1 are enforced in
-- src/prepaid.ts (and must be re-checked in the atomic writer
-- before any topup path is wired; no writer exists yet, no spend).

CREATE TABLE provider_prepaid_topups (
  topup_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('topup', 'clawback')),
  amount_usd_micros INTEGER NOT NULL
    CHECK (amount_usd_micros BETWEEN 1 AND 10000000),
  auto_recharge INTEGER NOT NULL CHECK (auto_recharge = 0),
  evidence_ref TEXT NOT NULL CHECK (
    length(evidence_ref) BETWEEN 1 AND 128 AND
    evidence_ref NOT GLOB '*[^A-Za-z0-9._-]*'
  ),
  writer_id TEXT NOT NULL CHECK (
    length(writer_id) BETWEEN 1 AND 128 AND
    writer_id NOT GLOB '*[^A-Za-z0-9._-]*'
  ),
  confirmer_id TEXT CHECK (
    confirmer_id IS NULL OR (
      length(confirmer_id) BETWEEN 1 AND 128 AND
      confirmer_id NOT GLOB '*[^A-Za-z0-9._-]*' AND
      confirmer_id <> writer_id
    )
  ),
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0)
);
CREATE INDEX idx_prepaid_created ON provider_prepaid_topups(created_at_ms);

-- Server-counted active Free denominator (src/active-free.ts):
-- distinct Free users by last_seen_at, trailing 30 UTC days.
CREATE INDEX idx_users_tier_last_seen ON users(tier, last_seen_at);
