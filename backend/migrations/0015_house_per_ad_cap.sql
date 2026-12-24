-- Busker house ads: per-ad viewable cap in D1 (cap 3/ad/day).
--
-- The total cap (6 viewable/day/user, migration 0005) and the
-- per-ad cap (3 viewable/day/user for one creative) are both
-- house terms. Until now only the total was enforced in SQL; the
-- per-ad cap lived in the in-memory endpoint and in rotation,
-- so a client posting impressions directly to a D1-backed
-- isolate could record a 4th viewable for one creative while
-- total headroom remained. This trigger closes that: the 4th
-- viewable for one (install_day_hash, local_date, creative_id)
-- aborts 'per_ad_cap_reached' before insert, is never recorded,
-- and counters never move. Duplicate replays never reach here
-- as new rows (PK conflict), so a replay at the per-ad cap is a
-- no-op, not an error — same contract as the total cap gate.
-- Served/clicked never cap. Serving stays disabled in code;
-- placeholder creatives serve nothing and earn zero.
CREATE TRIGGER house_per_ad_viewable_cap_gate
BEFORE INSERT ON house_impression_events
WHEN NEW.event_type = 'viewable'
  AND NOT EXISTS (
    SELECT 1 FROM house_impression_events
    WHERE impression_id = NEW.impression_id
      AND event_type = NEW.event_type
  )
  AND (
    SELECT COUNT(*) FROM house_impression_events
    WHERE install_day_hash = NEW.install_day_hash
      AND local_date = NEW.local_date
      AND creative_id = NEW.creative_id
      AND event_type = 'viewable'
  ) >= 3
BEGIN
  SELECT RAISE(ABORT, 'per_ad_cap_reached');
END;

-- Supports the per-ad read (GROUP BY creative_id for one
-- bucket/day) and the gate's count above.
CREATE INDEX idx_house_events_bucket_creative_day
  ON house_impression_events
    (install_day_hash, local_date, creative_id, event_type);
