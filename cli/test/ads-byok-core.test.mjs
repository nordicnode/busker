// ADS BYOK core, CLI mirror (Space149 selective): a Free account on
// its own key (BYOK route) gets no ads and no ad fetch at all --
// BYOK must not phone home for an ad slot it will never show.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fetchHouseAdLine, houseAdEligibility, routeAdsReason,
} from "../src/busker/overlay.mjs";

const base = { enabled: true, tier: "free", turnCount: 9, viewableToday: 0 };

test("houseAdEligibility: byok route ineligible on free/guest", () => {
  assert.equal(houseAdEligibility(base).eligible, true);
  assert.equal(houseAdEligibility({ ...base, route: "pool" }).eligible, true);
  assert.equal(houseAdEligibility({ ...base, route: "promo" }).eligible, true);
  assert.equal(
    houseAdEligibility({ ...base, route: "byok" }).reason, "byok_route_no_ads");
  assert.equal(
    houseAdEligibility({ ...base, tier: "guest", route: "BYOK" }).reason,
    "byok_route_no_ads");
  assert.equal(
    houseAdEligibility({ ...base, route: "junk" }).reason,
    "route_unknown_no_ads");
  assert.equal(routeAdsReason(undefined), null);
});

test("fetchHouseAdLine: byok route never fetches", async () => {
  let calls = 0;
  const fetchFn = async () => { calls += 1; throw new Error("must not fetch"); };
  const env = {
    BUSKER_API_URL: "https://api.busker.dev",
    BUSKER_HOUSE_ADS_ENABLED: "1",
  };
  const line = await fetchHouseAdLine({
    env, fetchFn, tier: "free", route: "byok", turnCount: 9, viewableToday: 0,
  });
  assert.equal(line, null);
  assert.equal(calls, 0);
});
