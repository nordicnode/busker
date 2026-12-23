-- Busker house ads D1 migration 0013: close the pause-edit-resume
-- re-approval bypass left open by 0012.
--
-- 0012's house_creatives_guard_update requires a strictly newer
-- approved_at when an APPROVED creative's content changes in an
-- approved -> approved update. It did not look at content changed
-- while the row was paused/pending/rejected, so two updates under
-- the ORIGINAL approval served unreviewed content:
--
--   UPDATE house_creatives SET status = 'paused',
--     destination_url = 'https://evil.busker.dev/x' WHERE id = 'a';
--   UPDATE house_creatives SET status = 'approved' WHERE id = 'a';
--
-- The row then passed every guard and appeared in
-- house_servable_creatives with the old approved_by/approved_at.
--
-- Rule added here, in SQL so it holds for every isolate: once a
-- creative carries an approval stamp, any content change (headline,
-- display_domain, destination_url, advertiser), in ANY status, must
-- either clear approved_at (the approval is void) or set a strictly
-- newer approved_at (re-approval). Pausing, resuming, or rejecting
-- without a content change is unaffected. Enables nothing; serving
-- stays disabled in code.
--
-- Apply AFTER 0012: wrangler d1 migrations apply <DB_NAME>

CREATE TRIGGER house_creatives_stale_approval_guard
BEFORE UPDATE ON house_creatives
WHEN OLD.approved_at IS NOT NULL
  AND (NEW.headline <> OLD.headline
    OR NEW.display_domain <> OLD.display_domain
    OR NEW.destination_url <> OLD.destination_url
    OR NEW.advertiser <> OLD.advertiser)
  AND NEW.approved_at IS NOT NULL
  AND NEW.approved_at <= OLD.approved_at
BEGIN SELECT RAISE(ABORT, 'creative_invalid'); END;
