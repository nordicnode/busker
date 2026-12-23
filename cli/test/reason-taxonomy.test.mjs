// Reason taxonomy (Space95, adapted to main modules): one canonical
// spelling per condition across CLI overlay, /usage, kill switch and
// suppression. Space CLI core/next modules are not on main, so this
// pins the same taxonomy on the surfaces main actually ships.
// Placeholder-only; serving disabled; no network.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { houseAdEligibility } from "../src/busker/overlay.mjs";
import { buildAdsUsageReport } from "../src/busker/usage.mjs";
import { KILL_SWITCH_REASON } from "../src/busker/kill-switch.mjs";
import { suppressionReason } from "../src/busker/suppression.mjs";

const base = { enabled: true, tier: "free", turnCount: 4, viewableToday: 0 };

describe("canonical eligibility reasons (CLI)", () => {
  test("overlay and /usage emit identical spellings", () => {
    const cases = [
      [{ tier: "plus" }, { plan: "plus" }, "plan_not_free_or_guest"],
      [{ tier: "byok" }, { plan: "byok" }, "plan_not_free_or_guest"],
      [{ tier: "unknown" }, { plan: "unknown" }, "plan_not_free_or_guest"],
      [{ turnCount: 3 }, { turnCount: 3 }, "first_turns_suppressed"],
      [{ viewableToday: 6 }, { viewableTodayHouseTotal: 6 },
        "daily_cap_reached"],
    ];
    for (const [overlayPatch, usagePatch, reason] of cases) {
      assert.equal(
        houseAdEligibility({ ...base, ...overlayPatch }).reason, reason);
      const usage = buildAdsUsageReport(
        { plan: "free", turnCount: 4, viewableTodayHouseTotal: 0,
          ...usagePatch });
      assert.ok(usage.eligibilityReasons.includes(reason),
        `usage ${reason} in ${usage.eligibilityReasons}`);
    }
  });

  test("gate reasons: kill_switch / ads_disabled", () => {
    assert.equal(KILL_SWITCH_REASON, "kill_switch");
    assert.equal(houseAdEligibility({ ...base, killSwitch: true }).reason,
      "kill_switch");
    assert.equal(houseAdEligibility({ ...base, enabled: false }).reason,
      "ads_disabled");
  });

  test("eligible free/guest turn4 cap5: no reason", () => {
    for (const tier of ["free", "guest"])
      assert.deepEqual(
        houseAdEligibility({ ...base, tier, viewableToday: 5 }),
        { eligible: true, reason: null });
  });

  test("suppression reasons keep house-only-launch taxonomy", () => {
    assert.equal(suppressionReason({ type: "direct" }),
      "direct_suppressed_house_only_launch");
    assert.equal(suppressionReason({ type: "affiliate" }),
      "affiliate_suppressed_house_only_launch");
    assert.equal(suppressionReason({ type: "house" }), null);
  });

  test("retired spellings absent from CLI source", () => {
    const dir = new URL("../src/busker/", import.meta.url);
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".mjs"))) {
      const src = readFileSync(new URL(f, dir), "utf8");
      for (const alias of ['"plan_no_ads"', '"first_3_turns"',
                           '"first_turns"', '"cap_reached"', '"plus_plan"'])
        assert.ok(!src.includes(alias), `${f} contains ${alias}`);
    }
  });
});
