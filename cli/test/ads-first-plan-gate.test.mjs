// ADS Space163 first/plan gate, CLI side (selective repo-native
// landing of nordicnode009@gmail.com Space163, CLI892/backend736,
// first-plan cli 4eeda494 backend 77f8d72b, vs d805ca5; Space has
// no read/download actions, so this is NOT verbatim: gaps were
// reproduced on main 547065e, then fixed repo-native).
//
// Reproduced on 547065e: guardedNextAd with partial session facts
// assumed the missing facts eligible — width-only, route-only,
// viewable-only and turn-only calls all rendered a house row
// (missing plan defaulted "guest", missing turnCount defaulted 4),
// so an unknown plan or an unknown turn count could carry an ad
// in what might be the first 3 turns or on a Plus/BYOK plan.
// Throwing getters on plan/turnCount threw instead of failing
// closed. Serving stays disabled as shipped (placeholder
// creatives); the approved fixture below is test-only.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { guardedNextAd } from "../src/busker/suppression.mjs";
import { killSwitchNextAd } from "../src/busker/kill-switch.mjs";

const HOUSE = [{
  id: "waitlist", type: "house",
  headline: "Join the Busker waitlist for launch updates",
  displayDomain: "busker.dev",
  destinationUrl: "https://busker.dev/waitlist",
  advertiser: "Busker", status: "approved",
  approvedBy: "test-approver", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
}];
const FULL = {
  creatives: HOUSE, enabled: true, plan: "guest",
  turnCount: 9, viewableTodayHouseTotal: 0, width: 80,
};
const throwing = (obj, key) =>
  Object.defineProperty({ ...obj }, key, {
    get() { throw new Error("hostile getter"); },
  });

describe("Space163 CLI: partial session facts fail closed", () => {
  test("full session facts still render (contrast)", () => {
    const d = guardedNextAd(FULL);
    assert.equal(d.eligible, true);
    assert.ok(d.row.startsWith("[Ad] Sponsored"));
  });

  test("width-only session: missing plan is not guest", () => {
    const d = guardedNextAd({ creatives: HOUSE, enabled: true, width: 80 });
    assert.equal(d.eligible, false);
    assert.equal(d.row, null);
    assert.deepEqual(d.reasons, ["plan_not_free_or_guest"]);
  });

  test("route-only and viewable-only sessions hide the slot", () => {
    for (const patch of [{ route: "pool" }, { viewableToday: 0 },
        { viewableTodayHouseTotal: 0 }]) {
      const d = guardedNextAd({ creatives: HOUSE, enabled: true, ...patch });
      assert.equal(d.row, null, JSON.stringify(patch));
      assert.deepEqual(d.reasons, ["plan_not_free_or_guest"]);
    }
  });

  test("turn-only session: missing plan hides, turn 4 does not rescue", () => {
    const d = guardedNextAd({ creatives: HOUSE, enabled: true, turnCount: 4 });
    assert.equal(d.row, null);
    assert.deepEqual(d.reasons, ["plan_not_free_or_guest"]);
  });

  test("plan-only session: missing turn count is not turn 4", () => {
    const d = guardedNextAd({ creatives: HOUSE, enabled: true, plan: "free" });
    assert.equal(d.row, null);
    assert.deepEqual(d.reasons, ["first_turns_suppressed"]);
  });

  test("plan + width without turn count stays in first turns", () => {
    const d = guardedNextAd({
      creatives: HOUSE, enabled: true, plan: "guest", width: 80,
    });
    assert.equal(d.row, null);
    assert.deepEqual(d.reasons, ["first_turns_suppressed"]);
  });

  test("throwing plan/turn getters fail closed, never throw", () => {
    const byPlan = guardedNextAd(throwing(FULL, "plan"));
    assert.equal(byPlan.row, null);
    assert.deepEqual(byPlan.reasons, ["plan_not_free_or_guest"]);
    const byTurn = guardedNextAd(throwing(FULL, "turnCount"));
    assert.equal(byTurn.row, null);
    assert.deepEqual(byTurn.reasons, ["first_turns_suppressed"]);
    const byKill = guardedNextAd(throwing(FULL, "killSwitch"));
    assert.equal(byKill.row, null);
    assert.deepEqual(byKill.reasons, ["kill_switch"]);
  });

  test("kill-switch wrapper: partial facts hide, full facts render", () => {
    const partial = killSwitchNextAd({
      creatives: HOUSE, enabled: true, width: 80,
    });
    assert.equal(partial.row, null);
    assert.deepEqual(partial.reasons, ["plan_not_free_or_guest"]);
    const full = killSwitchNextAd(FULL);
    assert.equal(full.eligible, true);
    assert.ok(full.row.startsWith("[Ad] Sponsored"));
  });
});
