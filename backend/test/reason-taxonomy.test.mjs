// Reason taxonomy: one canonical spelling per condition on every
// backend surface (/v1/ads/next, waterfall, /usage). Plan split
// resolved (HAL): plan_not_free_or_guest everywhere.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  DAILY_CAP_REASON,
  ELIGIBILITY_REASONS,
  FIRST_TURNS_REASON,
  PLAN_REASON,
  isEligible,
} from "../src/ads/house.mjs";
import { adsNext } from "../src/ads/next.mjs";
import { decideWaterfall } from "../src/ads/waterfall.mjs";
import { adsUsage } from "../src/ads/usage.mjs";

const base = {
  enabled: true, plan: "guest", turnCount: 4, viewableTodayHouseTotal: 0,
};
const usageBase = {
  ...base, localDate: "2026-12-23",
  counters: { served: 0, viewable: 0, clicked: 0 },
};

describe("canonical eligibility taxonomy", () => {
  test("constants are the settled spellings, frozen, single source", () => {
    assert.deepEqual({ ...ELIGIBILITY_REASONS }, {
      plan: "plan_not_free_or_guest",
      byokRoute: "byok_route_no_ads",
      unknownRoute: "route_unknown_no_ads",
      firstTurns: "first_turns_suppressed",
      dailyCap: "daily_cap_reached",
      perAdCap: "per_ad_cap_reached",
      width: "width_below_32",
      paidPrecedence: "paid_creative_takes_precedence",
    });
    assert.ok(Object.isFrozen(ELIGIBILITY_REASONS));
    assert.equal(PLAN_REASON, ELIGIBILITY_REASONS.plan);
    assert.equal(FIRST_TURNS_REASON, ELIGIBILITY_REASONS.firstTurns);
    assert.equal(DAILY_CAP_REASON, ELIGIBILITY_REASONS.dailyCap);
  });

  test("plan/first-turns/cap agree on next, waterfall and usage", () => {
    const cases = [
      [{ plan: "plus" }, "plan_not_free_or_guest"],
      [{ plan: "byok" }, "plan_not_free_or_guest"],
      [{ plan: "unknown-plan" }, "plan_not_free_or_guest"],
      [{ turnCount: 3 }, "first_turns_suppressed"],
      [{ viewableTodayHouseTotal: 6 }, "daily_cap_reached"],
    ];
    for (const [patch, reason] of cases) {
      assert.ok(isEligible({ ...base, ...patch }).reasons.includes(reason),
        `house ${reason}`);
      assert.equal(adsNext({ ...base, ...patch }).reason, reason,
        `next ${reason}`);
      assert.equal(decideWaterfall({ ...base, ...patch }).reason, reason,
        `waterfall ${reason}`);
      // Usage counters mirror the cap counter for the cap case.
      const counters = patch.viewableTodayHouseTotal
        ? { served: 6, viewable: 6, clicked: 0 } : usageBase.counters;
      assert.equal(
        adsUsage({ ...usageBase, ...patch, counters }).reason, reason,
        `usage ${reason}`);
    }
  });

  test("gate reasons agree: kill switch, disabled, placeholder", () => {
    const cases = [
      [{ killSwitch: true }, "kill_switch"],
      [{ enabled: false }, "ads_disabled"],
      [{}, "no_approved_creative"],
    ];
    for (const [patch, reason] of cases) {
      assert.equal(adsNext({ ...base, ...patch }).reason, reason);
      assert.equal(decideWaterfall({ ...base, ...patch }).reason, reason);
      assert.equal(adsUsage({ ...usageBase, ...patch }).reason, reason);
    }
  });

  test("retired spellings absent from backend source", () => {
    const dir = new URL("../src/ads/", import.meta.url);
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".mjs")) continue;
      const src = readFileSync(new URL(name, dir), "utf8");
      assert.ok(!src.includes("plan_no_ads"), name);
      assert.ok(!src.includes("first_3_turns"), name);
    }
  });
});
