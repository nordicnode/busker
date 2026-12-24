// Core first-turns backend harness: no ads in the first 3 turns
// (turnCount 0-3 suppressed, turn 4 first eligible), pinned across
// every backend surface that takes a turn count — eligibility,
// GET /v1/ads/next, waterfall, GET /v1/ads/usage,
// POST /v1/ads/impression, and the shared-store handlers.
//
// Launch state is placeholder-only and serving is disabled by
// default: servable 0, revenue zero, pool 0. The approved creative
// below is a test-only fixture (busker.dev, test approver) proving
// the turn gate itself; it is never a shipped creative and grants
// no serving eligibility. No network anywhere.
// Source: nordicnode009@gmail.com Space153, sha256 90656aee…,
// landed verbatim (all imports exist on main after the house
// normalizePlan/turnCountReason delta in this change).
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  FIRST_TURNS_REASON,
  FIRST_TURNS_SUPPRESSED,
  PLACEHOLDER_HOUSE_CREATIVES,
  isEligible,
  turnCountReason,
} from "../src/ads/house.mjs";
import {
  createImpressionEndpoint,
  handleAdsImpressionRequest,
} from "../src/ads/impression.mjs";
import {
  adsNext,
  createAdsNextHandler,
  handleAdsNextRequest,
} from "../src/ads/next.mjs";
import {
  createSharedAdsHandlers,
  createSharedHouseStore,
} from "../src/ads/shared-store.mjs";
import { adsUsage, formatAdsUsage } from "../src/ads/usage.mjs";
import { decideWaterfall } from "../src/ads/waterfall.mjs";

const DATE = "2026-12-23";
const APPROVED = [{
  id: "waitlist", type: "house",
  headline: "Join the Busker waitlist for launch updates",
  displayDomain: "busker.dev",
  destinationUrl: "https://busker.dev/waitlist",
  advertiser: "Busker", status: "approved",
  approvedBy: "test-approver", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
}];
const base = {
  enabled: true, creatives: APPROVED, plan: "free",
  viewableTodayHouseTotal: 0, width: 80,
};
const usageFor = (turnCount, over = {}) => adsUsage({
  enabled: true, plan: "free", turnCount, localDate: DATE,
  counters: { served: 0, viewable: 0, clicked: 0 },
  creatives: APPROVED, ...over,
});
const ev = (over = {}) => ({
  type: "viewable", impressionId: "imp-1", creativeId: "waitlist",
  localDate: DATE, installDayHash: "bucket-a",
  focusedContinuousMs: 1000, ...over,
});

describe("turn taxonomy: 0-3 suppressed, 4 first eligible", () => {
  test("constants canonical; gate exact at the boundary", () => {
    assert.equal(FIRST_TURNS_SUPPRESSED, 3);
    assert.equal(FIRST_TURNS_REASON, "first_turns_suppressed");
    for (const t of [0, 1, 2, 3])
      assert.equal(turnCountReason(t), FIRST_TURNS_REASON, String(t));
    for (const t of [4, 5, 100, Number.MAX_SAFE_INTEGER])
      assert.equal(turnCountReason(t), null, String(t));
  });

  test("junk turn counts are invalid, never coerced", () => {
    for (const t of [-1, 3.5, 4.0 - 0.5, NaN, Infinity, -Infinity,
        "4", "0", "", null, undefined, true, false, [4],
        { valueOf: () => 4 }, 4n])
      assert.equal(turnCountReason(t), "invalid_turn_count",
        String(t));
  });

  test("isEligible: boundary, junk fails closed, snake alias", () => {
    const ok = { plan: "guest", viewableTodayHouseTotal: 0, width: 80 };
    for (const turnCount of [0, 1, 2, 3]) {
      const r = isEligible({ ...ok, turnCount });
      assert.equal(r.eligible, false, String(turnCount));
      assert.deepEqual(r.reasons, [FIRST_TURNS_REASON]);
    }
    assert.deepEqual(isEligible({ ...ok, turnCount: 4 }),
      { eligible: true, reasons: [] });
    for (const turnCount of [NaN, Infinity, "4", null, undefined])
      assert.ok(isEligible({ ...ok, turnCount }).reasons
        .includes(FIRST_TURNS_REASON), String(turnCount));
    assert.deepEqual(isEligible({ ...ok, turn_count: 3 }).reasons,
      [FIRST_TURNS_REASON]);
    assert.deepEqual(isEligible({ ...ok, turn_count: 4 }),
      { eligible: true, reasons: [] });
  });
});

describe("next/waterfall/usage agree on every turn count", () => {
  // One matrix, three surfaces: suppressed turns serve nowhere
  // and read ineligible in /usage; junk reads invalid_turn_count
  // everywhere (usage previously read serving by omission).
  const matrix = [
    [0, FIRST_TURNS_REASON], [1, FIRST_TURNS_REASON],
    [2, FIRST_TURNS_REASON], [3, FIRST_TURNS_REASON],
    [4, null], [9, null],
    [-1, "invalid_turn_count"], [3.5, "invalid_turn_count"],
    ["4", "invalid_turn_count"], [NaN, "invalid_turn_count"],
    [null, "invalid_turn_count"],
    [undefined, "invalid_turn_count"],
  ];
  test("serving parity across surfaces", () => {
    for (const [turnCount, reason] of matrix) {
      const serves = reason === null;
      const next = adsNext({ ...base, turnCount });
      const fall = decideWaterfall({ ...base, turnCount });
      const usage = usageFor(turnCount);
      assert.equal(next.ad?.id ?? null, serves ? "waitlist" : null,
        `next ${String(turnCount)}`);
      assert.equal(next.reason, reason, `next reason ${turnCount}`);
      assert.equal(fall.tier, serves ? "house" : null,
        `waterfall ${String(turnCount)}`);
      assert.equal(fall.reason, reason,
        `waterfall reason ${turnCount}`);
      assert.equal(usage.state, serves ? "serving" : "ineligible",
        `usage ${String(turnCount)}`);
      assert.equal(usage.reason, reason,
        `usage reason ${String(turnCount)}`);
      assert.equal(usage.turnCount,
        Number.isInteger(turnCount) && turnCount >= 0
          ? turnCount : null,
        `usage turns ${String(turnCount)}`);
      assert.equal(usage.policy.firstTurnsSuppressed, 3);
      assert.equal(usage.revenue.amount, 0);
      assert.equal(usage.revenue.credit, 0);
    }
  });

  test("suppressed usage text: ineligible, $0.00, no destination", () => {
    const text = formatAdsUsage(usageFor(2));
    assert.match(text, /\[Ad\] House ads — usage/);
    assert.match(text, /State: ineligible \(first_turns_suppressed\)/);
    assert.match(text, /Revenue from ads: \$0\.00/);
    assert.ok(!text.includes("busker.dev"));
    assert.ok(!text.includes("waitlist for launch"));
  });

  test("turn 3 -> 4 transition serves the same creative", () => {
    for (const plan of ["free", "guest"]) {
      assert.equal(adsNext({ ...base, plan, turnCount: 3 }).ad, null);
      const r = adsNext({ ...base, plan, turnCount: 4 });
      assert.equal(r.ad?.id, "waitlist", plan);
      assert.equal(r.ad?.label, "[Ad]", plan);
      assert.equal(r.reason, null, plan);
    }
  });
});

describe("gate precedence and placeholder launch", () => {
  test("disabled/kill/plan dominate turns; turns dominate placeholder", () => {
    for (const turnCount of [0, 3, 4]) {
      assert.equal(
        adsNext({ ...base, turnCount, enabled: false }).reason,
        "ads_disabled", String(turnCount));
      assert.equal(
        adsNext({ ...base, turnCount, killSwitch: true }).reason,
        "kill_switch", String(turnCount));
      assert.equal(usageFor(turnCount, { enabled: false }).state,
        "disabled");
      assert.equal(usageFor(turnCount, { killSwitch: true }).state,
        "paused");
    }
    assert.equal(
      adsNext({ ...base, plan: "plus", turnCount: 2 }).reason,
      "plan_not_free_or_guest");
    // Shipped placeholders: suppressed turns stop at the turn
    // gate, turn 4 reaches no_approved_creative; nobody served.
    for (const [turnCount, reason] of [
        [3, FIRST_TURNS_REASON], [4, "no_approved_creative"]]) {
      const r = adsNext({ ...base, turnCount,
        creatives: PLACEHOLDER_HOUSE_CREATIVES });
      assert.equal(r.ad, null, String(turnCount));
      assert.equal(r.reason, reason, String(turnCount));
      assert.ok(!JSON.stringify(r).includes("busker.example"));
      const u = usageFor(turnCount,
        { creatives: PLACEHOLDER_HOUSE_CREATIVES });
      assert.equal(u.creatives.servable, 0);
      assert.equal(u.reason, reason, String(turnCount));
    }
  });

  test("first-turns reason stacks in canonical order", () => {
    const r = adsNext({ ...base, plan: "byok", turnCount: 2,
      viewableTodayHouseTotal: 6, width: 31 });
    assert.equal(r.ad, null);
    assert.deepEqual(r.reasons, ["plan_not_free_or_guest",
      FIRST_TURNS_REASON, "daily_cap_reached", "width_below_32"]);
  });
});

describe("server turn count is authoritative; client cannot inflate", () => {
  test("query turnCount cannot lift a server turn 3, nor block 4", () => {
    const blocked = handleAdsNextRequest({
      query: { turnCount: "99", viewableTodayHouseTotal: "0" },
      ...base, turnCount: 3,
    });
    assert.equal(blocked.body.ad, null);
    assert.equal(blocked.body.reason, FIRST_TURNS_REASON);
    const served = handleAdsNextRequest({
      query: { turnCount: "0" }, ...base, turnCount: 4,
    });
    assert.equal(served.body.ad?.id, "waitlist");
  });

  test("handler deps turnCount wins over per-request claims", () => {
    const handler = createAdsNextHandler({ ...base, turnCount: 1 });
    const r = handler({ method: "GET", turnCount: 99,
      query: { turnCount: "99" } });
    assert.equal(r.body.ad, null);
    assert.equal(r.body.reason, FIRST_TURNS_REASON);
  });

  // Pinned current contract, flagged for HAL: query may fill
  // turnCount only when the host omits it (same shape as plan).
  // A host that omits it lets the client claim turn 99 — the
  // gate is only as strong as the session count the host sends.
  // Query parsing is strict integer-literal either way.
  test("query fills turnCount only when host omits it, strictly", () => {
    const filled = handleAdsNextRequest({
      query: { plan: "free", turnCount: "4",
        viewableTodayHouseTotal: "0" },
      enabled: true, creatives: APPROVED,
    });
    assert.equal(filled.body.ad?.id, "waitlist");
    for (const turnCount of ["3", "3.5", "four", "", " 4x", "0x4"]) {
      const r = handleAdsNextRequest({
        query: { plan: "free", turnCount,
          viewableTodayHouseTotal: "0" },
        enabled: true, creatives: APPROVED,
      });
      assert.equal(r.body.ad, null, turnCount);
      assert.equal(r.body.reason,
        turnCount === "3" ? FIRST_TURNS_REASON : "invalid_turn_count",
        turnCount);
    }
    const none = handleAdsNextRequest({
      query: { plan: "free", viewableTodayHouseTotal: "0" },
      enabled: true, creatives: APPROVED,
    });
    assert.equal(none.body.ad, null);
    assert.equal(none.body.reason, "invalid_turn_count");
  });
});

describe("impression first-turns gate", () => {
  test("supplied 0-3/junk counts nothing, id unconsumed", () => {
    const endpoint = createImpressionEndpoint({ creatives: APPROVED });
    for (const [turnCount, reason] of [
        [0, FIRST_TURNS_REASON], [3, FIRST_TURNS_REASON],
        [-1, "invalid_turn_count"], [3.5, "invalid_turn_count"],
        ["4", "invalid_turn_count"], [null, "invalid_turn_count"]]) {
      const r = handleAdsImpressionRequest({
        enabled: true, creatives: APPROVED, endpoint,
        plan: "free", turnCount, body: ev(),
      });
      assert.equal(r.status, 200, String(turnCount));
      assert.equal(r.body.counted, false, String(turnCount));
      assert.deepEqual(r.body.errors, [reason], String(turnCount));
    }
    assert.deepEqual(endpoint.snapshot(), {});
    // Same impression id at turn 4 still counts once: refused
    // attempts consumed neither dedupe nor cap.
    const ok = handleAdsImpressionRequest({
      enabled: true, creatives: APPROVED, endpoint,
      plan: "free", turnCount: 4, body: ev(),
    });
    assert.equal(ok.status, 202);
    assert.deepEqual(ok.body.counters,
      { served: 0, viewable: 1, clicked: 0 });
  });

  test("body turnCount ignored both ways; server count decides", () => {
    const endpoint = createImpressionEndpoint({ creatives: APPROVED });
    const blocked = handleAdsImpressionRequest({
      enabled: true, creatives: APPROVED, endpoint,
      plan: "free", turnCount: 2, body: ev({ turnCount: 99 }),
    });
    assert.equal(blocked.body.counted, false);
    assert.deepEqual(blocked.body.errors, [FIRST_TURNS_REASON]);
    const counted = handleAdsImpressionRequest({
      enabled: true, creatives: APPROVED, endpoint,
      plan: "guest", turnCount: 4, body: ev({ turnCount: 0 }),
    });
    assert.equal(counted.status, 202);
    assert.equal(counted.body.counted, true);
  });

  test("disabled/kill/plan keep precedence over the turn gate", () => {
    const endpoint = createImpressionEndpoint({ creatives: APPROVED });
    const off = handleAdsImpressionRequest({
      enabled: false, creatives: APPROVED, endpoint,
      plan: "free", turnCount: 1, body: ev(),
    });
    assert.deepEqual(off.body.errors, ["ads_disabled"]);
    const paused = handleAdsImpressionRequest({
      enabled: true, killSwitch: true, creatives: APPROVED, endpoint,
      plan: "free", turnCount: 1, body: ev(),
    });
    assert.deepEqual(paused.body.errors, ["kill_switch"]);
    const plus = handleAdsImpressionRequest({
      enabled: true, creatives: APPROVED, endpoint,
      plan: "plus", turnCount: 1, body: ev(),
    });
    assert.deepEqual(plus.body.errors, ["plan_not_free_or_guest"]);
    assert.deepEqual(endpoint.snapshot(), {});
  });

  // Pinned legacy contract, flagged for HAL: turnCount is
  // enforced when the host supplies it; omitted keeps the
  // original counting-shape behavior. Hosts must supply the
  // session turn count or a first-turns client can still post
  // countable events.
  test("omitted turnCount keeps legacy counting (host must supply)", () => {
    const endpoint = createImpressionEndpoint({ creatives: APPROVED });
    const r = handleAdsImpressionRequest({
      enabled: true, creatives: APPROVED, endpoint,
      plan: "free", body: ev(),
    });
    assert.equal(r.status, 202);
    assert.equal(r.body.counted, true);
  });
});

describe("shared-store handlers carry the turn gate end to end", () => {
  test("turn 3: next none, impression uncounted, usage ineligible; 4 serves", async () => {
    const store = createSharedHouseStore({ creatives: APPROVED });
    const handlers = createSharedAdsHandlers({
      store, enabled: true, creatives: APPROVED,
    });
    const req = (turnCount) => ({
      plan: "free", turnCount, width: 80,
      installDayHash: "bucket-a", localDate: DATE,
    });
    const next3 = await handlers.next(req(3));
    assert.equal(next3.body.ad, null);
    assert.equal(next3.body.reason, FIRST_TURNS_REASON);
    const imp3 = await handlers.impression({
      plan: "free", turnCount: 3, body: ev(),
    });
    assert.equal(imp3.body.counted, false);
    assert.deepEqual(imp3.body.errors, [FIRST_TURNS_REASON]);
    const usage3 = await handlers.usage(req(3));
    assert.equal(usage3.body.state, "ineligible");
    assert.equal(usage3.body.reason, FIRST_TURNS_REASON);
    assert.deepEqual(usage3.body.today,
      { served: 0, viewable: 0, clicked: 0 });
    assert.equal(usage3.body.revenue.amount, 0);
    // Junk supplied count refuses in the shared path too.
    const impJunk = await handlers.impression({
      plan: "free", turnCount: "4", body: ev(),
    });
    assert.equal(impJunk.body.counted, false);
    assert.deepEqual(impJunk.body.errors, ["invalid_turn_count"]);
    // Turn 4, same bucket/id: serves and counts — refusals
    // consumed no dedupe, cap, or counters.
    const next4 = await handlers.next(req(4));
    assert.equal(next4.body.ad?.id, "waitlist");
    const imp4 = await handlers.impression({
      plan: "free", turnCount: 4, body: ev(),
    });
    assert.equal(imp4.body.counted, true);
    const usage4 = await handlers.usage(req(4));
    assert.equal(usage4.body.state, "serving");
    assert.deepEqual(usage4.body.today,
      { served: 0, viewable: 1, clicked: 0 });
  });
});
