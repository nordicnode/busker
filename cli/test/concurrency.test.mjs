// Concurrency / cap-race regression for Busker CLI house ads.
//
// Adapted on landing (HAL, Space101 selective): Space file is
// 17,142 B sha256 08c7c797… and imports ads.mjs / ad-command.mjs /
// aggregate.mjs / impression.mjs / rotation-store.mjs / createOverlay
// counters+rotation, none of which are on main (not duplicated).
// This harness pins the same invariants on the surfaces main ships:
// overlay eligibility/render, kill-switch slot render + /ad, and the
// unlock gate. Impression-endpoint, aggregate, overlay-counter and
// rotation-store races stay with their (unlanded) Space modules;
// backend cap races are pinned in backend/test/concurrency.test.mjs.
//
// JS is single-threaded per process, so races here are interleavings
// at await points between concurrent host tasks (turns, renders,
// /ad, pause flips) sharing one slot/switch/gate. Invariants under
// shuffled, seeded interleavings: cap 6 eligibility never opens at
// or past cap, /ad opens exactly once per rendered slot, the unlock
// pool is never overspent, a mid-storm pause hides everything after
// it lands, placeholders never serve. Deterministic: seeded PRNG,
// no wall-clock, network, env or Math.random.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createKillSwitch, createKillSwitchSlot, KILL_SWITCH_REASON,
} from "../src/busker/kill-switch.mjs";
import {
  HOUSE_AD_DAILY_CAP, houseAdEligibility, renderHouseAd,
} from "../src/busker/overlay.mjs";
import { createUnlockGate } from "../src/busker/unlock.mjs";

const DAY = "2026-12-23";
// Test-only approved house creative with a real-shaped https
// destination; shipped placeholders stay pending/.example, servable 0.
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
  creatives: approved, enabled: true, tier: "guest",
  turnCount: 4, viewableToday: 0,
};

// Seeded PRNG + shuffled concurrent runner: each task yields a
// seeded number of macrotasks before running, so completion
// order differs from submission order reproducibly.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const tick = () => new Promise((r) => setImmediate(r));
async function race(tasks, seed = 0xb051ce5) {
  const rand = mulberry32(seed);
  const delays = tasks.map(() => Math.floor(rand() * 4));
  return Promise.all(tasks.map(async (task, i) => {
    for (let d = 0; d < delays[i]; d++) await tick();
    return task();
  }));
}

describe("unlock pool race", () => {
  test("concurrent spends never overspend the settled pool", async () => {
    const gate = createUnlockGate({
      snapshot: {
        settledCashMinor: 1000, reconciledOn: "2026-12-22",
        varianceMinor: 0, unverifiedEntries: 0,
        outOfPocketMinor: 0, currency: "USD",
      },
      asOf: DAY,
    });
    const results = await race(Array.from({ length: 50 }, () =>
      () => gate.trySpend(100)));
    assert.equal(results.filter((r) => r.allowed).length, 10);
    assert.equal(gate.spentThisSessionMinor(), 1000);
    assert.equal(gate.evaluate().poolMinor, 0);
  });

  test("locked pool storm: nothing spends, pool stays $0", async () => {
    const gate = createUnlockGate({ snapshot: null, asOf: DAY });
    const results = await race(Array.from({ length: 30 }, () =>
      () => gate.trySpend(1)));
    assert.ok(results.every((r) => !r.allowed));
    assert.equal(gate.spentThisSessionMinor(), 0);
    assert.equal(gate.evaluate().poolMinor, 0);
  });
});

describe("slot render + /ad races", () => {
  test("/ad storm: exactly one open per rendered slot, rest duplicate", async () => {
    const calls = [];
    const slot = createKillSwitchSlot({
      ...base, open: (url) => calls.push(url),
    });
    assert.ok(slot.render().row);
    const results = await race(Array.from({ length: 50 }, () =>
      () => slot.invokeAd("/ad")));
    assert.equal(results.filter((r) => r.opened).length, 1);
    assert.equal(results.filter((r) => r.duplicate).length, 49);
    assert.deepEqual(calls, ["https://busker.dev/waitlist"]);
    // A fresh render re-arms exactly one more open.
    assert.ok(slot.render().row);
    assert.equal(slot.invokeAd("/ad").opened, true);
    assert.equal(slot.invokeAd("/ad").duplicate, true);
    assert.equal(calls.length, 2);
  });

  test("render storm: every render agrees, no state corruption", async () => {
    const slot = createKillSwitchSlot({ ...base, open: () => {} });
    const renders = await race(Array.from({ length: 50 }, () =>
      () => slot.render()));
    assert.ok(renders.every((r) => r.eligible && r.row &&
      r.creativeId === "waitlist"));
    assert.equal(slot.snapshot().storedCreativeId, "waitlist");
  });

  test("kill switch flips mid-storm: hidden after pause lands", async () => {
    const slot = createKillSwitchSlot({ ...base, open: () => {} });
    assert.ok(slot.render().row);
    let pauseLanded = false;
    const tasks = Array.from({ length: 30 }, (_, i) => () => {
      if (i === 10) { slot.pause(); pauseLanded = true; }
      const r = slot.render();
      return { afterPause: pauseLanded, r };
    });
    const renders = await race(tasks);
    for (const { afterPause, r } of renders) {
      if (afterPause) {
        assert.equal(r.row, null);
        assert.deepEqual(r.reasons, [KILL_SWITCH_REASON]);
      } else {
        assert.ok(r.row === null || r.row.startsWith("[Ad] "));
      }
    }
    assert.equal(slot.render().row, null);
    assert.equal(slot.invokeAd("/ad").opened, false);
    // Resume alone never re-arms the stale stored ad.
    slot.resume();
    assert.equal(slot.invokeAd("/ad").opened, false);
  });

  test("shared switch across slots: one pause hides every slot", async () => {
    const sw = createKillSwitch();
    const slots = [0, 1, 2].map(() =>
      createKillSwitchSlot({ ...base, killSwitch: sw, open: () => {} }));
    for (const s of slots) assert.ok(s.render().row);
    const tasks = [
      ...slots.flatMap((s) => Array.from({ length: 10 }, () =>
        () => s.render())),
      () => { sw.pause(); return null; },
    ];
    await race(tasks);
    for (const s of slots) {
      assert.equal(s.render().row, null);
      assert.equal(s.invokeAd("/ad").opened, false);
    }
  });

  test("update storm cannot unpause or lift the cap", async () => {
    const slot = createKillSwitchSlot({
      ...base, paused: true, viewableToday: HOUSE_AD_DAILY_CAP,
      open: () => {},
    });
    await race(Array.from({ length: 30 }, (_, i) => () =>
      slot.update({
        paused: false, killSwitch: false,
        viewableToday: i % 2 ? 0 : HOUSE_AD_DAILY_CAP,
      })));
    // Host pause is not patchable through update(); still hidden.
    assert.equal(slot.isPaused(), true);
    assert.equal(slot.render().row, null);
    slot.resume();
    slot.update({ viewableToday: HOUSE_AD_DAILY_CAP });
    assert.deepEqual(slot.render().reasons, ["daily_cap_reached"]);
  });

  test("placeholder storm: nothing serves or opens", async () => {
    const calls = [];
    const slots = Array.from({ length: 5 }, () =>
      createKillSwitchSlot({
        ...base, creatives: placeholders,
        open: (url) => calls.push(url),
      }));
    const results = await race(slots.flatMap((s) => [
      () => s.render(),
      () => s.invokeAd("/ad"),
    ]));
    assert.ok(results.every((r) => !r.row && !r.opened));
    assert.deepEqual(calls, []);
    assert.equal(renderHouseAd(placeholders[0]), null);
  });
});

describe("eligibility cap boundary under concurrency", () => {
  test("concurrent decisions at viewable=5 eligible, at cap never", async () => {
    const at5 = await race(Array.from({ length: 30 }, () => () =>
      houseAdEligibility({
        enabled: true, tier: "guest", turnCount: 4,
        viewableToday: HOUSE_AD_DAILY_CAP - 1,
      })));
    // Decision is read-only, not a reservation (backend recording
    // enforces the cap; pinned in backend concurrency tests).
    assert.ok(at5.every((d) => d.eligible));
    const atCap = await race(Array.from({ length: 30 }, (_, i) => () =>
      houseAdEligibility({
        enabled: true, tier: i % 2 ? "guest" : "free", turnCount: 4,
        viewableToday: HOUSE_AD_DAILY_CAP + (i % 3),
      })));
    assert.ok(atCap.every((d) =>
      !d.eligible && d.reason === "daily_cap_reached"));
  });

  test("disabled/killed/ineligible storms never open eligibility", async () => {
    const cases = [
      { enabled: false, tier: "guest", turnCount: 4, viewableToday: 0 },
      { enabled: true, killSwitch: true, tier: "guest", turnCount: 4, viewableToday: 0 },
      { enabled: true, tier: "plus", turnCount: 4, viewableToday: 0 },
      { enabled: true, tier: "guest", turnCount: 3, viewableToday: 0 },
    ];
    for (const c of cases) {
      const results = await race(Array.from({ length: 20 }, () => () =>
        houseAdEligibility(c)));
      assert.ok(results.every((d) => !d.eligible));
    }
  });
});
