// ADS Space163 first/plan gate, backend side (selective
// repo-native landing of nordicnode009@gmail.com Space163,
// CLI892/backend736, first-plan cli 4eeda494 backend 77f8d72b,
// vs d805ca5; Space has no read/download actions, so this is NOT
// verbatim: gaps were reproduced on main 547065e, then fixed
// repo-native).
//
// Reproduced on 547065e: isEligible accepted fractional counts
// by comparison accident (turnCount 3.5 eligible past the
// first-3 gate, viewableTodayHouseTotal 5.5 under the cap of 6,
// canServe(5.5) true / recordViewable(5.5) 6.5), and throwing
// getters on plan/turnCount threw out of isEligible and adsNext
// instead of failing closed. Serving stays disabled as shipped
// (placeholder creatives, enabled host flag); the approved
// fixture below is test-only.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  canServe,
  isEligible,
  recordViewable,
} from "../src/ads/house.mjs";
import { adsNext } from "../src/ads/next.mjs";

const HOUSE = [{
  id: "waitlist", type: "house",
  headline: "Join the Busker waitlist for launch updates",
  displayDomain: "busker.dev",
  destinationUrl: "https://busker.dev/waitlist",
  advertiser: "Busker", status: "approved",
  approvedBy: "test-approver", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
}];
const OK = { plan: "free", turnCount: 4, viewableTodayHouseTotal: 0, width: 80 };
const throwing = (obj, key) =>
  Object.defineProperty({ ...obj }, key, {
    get() { throw new Error("hostile getter"); },
  });

describe("Space163 backend: first/plan gate strictness", () => {
  test("boundary intact: turn 4 + free/guest eligible (contrast)", () => {
    assert.deepEqual(isEligible(OK), { eligible: true, reasons: [] });
    assert.deepEqual(isEligible({ ...OK, plan: " Guest " }),
      { eligible: true, reasons: [] });
    assert.deepEqual(isEligible({ ...OK, turnCount: 3 }).reasons,
      ["first_turns_suppressed"]);
  });

  test("fractional turn counts are junk, never past first-3", () => {
    for (const turnCount of [3.5, 4.5, 100.1, -0.5]) {
      const r = isEligible({ ...OK, turnCount });
      assert.equal(r.eligible, false, String(turnCount));
      assert.deepEqual(r.reasons, ["first_turns_suppressed"]);
    }
  });

  test("fractional cap counter is junk, never under cap", () => {
    for (const viewableTodayHouseTotal of [5.5, 0.5, -0.5]) {
      const r = isEligible({ ...OK, viewableTodayHouseTotal });
      assert.equal(r.eligible, false, String(viewableTodayHouseTotal));
      assert.deepEqual(r.reasons, ["daily_cap_reached"]);
    }
    assert.equal(canServe(5), true);
    assert.equal(canServe(5.5), false);
    assert.equal(recordViewable(5), 6);
    assert.equal(recordViewable(5.5), null);
  });

  test("junk plan shapes never coerce into free/guest", () => {
    for (const plan of ["plus", "byok", "free2", "free\u200b", "",
        null, undefined, 1, ["free"], { toString: () => "free" }]) {
      const r = isEligible({ ...OK, plan });
      assert.equal(r.eligible, false, String(plan));
      assert.deepEqual(r.reasons, ["plan_not_free_or_guest"]);
    }
  });

  test("throwing getters fail closed in isEligible, never throw", () => {
    assert.deepEqual(isEligible(throwing(OK, "plan")).reasons,
      ["plan_not_free_or_guest"]);
    assert.deepEqual(isEligible(throwing(OK, "turnCount")).reasons,
      ["first_turns_suppressed"]);
    assert.deepEqual(
      isEligible(throwing(OK, "viewableTodayHouseTotal")).reasons,
      ["daily_cap_reached"]);
  });

  test("adsNext: unreadable plan/turn/kill facts serve nothing", () => {
    const base = { enabled: true, creatives: HOUSE, ...OK };
    assert.equal(adsNext(base).ad?.id, "waitlist");
    const byPlan = adsNext(throwing(base, "plan"));
    assert.equal(byPlan.ad, null);
    assert.equal(byPlan.reason, "invalid_request");
    const byTurn = adsNext(throwing(base, "turnCount"));
    assert.equal(byTurn.ad, null);
    assert.equal(byTurn.reason, "invalid_request");
    const byKill = adsNext(throwing(base, "killSwitch"));
    assert.equal(byKill.ad, null);
    assert.equal(byKill.reason, "invalid_request");
  });
});
