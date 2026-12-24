// ADS Space171 expiry remainder selective (nordicnode009@gmail.com
// CLI928/backend777 expiry f1cf1470 vs c1415ed; exact Space source
// not received HAL-side, repo-native port, not verbatim): CLI
// render/fetch expiry enforcement. Serving disabled.
import test from "node:test";
import assert from "node:assert/strict";
import {
  creativeExpiryReason, fetchHouseAdLine, renderHouseAd,
  renderableHouseAd,
} from "../src/busker/overlay.mjs";
import { guardedNextAd } from "../src/busker/suppression.mjs";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const creative = (id, extra = {}) => ({
  id, headline: "Hi there", displayDomain: "busker.dev",
  destinationUrl: `https://busker.dev/${id}`, advertiser: "Busker",
  status: "approved", approvedBy: "hal", approvedAt: "2026-12-01",
  type: "house", ...extra,
});

test("expiry parse mirror: earliest spelling, real calendar, tz", () => {
  assert.equal(creativeExpiryReason(
    creative("a", { expiresAt: NOW + 99_999, expires_at: NOW - 1 }), NOW),
    "creative_expired");
  for (const junk of ["2026-02-31", "2026-12-23 12:00",
    "2026-12-23T25:00:00Z"]) {
    assert.equal(creativeExpiryReason(
      creative("a", { expiresAt: junk }), NOW),
      "creative_expiry_invalid", junk);
  }
  assert.equal(creativeExpiryReason(
    creative("a", { expiresAt: "2027-01-01" }), NOW), null);
});

test("render: expired/junk/unprovable expiry renders nothing", () => {
  assert.equal(renderHouseAd(creative("a", { expiresAt: NOW - 1 }),
    { width: 80, nowMs: NOW }), null);
  assert.equal(renderHouseAd(creative("a", { expiresAt: "soon" }),
    { width: 80, nowMs: NOW }), null);
  assert.equal(renderHouseAd(creative("a", { expiresAt: NOW + 1 }),
    { width: 80 }), null); // no host clock
  assert.ok(renderHouseAd(creative("a", { expiresAt: NOW + 1 }),
    { width: 80, nowMs: NOW }));
  assert.equal(renderableHouseAd(
    creative("a", { expiresAt: NOW - 1 }), NOW), null);
  // No expiry at all keeps the legacy render path.
  assert.ok(renderHouseAd(creative("a"), { width: 80 }));
});

test("guardedNextAd: expired creative is not selected", () => {
  const d = guardedNextAd({ creatives: [
    creative("old", { expiresAt: NOW - 1 }),
    creative("new", { expiresAt: NOW + 99_999 }),
  ], nowMs: NOW, width: 80, plan: "free", route: "pool", turnCount: 4 });
  assert.equal(d.creativeId, "new");
  const dead = guardedNextAd({ creatives: [
    creative("old", { expiresAt: NOW - 1 })], nowMs: NOW, width: 80,
    plan: "free", route: "pool", turnCount: 4 });
  assert.equal(dead.eligible, false);
  assert.equal(dead.row, null);
});

test("fetch: served ad expiring before render is dropped", async () => {
  const env = { BUSKER_HOUSE_ADS_ENABLED: "1",
    BUSKER_API_URL: "https://api.busker.dev" };
  const fetchFn = async () => ({
    ok: true,
    json: async () => ({ ad: creative("a", { expiresAt: NOW - 1 }) }),
  });
  const line = await fetchHouseAdLine({ env, fetchFn, tier: "free",
    route: "pool", turnCount: 4, viewableToday: 0, width: 80,
    nowMs: NOW });
  assert.equal(line, null);
});
