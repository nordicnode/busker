// House pacing / waterfall: direct/paid tiers suppressed at launch,
// house lowest and only selectable, placeholders serve nothing,
// even pacing (remaining/days x1.2) under hard cap 6.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/ads/house.mjs";
import {
  PACING_FACTOR,
  SUPPRESSED_TIERS,
  WATERFALL_DECISION_BUDGET_MS,
  WATERFALL_TIERS,
  decideWaterfall,
  pacingAllowance,
  pickEvenIndex,
} from "../src/ads/waterfall.mjs";

// Test-only approved creatives (.example + test approver): prove the
// serving path in tests, never shipped/production creatives.
const approvedHouse = (id) => ({
  id,
  type: "house",
  headline: `House headline ${id}`,
  displayDomain: "busker.example",
  destinationUrl: `https://busker.example/${id}`,
  advertiser: "Busker",
  status: "approved",
  approvedBy: "test-approver",
  approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
});
const approvedDirect = (id = "sponsor-1") => ({
  ...approvedHouse(id),
  type: "direct",
  advertiser: "Sponsor",
  headline: "Direct sponsor headline",
  displayDomain: "sponsor.example",
  destinationUrl: "https://sponsor.example/landing",
});
const base = {
  enabled: true,
  plan: "guest",
  turnCount: 4,
  viewableTodayHouseTotal: 0,
};
const house3 = [approvedHouse("a"), approvedHouse("b"), approvedHouse("c")];

describe("waterfall order and suppressed tiers", () => {
  test("order is direct/gravity/ethicalads/carbon/house, budget 300ms", () => {
    assert.deepEqual(WATERFALL_TIERS, [
      "direct", "gravity", "ethicalads", "carbon", "house",
    ]);
    assert.deepEqual(SUPPRESSED_TIERS, WATERFALL_TIERS.slice(0, 4));
    assert.equal(WATERFALL_DECISION_BUDGET_MS, 300);
    assert.equal(PACING_FACTOR, 1.2);
  });

  test("placeholder launch: all paid tiers suppressed, house serves nothing", () => {
    const d = decideWaterfall({ ...base });
    assert.equal(d.tier, null);
    assert.equal(d.ad, null);
    assert.equal(d.reason, "no_approved_creative");
    assert.equal(d.rejected.length, 4);
    for (const r of d.rejected) assert.deepEqual(r.errors, ["not_approved"]);
    assert.deepEqual(
      d.tiers.map((t) => [t.tier, t.status]),
      [
        ["direct", "suppressed"],
        ["gravity", "suppressed"],
        ["ethicalads", "suppressed"],
        ["carbon", "suppressed"],
        ["house", "not_selected"],
      ],
    );
    assert.equal(d.tiers[0].reason, "direct_suppressed_house_only_launch");
    assert.equal(d.tiers[1].reason, "gravity_research_only_suppressed");
    assert.ok(!JSON.stringify(d).includes("destinationUrl"));
    assert.ok(!JSON.stringify(d).includes("busker.example"));
    for (const c of PLACEHOLDER_HOUSE_CREATIVES)
      assert.equal(c.status, "pending");
  });

  test("approved direct creative is never selected and never echoed", () => {
    const d = decideWaterfall({
      ...base,
      creatives: [approvedDirect(), ...house3],
    });
    assert.equal(d.tier, "house");
    assert.equal(d.ad.type, "house");
    assert.equal(d.ad.label, "[Ad]");
    assert.ok(d.rejected.some(
      (r) => r.id === "sponsor-1" && r.errors.includes("not_house_creative"),
    ));
    assert.ok(!JSON.stringify(d).includes("sponsor.example"));
  });

  test("direct-only list serves nothing (no fallthrough to paid)", () => {
    const d = decideWaterfall({ ...base, creatives: [approvedDirect()] });
    assert.equal(d.tier, null);
    assert.equal(d.ad, null);
    assert.equal(d.reason, "no_approved_creative");
  });

  test("hasEligiblePaid / paidCandidates do not suppress house at launch", () => {
    for (const extra of [
      { hasEligiblePaid: true },
      { paidCandidates: [approvedDirect()] },
      { hasEligiblePaid: true, paidCandidates: [approvedDirect()] },
    ]) {
      const d = decideWaterfall({ ...base, creatives: house3, ...extra });
      assert.equal(d.tier, "house");
      assert.equal(d.tiers[0].status, "suppressed");
    }
    const bad = decideWaterfall({ ...base, creatives: house3, paidCandidates: {} });
    assert.equal(bad.ad, null);
    assert.equal(bad.reason, "invalid_paid_candidates");
  });

  test("disabled by default and kill switch override everything", () => {
    assert.equal(
      decideWaterfall({ ...base, enabled: undefined, creatives: house3 }).reason,
      "ads_disabled",
    );
    assert.equal(
      decideWaterfall({ ...base, killSwitch: true, creatives: house3 }).reason,
      "kill_switch",
    );
  });
});

describe("house eligibility is exactly /v1/ads/next", () => {
  test("plus/byok none, first 3 turns none, width <32 hides, cap 6", () => {
    const at = (extra) => decideWaterfall({ ...base, creatives: house3, ...extra });
    assert.equal(at({ plan: "plus" }).reason, "plan_not_free_or_guest");
    assert.equal(at({ plan: "byok" }).reason, "plan_not_free_or_guest");
    assert.equal(at({ turnCount: 3 }).reason, "first_turns_suppressed");
    assert.equal(at({ turnCount: 4 }).tier, "house");
    assert.equal(at({ width: 31 }).reason, "width_below_32");
    assert.equal(at({ width: 32 }).tier, "house");
    // 6th viewable allowed (total 5), 7th blocked (total 6).
    assert.equal(at({ viewableTodayHouseTotal: 5 }).tier, "house");
    assert.equal(at({ viewableTodayHouseTotal: 6 }).reason, "daily_cap_reached");
    assert.equal(at({ viewableTodayHouseTotal: 6 }).cap.houseViewablePerDay, 6);
  });

  test("coarse tags only; prompt/path dropped, never echoed", () => {
    const d = decideWaterfall({
      ...base,
      creatives: house3,
      tags: { lang: "EN", country: "us", prompt: "secret", path: "/repo" },
    });
    assert.deepEqual(d.tags, { lang: "en", country: "US" });
    assert.ok(!JSON.stringify(d).includes("secret"));
  });
});

describe("even pacing allowance (remaining/days x1.2)", () => {
  test("exact allowances, bounded by hard cap and remaining", () => {
    // Last day: whole remainder, but hard cap 6 wins.
    assert.equal(pacingAllowance({ remaining: 6, daysRemaining: 1 }), 6);
    assert.equal(pacingAllowance({ remaining: 100, daysRemaining: 1 }), 6);
    assert.equal(pacingAllowance({ remaining: 3, daysRemaining: 1 }), 3);
    // Even spread +20%: 60 over 30 days -> ceil(2 * 1.2) = 3.
    assert.equal(pacingAllowance({ remaining: 60, daysRemaining: 30 }), 3);
    // 6 over 7 days -> ceil(0.857 * 1.2) = 2.
    assert.equal(pacingAllowance({ remaining: 6, daysRemaining: 7 }), 2);
    // Tiny remainder never strands at 0 while impressions remain.
    assert.equal(pacingAllowance({ remaining: 1, daysRemaining: 30 }), 1);
    assert.equal(pacingAllowance({ remaining: 0, daysRemaining: 30 }), 0);
    // Explicit hard cap is honoured and never exceeded.
    assert.equal(
      pacingAllowance({ remaining: 100, daysRemaining: 2, hardCap: 4 }), 4);
  });

  test("invalid pacing inputs return null (fail closed)", () => {
    for (const bad of [
      {}, { remaining: -1, daysRemaining: 1 },
      { remaining: 6, daysRemaining: 0 },
      { remaining: 6.5, daysRemaining: 1 },
      { remaining: "6", daysRemaining: 1 },
      { remaining: 6, daysRemaining: NaN },
      { remaining: Infinity, daysRemaining: 1 },
    ]) assert.equal(pacingAllowance(bad), null);
  });

  test("pacing gate blocks at allowance, below hard cap", () => {
    const pacing = { remaining: 6, daysRemaining: 7 }; // allowance 2
    const at = (total) => decideWaterfall({
      ...base, creatives: house3, pacing, viewableTodayHouseTotal: total,
    });
    assert.equal(at(0).tier, "house");
    assert.equal(at(1).tier, "house");
    const blocked = at(2);
    assert.equal(blocked.tier, null);
    assert.equal(blocked.ad, null);
    assert.equal(blocked.reason, "pacing_limit_reached");
    assert.deepEqual(blocked.pacing, {
      applied: true, factor: 1.2, remaining: 6, daysRemaining: 7,
      allowanceToday: 2,
    });
  });

  test("hard cap wins over pacing that would allow more (AGG-21)", () => {
    const d = decideWaterfall({
      ...base, creatives: house3,
      pacing: { remaining: 100, daysRemaining: 1 },
      viewableTodayHouseTotal: 6,
    });
    assert.equal(d.reason, "daily_cap_reached");
    assert.equal(d.pacing.allowanceToday, 6);
  });

  test("absent pacing = hard cap only; invalid pacing fails closed", () => {
    const none = decideWaterfall({ ...base, creatives: house3 });
    assert.equal(none.tier, "house");
    assert.equal(none.pacing, null);
    for (const pacing of [{ remaining: -1, daysRemaining: 1 }, "fast", 6]) {
      const d = decideWaterfall({ ...base, creatives: house3, pacing });
      assert.equal(d.ad, null);
      assert.equal(d.reason, "pacing_invalid");
    }
    // Exhausted flight: allowance 0 blocks even at total 0.
    const spent = decideWaterfall({
      ...base, creatives: house3, pacing: { remaining: 0, daysRemaining: 5 },
    });
    assert.equal(spent.reason, "pacing_limit_reached");
  });
});

describe("even house rotation (least-shown)", () => {
  test("least-shown approved creative is picked", () => {
    const d = decideWaterfall({
      ...base, creatives: house3, shownCounts: { a: 5, b: 1, c: 3 },
    });
    assert.equal(d.ad.id, "b");
    // Missing ids count as 0.
    assert.equal(
      decideWaterfall({ ...base, creatives: house3, shownCounts: { a: 2 } }).ad.id,
      "b",
    );
  });

  test("ties break in rotation order from index/after", () => {
    const counts = { a: 1, b: 1, c: 1 };
    assert.equal(
      decideWaterfall({ ...base, creatives: house3, shownCounts: counts }).ad.id, "a");
    assert.equal(
      decideWaterfall({
        ...base, creatives: house3, shownCounts: counts, after: "a",
      }).ad.id, "b");
    assert.equal(
      decideWaterfall({
        ...base, creatives: house3, shownCounts: counts, index: 2,
      }).ad.id, "c");
    // No counts: plain rotation index/after, as adsNext.
    assert.equal(decideWaterfall({ ...base, creatives: house3, after: "c" }).ad.id, "a");
  });

  test("pickEvenIndex corrupt counts return null; decision fails closed", () => {
    const approved = house3.map((c) => ({ id: c.id }));
    assert.equal(pickEvenIndex(approved, { shownCounts: { a: -1 } }), null);
    assert.equal(pickEvenIndex(approved, { shownCounts: { a: 1.5 } }), null);
    assert.equal(pickEvenIndex(approved, { shownCounts: [] }), null);
    const d = decideWaterfall({
      ...base, creatives: house3, shownCounts: { a: "many" },
    });
    assert.equal(d.ad, null);
    assert.equal(d.reason, "invalid_shown_counts");
  });

  test("placeholder counts cannot make placeholders serve", () => {
    const d = decideWaterfall({
      ...base,
      shownCounts: { waitlist: 0, github: 0, plus: 0, sponsor: 0 },
    });
    assert.equal(d.ad, null);
    assert.equal(d.reason, "no_approved_creative");
  });
});

describe("source hygiene", () => {
  test("no network/clock/storage primitives in waterfall.mjs", () => {
    const src = readFileSync(
      new URL("../src/ads/waterfall.mjs", import.meta.url), "utf8");
    for (const banned of [
      "fetch(", "node:http", "node:net", "node:dns", "child_process",
      "WebSocket", "Date.now", "Math.random",
    ]) assert.ok(!src.includes(banned), banned);
  });
});
