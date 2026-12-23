// /v1/ads/next p95 harness (B-021): local decision latency must stay
// under the settled 300ms budget. This measures the pure in-process
// decision only (adsNext / HTTP adapter / waterfall) — no network, no
// D1, no session lookup; the host owns those and must budget them
// inside the same 300ms end-to-end. Placeholder launch state serves
// nothing; approved fixtures are test-only (.example + test approver).
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { describe, test } from "node:test";

import { adsNext, handleAdsNextRequest } from "../src/ads/next.mjs";
import {
  WATERFALL_DECISION_BUDGET_MS,
  decideWaterfall,
} from "../src/ads/waterfall.mjs";

const BUDGET_MS = 300;

const approved = (id) => ({
  id,
  type: "house",
  headline: "Join the Busker Plus waitlist for early access",
  displayDomain: "busker.example",
  destinationUrl: `https://busker.example/${id}`,
  advertiser: "Busker",
  status: "approved",
  approvedBy: "test-approver",
  approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
});
const base = {
  enabled: true,
  plan: "guest",
  turnCount: 4,
  viewableTodayHouseTotal: 0,
  width: 120,
  tags: { lang: "en", engine: "claude", task: "coding", country: "US" },
};

// Nearest-rank percentile on an ascending-sorted copy.
export function percentile(samples, p) {
  assert.ok(samples.length > 0, "no samples");
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

// Warm up (JIT), then time `iterations` single decisions. `check`
// runs inside the timed loop so a fast-but-wrong path cannot pass.
function measure(fn, check, { warmup = 200, iterations = 2000 } = {}) {
  for (let i = 0; i < warmup; i++) check(fn(i), i);
  const samples = new Array(iterations);
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    const result = fn(i);
    samples[i] = performance.now() - start;
    check(result, i);
  }
  return {
    iterations,
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    p99: percentile(samples, 99),
    max: Math.max(...samples),
  };
}

function assertUnderBudget(t, label, stats) {
  t.diagnostic(
    `${label}: n=${stats.iterations} p50=${stats.p50.toFixed(3)}ms ` +
      `p95=${stats.p95.toFixed(3)}ms p99=${stats.p99.toFixed(3)}ms ` +
      `max=${stats.max.toFixed(3)}ms budget=${BUDGET_MS}ms`,
  );
  assert.ok(
    stats.p95 < BUDGET_MS,
    `${label} p95 ${stats.p95.toFixed(3)}ms >= ${BUDGET_MS}ms budget`,
  );
}

describe("p95 harness mechanics", () => {
  test("budget constant is the settled 300ms", () => {
    assert.equal(WATERFALL_DECISION_BUDGET_MS, BUDGET_MS);
  });

  test("percentile is nearest-rank and does not mutate input", () => {
    const samples = [10, 1, 5, 3, 7, 2, 9, 4, 8, 6]; // 1..10 shuffled
    assert.equal(percentile(samples, 50), 5);
    assert.equal(percentile(samples, 95), 10);
    assert.equal(percentile(samples, 99), 10);
    assert.equal(percentile([42], 95), 42);
    assert.deepEqual(samples, [10, 1, 5, 3, 7, 2, 9, 4, 8, 6]);
  });
});

describe("/v1/ads/next decision p95 < 300ms (local)", () => {
  test("placeholder launch state: serves nothing, fast", (t) => {
    const stats = measure(
      () => adsNext({ ...base }),
      (d) => {
        assert.equal(d.ad, null);
        assert.equal(d.reason, "no_approved_creative");
        assert.equal(d.rejected.length, 4);
      },
    );
    assertUnderBudget(t, "adsNext placeholders", stats);
  });

  test("approved house serving path with rotation index", (t) => {
    const creatives = ["waitlist", "github", "plus", "sponsor"].map(approved);
    const stats = measure(
      (i) => adsNext({ ...base, creatives, index: i }),
      (d, i) => {
        assert.equal(d.ad?.label, "[Ad]");
        assert.equal(d.ad?.id, creatives[i % creatives.length].id);
      },
    );
    assertUnderBudget(t, "adsNext approved x4", stats);
  });

  test("HTTP adapter + JSON serialization (host response shape)", (t) => {
    const creatives = [approved("plus")];
    const stats = measure(
      () =>
        JSON.stringify(
          handleAdsNextRequest({
            method: "GET",
            query: { lang: "en", country: "US", prompt: "never forwarded" },
            ...base,
            creatives,
          }),
        ),
      (json) => {
        const parsed = JSON.parse(json);
        assert.equal(parsed.status, 200);
        assert.equal(parsed.body.ad?.label, "[Ad]");
        assert.ok(!json.includes("never forwarded"));
      },
    );
    assertUnderBudget(t, "handleAdsNextRequest+JSON", stats);
  });

  test("waterfall decision (direct/paid suppressed, house lowest)", (t) => {
    const creatives = ["waitlist", "github", "plus", "sponsor"].map(approved);
    const stats = measure(
      (i) =>
        decideWaterfall({
          ...base,
          creatives,
          index: i,
          pacing: { remaining: 60, daysRemaining: 30 },
          shownCounts: { waitlist: 3, github: 1, plus: 2, sponsor: 0 },
        }),
      (d) => {
        assert.equal(d.ad?.label, "[Ad]");
        assert.equal(d.tier, "house");
        assert.equal(d.decisionBudgetMs, BUDGET_MS);
        assert.ok(
          d.tiers.every(
            (tier) =>
              tier.tier === "house" || tier.status === "suppressed",
          ),
        );
      },
    );
    assertUnderBudget(t, "decideWaterfall pacing+even", stats);
  });

  test("stress: 500-creative list still decides under budget", (t) => {
    // Mixed list: mostly rejected (pending/direct), few approved —
    // validation scans the whole list on every decision.
    const creatives = [];
    for (let i = 0; i < 500; i++) {
      if (i % 100 === 0) creatives.push(approved(`house-${i}`));
      else if (i % 2 === 0)
        creatives.push({ ...approved(`pending-${i}`), status: "pending", approvedBy: null, approvedAt: null });
      else creatives.push({ ...approved(`direct-${i}`), type: "direct" });
    }
    const stats = measure(
      (i) => adsNext({ ...base, creatives, index: i }),
      (d) => {
        assert.equal(d.ad?.label, "[Ad]");
        assert.equal(d.rejected.length, 495);
      },
      { warmup: 50, iterations: 500 },
    );
    assertUnderBudget(t, "adsNext 500 creatives", stats);
  });

  test("fail-closed paths stay fast (disabled / kill switch / cap)", (t) => {
    const cases = [
      [{ ...base, enabled: false }, "ads_disabled"],
      [{ ...base, killSwitch: true }, "kill_switch"],
      [{ ...base, viewableTodayHouseTotal: 6 }, "daily_cap_reached"],
      [{ ...base, plan: "plus" }, "plan_not_free_or_guest"],
    ];
    for (const [context, reason] of cases) {
      const stats = measure(
        () => adsNext(context),
        (d) => {
          assert.equal(d.ad, null);
          assert.ok(d.reasons.includes(reason), `${reason} in ${d.reasons}`);
        },
        { warmup: 100, iterations: 1000 },
      );
      assertUnderBudget(t, `adsNext ${reason}`, stats);
    }
  });
});
