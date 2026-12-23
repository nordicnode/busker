-- Busker house ads D1 migration 0005 (B-021, house-only launch).
--
-- Placeholder state serves NOTHING: the 4 seeded creatives are
-- status='pending', destinations are busker.example placeholders, and
-- approved_by/approved_at are NULL. house_servable_creatives is empty
-- until HAL/Mikey approve a creative with a real https destination,
-- display domain, approver and timestamp. A CHECK below also forbids
-- approving any .example destination, so placeholders cannot be
-- flipped live by a status change alone.
--
-- Counting rules enforced in the database, not just app code:
--   * served/viewable/clicked counted separately, always;
--   * dedupe by PRIMARY KEY (impression_id, event_type): replaying an
--     event inserts nothing and fires no counter trigger (one click
--     per impression falls out of this);
--   * viewable requires >=1000ms continuous focus or user action;
--   * only viewable consumes the house cap of 6/day/user TOTAL
--     (aggregate across creatives, keyed install_day_hash+local_date):
--     the 7th viewable insert aborts with 'daily_cap_reached' and is
--     not recorded; house_daily_counters.viewable CHECK 0..6 is the
--     backstop. Served/clicked never cap.
--   * allowlisted columns only: no prompt/code/path/repo/remote or
--     identity data has anywhere to land. install_day_hash is an
--     opaque daily bucket supplied by the host.
--
-- Direct/paid/affiliate/sponsor tables are deliberately absent:
-- house-only at launch (never-lose-money), aggregate direct cap is
-- Mikey decision #6 and is not invented here.
--
-- Apply (HAL, on landing): wrangler d1 migrations apply <DB_NAME>
-- Idempotent seed inserts make a re-run of the seed section harmless;
-- CREATE TABLE/INDEX/VIEW/TRIGGER assume a fresh migration ledger.

CREATE TABLE house_creatives (
  id TEXT PRIMARY KEY
    CHECK (length(id) BETWEEN 1 AND 128 AND instr(id, ';') = 0),
  headline TEXT NOT NULL CHECK (length(headline) BETWEEN 1 AND 80),
  display_domain TEXT NOT NULL CHECK (length(display_domain) BETWEEN 1 AND 253),
  destination_url TEXT NOT NULL CHECK (
    destination_url LIKE 'https://%'
    AND length(destination_url) < 2083
    AND (
      destination_url = 'https://' || display_domain
      OR destination_url LIKE 'https://' || display_domain || '/%'
      OR destination_url LIKE 'https://%.' || display_domain
      OR destination_url LIKE 'https://%.' || display_domain || '/%'
    )
  ),
  advertiser TEXT NOT NULL DEFAULT 'Busker'
    CHECK (length(advertiser) BETWEEN 1 AND 128),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'paused')),
  approved_by TEXT,
  approved_at INTEGER,
  -- Approved means a named approver + timestamp, and never a
  -- placeholder .example destination/display domain.
  CHECK (
    status <> 'approved'
    OR (
      approved_by IS NOT NULL AND length(approved_by) >= 1
      AND approved_at IS NOT NULL
      AND display_domain NOT LIKE '%.example'
      AND destination_url NOT LIKE 'https://%.example/%'
      AND destination_url NOT LIKE 'https://%.example'
    )
  )
);

-- Placeholder house creatives: copy-only, pending, .example, serve
-- nothing. Headlines match PLACEHOLDER_HOUSE_CREATIVES in
-- backend/src/ads/house.mjs exactly.
INSERT OR IGNORE INTO house_creatives
  (id, headline, display_domain, destination_url, advertiser, status, approved_by, approved_at)
VALUES
  ('waitlist', 'Join the Busker waitlist for launch updates',       'busker.example', 'https://busker.example/waitlist', 'Busker', 'pending', NULL, NULL),
  ('github',   'Star Busker on GitHub to follow development',       'busker.example', 'https://busker.example/github',   'Busker', 'pending', NULL, NULL),
  ('plus',     'Join the Busker Plus waitlist for early access',    'busker.example', 'https://busker.example/plus',     'Busker', 'pending', NULL, NULL),
  ('sponsor',  'Sponsor Busker to reach terminal-first developers', 'busker.example', 'https://busker.example/sponsor',  'Busker', 'pending', NULL, NULL);

CREATE TABLE house_impression_events (
  impression_id TEXT NOT NULL
    CHECK (length(impression_id) BETWEEN 1 AND 128 AND instr(impression_id, ';') = 0),
  event_type TEXT NOT NULL
    CHECK (event_type IN ('served', 'viewable', 'clicked')),
  creative_id TEXT NOT NULL REFERENCES house_creatives (id),
  install_day_hash TEXT NOT NULL
    CHECK (length(install_day_hash) BETWEEN 1 AND 128 AND instr(install_day_hash, ';') = 0),
  local_date TEXT NOT NULL CHECK (
    local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND date(local_date) IS local_date
  ),
  focused_continuous_ms INTEGER NOT NULL DEFAULT 0
    CHECK (focused_continuous_ms >= 0),
  user_action INTEGER NOT NULL DEFAULT 0 CHECK (user_action IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT 0,
  -- Viewable is >=1000ms continuous focus or a user action, in SQL too.
  CHECK (
    event_type <> 'viewable'
    OR focused_continuous_ms >= 1000
    OR user_action = 1
  ),
  PRIMARY KEY (impression_id, event_type)
);

-- Per-user-per-day house totals: the cap counter. viewable is the
-- aggregate across ALL house creatives (not per-creative).
CREATE TABLE house_daily_counters (
  install_day_hash TEXT NOT NULL
    CHECK (length(install_day_hash) BETWEEN 1 AND 128 AND instr(install_day_hash, ';') = 0),
  local_date TEXT NOT NULL CHECK (
    local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND date(local_date) IS local_date
  ),
  served INTEGER NOT NULL DEFAULT 0 CHECK (served >= 0),
  viewable INTEGER NOT NULL DEFAULT 0 CHECK (viewable BETWEEN 0 AND 6),
  clicked INTEGER NOT NULL DEFAULT 0 CHECK (clicked >= 0),
  PRIMARY KEY (install_day_hash, local_date)
);

-- Per-creative daily reporting totals (served/viewable/clicked
-- separate). Reporting only; the cap reads house_daily_counters.
CREATE TABLE house_daily_creative_stats (
  local_date TEXT NOT NULL CHECK (
    local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND date(local_date) IS local_date
  ),
  creative_id TEXT NOT NULL REFERENCES house_creatives (id),
  served INTEGER NOT NULL DEFAULT 0 CHECK (served >= 0),
  viewable INTEGER NOT NULL DEFAULT 0 CHECK (viewable >= 0),
  clicked INTEGER NOT NULL DEFAULT 0 CHECK (clicked >= 0),
  PRIMARY KEY (local_date, creative_id)
);

-- Cap gate: the 7th viewable for a user/day aborts before insert, so
-- it is never recorded and counters never move. Duplicate replays
-- never reach here as new rows (PK conflict / host pre-check), so a
-- duplicate at cap is a no-op, not an error.
CREATE TRIGGER house_viewable_cap_gate
BEFORE INSERT ON house_impression_events
WHEN NEW.event_type = 'viewable'
  AND NOT EXISTS (
    SELECT 1 FROM house_impression_events
    WHERE impression_id = NEW.impression_id
      AND event_type = NEW.event_type
  )
  AND COALESCE((
    SELECT viewable FROM house_daily_counters
    WHERE install_day_hash = NEW.install_day_hash
      AND local_date = NEW.local_date
  ), 0) >= 6
BEGIN
  SELECT RAISE(ABORT, 'daily_cap_reached');
END;

-- Counters move only on an actually-inserted event row, exactly once
-- per (impression_id, event_type).
CREATE TRIGGER house_event_counters
AFTER INSERT ON house_impression_events
BEGIN
  INSERT INTO house_daily_counters
    (install_day_hash, local_date, served, viewable, clicked)
  VALUES (
    NEW.install_day_hash, NEW.local_date,
    NEW.event_type = 'served',
    NEW.event_type = 'viewable',
    NEW.event_type = 'clicked'
  )
  ON CONFLICT (install_day_hash, local_date) DO UPDATE SET
    served   = served   + (NEW.event_type = 'served'),
    viewable = viewable + (NEW.event_type = 'viewable'),
    clicked  = clicked  + (NEW.event_type = 'clicked');

  INSERT INTO house_daily_creative_stats
    (local_date, creative_id, served, viewable, clicked)
  VALUES (
    NEW.local_date, NEW.creative_id,
    NEW.event_type = 'served',
    NEW.event_type = 'viewable',
    NEW.event_type = 'clicked'
  )
  ON CONFLICT (local_date, creative_id) DO UPDATE SET
    served   = served   + (NEW.event_type = 'served'),
    viewable = viewable + (NEW.event_type = 'viewable'),
    clicked  = clicked  + (NEW.event_type = 'clicked');
END;

CREATE INDEX idx_house_creatives_status
  ON house_creatives (status);
CREATE INDEX idx_house_events_user_day
  ON house_impression_events (install_day_hash, local_date, event_type);
CREATE INDEX idx_house_events_creative_day
  ON house_impression_events (creative_id, local_date, event_type);

-- The only rows GET /v1/ads/next may ever serve. Empty while every
-- creative is a pending .example placeholder.
CREATE VIEW house_servable_creatives AS
SELECT id, headline, display_domain, destination_url, advertiser,
       status, approved_by, approved_at
FROM house_creatives
WHERE status = 'approved'
  AND approved_by IS NOT NULL
  AND approved_at IS NOT NULL
  AND destination_url LIKE 'https://%'
  AND display_domain NOT LIKE '%.example'
  AND destination_url NOT LIKE 'https://%.example/%'
  AND destination_url NOT LIKE 'https://%.example';
