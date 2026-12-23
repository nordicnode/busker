// Adapted on landing (HAL): Space test imported ads.mjs
// placeholders, ad-command stub opener, and overlay counters/
// rotation/focus, none of which are on main. Core parsing/state/
// decision/render tests are verbatim in substance, wired to main
// suppression/overlay shapes; slot tests cover the main-native
// createKillSwitchSlot wrapper only (no counters/rotation claimed).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  KILL_SWITCH_REASON, createKillSwitch, createKillSwitchSlot,
  isPaused, killSwitchNextAd, killSwitchRenderSlot,
  parseKillSwitchValue, resolveKillSwitch,
} from "../src/busker/kill-switch.mjs";

// Test-only approved house creative with a real-shaped https
// destination; placeholder/.example creatives serve nothing.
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

describe("kill-switch value parsing (fail closed)", () => {
  test("recognised live values resume, paused values pause", () => {
    for (const v of [false, null, undefined, 0, "", "0", "false",
                     "off", "no", "live", " resumed "])
      assert.equal(parseKillSwitchValue(v), false, JSON.stringify(v));
    for (const v of [true, 1, "1", "true", "on", "paused", "yes"])
      assert.equal(parseKillSwitchValue(v), true, JSON.stringify(v));
  });
  test("unrecognised values hide ads, never enable them", () => {
    for (const v of ["ture", "enabled", {}, [], Symbol.iterator])
      assert.equal(parseKillSwitchValue(v), true);
  });
  test("resolve: boolean, function, switch object, wrappers", () => {
    const sw = createKillSwitch({ paused: true });
    assert.equal(resolveKillSwitch(true), true);
    assert.equal(resolveKillSwitch(() => false), false);
    assert.equal(resolveKillSwitch(sw), true);
    assert.equal(resolveKillSwitch({ paused: "off" }), false);
    assert.equal(resolveKillSwitch({ killSwitch: () => true }), true);
    assert.equal(isPaused(sw), true);
    sw.resume();
    assert.equal(resolveKillSwitch(sw), false);
  });
  test("throwing or unrecognised source reads as paused", () => {
    assert.equal(resolveKillSwitch(() => { throw new Error("x"); }), true);
    assert.equal(resolveKillSwitch({ isPaused() { throw new Error("x"); } }), true);
    assert.equal(resolveKillSwitch({ nonsense: 1 }), true);
  });
});

describe("kill-switch state", () => {
  test("pause/resume idempotent, audited, subscribers notified", () => {
    const sw = createKillSwitch();
    const seen = [];
    const off = sw.subscribe((e) => seen.push(e.action));
    assert.equal(sw.isPaused(), false);
    assert.equal(sw.pause({ at: 10, source: "ops" }), true);
    assert.equal(sw.pause({ at: 11 }), false); // no-op, no audit
    assert.equal(sw.resume({ at: 20 }), true);
    assert.equal(sw.resume(), false);
    assert.deepEqual(seen, ["paused", "resumed"]);
    assert.deepEqual(sw.snapshot().audit, [
      { action: "paused", at: 10, source: "ops" },
      { action: "resumed", at: 20, source: "host" },
    ]);
    off();
    sw.pause();
    assert.deepEqual(seen, ["paused", "resumed"]); // unsubscribed
  });
  test("initially paused; throwing listener isolated; label cleaned", () => {
    const sw = createKillSwitch({ paused: "on", source: "bad\nlabel" });
    assert.equal(sw.isPaused(), true);
    sw.subscribe(() => { throw new Error("listener"); });
    assert.equal(sw.resume({ at: "soon" }), true);
    assert.deepEqual(sw.snapshot().audit,
      [{ action: "resumed", at: null, source: "host" }]);
    assert.throws(() => sw.subscribe("x"), /must be a function/);
  });
});

describe("paused hides all (decision + render)", () => {
  test("nextAd paused: nothing decided, no destination echoed", () => {
    const live = killSwitchNextAd({ creatives: approved });
    assert.equal(live.eligible, true);
    assert.match(live.row, /^\[Ad\] Sponsored — Busker: /);
    for (const killSwitch of [true, () => true,
                              createKillSwitch({ paused: true })]) {
      const d = killSwitchNextAd({
        killSwitch, creatives: approved, paused: false, // cannot override
      });
      assert.equal(d.eligible, false);
      assert.deepEqual(d.reasons, [KILL_SWITCH_REASON]);
      assert.equal(d.row, null);
      assert.equal(d.creativeId, null);
      assert.ok(!JSON.stringify(d).includes("busker.dev"));
    }
  });
  test("render paused: null in plain and OSC 8, live renders", () => {
    for (const link of [false, true]) {
      assert.equal(killSwitchRenderSlot(approved[0],
        { killSwitch: true, link }), null);
      assert.match(killSwitchRenderSlot(approved[0], { link }),
        /^\[Ad\] Sponsored — Busker: /);
    }
    assert.ok(killSwitchRenderSlot(approved[0], { link: true })
      .includes("\x1b]8;"));
  });
  test("placeholders serve nothing paused or live", () => {
    for (const killSwitch of [true, false]) {
      const d = killSwitchNextAd({ killSwitch, creatives: placeholders });
      assert.equal(d.eligible, false);
      assert.equal(d.row, null);
    }
    assert.deepEqual(killSwitchNextAd({ creatives: placeholders }).reasons,
      ["no_approved_creative"]);
    assert.deepEqual(killSwitchNextAd({}).reasons,
      ["no_approved_creative"]);
  });
});

describe("paused hides all (slot wrapper)", () => {
  test("pause clears stored ad; /ad blocked; resume needs re-render", () => {
    const calls = [];
    const slot = createKillSwitchSlot({
      ...base, open: (url) => calls.push(url),
    });
    assert.match(slot.render().row, /^\[Ad\] Sponsored — Busker: /);
    slot.pause({ at: 1 });
    const ad = slot.invokeAd("/ad");
    assert.equal(ad.opened, false);
    assert.deepEqual(ad.reasons, [KILL_SWITCH_REASON]);
    assert.equal(ad.destinationUrl, null);
    assert.deepEqual(calls, []);
    assert.equal(slot.snapshot().paused, true);
    assert.equal(slot.snapshot().storedCreativeId, null);
    const hidden = slot.render();
    assert.equal(hidden.row, null);
    assert.deepEqual(hidden.reasons, [KILL_SWITCH_REASON]);
    slot.resume();
    assert.equal(slot.invokeAd("/ad").opened, false); // stale cleared
    assert.match(slot.render().row, /^\[Ad\] Sponsored — Busker: /);
    assert.equal(slot.invokeAd("/ad").opened, true);
    assert.deepEqual(calls, ["https://busker.dev/waitlist"]);
  });

  test("disabled by default; eligibility unchanged by pause cycle", () => {
    const slot = createKillSwitchSlot({ creatives: approved });
    assert.deepEqual(slot.render().reasons, ["ads_disabled"]);
    slot.update({ enabled: true, tier: "plus", turnCount: 4 });
    assert.deepEqual(slot.render().reasons, ["plan_not_free_or_guest"]);
    slot.update({ tier: "free", turnCount: 3 });
    assert.deepEqual(slot.render().reasons, ["first_turns_suppressed"]);
    slot.update({ turnCount: 4, viewableToday: 6 });
    assert.deepEqual(slot.render().reasons, ["daily_cap_reached"]);
    slot.update({ viewableToday: 0 });
    slot.pause(); slot.resume();
    assert.match(slot.render().row, /^\[Ad\] Sponsored — Busker: /);
  });

  test("shared switch drives slot; placeholders never serve", () => {
    const sw = createKillSwitch();
    const slot = createKillSwitchSlot({
      killSwitch: sw, creatives: placeholders, enabled: true,
      tier: "free", turnCount: 4,
    });
    assert.deepEqual(slot.render().reasons, ["no_approved_creative"]);
    sw.pause();
    assert.deepEqual(slot.render().reasons, [KILL_SWITCH_REASON]);
    assert.equal(slot.invokeAd("/ad").opened, false);
    sw.resume();
    assert.deepEqual(slot.render().reasons, ["no_approved_creative"]);
  });

  test("no network/env/clock surface in source", () => {
    const src = readFileSync(
      new URL("../src/busker/kill-switch.mjs", import.meta.url), "utf8");
    for (const bad of ["fetch(", "node:http", "node:net", "node:dns",
                       "child_process", "process.env", "Date.now"])
      assert.ok(!src.includes(bad), bad);
  });
});
