// Even-pacing tests (plan section 8 / B-021) against the real
// waterfall module: allowance today =
//   min(hardCap, remaining, ceil(remaining / daysRemaining * 1.2))
// remaining/daysRemaining include today. Pacing only ever lowers
// today's allowance; hard cap 6 viewable/day/user total house wins.
// Direct/paid tiers are suppressed at house-only launch and never
// suppress house. Placeholder house creatives pending/.example
// serve nothing whatever pacing says. No network.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  DAILY_VIEWABLE_CAP,
  PLACEHOLDER_HOUSE_CREATIVES,
  isViewable,
  validateCreative,
} from "../src/ads/house.mjs";
import {
  PACING_FACTOR,
  SUPPRESSED_TIERS,
  WATERFALL_TIERS,
  decideWaterfall,
  pacingAllowance,
} from "../src/ads/waterfall.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// Test-only approved creative (fixture domain/approver; shipped
// placeholders remain pending and never serve, asserted below).
const APPROVED = Object.freeze({
  id: "waitlist", headline: "Join the Busker waitlist for launch updates",
  displayDomain: "busker.test", destinationUrl: "https://busker.test/waitlist",
  advertiser: "Busker", status: "approved",
  approvedBy: "test-approver", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
});
const base = {
  enabled: true, creatives: [APPROVED], plan: "free", turnCount: 4,
  viewableTodayHouseTotal: 0, width: 80,
};

test("even pacing formula: ceil(remaining/days x1.2) exact", () => {
  assert.equal(PACING_FACTOR, 1.2);
  const big = { hardCap: 100000 }; // isolate formula from cap 6
  assert.equal(pacingAllowance({ remaining: 1000, daysRemaining: 10, ...big }), 120);
  assert.equal(pacingAllowance({ remaining: 500, daysRemaining: 10, ...big }), 60);
  assert.equal(pacingAllowance({ remaining: 100, daysRemaining: 10, ...big }), 12);
  // Fractional ceils, never starves: 101/10 x1.2 = 12.12 -> 13.
  assert.equal(pacingAllowance({ remaining: 101, daysRemaining: 10, ...big }), 13);
  assert.equal(pacingAllowance({ remaining: 1, daysRemaining: 30, ...big }), 1);
  // Behind pace catches up; ahead throttles.
  assert.equal(pacingAllowance({ remaining: 900, daysRemaining: 5, ...big }), 216);
  assert.equal(pacingAllowance({ remaining: 100, daysRemaining: 10, ...big }), 12);
});

test("pacing bounded by remaining and hard cap 6; never raises a cap", () => {
  // Last day: all remaining, never more (ceil(37x1.2)=45 -> 37).
  assert.equal(pacingAllowance({ remaining: 37, daysRemaining: 1, hardCap: 1000 }), 37);
  // Default hard cap is the settled 6, however large the flight.
  assert.equal(DAILY_VIEWABLE_CAP, 6);
  assert.equal(pacingAllowance({ remaining: 1000, daysRemaining: 10 }), 6);
  assert.equal(pacingAllowance({ remaining: 1000, daysRemaining: 1 }), 6);
  // Pacing lowers below cap when flight is nearly spent:
  // remaining 10 / 10 days x1.2 = 1.2 -> 2 today, not 6.
  assert.equal(pacingAllowance({ remaining: 10, daysRemaining: 10 }), 2);
  assert.equal(pacingAllowance({ remaining: 5, daysRemaining: 10 }), 1);
  for (const daysRemaining of [1, 2, 3, 7, 30, 365]) {
    const a = pacingAllowance({ remaining: 9, daysRemaining });
    assert.ok(a >= 1 && a <= 6 && a <= 9, `days=${daysRemaining} a=${a}`);
  }
  assert.equal(pacingAllowance({ remaining: 0, daysRemaining: 5 }), 0);
  assert.equal(pacingAllowance({ remaining: 100, daysRemaining: 5, hardCap: 0 }), 0);
});

test("invalid pacing inputs return null (caller fails closed)", () => {
  for (const bad of [
    { remaining: -1, daysRemaining: 5 },
    { remaining: 1.5, daysRemaining: 5 },
    { remaining: "100", daysRemaining: 5 },
    { remaining: NaN, daysRemaining: 5 },
    { remaining: Infinity, daysRemaining: 5 },
    { remaining: 100, daysRemaining: 0 },
    { remaining: 100, daysRemaining: -1 },
    { remaining: 100, daysRemaining: 2.5 },
    { remaining: 100, daysRemaining: NaN },
    { remaining: 100, daysRemaining: 5, hardCap: -1 },
    { remaining: 100, daysRemaining: 5, hardCap: 1.5 },
    {},
    undefined,
  ]) assert.equal(pacingAllowance(bad), null, JSON.stringify(bad));
});

test("waterfall pacing gate: allowance-th serves, next paced out", () => {
  const pacing = { remaining: 10, daysRemaining: 10 }; // allowance 2
  const first = decideWaterfall({ ...base, pacing, viewableTodayHouseTotal: 0 });
  assert.equal(first.tier, "house");
  assert.equal(first.pacing.allowanceToday, 2);
  assert.equal(first.pacing.factor, 1.2);
  assert.equal(decideWaterfall(
    { ...base, pacing, viewableTodayHouseTotal: 1 }).tier, "house");
  const out = decideWaterfall({ ...base, pacing, viewableTodayHouseTotal: 2 });
  assert.equal(out.tier, null);
  assert.equal(out.ad, null);
  assert.equal(out.reason, "pacing_limit_reached");
  // Absent pacing: hard cap 6 only, 6th serves / 7th cap-blocked.
  assert.equal(decideWaterfall(
    { ...base, viewableTodayHouseTotal: 5 }).tier, "house");
  const capped = decideWaterfall({ ...base, viewableTodayHouseTotal: 6 });
  assert.equal(capped.tier, null);
  assert.ok(capped.reasons.includes("daily_cap_reached"));
  // Present-but-invalid pacing fails closed even with cap headroom.
  for (const pacingBad of [
    { remaining: -1, daysRemaining: 5 },
    { remaining: 10, daysRemaining: 0 },
    "fast", 42, [],
  ]) {
    const r = decideWaterfall({ ...base, pacing: pacingBad });
    assert.equal(r.tier, null);
    assert.equal(r.reason, "pacing_invalid", JSON.stringify(pacingBad));
  }
  // Exhausted flight: allowance 0, paced out from the first slot.
  const exhausted = decideWaterfall(
    { ...base, pacing: { remaining: 0, daysRemaining: 5 } });
  assert.equal(exhausted.reason, "pacing_limit_reached");
  assert.equal(exhausted.pacing.allowanceToday, 0);
});

test("pacing counts viewable only; sub-1s consumes no allowance", () => {
  assert.equal(isViewable({ focusedContinuousMs: 999 }), false);
  assert.equal(isViewable({ focusedContinuousMs: 1000 }), true);
  assert.equal(isViewable({ focusedContinuousMs: 0, userAction: true }), true);
});

test("direct/paid suppressed at launch, never suppress house", () => {
  assert.deepEqual([...WATERFALL_TIERS],
    ["direct", "gravity", "ethicalads", "carbon", "house"]);
  assert.deepEqual([...SUPPRESSED_TIERS],
    ["direct", "gravity", "ethicalads", "carbon"]);
  const r = decideWaterfall({
    ...base, hasEligiblePaid: true,
    paidCandidates: [{ id: "direct-1", type: "direct" }],
    pacing: { remaining: 100, daysRemaining: 10 },
  });
  assert.equal(r.tier, "house"); // paid suppressed, house still serves
  for (const t of r.tiers.slice(0, 4)) assert.equal(t.status, "suppressed");
  assert.equal(r.tiers[4].status, "selected");
  assert.ok(!JSON.stringify(r).includes("direct-1"));
});

test("placeholder house serves nothing whatever pacing says", () => {
  for (const c of PLACEHOLDER_HOUSE_CREATIVES) {
    assert.equal(c.status, "pending");
    assert.ok(c.destinationUrl.includes(".example"));
    assert.ok(validateCreative(c).includes("not_approved"));
  }
  const r = decideWaterfall({
    ...base, creatives: PLACEHOLDER_HOUSE_CREATIVES,
    pacing: { remaining: 1000, daysRemaining: 1 },
  });
  assert.equal(r.tier, null);
  assert.equal(r.ad, null);
  assert.equal(r.reason, "no_approved_creative");
  assert.ok(!JSON.stringify(r).includes("busker.example"));
});

test("waterfall source: no network", () => {
  const source = readFileSync(join(HERE, "..", "src", "ads", "waterfall.mjs"), "utf8");
  assert.ok(!/\bfetch\s*\(|node:(http|https|net|dns)/.test(source));
});
