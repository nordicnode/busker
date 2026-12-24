import test from "node:test";
import assert from "node:assert/strict";
import { createCoreSlot } from "../src/busker/core-slot.mjs";
const ok = { enabled: true, tier: "free", turnCount: 4, viewableToday: 0, width: 80, slotId: "s1", creativeId: "house-1", nowMs: 1000 };
test("lifecycle counts viewable exactly once, inert", () => {
  const s = createCoreSlot();
  assert.equal(s.reserve(ok).state, "reserved");
  assert.equal(s.reserve({ ...ok, slotId: "s2" }).reason, "slot_busy");
  assert.equal(s.viewable({ slotId: "s1", focusedContinuousMs: 2000, nowMs: 2000 }).reason, "slot_not_rendered");
  assert.equal(s.render({ slotId: "nope", nowMs: 2000 }).reason, "slot_mismatch");
  assert.equal(s.render({ slotId: "s1", nowMs: 2000 }).state, "rendered");
  assert.equal(s.viewable({ slotId: "s1", focusedContinuousMs: 999, nowMs: 3000 }).reason, "not_viewable_yet");
  const v = s.viewable({ slotId: "s1", focusedContinuousMs: 1000, nowMs: 3000 });
  assert.equal(v.counted, true); assert.equal(v.serve_authorized, false);
  assert.equal(s.viewable({ slotId: "s1", userAction: true, nowMs: 4000 }).reason, "already_counted");
  assert.equal(s.release({ slotId: "s1" }).state, "empty");
});
test("gates fail closed", () => {
  for (const [patch, reason] of [
    [{ enabled: false }, "ads_disabled"], [{ killSwitch: true }, "kill_switch"],
    [{ tier: "plus" }, "plan_not_free_or_guest"], [{ tier: "byok" }, "plan_not_free_or_guest"],
    [{ turnCount: 3 }, "first_turns_suppressed"], [{ viewableToday: 6 }, "daily_cap_reached"],
    [{ width: 31 }, "width_too_narrow"], [{ slotId: "bad id!" }, "invalid_slot"],
    [{ turnCount: 4.5 }, "first_turns_suppressed"], [null, "invalid_input"],
  ]) {
    const s = createCoreSlot();
    assert.equal(s.reserve(patch === null ? null : { ...ok, ...patch }).reason, reason, JSON.stringify(patch));
  }
  const s = createCoreSlot();
  const evil = { ...ok }; Object.defineProperty(evil, "tier", { get() { throw new Error("x"); } });
  assert.equal(s.reserve(evil).reason, "plan_not_free_or_guest");
});
test("expiry and guest/user-action path", () => {
  const s = createCoreSlot();
  s.reserve({ ...ok, tier: "guest" });
  assert.equal(s.render({ slotId: "s1", nowMs: 1000 + 60001 }).reason, "slot_expired");
  assert.equal(s.reserve({ ...ok, slotId: "s2", nowMs: 70000 }).state, "reserved");
  s.render({ slotId: "s2", nowMs: 71000 });
  assert.equal(s.viewable({ slotId: "s2", userAction: true, nowMs: 72000 }).counted, true);
});
