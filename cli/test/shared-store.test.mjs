// Shared-store regression for Busker CLI house ads.
//
// Adapted on landing (HAL, Space104 selective): Space file is
// 20,677 B sha256 7c5481e2… and imports ads.mjs / createOverlay /
// rotation-store.mjs (file store, claimViewable, lockfile), none
// of which are on main (not duplicated). This harness pins the
// same invariant on the surfaces main ships: ONE shared kill
// switch and ONE shared cap state ({viewableToday}) across every
// slot/session, so sessions cannot each mint their own headroom
// or resurrect it with a stale lower total; junk shared totals
// fail closed at cap. Rotation-store file/lock/multi-process
// races stay with their (unlanded) Space module; the backend
// shared store is pinned in backend/test/shared-store.test.mjs.
// Placeholder creatives serve/open nothing throughout.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createKillSwitch, createKillSwitchSlot, KILL_SWITCH_REASON,
} from "../src/busker/kill-switch.mjs";
import { HOUSE_AD_DAILY_CAP } from "../src/busker/overlay.mjs";

// Test-only approved house creative; shipped placeholders stay
// pending/.example, servable 0.
const approved = [{
  id: "waitlist", type: "house", advertiser: "Busker",
  headline: "Join the Busker waitlist",
  destinationUrl: "https://busker.dev/waitlist",
  status: "approved",
}];
const placeholders = [{
  id: "waitlist", type: "house", advertiser: "Busker",
  headline: "Join the Busker waitlist",
  destinationUrl: "https://busker.example/waitlist",
  status: "pending",
}];
const base = {
  creatives: approved, enabled: true, tier: "guest", turnCount: 4,
};

describe("one shared cap state, many slots", () => {
  test("slots sharing state share one cap total", () => {
    const sharedState = { viewableToday: 5 };
    const calls = [];
    const a = createKillSwitchSlot({
      ...base, sharedState, open: (url) => calls.push(url),
    });
    const b = createKillSwitchSlot({
      ...base, sharedState, open: (url) => calls.push(url),
    });
    assert.ok(a.render().row);
    assert.ok(b.render().row);
    // One session counts the 6th viewable: both then hide.
    a.update({ viewableToday: HOUSE_AD_DAILY_CAP });
    assert.equal(sharedState.viewableToday, 6);
    assert.equal(a.render().row, null);
    assert.deepEqual(a.render().reasons, ["daily_cap_reached"]);
    assert.equal(b.render().row, null);
    assert.equal(b.invokeAd("/ad").opened, false);
    assert.deepEqual(calls, []);
  });

  test("stale lower total cannot resurrect headroom", () => {
    const sharedState = { viewableToday: 6 };
    const stale = createKillSwitchSlot({ ...base, sharedState });
    stale.update({ viewableToday: 0 });
    assert.equal(sharedState.viewableToday, 6);
    assert.equal(stale.render().row, null);
    // A genuinely higher total still writes through.
    const fresh = { viewableToday: 2 };
    const slot = createKillSwitchSlot({ ...base, sharedState: fresh });
    slot.update({ viewableToday: 4 });
    assert.equal(fresh.viewableToday, 4);
    slot.update({ viewableToday: 3 });
    assert.equal(fresh.viewableToday, 4);
  });

  test("junk shared total fails closed at cap, never serves", () => {
    for (const viewableToday of ["0", 7, -1, Number.NaN, null, {}]) {
      const slot = createKillSwitchSlot({
        ...base, sharedState: { viewableToday },
      });
      assert.equal(slot.render().row, null, String(viewableToday));
      assert.deepEqual(slot.render().reasons, ["daily_cap_reached"]);
      assert.equal(slot.invokeAd("/ad").opened, false);
    }
    // Throwing getter reads as cap, not as zero.
    const hostile = {};
    Object.defineProperty(hostile, "viewableToday", {
      get() { throw new Error("store gone"); },
    });
    const slot = createKillSwitchSlot({ ...base, sharedState: hostile });
    assert.equal(slot.render().row, null);
  });

  test("junk update cannot lower or clear a valid shared total", () => {
    const sharedState = { viewableToday: 6 };
    const slot = createKillSwitchSlot({ ...base, sharedState });
    for (const viewableToday of ["0", -1, Number.NaN, null]) {
      slot.update({ viewableToday });
      assert.equal(sharedState.viewableToday, 6);
      assert.equal(slot.render().row, null);
    }
  });

  test("separate states are separate caps (host must share one)", () => {
    const a = createKillSwitchSlot({
      ...base, sharedState: { viewableToday: 6 },
    });
    const b = createKillSwitchSlot({
      ...base, sharedState: { viewableToday: 0 },
    });
    assert.equal(a.render().row, null);
    assert.ok(b.render().row);
    // No sharedState at all keeps the slot's own context total.
    const own = createKillSwitchSlot({ ...base, viewableToday: 6 });
    assert.equal(own.render().row, null);
    own.update({ viewableToday: 0 });
    assert.ok(own.render().row);
  });
});

describe("one shared kill switch, many slots", () => {
  test("pausing the shared switch hides every slot at once", () => {
    const killSwitch = createKillSwitch();
    const calls = [];
    const slots = [0, 1, 2].map(() => createKillSwitchSlot({
      ...base, killSwitch,
      sharedState: { viewableToday: 0 },
      open: (url) => calls.push(url),
    }));
    for (const slot of slots) assert.ok(slot.render().row);
    killSwitch.pause();
    for (const slot of slots) {
      assert.equal(slot.render().row, null);
      assert.deepEqual(slot.render().reasons, [KILL_SWITCH_REASON]);
      assert.equal(slot.invokeAd("/ad").opened, false);
    }
    assert.deepEqual(calls, []);
    // Resume alone does not re-arm a stale stored ad.
    killSwitch.resume();
    for (const slot of slots)
      assert.equal(slot.invokeAd("/ad").opened, false);
    assert.ok(slots[0].render().row);
    assert.equal(slots[0].invokeAd("/ad").opened, true);
    assert.equal(slots[0].invokeAd("/ad").duplicate, true);
    assert.deepEqual(calls, ["https://busker.dev/waitlist"]);
  });

  test("slot pause() pauses the shared switch for all sessions", () => {
    const killSwitch = createKillSwitch();
    const a = createKillSwitchSlot({ ...base, killSwitch });
    const b = createKillSwitchSlot({ ...base, killSwitch });
    assert.ok(b.render().row);
    a.pause();
    assert.equal(b.isPaused(), true);
    assert.equal(b.render().row, null);
    assert.equal(b.invokeAd("/ad").opened, false);
  });
});

describe("placeholder shared sessions serve nothing", () => {
  test("placeholder slots sharing switch+state render/open nothing", () => {
    const killSwitch = createKillSwitch();
    const sharedState = { viewableToday: 0 };
    const calls = [];
    for (let i = 0; i < 3; i++) {
      const slot = createKillSwitchSlot({
        creatives: placeholders, enabled: true, tier: "guest",
        turnCount: 4, killSwitch, sharedState,
        open: (url) => calls.push(url),
      });
      assert.equal(slot.render().row, null);
      assert.equal(slot.invokeAd("/ad").opened, false);
    }
    assert.deepEqual(calls, []);
    assert.equal(sharedState.viewableToday, 0);
  });

  test("disabled by default even with shared switch+state", () => {
    const slot = createKillSwitchSlot({
      creatives: approved, tier: "guest", turnCount: 4,
      killSwitch: createKillSwitch(),
      sharedState: { viewableToday: 0 },
    });
    assert.equal(slot.render().row, null);
    assert.deepEqual(slot.render().reasons, ["ads_disabled"]);
  });
});
