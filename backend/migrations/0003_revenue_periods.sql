-- Revenue recognition (ADR-0008): spread prepaid payments across the
-- period they cover, and net out refunds/clawbacks, so a month-long
-- sponsorship funds ~1/30 of its value per day instead of all at once.
-- NULL period = recognised entirely on the day received.
ALTER TABLE revenue_ledger ADD COLUMN period_start TEXT;
ALTER TABLE revenue_ledger ADD COLUMN period_end TEXT;
ALTER TABLE revenue_ledger ADD COLUMN refunded_usd_micros INTEGER NOT NULL DEFAULT 0;
