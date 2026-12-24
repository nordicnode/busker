// ADS Space161 house-next selective hardening, CLI surface
// (nordicnode009@gmail.com Space161 house-next CLI884 backend730
// vs d805ca5; repo-native selective, gaps reproduced on 547065e).
// Serving disabled as packaged; enabled fixtures only.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { nextAd, parseAdsNextArgs } from "../src/busker/ads-command.mjs";
import { createOverlaySession } from "../src/busker/overlay-session.mjs";

const H = (id, over = {}) => ({
  id, type: "house", headline: `Join Busker ${id}`,
  displayDomain: "busker.dev",
  destinationUrl: `https://busker.dev/${id}`,
  advertiser: "Busker", status: "approved",
  approvedBy: "fixture", approvedAt: 1, ...over,
});
const CTX = {
  plan: "guest", route: "promo", turnCount: 99,
  viewableTodayHouseTotal: 0, width: 200,
};
const evil = (obj, prop) =>
  Object.defineProperty({ ...obj }, prop, {
    get() { throw new Error(`boom-${prop}`); },
  });

describe("house-next hardening CLI", () => {
  test("duplicate approved ids: first wins, later rejected", () => {
    const creatives = [H("a"), H("a", { headline: "Second A" }), H("b")];
    const d = nextAd({ ...CTX, creatives, index: 1 });
    assert.equal(d.creativeId, "b");
    assert.deepEqual(d.rejected,
      [{ id: "a", errors: ["duplicate_creative_id"] }]);
    assert.equal(nextAd({ ...CTX, creatives, after: "a" }).creativeId, "b");
  });

  test("session /ad opens the rendered creative, not a duplicate", () => {
    const opened = [];
    const s = createOverlaySession({
      creatives: [
        H("a"),
        H("a", {
          headline: "Second A", destinationUrl: "https://busker.dev/a2",
        }),
        H("b"),
      ],
      enabled: true, tier: "guest", route: "promo", turnCount: 99,
      width: 200, open: (u) => opened.push(u),
    });
    assert.match(s.render().row, /Join Busker a/);
    s.rotate();
    const r = s.render();
    assert.match(r.row, /Join Busker b/);
    assert.equal(s.invokeAd("/ad").destinationUrl, "https://busker.dev/b");
    assert.deepEqual(opened, ["https://busker.dev/b"]);
  });

  test("id must be a strict token, eligible id never null", () => {
    for (const id of ["a;b", " a b ", "a/b"]) {
      const d = nextAd({ ...CTX, creatives: [H(id)] });
      assert.equal(d.row, null, id);
      assert.equal(d.creativeId, null, id);
    }
    assert.equal(nextAd({ ...CTX, creatives: [H("a-1.x")] }).creativeId, "a-1.x");
  });

  test("junk killSwitch pauses, only explicit false is live", () => {
    for (const killSwitch of [0, "false", null, {}]) {
      const d = nextAd({ ...CTX, creatives: [H("a")], killSwitch });
      assert.equal(d.row, null, String(killSwitch));
      assert.deepEqual(d.reasons, ["kill_switch"]);
    }
  });

  test("junk after / unsafe index / fractional width fail closed", () => {
    assert.deepEqual(
      nextAd({ ...CTX, creatives: [H("a")], after: {} }).reasons,
      ["invalid_after"]);
    assert.deepEqual(
      nextAd({ ...CTX, creatives: [H("a")], index: 2 ** 53 }).reasons,
      ["invalid_index"]);
    assert.deepEqual(
      nextAd({ ...CTX, creatives: [H("a")], width: 32.5 }).reasons,
      ["invalid_width"]);
    assert.deepEqual(
      nextAd({ ...CTX, creatives: [H("a")], width: 31 }).reasons,
      ["width_below_32"]);
  });

  test("throwing opts/element getters never throw", () => {
    assert.deepEqual(
      nextAd(evil({ ...CTX, creatives: [H("a")] }, "plan")).reasons,
      ["invalid_options"]);
    const arr = [H("a"), H("b")];
    Object.defineProperty(arr, "0", { get() { throw new Error("elem"); } });
    assert.equal(nextAd({ ...CTX, creatives: arr }).creativeId, "b");
  });

  test("session update getter: applies nothing, drops stored, no throw", () => {
    const s = createOverlaySession({
      creatives: [H("a")], enabled: true, tier: "guest",
      route: "promo", turnCount: 99, width: 200,
    });
    assert.ok(s.render().row);
    s.update(evil({ plan: "plus" }, "plan"));
    assert.equal(s.snapshot().plan, "guest");
    assert.equal(s.snapshot().storedCreativeId, null);
    assert.equal(s.invokeAd("/ad").opened, false);
  });

  test("parse: unsafe ints refused, junk values never echoed", () => {
    assert.match(
      parseAdsNextArgs(["--index", "99999999999999999999999"]).error,
      /safe integer/);
    const err = parseAdsNextArgs(["--index", "\x1b[31mEVIL"]).error;
    assert.ok(!err.includes("\x1b"), err);
    assert.ok(!err.includes("EVIL"), err);
    assert.ok(!parseAdsNextArgs(["\x1b[31mEVIL"]).error.includes("EVIL"));
  });

  test("serving still disabled as packaged", () => {
    assert.equal(nextAd().row, null);
    const s = createOverlaySession({ tier: "guest", turnCount: 99 });
    assert.equal(s.render().row, null);
  });
});
