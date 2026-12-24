// ADS Space171 selective (nordicnode009@gmail.com, CLI923/backend772
// vs f406ec6; exact Space source not received HAL-side, repo-native
// port, not verbatim): slot/rotation/kill-pool enforcement, house
// expiry next-slot, first-turns remainder. Serving disabled.
import test from "node:test";
import assert from "node:assert/strict";
import { createCoreSlot } from "../src/ads/core-slot.mjs";
import { adsNext, handleAdsNextRequest } from "../src/ads/next.mjs";
import { creativeExpiryReason } from "../src/ads/house.mjs";

const ok = { enabled: true, tier: "free", turnCount: 4, viewableToday: 0,
  width: 80, slotId: "s1", creativeId: "h1", nowMs: 1000 };
const creative = (id, extra = {}) => ({
  id, headline: "Hi there", displayDomain: "busker.dev",
  destinationUrl: `https://busker.dev/${id}`, advertiser: "Busker",
  status: "approved", approvedBy: "hal", approvedAt: "2026-12-01",
  type: "house", ...extra,
});
const NOW = Date.parse("2026-12-23T12:00:00Z");
const base = { enabled: true, killSwitch: false, plan: "free",
  route: "pool", turnCount: 4, viewableTodayHouseTotal: 0, index: 0 };

test("core slot: junk kill/route/pool fail closed, $0 pool allowed", () => {
  for (const [patch, reason] of [
    [{ killSwitch: "yes" }, "kill_switch"],
    [{ route: "byok" }, "byok_route_no_ads"],
    [{ route: "junk" }, "route_unknown_no_ads"],
    [{ poolUsdMicros: -5 }, "pool_invalid"],
    [{ poolUsdMicros: 2_000_000 }, "pool_invalid"],
  ]) {
    assert.equal(createCoreSlot().reserve({ ...ok, ...patch }).reason,
      reason, JSON.stringify(patch));
  }
  assert.equal(createCoreSlot().reserve(
    { ...ok, killSwitch: false, route: "pool", poolUsdMicros: 0 }).state,
    "reserved");
});

test("core slot: kill flip after reserve blocks render+count", () => {
  const s = createCoreSlot();
  s.reserve(ok);
  assert.equal(s.render({ slotId: "s1", nowMs: 2000, killSwitch: true }).reason,
    "kill_switch");
  assert.equal(s.render({ slotId: "s1", nowMs: 2000 }).state, "rendered");
  const v = s.viewable({ slotId: "s1", nowMs: 3000, enabled: false,
    userAction: true });
  assert.equal(v.counted, false);
  assert.equal(s.viewable({ slotId: "s1", nowMs: 3000,
    userAction: true }).counted, true);
});

test("house expiry: expired skipped to next slot, junk/unprovable rejected", () => {
  const expired = creative("old", { expiresAt: "2020-01-01T00:00:00Z" });
  const fresh = creative("new", { expiresAt: "2999-01-01T00:00:00Z" });
  const d = adsNext({ ...base, creatives: [expired, fresh], nowMs: NOW });
  assert.equal(d.ad?.id, "new");
  assert.deepEqual(d.rejected,
    [{ id: "old", errors: ["creative_expired"] }]);
  const noClock = adsNext({ ...base, creatives: [fresh] });
  assert.equal(noClock.ad, null);
  assert.deepEqual(noClock.rejected,
    [{ id: "new", errors: ["creative_expiry_unknown"] }]);
  for (const junk of ["soon", 0, -1, 1.5, {}, "2026-13-40"]) {
    assert.equal(creativeExpiryReason(
      creative("x", { expiresAt: junk }), NOW),
      "creative_expiry_invalid", String(junk));
  }
  assert.equal(creativeExpiryReason(creative("x"), null), null);
  assert.equal(creativeExpiryReason(
    creative("x", { expires_at: NOW }), NOW), "creative_expired");
});

test("house expiry: client query clock cannot resurrect expired creative", () => {
  const expired = creative("old", { expiresAt: "2020-01-01T00:00:00Z" });
  const res = handleAdsNextRequest({
    method: "GET",
    query: { plan: "free", route: "pool", turnCount: "4",
      viewableTodayHouseTotal: "0", nowMs: "0" },
    enabled: true, killSwitch: false, creatives: [expired], nowMs: NOW,
  });
  assert.equal(res.body.ad, null);
  assert.deepEqual(res.body.rejected,
    [{ id: "old", errors: ["creative_expired"] }]);
});

test("first-turns remainder: junk turn counts never serve", () => {
  for (const turnCount of [-1, 3.5, "4", NaN, null, undefined]) {
    const d = adsNext({ ...base, creatives: [creative("a")], turnCount,
      nowMs: NOW });
    assert.equal(d.ad, null, String(turnCount));
  }
  assert.equal(adsNext({ ...base, creatives: [creative("a")],
    turnCount: 3, nowMs: NOW }).reason, "first_turns_suppressed");
  assert.equal(adsNext({ ...base, creatives: [creative("a")],
    turnCount: 4, nowMs: NOW }).ad?.id, "a");
});

test("waterfall: expired creative skipped, index stays aligned", async () => {
  const { decideWaterfall } = await import("../src/ads/waterfall.mjs");
  const expired = creative("old", { expiresAt: "2020-01-01T00:00:00Z" });
  const fresh = creative("new", { expiresAt: "2999-01-01T00:00:00Z" });
  const d = decideWaterfall({ ...base, creatives: [expired, fresh],
    nowMs: NOW });
  assert.equal(d.tier, "house");
  assert.equal(d.ad?.id, "new");
  const dead = decideWaterfall({ ...base, creatives: [expired],
    nowMs: NOW });
  assert.equal(dead.ad, null);
});
