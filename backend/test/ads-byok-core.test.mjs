// ADS BYOK core (Space149 selective, nordicnode009@gmail.com):
// ads fund Busker-served inference only. A BYOK route (own key,
// direct to provider) never carries ads, even on a Free account;
// junk route fails closed; absent route keeps plan-only behaviour.
// Serving stays disabled by default; placeholders never serve.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isEligible, routeAdsReason } from "../src/ads/house.mjs";
import { adsNext, handleAdsNextRequest } from "../src/ads/next.mjs";

const base = { plan: "free", turnCount: 9, viewableTodayHouseTotal: 0 };

test("routeAdsReason: byok refuses, pool/promo pass, junk fails closed", () => {
  assert.equal(routeAdsReason("byok"), "byok_route_no_ads");
  assert.equal(routeAdsReason(" BYOK "), "byok_route_no_ads");
  assert.equal(routeAdsReason("pool"), null);
  assert.equal(routeAdsReason("promo"), null);
  assert.equal(routeAdsReason(undefined), null);
  assert.equal(routeAdsReason(null), null);
  assert.equal(routeAdsReason("direct"), "route_unknown_no_ads");
  assert.equal(routeAdsReason(42), "route_unknown_no_ads");
  assert.equal(routeAdsReason({}), "route_unknown_no_ads");
});

test("isEligible: free plan on byok route is ineligible", () => {
  assert.equal(isEligible(base).eligible, true);
  assert.equal(isEligible({ ...base, route: "pool" }).eligible, true);
  const byok = isEligible({ ...base, route: "byok" });
  assert.equal(byok.eligible, false);
  assert.deepEqual(byok.reasons, ["byok_route_no_ads"]);
  assert.equal(isEligible({ ...base, plan: "guest", route: "byok" }).eligible, false);
  assert.equal(isEligible({ ...base, route: "junk" }).eligible, false);
});

test("adsNext: byok route serves nothing even when enabled", () => {
  const approved = [{
    id: "house1", headline: "Busker house", displayDomain: "busker.dev",
    destinationUrl: "https://busker.dev/x", advertiser: "Busker",
    status: "approved", approvedBy: "hal", approvedAt: "2026-12-23",
  }];
  const ok = adsNext({ enabled: true, creatives: approved, ...base, route: "pool" });
  assert.ok(ok.ad);
  const byok = adsNext({ enabled: true, creatives: approved, ...base, route: "byok" });
  assert.equal(byok.ad, null);
  assert.equal(byok.reason, "byok_route_no_ads");
});

test("handleAdsNextRequest: query route=byok suppresses; context route wins", () => {
  const q = { plan: "free", turnCount: "9", viewableTodayHouseTotal: "0", route: "byok" };
  const suppressed = handleAdsNextRequest({ query: q, enabled: true });
  assert.equal(suppressed.body.ad, null);
  assert.equal(suppressed.body.reason, "byok_route_no_ads");
  // Server context is authoritative over the query in both directions.
  const ctx = handleAdsNextRequest({
    query: { ...q, route: "pool" },
    enabled: true, route: "byok",
  });
  assert.equal(ctx.body.reason, "byok_route_no_ads");
});
