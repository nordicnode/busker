// Cap6 e2e (nordicnode009@gmail.com Space165, selective main-native):
// 6 viewable/day/user TOTAL and <=3/ad/day, enforced end to end in
// the CLI overlay session + nextAd decision. Serving stays disabled
// as shipped; enabled fixtures are test-only approved house creatives.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { nextAd } from "../src/busker/ads-command.mjs";
import { createOverlaySession } from "../src/busker/overlay-session.mjs";
import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/busker/usage.mjs";

const HOUSE = ["waitlist", "github"].map((id) => ({
  ...PLACEHOLDER_HOUSE_CREATIVES.find((c) => c.id === id),
  type: "house",
  displayDomain: "busker.dev",
  destinationUrl: `https://busker.dev/${id}`,
  status: "approved", approvedBy: "fixture", approvedAt: 1,
}));
const live = (over = {}) => createOverlaySession({
  creatives: HOUSE, enabled: true, plan: "guest", route: "pool",
  turnCount: 4, width: 80, ...over,
});
const viewNext = (s) => {
  const r = s.render();
  if (r.eligible)
    assert.equal(s.recordFocus({ focusedContinuousMs: 1000 }).counted, true);
  s.rotate();
  return r;
};

describe("cap6 e2e: CLI overlay session", () => {
  test("6 viewables across 2 creatives (3 each), 7th daily_cap", () => {
    const s = live();
    const seen = [];
    for (let i = 0; i < 6; i++) seen.push(viewNext(s).creativeId);
    assert.deepEqual(seen,
      ["waitlist", "github", "waitlist", "github", "waitlist", "github"]);
    assert.deepEqual(s.render().reasons, ["daily_cap_reached"]);
    const snap = s.snapshot();
    assert.equal(snap.viewableToday, 6);
    assert.deepEqual(snap.viewableByCreative, { waitlist: 3, github: 3 });
    assert.deepEqual(snap.counters, { served: 6, viewable: 6, clicked: 0 });
  });

  test("single creative stops at per-ad 3 with total headroom left", () => {
    const s = live({ creatives: [HOUSE[0]] });
    for (let i = 0; i < 3; i++) assert.equal(viewNext(s).eligible, true);
    assert.deepEqual(s.render().reasons, ["per_ad_cap_reached"]);
    assert.equal(s.snapshot().viewableToday, 3);
    assert.equal(s.snapshot().counters.viewable, 3);
  });

  test("rotation skips a capped creative instead of hiding the slot", () => {
    const s = live({ viewableByCreative: { waitlist: 3 } });
    const r = s.render(); // index 0 would pick waitlist
    assert.equal(r.eligible, true);
    assert.equal(r.creativeId, "github");
  });

  test("shared state: per-ad cap binds across sessions at counting", () => {
    const shared = { viewableToday: 2, viewableByCreative: { waitlist: 2 } };
    const a = live({ sharedState: shared });
    const b = live({ sharedState: shared });
    assert.equal(a.render().creativeId, "waitlist");
    assert.equal(b.render().creativeId, "waitlist");
    assert.equal(a.recordFocus({ focusedContinuousMs: 1000 }).counted, true);
    assert.deepEqual(b.recordFocus({ focusedContinuousMs: 1000 }),
      { counted: false, reasons: ["per_ad_cap_reached"] });
    assert.equal(shared.viewableToday, 3); // refused count burns nothing
    assert.equal(b.snapshot().counters.viewable, 0);
  });

  test("update never lowers per-ad counts; junk counts fail closed", () => {
    const s = live({ viewableByCreative: { waitlist: 3, github: "junk" } });
    assert.deepEqual(s.render().reasons, ["per_ad_cap_reached"]);
    s.update({ viewableByCreative: { waitlist: 0, github: 0 } });
    assert.deepEqual(s.render().reasons, ["per_ad_cap_reached"]);
    assert.deepEqual(s.snapshot().viewableByCreative,
      { waitlist: 3, github: 3 });
  });

  test("served/clicked never consume cap; click at per-ad cap still opens", () => {
    let opened = 0;
    const shared = { viewableToday: 2, viewableByCreative: { waitlist: 2 } };
    const s = live({ sharedState: shared, open: () => { opened += 1; } });
    assert.equal(s.render().creativeId, "waitlist");
    shared.viewableByCreative.waitlist = 3; // another session took it
    const click = s.invokeAd("/ad");
    assert.equal(click.opened, true);
    assert.equal(opened, 1);
    assert.equal(s.snapshot().counters.viewable, 0);
    assert.equal(shared.viewableToday, 2);
  });
});

describe("cap6 e2e: CLI nextAd decision", () => {
  const base = { creatives: HOUSE, plan: "guest", route: "pool",
    turnCount: 4, width: 80, enabled: true };
  test("skips capped, all capped hides, junk container invalid", () => {
    assert.equal(nextAd({ ...base, index: 0,
      viewableByCreative: { waitlist: 3 } }).creativeId, "github");
    assert.deepEqual(nextAd({ ...base,
      viewableByCreative: { waitlist: 3, github: 3 } }).reasons,
      ["per_ad_cap_reached"]);
    assert.deepEqual(nextAd({ ...base,
      viewableByCreative: [3, 3] }).reasons, ["invalid_viewable_counter"]);
    assert.equal(nextAd({ ...base, index: 1,
      viewableByCreative: { waitlist: 3, github: 2 } }).creativeId, "github");
  });
});
