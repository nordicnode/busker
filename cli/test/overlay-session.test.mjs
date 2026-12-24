// Overlay session adapter (Space153 remainder 55f285f3, selective
// main-native landing) + kill-switch slot route/width parity.
// Serving disabled as shipped: placeholders never render, enabled
// defaults false. Enabled fixtures use test-only approved house
// creatives (busker.dev) to prove counters/rotation/focus, the
// BYOK/Plus/first-3/cap gates, and kill-switch clearing. No
// network, no clock: host passes tick times explicitly.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createKillSwitchSlot,
  killSwitchNextAd,
} from "../src/busker/kill-switch.mjs";
import {
  createOverlaySession,
  OVERLAY_ROTATE_MS,
} from "../src/busker/overlay-session.mjs";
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

describe("overlay session: disabled/placeholder default", () => {
  test("nothing renders, counts, or opens as shipped", () => {
    const s = createOverlaySession({ turnCount: 99 });
    assert.deepEqual(s.render().reasons, ["ads_disabled"]);
    assert.equal(s.render().row, null);
    assert.deepEqual(s.recordFocus({ focusedContinuousMs: 5000 }),
      { counted: false, reasons: ["no_stored_ad"] });
    assert.equal(s.invokeAd("/ad").opened, false);
    assert.deepEqual(s.snapshot().counters,
      { served: 0, viewable: 0, clicked: 0 });
  });
  test("enabled placeholders still serve nothing", () => {
    const s = createOverlaySession({ enabled: true, turnCount: 99 });
    assert.deepEqual(s.render().reasons, ["no_approved_creative"]);
    assert.equal(s.snapshot().counters.served, 0);
  });
});

describe("overlay session: eligibility gates", () => {
  test("plus/byok plan, byok/junk route, first 3, cap, width hide", () => {
    for (const [over, reason] of [
      [{ plan: "plus" }, "plan_not_free_or_guest"],
      [{ plan: "byok" }, "plan_not_free_or_guest"],
      [{ plan: "junk-plan!" }, "plan_not_free_or_guest"],
      [{ route: "byok" }, "byok_route_no_ads"],
      [{ route: "zen" }, "route_unknown_no_ads"],
      [{ route: 42 }, "route_unknown_no_ads"],
      [{ turnCount: 3 }, "first_turns_suppressed"],
      [{ turnCount: "4" }, "first_turns_suppressed"],
      [{ viewableToday: 6 }, "daily_cap_reached"],
      [{ width: 31 }, "width_below_32"],
    ]) {
      const s = live(over);
      assert.deepEqual(s.render().reasons, [reason], JSON.stringify(over));
      assert.equal(s.snapshot().counters.served, 0);
    }
  });
  test("recordTurn crosses the first-turns boundary exactly", () => {
    const s = live({ turnCount: 3 });
    assert.equal(s.render().eligible, false);
    assert.equal(s.recordTurn(), 4);
    assert.equal(s.render().eligible, true);
  });
  test("update to byok route drops stored ad; kill patch ignored", () => {
    const calls = [];
    const s = live({ open: (u) => calls.push(u) });
    assert.equal(s.render().eligible, true);
    s.update({ route: "byok", killSwitch: true, paused: true,
      prompt: "secret", path: "/home/x" });
    assert.equal(s.isPaused(), false);
    assert.equal(s.snapshot().storedCreativeId, null);
    assert.equal(s.invokeAd("/ad").opened, false);
    assert.deepEqual(calls, []);
    assert.ok(!JSON.stringify(s.snapshot()).includes("secret"));
  });
  test("viewableToday update never lowers the daily total", () => {
    const s = live({ viewableToday: 5 });
    s.update({ viewableToday: 0 });
    assert.equal(s.snapshot().viewableToday, 5);
    s.update({ viewableToday: "junk" });
    assert.equal(s.snapshot().viewableToday, 5);
  });
});

describe("overlay session: counters and focus", () => {
  test("served once per impression; re-render does not recount", () => {
    const s = live();
    const a = s.render();
    const b = s.render();
    assert.equal(a.creativeId, "waitlist");
    assert.equal(a.impressionId, b.impressionId);
    assert.deepEqual(s.snapshot().counters,
      { served: 1, viewable: 0, clicked: 0 });
  });
  test("viewable only at >=1000ms or user action, once, consumes cap", () => {
    const s = live({ viewableToday: 5 });
    s.render();
    assert.deepEqual(s.recordFocus({ focusedContinuousMs: 999 }),
      { counted: false, reasons: ["viewable_below_1000ms"] });
    assert.deepEqual(s.recordFocus({ focusedContinuousMs: "5000" }),
      { counted: false, reasons: ["viewable_below_1000ms"] });
    assert.equal(s.snapshot().viewableToday, 5);
    assert.equal(s.recordFocus({ focusedContinuousMs: 1000 }).counted, true);
    assert.equal(s.snapshot().viewableToday, 6);
    assert.deepEqual(s.recordFocus({ focusedContinuousMs: 5000 }),
      { counted: false, reasons: ["already_counted"] });
    // Cap now reached: next render hides the slot.
    s.rotate();
    assert.deepEqual(s.render().reasons, ["daily_cap_reached"]);
  });
  test("shared cap total is shared across sessions", () => {
    const sharedState = { viewableToday: 5 };
    const a = live({ sharedState });
    const b = live({ sharedState });
    a.render();
    assert.equal(a.recordFocus({ userAction: true }).counted, true);
    assert.equal(sharedState.viewableToday, 6);
    assert.deepEqual(b.render().reasons, ["daily_cap_reached"]);
  });
  test("focus after plan change counts nothing", () => {
    const s = live();
    s.render();
    s.update({ plan: "plus" });
    assert.deepEqual(s.recordFocus({ focusedContinuousMs: 5000 }),
      { counted: false, reasons: ["no_stored_ad"] });
    assert.equal(s.snapshot().counters.viewable, 0);
  });
});

describe("overlay session: rotation and tick", () => {
  test("rotate picks the next approved creative as a new impression", () => {
    const s = live();
    assert.equal(s.render().creativeId, "waitlist");
    s.rotate();
    const next = s.render();
    assert.equal(next.creativeId, "github");
    assert.equal(s.snapshot().counters.served, 2);
    s.rotate();
    assert.equal(s.render().creativeId, "waitlist");
  });
  test("tick rotates at 60s, once only after a long sleep", () => {
    const s = live({ nowMs: 0 });
    s.render();
    assert.deepEqual(
      s.tick({ nowMs: OVERLAY_ROTATE_MS - 1, lastActivityMs: 0 }),
      { rotated: false, frozen: false });
    assert.deepEqual(
      s.tick({ nowMs: 10 * OVERLAY_ROTATE_MS, lastActivityMs: 10 * OVERLAY_ROTATE_MS }),
      { rotated: true, frozen: false });
    assert.equal(s.render().creativeId, "github");
    // No burst: the next boundary is a full interval out.
    assert.equal(
      s.tick({ nowMs: 10 * OVERLAY_ROTATE_MS + 1, lastActivityMs: 0 }).rotated,
      false);
  });
  test("idle freeze after 3 shown; activity resumes one boundary later", () => {
    const s = live({ nowMs: 0 });
    s.render(); s.rotate(); s.render(); s.rotate(); s.render();
    assert.equal(s.snapshot().shown, 3);
    // Boundary at 60s, last activity at 0: idle 60s >= 30s, freeze.
    assert.deepEqual(
      s.tick({ nowMs: OVERLAY_ROTATE_MS, lastActivityMs: 0 }),
      { rotated: false, frozen: true });
    assert.deepEqual(
      s.tick({ nowMs: 90_000, lastActivityMs: 0 }),
      { rotated: false, frozen: true });
    // Activity at 90s: unfreeze, rotate at 150s, not before.
    assert.deepEqual(
      s.tick({ nowMs: 90_000, lastActivityMs: 90_000 }),
      { rotated: false, frozen: false });
    assert.equal(
      s.tick({ nowMs: 149_999, lastActivityMs: 90_000 }).rotated, false);
    assert.equal(
      s.tick({ nowMs: 150_000, lastActivityMs: 150_000 }).rotated, true);
  });
  test("junk tick times never rotate", () => {
    const s = live({ nowMs: 0 });
    s.render();
    for (const bad of [{}, { nowMs: "x", lastActivityMs: 0 },
      { nowMs: 999_999 }, { nowMs: NaN, lastActivityMs: 0 }])
      assert.equal(s.tick(bad).rotated, false);
    assert.equal(s.snapshot().storedCreativeId, "waitlist");
  });
});

describe("overlay session: invoke and kill switch", () => {
  test("/ad opens once, counts clicked+viewable, duplicate refused", () => {
    const calls = [];
    const s = live({ open: (u) => calls.push(u) });
    s.render();
    const opened = s.invokeAd("/ad");
    assert.equal(opened.opened, true);
    assert.equal(opened.destinationUrl, "https://busker.dev/waitlist");
    assert.deepEqual(calls, ["https://busker.dev/waitlist"]);
    assert.deepEqual(s.snapshot().counters,
      { served: 1, viewable: 1, clicked: 1 });
    assert.equal(s.invokeAd("/ad").duplicate, true);
    assert.equal(calls.length, 1);
  });
  test("pause clears stored; resume alone does not re-arm", () => {
    const calls = [];
    const s = live({ open: (u) => calls.push(u) });
    s.render();
    s.pause();
    assert.deepEqual(s.render().reasons, ["kill_switch"]);
    assert.equal(s.invokeAd("/ad").opened, false);
    s.resume();
    assert.equal(s.invokeAd("/ad").opened, false);
    assert.deepEqual(calls, []);
    assert.equal(s.render().eligible, true);
  });
  test("host kill-switch function is resolved fresh every render", () => {
    let paused = false;
    const s = live({ killSwitch: () => paused });
    assert.equal(s.render().eligible, true);
    paused = true;
    assert.deepEqual(s.render().reasons, ["kill_switch"]);
    assert.equal(s.snapshot().storedCreativeId, null);
  });
  test("no opener opens nothing and counts no click", () => {
    const s = live();
    s.render();
    assert.deepEqual(s.invokeAd("/ad").reasons, ["opener_missing"]);
    assert.equal(s.snapshot().counters.clicked, 0);
  });
  test("NO_COLOR forces the plain row over osc8", () => {
    const s = live({ linkMode: "osc8", env: { NO_COLOR: "1" } });
    assert.ok(!s.render().row.includes("\x1b]8"));
    const t = live({ linkMode: "osc8", env: {} });
    assert.ok(t.render().row.includes("\x1b]8"));
  });
});

describe("kill-switch slot route/width parity (remainder)", () => {
  const slot = (over = {}) => createKillSwitchSlot({
    creatives: HOUSE, enabled: true, tier: "free", turnCount: 4,
    ...over,
  });
  test("byok/junk route hides the slot despite eligible tier", () => {
    assert.deepEqual(slot({ route: "byok" }).render().reasons,
      ["byok_route_no_ads"]);
    assert.deepEqual(slot({ route: "zen" }).render().reasons,
      ["route_unknown_no_ads"]);
    const s = slot();
    assert.equal(s.render().eligible, true);
    s.update({ route: "byok" });
    assert.deepEqual(s.render().reasons, ["byok_route_no_ads"]);
    assert.equal(s.snapshot().storedCreativeId, null);
  });
  test("plan overrides tier; sub-32 width hides the slot", () => {
    assert.deepEqual(slot({ plan: "plus" }).render().reasons,
      ["plan_not_free_or_guest"]);
    assert.deepEqual(slot({ width: 20 }).render().reasons,
      ["width_below_32"]);
  });
  test("killSwitchNextAd forwards route/enabled to the guard", () => {
    const base = {
      creatives: HOUSE, plan: "guest", turnCount: 4, width: 80,
    };
    assert.deepEqual(
      killSwitchNextAd({ ...base, route: "byok" }).reasons,
      ["byok_route_no_ads"]);
    assert.deepEqual(
      killSwitchNextAd({ ...base, enabled: false }).reasons,
      ["ads_disabled"]);
    assert.equal(killSwitchNextAd(base).eligible, true);
  });
});
