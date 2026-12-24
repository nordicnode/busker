// ADS Space161 house-next selective hardening (nordicnode009@gmail.com
// Space161 house-next CLI884 backend730 vs d805ca5; Space has no
// read/download, so repo-native: gaps reproduced on main 547065e,
// then fixed). Serving disabled as packaged; enabled fixtures only.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  adsNext,
  createAdsNextHandler,
  handleAdsNextRequest,
} from "../src/ads/next.mjs";
import { decideWaterfall } from "../src/ads/waterfall.mjs";
import { validateCreative } from "../src/ads/house.mjs";

const H = (id, over = {}) => ({
  id, type: "house", headline: `Join Busker ${id}`,
  displayDomain: "busker.dev",
  destinationUrl: `https://busker.dev/${id}`,
  advertiser: "Busker", status: "approved",
  approvedBy: "fixture", approvedAt: 1, ...over,
});
const CTX = {
  enabled: true, plan: "guest", route: "promo", turnCount: 99,
  viewableTodayHouseTotal: 0, width: 200,
};
const evil = (obj, prop) =>
  Object.defineProperty({ ...obj }, prop, {
    get() { throw new Error(`boom-${prop}`); },
  });

describe("house-next hardening: identity", () => {
  test("duplicate approved ids: first wins, later rejected", () => {
    const creatives = [H("a"), H("a", { headline: "Second A" }), H("b")];
    const d = adsNext({ ...CTX, creatives, index: 1 });
    assert.equal(d.ad.id, "b");
    assert.deepEqual(d.rejected,
      [{ id: "a", errors: ["duplicate_creative_id"] }]);
    // after=a must move on, never serve id a twice in a row.
    assert.equal(adsNext({ ...CTX, creatives, after: "a" }).ad.id, "b");
  });

  test("waterfall pick index aligns with deduped adsNext", () => {
    const creatives = [H("a"), H("a", { headline: "Second A" }), H("b")];
    const w = decideWaterfall({ ...CTX, creatives, index: 1 });
    assert.equal(w.tier, "house");
    assert.equal(w.ad.id, "b");
    assert.deepEqual(w.rejected,
      [{ id: "a", errors: ["duplicate_creative_id"] }]);
  });

  test("id must be a strict token", () => {
    for (const id of ["a;b", " a b ", "a/b", ""]) {
      const d = adsNext({ ...CTX, creatives: [H(id)] });
      assert.equal(d.ad, null, JSON.stringify(id));
      assert.ok(validateCreative(H(id)).includes("id_missing_or_control"));
    }
  });

  test("destination URL with embedded credentials rejected", () => {
    const c = H("a", { destinationUrl: "https://user:pass@busker.dev/a" });
    assert.ok(validateCreative(c).includes("destination_not_https"));
    assert.equal(adsNext({ ...CTX, creatives: [c] }).ad, null);
  });
});

describe("house-next hardening: junk signals fail closed", () => {
  test("junk killSwitch pauses, only explicit false is live", () => {
    for (const killSwitch of [0, "false", null, {}, []]) {
      const d = adsNext({ ...CTX, creatives: [H("a")], killSwitch });
      assert.equal(d.ad, null, String(killSwitch));
      assert.deepEqual(d.reasons, ["kill_switch"]);
    }
    assert.equal(
      adsNext({ ...CTX, creatives: [H("a")], killSwitch: false }).ad.id, "a");
  });

  test("junk hasEligiblePaid suppresses house (precedence)", () => {
    for (const hasEligiblePaid of ["true", 1, null, {}]) {
      const d = adsNext({ ...CTX, creatives: [H("a")], hasEligiblePaid });
      assert.equal(d.ad, null, String(hasEligiblePaid));
      assert.ok(d.reasons.includes("paid_creative_takes_precedence"));
    }
  });

  test("junk after / unsafe index fail closed", () => {
    assert.deepEqual(
      adsNext({ ...CTX, creatives: [H("a")], after: { id: "a" } }).reasons,
      ["invalid_after"]);
    assert.deepEqual(
      adsNext({ ...CTX, creatives: [H("a")], index: 2 ** 53 }).reasons,
      ["invalid_index"]);
    assert.deepEqual(
      decideWaterfall({ ...CTX, creatives: [H("a")], after: 7 }).reasons,
      ["invalid_after"]);
  });

  test("waterfall forwards route: BYOK never carries house", () => {
    const w = decideWaterfall({ ...CTX, route: "byok", creatives: [H("a")] });
    assert.equal(w.tier, null);
    assert.equal(w.ad, null);
    assert.deepEqual(w.reasons, ["byok_route_no_ads"]);
    assert.equal(
      decideWaterfall({ ...CTX, route: "promo", creatives: [H("a")] }).ad.id,
      "a");
  });
});

describe("house-next hardening: throwing getters never 500", () => {
  test("creative / element / tags getters fail closed per item", () => {
    const d = adsNext({ ...CTX, creatives: [evil(H("a"), "headline"), H("b")] });
    assert.equal(d.ad.id, "b");
    assert.deepEqual(d.rejected,
      [{ id: null, errors: ["invalid_creative"] }]);

    const arr = [H("a")];
    Object.defineProperty(arr, "0", { get() { throw new Error("elem"); } });
    assert.equal(adsNext({ ...CTX, creatives: arr }).ad, null);

    const tagged = adsNext({
      ...CTX, creatives: [H("a")], tags: evil({}, "lang"),
    });
    assert.equal(tagged.ad.id, "a");
    assert.deepEqual(tagged.tags, {});
  });

  test("input getter / impression factory throw fail closed", () => {
    assert.deepEqual(
      adsNext(evil({ ...CTX, creatives: [H("a")] }, "plan")).reasons,
      ["invalid_request"]);
    assert.deepEqual(
      adsNext({
        ...CTX, creatives: [H("a")],
        impressionIdFactory: () => { throw new Error("fac"); },
      }).reasons,
      ["impression_id_invalid"]);
  });

  test("handler query/deps getters fail closed, no throw", () => {
    const res = handleAdsNextRequest({
      enabled: true, query: evil({}, "plan"),
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.ad, null);
    assert.deepEqual(res.body.reasons, ["invalid_request"]);

    const handler = createAdsNextHandler(() => { throw new Error("deps"); });
    assert.equal(handler({ query: {} }).body.ad, null);
    assert.equal(
      createAdsNextHandler("junk")({ query: {} }).body.ad, null);
  });

  test("waterfall shownCounts/pacing getters fail closed", () => {
    const shownCounts = Object.defineProperty({}, "a", {
      enumerable: true, get() { throw new Error("sc"); },
    });
    assert.deepEqual(
      decideWaterfall({ ...CTX, creatives: [H("a")], shownCounts }).reasons,
      ["invalid_shown_counts"]);
    const pacing = Object.defineProperty({ daysRemaining: 1 }, "remaining", {
      enumerable: true, get() { throw new Error("p"); },
    });
    assert.deepEqual(
      decideWaterfall({ ...CTX, creatives: [H("a")], pacing }).reasons,
      ["pacing_invalid"]);
  });

  test("serving still disabled as packaged", () => {
    assert.equal(adsNext({ plan: "guest", turnCount: 99 }).ad, null);
    assert.equal(decideWaterfall({ plan: "guest", turnCount: 99 }).ad, null);
  });
});
