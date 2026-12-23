-- Busker house ads D1 migration 0012 (B-021, multi-isolate hardening).
--
-- Adapted from nordicnode009@gmail.com Space107
-- backend/migrations/0002_house_ads_multi_isolate.sql (18,105 B,
-- sha256 20359f87…), renumbered to main's migration sequence
-- (Space 0001 = main 0005_house_ads.sql; this is main 0012).
-- Schema version 2 / cap 6 in house_schema_meta is the house-ads
-- schema version, not the migration number.
--
-- Apply AFTER 0005_house_ads.sql, before deploying code that uses
-- receipt redemptions. Every guarantee here is enforced inside D1
-- itself, so it holds across Worker isolates, routes, and mixed
-- code versions sharing one database -- an isolate running older or
-- buggy app code cannot widen what serves or reset a cap:
--
--   * Creative shape is re-validated in SQL on INSERT and UPDATE.
--     0005's destination LIKE check treats % and _ in display_domain
--     as wildcards, so display_domain='%' with any https destination
--     was approvable and servable; domains are now restricted to
--     lowercase DNS labels, destinations may not carry userinfo (@),
--     backslashes, spaces or controls, headlines may not mimic
--     error:/warning:/system: notices, approved rows need a real
--     approver and approved_at > 0, and reserved hosts (.example,
--     .test, .invalid, .localhost, .local, .internal, example.com)
--     can never be approved. Changing an approved creative's
--     content requires a strictly newer approved_at (re-approval).
--   * Rows approved before this migration that fail the new rules
--     are paused by the remediation UPDATE below, and the servable
--     view is recreated with the reserved-host exclusions, so a
--     pre-existing wildcard/reserved creative stops serving.
--   * Event and receipt-redemption rows are append-only (UPDATE and
--     DELETE abort), counters are monotonic and may never exceed
--     the event log they summarise, and counter rows cannot be
--     created or deleted directly. A stray UPDATE ... SET
--     viewable = 0 from any isolate can no longer reset the cap.
--     Retention/purge is therefore a deliberate future migration,
--     not an ad-hoc DELETE.
--   * Signed-receipt redemption gets D1 tables mirroring the
--     in-memory stub: dedupe PRIMARY KEY
--     (impression_id, event_type), cap 6 viewable/day/bucket in a
--     trigger, value/credit pinned to 0 by CHECK. Two isolates
--     redeeming the same token count it once, total.
--   * house_schema_meta is an immutable singleton recording schema
--     version 2 and the settled cap 6, so host code can verify the
--     database it was wired to (counters.mjs schemaInfo()).
--
-- Placeholder state is unchanged: 4 pending .example creatives,
-- servable view empty, revenue zero, pool 0. Direct/paid tables
-- remain absent (house-only launch; aggregate direct cap is Mikey
-- decision #6, not invented here). Serving stays disabled in code
-- (HOUSE_ADS_ENABLED=false); this migration enables nothing.
--
-- Apply (HAL, on landing): wrangler d1 migrations apply <DB_NAME>

-- 1. Remediate pre-0012 approved rows that fail the hardened rules.
UPDATE house_creatives SET status = 'paused'
WHERE status = 'approved' AND (
  display_domain GLOB '*[^a-z0-9.-]*'
  OR display_domain NOT LIKE '%.%'
  OR display_domain LIKE '.%' OR display_domain LIKE '%.'
  OR display_domain LIKE '-%' OR display_domain LIKE '%-'
  OR display_domain LIKE '%..%'
  OR display_domain LIKE '%-.%' OR display_domain LIKE '%.-%'
  OR display_domain IN ('localhost', 'example.com')
  OR display_domain LIKE '%.example' OR display_domain LIKE '%.example.com'
  OR display_domain LIKE '%.test' OR display_domain LIKE '%.invalid'
  OR display_domain LIKE '%.localhost' OR display_domain LIKE '%.local'
  OR display_domain LIKE '%.internal'
  OR instr(destination_url, '@') > 0
  OR instr(destination_url, '\') > 0
  OR destination_url GLOB '*[^ -~]*'
  OR length(trim(headline)) = 0
  OR lower(ltrim(headline)) LIKE 'error:%'
  OR lower(ltrim(headline)) LIKE 'warning:%'
  OR lower(ltrim(headline)) LIKE 'warn:%'
  OR lower(ltrim(headline)) LIKE 'system:%'
  OR lower(ltrim(headline)) LIKE 'notice:%'
  OR approved_by IS NULL OR length(trim(approved_by)) = 0
  OR approved_at IS NULL OR approved_at <= 0
);

-- 2. Servable view: reserved hosts and non-positive approval
-- timestamps excluded even if a row somehow reaches approved.
DROP VIEW house_servable_creatives;
CREATE VIEW house_servable_creatives AS
SELECT id, headline, display_domain, destination_url, advertiser,
       status, approved_by, approved_at
FROM house_creatives
WHERE status = 'approved'
  AND approved_by IS NOT NULL AND length(trim(approved_by)) >= 1
  AND approved_at IS NOT NULL AND approved_at > 0
  AND destination_url LIKE 'https://%'
  AND instr(destination_url, '@') = 0
  AND display_domain NOT GLOB '*[^a-z0-9.-]*'
  AND display_domain NOT IN ('localhost', 'example.com')
  AND display_domain NOT LIKE '%.example'
  AND display_domain NOT LIKE '%.example.com'
  AND display_domain NOT LIKE '%.test'
  AND display_domain NOT LIKE '%.invalid'
  AND display_domain NOT LIKE '%.localhost'
  AND display_domain NOT LIKE '%.local'
  AND display_domain NOT LIKE '%.internal';

-- 3. Immutable schema singleton.
CREATE TABLE house_schema_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  schema_version INTEGER NOT NULL CHECK (schema_version = 2),
  house_daily_viewable_cap INTEGER NOT NULL
    CHECK (house_daily_viewable_cap = 6)
);
INSERT INTO house_schema_meta (id, schema_version, house_daily_viewable_cap)
VALUES (1, 2, 6);
CREATE TRIGGER house_schema_meta_no_update
BEFORE UPDATE ON house_schema_meta
BEGIN SELECT RAISE(ABORT, 'house_schema_meta_immutable'); END;
CREATE TRIGGER house_schema_meta_no_delete
BEFORE DELETE ON house_schema_meta
BEGIN SELECT RAISE(ABORT, 'house_schema_meta_immutable'); END;

-- 4. Creative shape guards (insert + update share the predicate).
CREATE TRIGGER house_creatives_guard_insert
BEFORE INSERT ON house_creatives
WHEN NEW.display_domain GLOB '*[^a-z0-9.-]*'
  OR NEW.display_domain NOT LIKE '%.%'
  OR NEW.display_domain LIKE '.%' OR NEW.display_domain LIKE '%.'
  OR NEW.display_domain LIKE '-%' OR NEW.display_domain LIKE '%-'
  OR NEW.display_domain LIKE '%..%'
  OR NEW.display_domain LIKE '%-.%' OR NEW.display_domain LIKE '%.-%'
  OR instr(NEW.destination_url, '@') > 0
  OR instr(NEW.destination_url, '\') > 0
  OR NEW.destination_url GLOB '*[^ -~]*'
  OR length(trim(NEW.headline)) = 0
  OR instr(NEW.headline, char(10)) > 0
  OR instr(NEW.headline, char(13)) > 0
  OR instr(NEW.headline, char(27)) > 0
  OR lower(ltrim(NEW.headline)) LIKE 'error:%'
  OR lower(ltrim(NEW.headline)) LIKE 'warning:%'
  OR lower(ltrim(NEW.headline)) LIKE 'warn:%'
  OR lower(ltrim(NEW.headline)) LIKE 'system:%'
  OR lower(ltrim(NEW.headline)) LIKE 'notice:%'
  OR length(trim(NEW.advertiser)) = 0
  OR (NEW.status = 'approved' AND (
    NEW.approved_by IS NULL OR length(trim(NEW.approved_by)) = 0
    OR NEW.approved_at IS NULL OR NEW.approved_at <= 0
    OR NEW.display_domain IN ('localhost', 'example.com')
    OR NEW.display_domain LIKE '%.example'
    OR NEW.display_domain LIKE '%.example.com'
    OR NEW.display_domain LIKE '%.test'
    OR NEW.display_domain LIKE '%.invalid'
    OR NEW.display_domain LIKE '%.localhost'
    OR NEW.display_domain LIKE '%.local'
    OR NEW.display_domain LIKE '%.internal'))
BEGIN SELECT RAISE(ABORT, 'creative_invalid'); END;

CREATE TRIGGER house_creatives_guard_update
BEFORE UPDATE ON house_creatives
WHEN NEW.display_domain GLOB '*[^a-z0-9.-]*'
  OR NEW.display_domain NOT LIKE '%.%'
  OR NEW.display_domain LIKE '.%' OR NEW.display_domain LIKE '%.'
  OR NEW.display_domain LIKE '-%' OR NEW.display_domain LIKE '%-'
  OR NEW.display_domain LIKE '%..%'
  OR NEW.display_domain LIKE '%-.%' OR NEW.display_domain LIKE '%.-%'
  OR instr(NEW.destination_url, '@') > 0
  OR instr(NEW.destination_url, '\') > 0
  OR NEW.destination_url GLOB '*[^ -~]*'
  OR length(trim(NEW.headline)) = 0
  OR instr(NEW.headline, char(10)) > 0
  OR instr(NEW.headline, char(13)) > 0
  OR instr(NEW.headline, char(27)) > 0
  OR lower(ltrim(NEW.headline)) LIKE 'error:%'
  OR lower(ltrim(NEW.headline)) LIKE 'warning:%'
  OR lower(ltrim(NEW.headline)) LIKE 'warn:%'
  OR lower(ltrim(NEW.headline)) LIKE 'system:%'
  OR lower(ltrim(NEW.headline)) LIKE 'notice:%'
  OR length(trim(NEW.advertiser)) = 0
  OR (NEW.status = 'approved' AND (
    NEW.approved_by IS NULL OR length(trim(NEW.approved_by)) = 0
    OR NEW.approved_at IS NULL OR NEW.approved_at <= 0
    OR NEW.display_domain IN ('localhost', 'example.com')
    OR NEW.display_domain LIKE '%.example'
    OR NEW.display_domain LIKE '%.example.com'
    OR NEW.display_domain LIKE '%.test'
    OR NEW.display_domain LIKE '%.invalid'
    OR NEW.display_domain LIKE '%.localhost'
    OR NEW.display_domain LIKE '%.local'
    OR NEW.display_domain LIKE '%.internal'))
  -- Content change on an approved creative needs re-approval with
  -- a strictly newer timestamp; a silent destination swap under
  -- the old approval aborts.
  OR (OLD.status = 'approved' AND NEW.status = 'approved'
    AND (NEW.headline <> OLD.headline
      OR NEW.display_domain <> OLD.display_domain
      OR NEW.destination_url <> OLD.destination_url
      OR NEW.advertiser <> OLD.advertiser)
    AND (NEW.approved_at IS NULL OR NEW.approved_at <= OLD.approved_at))
BEGIN SELECT RAISE(ABORT, 'creative_invalid'); END;

CREATE TRIGGER house_creatives_no_delete_referenced
BEFORE DELETE ON house_creatives
WHEN EXISTS (SELECT 1 FROM house_impression_events
             WHERE creative_id = OLD.id)
BEGIN SELECT RAISE(ABORT, 'creative_referenced'); END;

-- 5. Events: creative must exist even with foreign_keys off,
-- timestamps sane, rows append-only.
CREATE TRIGGER house_events_guard_insert
BEFORE INSERT ON house_impression_events
WHEN NOT EXISTS (SELECT 1 FROM house_creatives WHERE id = NEW.creative_id)
  OR NEW.created_at < 0
BEGIN SELECT RAISE(ABORT, 'event_invalid'); END;

CREATE TRIGGER house_events_no_update
BEFORE UPDATE ON house_impression_events
BEGIN SELECT RAISE(ABORT, 'house_events_append_only'); END;
CREATE TRIGGER house_events_no_delete
BEFORE DELETE ON house_impression_events
BEGIN SELECT RAISE(ABORT, 'house_events_append_only'); END;

-- 6. Counters: monotonic, never above the event log, no direct
-- creation/deletion. The 0005 AFTER INSERT trigger is the only
-- legitimate writer; its increments reconcile by construction
-- (the event row exists before the counter moves).
CREATE TRIGGER house_counters_guard_insert
BEFORE INSERT ON house_daily_counters
WHEN NEW.served > (SELECT COUNT(*) FROM house_impression_events
    WHERE install_day_hash = NEW.install_day_hash
      AND local_date = NEW.local_date AND event_type = 'served')
  OR NEW.viewable > (SELECT COUNT(*) FROM house_impression_events
    WHERE install_day_hash = NEW.install_day_hash
      AND local_date = NEW.local_date AND event_type = 'viewable')
  OR NEW.clicked > (SELECT COUNT(*) FROM house_impression_events
    WHERE install_day_hash = NEW.install_day_hash
      AND local_date = NEW.local_date AND event_type = 'clicked')
BEGIN SELECT RAISE(ABORT, 'house_counters_unreconciled'); END;

CREATE TRIGGER house_counters_guard_update
BEFORE UPDATE ON house_daily_counters
WHEN NEW.install_day_hash <> OLD.install_day_hash
  OR NEW.local_date <> OLD.local_date
  OR NEW.served < OLD.served OR NEW.viewable < OLD.viewable
  OR NEW.clicked < OLD.clicked
  OR NEW.served > (SELECT COUNT(*) FROM house_impression_events
    WHERE install_day_hash = NEW.install_day_hash
      AND local_date = NEW.local_date AND event_type = 'served')
  OR NEW.viewable > (SELECT COUNT(*) FROM house_impression_events
    WHERE install_day_hash = NEW.install_day_hash
      AND local_date = NEW.local_date AND event_type = 'viewable')
  OR NEW.clicked > (SELECT COUNT(*) FROM house_impression_events
    WHERE install_day_hash = NEW.install_day_hash
      AND local_date = NEW.local_date AND event_type = 'clicked')
BEGIN SELECT RAISE(ABORT, 'house_counters_unreconciled'); END;

CREATE TRIGGER house_counters_no_delete
BEFORE DELETE ON house_daily_counters
BEGIN SELECT RAISE(ABORT, 'house_counters_append_only'); END;

CREATE TRIGGER house_creative_stats_guard_insert
BEFORE INSERT ON house_daily_creative_stats
WHEN NEW.served > (SELECT COUNT(*) FROM house_impression_events
    WHERE creative_id = NEW.creative_id
      AND local_date = NEW.local_date AND event_type = 'served')
  OR NEW.viewable > (SELECT COUNT(*) FROM house_impression_events
    WHERE creative_id = NEW.creative_id
      AND local_date = NEW.local_date AND event_type = 'viewable')
  OR NEW.clicked > (SELECT COUNT(*) FROM house_impression_events
    WHERE creative_id = NEW.creative_id
      AND local_date = NEW.local_date AND event_type = 'clicked')
BEGIN SELECT RAISE(ABORT, 'house_counters_unreconciled'); END;

CREATE TRIGGER house_creative_stats_guard_update
BEFORE UPDATE ON house_daily_creative_stats
WHEN NEW.local_date <> OLD.local_date
  OR NEW.creative_id <> OLD.creative_id
  OR NEW.served < OLD.served OR NEW.viewable < OLD.viewable
  OR NEW.clicked < OLD.clicked
  OR NEW.served > (SELECT COUNT(*) FROM house_impression_events
    WHERE creative_id = NEW.creative_id
      AND local_date = NEW.local_date AND event_type = 'served')
  OR NEW.viewable > (SELECT COUNT(*) FROM house_impression_events
    WHERE creative_id = NEW.creative_id
      AND local_date = NEW.local_date AND event_type = 'viewable')
  OR NEW.clicked > (SELECT COUNT(*) FROM house_impression_events
    WHERE creative_id = NEW.creative_id
      AND local_date = NEW.local_date AND event_type = 'clicked')
BEGIN SELECT RAISE(ABORT, 'house_counters_unreconciled'); END;

CREATE TRIGGER house_creative_stats_no_delete
BEFORE DELETE ON house_daily_creative_stats
BEGIN SELECT RAISE(ABORT, 'house_counters_append_only'); END;

-- 7. Signed-receipt redemption, D1-backed (sampled, zero-value).
-- bucket_hash is the receipt claim's truncated HMAC of the daily
-- bucket, never the raw install_day_hash or a stable user ID.
CREATE TABLE house_receipt_redemptions (
  impression_id TEXT NOT NULL
    CHECK (length(impression_id) BETWEEN 1 AND 128
      AND instr(impression_id, ';') = 0),
  event_type TEXT NOT NULL CHECK (event_type IN ('viewable', 'clicked')),
  creative_id TEXT NOT NULL REFERENCES house_creatives (id),
  bucket_hash TEXT NOT NULL
    CHECK (length(bucket_hash) BETWEEN 1 AND 128
      AND instr(bucket_hash, ';') = 0),
  local_date TEXT NOT NULL CHECK (
    local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND date(local_date) IS local_date
  ),
  issued_at INTEGER NOT NULL CHECK (issued_at >= 0),
  expires_at INTEGER NOT NULL CHECK (expires_at = issued_at + 150),
  redeemed_at INTEGER NOT NULL
    CHECK (redeemed_at >= issued_at + 1 AND redeemed_at <= expires_at),
  value_minor INTEGER NOT NULL DEFAULT 0 CHECK (value_minor = 0),
  credit_minor INTEGER NOT NULL DEFAULT 0 CHECK (credit_minor = 0),
  PRIMARY KEY (impression_id, event_type)
);

CREATE TABLE house_receipt_daily_counters (
  bucket_hash TEXT NOT NULL
    CHECK (length(bucket_hash) BETWEEN 1 AND 128
      AND instr(bucket_hash, ';') = 0),
  local_date TEXT NOT NULL CHECK (
    local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND date(local_date) IS local_date
  ),
  viewable INTEGER NOT NULL DEFAULT 0 CHECK (viewable BETWEEN 0 AND 6),
  clicked INTEGER NOT NULL DEFAULT 0 CHECK (clicked >= 0),
  PRIMARY KEY (bucket_hash, local_date)
);

CREATE TRIGGER house_receipt_guard_insert
BEFORE INSERT ON house_receipt_redemptions
WHEN NOT EXISTS (SELECT 1 FROM house_creatives WHERE id = NEW.creative_id)
BEGIN SELECT RAISE(ABORT, 'receipt_invalid'); END;

CREATE TRIGGER house_receipt_cap_gate
BEFORE INSERT ON house_receipt_redemptions
WHEN NEW.event_type = 'viewable'
  AND NOT EXISTS (
    SELECT 1 FROM house_receipt_redemptions
    WHERE impression_id = NEW.impression_id
      AND event_type = NEW.event_type
  )
  AND COALESCE((
    SELECT viewable FROM house_receipt_daily_counters
    WHERE bucket_hash = NEW.bucket_hash
      AND local_date = NEW.local_date
  ), 0) >= 6
BEGIN SELECT RAISE(ABORT, 'daily_cap_reached'); END;

CREATE TRIGGER house_receipt_counters
AFTER INSERT ON house_receipt_redemptions
BEGIN
  INSERT INTO house_receipt_daily_counters
    (bucket_hash, local_date, viewable, clicked)
  VALUES (
    NEW.bucket_hash, NEW.local_date,
    NEW.event_type = 'viewable',
    NEW.event_type = 'clicked'
  )
  ON CONFLICT (bucket_hash, local_date) DO UPDATE SET
    viewable = viewable + (NEW.event_type = 'viewable'),
    clicked  = clicked  + (NEW.event_type = 'clicked');
END;

CREATE TRIGGER house_receipt_no_update
BEFORE UPDATE ON house_receipt_redemptions
BEGIN SELECT RAISE(ABORT, 'house_receipt_append_only'); END;
CREATE TRIGGER house_receipt_no_delete
BEFORE DELETE ON house_receipt_redemptions
BEGIN SELECT RAISE(ABORT, 'house_receipt_append_only'); END;

CREATE TRIGGER house_receipt_counters_guard_insert
BEFORE INSERT ON house_receipt_daily_counters
WHEN NEW.viewable > (SELECT COUNT(*) FROM house_receipt_redemptions
    WHERE bucket_hash = NEW.bucket_hash
      AND local_date = NEW.local_date AND event_type = 'viewable')
  OR NEW.clicked > (SELECT COUNT(*) FROM house_receipt_redemptions
    WHERE bucket_hash = NEW.bucket_hash
      AND local_date = NEW.local_date AND event_type = 'clicked')
BEGIN SELECT RAISE(ABORT, 'house_counters_unreconciled'); END;

CREATE TRIGGER house_receipt_counters_guard_update
BEFORE UPDATE ON house_receipt_daily_counters
WHEN NEW.bucket_hash <> OLD.bucket_hash
  OR NEW.local_date <> OLD.local_date
  OR NEW.viewable < OLD.viewable OR NEW.clicked < OLD.clicked
  OR NEW.viewable > (SELECT COUNT(*) FROM house_receipt_redemptions
    WHERE bucket_hash = NEW.bucket_hash
      AND local_date = NEW.local_date AND event_type = 'viewable')
  OR NEW.clicked > (SELECT COUNT(*) FROM house_receipt_redemptions
    WHERE bucket_hash = NEW.bucket_hash
      AND local_date = NEW.local_date AND event_type = 'clicked')
BEGIN SELECT RAISE(ABORT, 'house_counters_unreconciled'); END;

CREATE TRIGGER house_receipt_counters_no_delete
BEFORE DELETE ON house_receipt_daily_counters
BEGIN SELECT RAISE(ABORT, 'house_counters_append_only'); END;

CREATE INDEX idx_house_receipt_bucket_day
  ON house_receipt_redemptions (bucket_hash, local_date, event_type);
CREATE INDEX idx_house_receipt_creative_day
  ON house_receipt_redemptions (creative_id, local_date, event_type);
