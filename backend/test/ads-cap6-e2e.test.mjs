// Cap6 e2e (nordicnode009@gmail.com Space165, selective main-native):
// 6 viewable/day/user TOTAL and <=3/ad/day in backend adsNext +
// impression endpoint. Serving disabled as shipped; fixtures are
// test-only approved house creatives, placeholders serve nothing.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/ads/house.mjs";
import { createImpressionEndpoint } from "../src/ads/impression.mjs";
import { adsNext } from "../src/ads/next.mjs";

const HOUSE = ["waitlist", "github"].map((id) => ({
  ...PLACEHOLDER_HOUSE_CREATIVES.find((c) => c.id === id),
  type: "house",
  displayDomain: "busker.dev",
  destinationUrl: `https://busker.dev/${id}`,
  status: "approved", approvedBy: "fixture", approvedAt: 1,
}));
const base = { enabled: true, creatives: HOUSE, plan: "guest",
  route: "pool", turnCount: 4, viewableTodayHouseTotal: 0, width: 80 };

describe("cap6 e2e: backend adsNext", () => {
  test("skips capped creative, all capped hides, caps advertised", () => {
    const skip = adsNext({ ...base, index: 0,
      viewableByCreative: { waitlist: 3 } });
    assert.equal(skip.ad.id, "github");
    assert.deepEqual(skip.cap,
      { houseViewablePerDay: 6, perAdViewablePerDay: 3 });
    const all = adsNext({ ...base,
      viewableByCreative: { waitlist: 3, github: 4 } });
    assert.equal(all.ad, null);
    assert.deepEqual(all.reasons, ["per_ad_cap_reached"]);
    assert.deepEqual(adsNext({ ...base, viewableByCreative: "junk" }).reasons,
      ["invalid_viewable_counter"]);
    // Junk count for one creative caps only that creative.
    assert.equal(adsNext({ ...base, index: 0,
      viewableByCreative: { waitlist: 1.5 } }).ad.id, "github");
  });

  test("placeholders still serve nothing at any cap state", () => {
    const r = adsNext({ ...base, creatives: PLACEHOLDER_HOUSE_CREATIVES });
    assert.equal(r.ad, null);
    assert.deepEqual(r.reasons, ["no_approved_creative"]);
  });
});

describe("cap6 e2e: backend impression endpoint", () => {
  const ev = (type, impressionId, creativeId = "waitlist") => ({
    type, impressionId, creativeId, localDate: "2026-12-23",
    installDayHash: "bucket-cap6", focusedContinuousMs: 1000,
  });
  test("3 per ad, 6 total, 7th daily_cap, replay at cap is 200 no-op", () => {
    const ep = createImpressionEndpoint({ creatives: HOUSE });
    for (let i = 0; i < 3; i++)
      assert.equal(ep.handle(ev("viewable", `w${i}`)).status, 202);
    const fourth = ep.handle(ev("viewable", "w3"));
    assert.equal(fourth.status, 409);
    assert.deepEqual(fourth.errors, ["per_ad_cap_reached"]);
    assert.equal(fourth.counters.viewable, 3); // refused, not recorded
    for (let i = 0; i < 3; i++)
      assert.equal(ep.handle(ev("viewable", `g${i}`, "github")).status, 202);
    const seventh = ep.handle(ev("viewable", "g3", "github"));
    assert.equal(seventh.status, 409);
    assert.deepEqual(seventh.errors, ["daily_cap_reached"]);
    const replay = ep.handle(ev("viewable", "w0"));
    assert.equal(replay.status, 200);
    assert.equal(replay.duplicate, true);
    // Served/clicked never cap.
    assert.equal(ep.handle(ev("served", "s1")).status, 202);
    assert.equal(ep.handle(ev("clicked", "w0")).status, 202);
    assert.equal(ep.snapshot()["bucket-cap6:2026-12-23"].viewable, 6);
    assert.deepEqual(ep.perAdSnapshot()["bucket-cap6:2026-12-23"],
      { waitlist: 3, github: 3 });
  });

  test("buckets are independent; junk perAdCap fails closed at 3", () => {
    const ep = createImpressionEndpoint({ creatives: HOUSE, perAdCap: "junk" });
    for (let i = 0; i < 3; i++) ep.handle(ev("viewable", `w${i}`));
    assert.equal(ep.handle(ev("viewable", "w3")).status, 409);
    const other = { ...ev("viewable", "x0"), installDayHash: "bucket-2" };
    assert.equal(ep.handle(other).status, 202);
  });
});
