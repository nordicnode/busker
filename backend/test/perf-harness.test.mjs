// /v1/ads/next p95 harness unit tests: percentile math, deterministic
// fake-clock gating, error accounting, and a real local run proving
// placeholder launch serves nothing with p95 < 300ms. Local decision
// only — no network, session, or D1 is measured or claimed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  ADS_NEXT_P95_TARGET_MS,
  formatPerfReport,
  measureSync,
  percentile,
  runAdsNextPerf,
  summarizeSamples,
} from "../src/ads/perf.mjs";
import { WATERFALL_DECISION_BUDGET_MS } from "../src/ads/waterfall.mjs";

// Test-only approved creative (.example + test approver): proves the
// serving path in tests, never a shipped/production creative.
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

// Fake monotonic clock: each now() call advances by `step` after
// returning, so every measured iteration takes exactly `step` ms.
const fakeClock = (step) => {
  let t = 0;
  return () => {
    const value = t;
    t += step;
    return value;
  };
};

describe("percentile / summarize", () => {
  test("target is the settled 300ms, shared with waterfall budget", () => {
    assert.equal(ADS_NEXT_P95_TARGET_MS, 300);
    assert.equal(ADS_NEXT_P95_TARGET_MS, WATERFALL_DECISION_BUDGET_MS);
  });

  test("nearest-rank, input not mutated", () => {
    const samples = [10, 1, 5, 3, 7, 2, 9, 4, 8, 6];
    assert.equal(percentile(samples, 50), 5);
    assert.equal(percentile(samples, 95), 10);
    assert.equal(percentile(samples, 100), 10);
    assert.equal(percentile([42], 95), 42);
    assert.deepEqual(samples, [10, 1, 5, 3, 7, 2, 9, 4, 8, 6]);
    assert.deepEqual(summarizeSamples([1, 2, 3, 4]), {
      count: 4,
      minMs: 1,
      meanMs: 2.5,
      p50Ms: 2,
      p95Ms: 4,
      p99Ms: 4,
      maxMs: 4,
    });
  });

  test("invalid samples/percentile throw, never fake a pass", () => {
    for (const bad of [[], [NaN], [-1], ["1"], null])
      assert.throws(() => percentile(bad, 95), RangeError);
    for (const p of [0, -5, 101, NaN])
      assert.throws(() => percentile([1], p), RangeError);
  });
});

describe("measureSync gating (fake clock)", () => {
  test("exact samples: 10ms iterations pass, warmup uncounted", () => {
    let calls = 0;
    const stats = measureSync(
      () => {
        calls += 1;
        return calls;
      },
      { iterations: 100, warmup: 10, now: fakeClock(10) },
    );
    assert.equal(calls, 110);
    assert.equal(stats.count, 100);
    assert.equal(stats.p50Ms, 10);
    assert.equal(stats.p95Ms, 10);
    assert.equal(stats.errors, 0);
    assert.equal(stats.pass, true);
  });

  test("p95 at/over target fails: 300ms is not < 300ms", () => {
    for (const step of [300, 301]) {
      const stats = measureSync(() => null, {
        iterations: 20,
        warmup: 0,
        now: fakeClock(step),
      });
      assert.equal(stats.p95Ms, step);
      assert.equal(stats.pass, false);
    }
    const under = measureSync(() => null, {
      iterations: 20,
      warmup: 0,
      now: fakeClock(299),
    });
    assert.equal(under.pass, true);
  });

  test("throwing fn / failing check / bad clock are counted errors", () => {
    const thrown = measureSync(
      () => {
        throw new Error("boom");
      },
      { iterations: 5, warmup: 0, now: fakeClock(1) },
    );
    assert.equal(thrown.errors, 5);
    assert.equal(thrown.firstError, "Error");
    assert.equal(thrown.pass, false);

    const checked = measureSync(() => ({ ad: null }), {
      iterations: 5,
      warmup: 2,
      now: fakeClock(1),
      check: () => {
        throw new Error("wrong_result");
      },
    });
    assert.equal(checked.errors, 7); // warmup checks count too
    assert.equal(checked.pass, false);

    let t = 100;
    const backwards = measureSync(() => null, {
      iterations: 3,
      warmup: 0,
      now: () => (t -= 10),
    });
    assert.equal(backwards.errors, 3);
    assert.equal(backwards.count, 0);
    assert.equal(backwards.p95Ms, null);
    assert.equal(backwards.pass, false);
  });

  test("invalid options throw", () => {
    assert.throws(() => measureSync(null), TypeError);
    assert.throws(() => measureSync(() => null, { iterations: 0 }), RangeError);
    assert.throws(() => measureSync(() => null, { warmup: -1 }), RangeError);
    assert.throws(() => measureSync(() => null, { targetMs: 0 }), RangeError);
    assert.throws(() => runAdsNextPerf({ stressCreatives: -1 }), RangeError);
    assert.throws(() => runAdsNextPerf({ creatives: "plus" }), TypeError);
  });
});

describe("runAdsNextPerf local run", () => {
  test("placeholder launch: all scenarios p95 < 300ms, nothing serves", (t) => {
    const report = runAdsNextPerf({ iterations: 300, warmup: 50 });
    t.diagnostic(formatPerfReport(report));
    assert.equal(report.path, "/v1/ads/next");
    assert.equal(report.scope, "local_decision_only");
    assert.equal(report.targetMs, 300);
    assert.equal(report.pass, true);
    const byName = Object.fromEntries(report.results.map((r) => [r.name, r]));
    for (const name of [
      "placeholder_launch",
      "disabled_default",
      "kill_switch",
      "cap_reached",
      "plus_plan",
      "waterfall_placeholder",
      "stress_500_placeholders",
    ]) {
      assert.ok(byName[name], name);
      assert.ok(byName[name].p95Ms < 300, `${name} p95 ${byName[name].p95Ms}`);
      assert.equal(byName[name].served, 0, name);
      assert.equal(byName[name].errors, 0, name);
    }
    assert.equal(byName.placeholder_launch.lastReason, "no_approved_creative");
    assert.equal(byName.cap_reached.lastReason, "daily_cap_reached");
    // Report never leaks a placeholder destination.
    assert.ok(!formatPerfReport(report).includes("busker.example"));
    assert.ok(!JSON.stringify(report).includes("destinationUrl"));
  });

  test("caller-supplied approved creatives add a serving scenario", () => {
    const creatives = ["waitlist", "github", "plus", "sponsor"].map(approved);
    const report = runAdsNextPerf({
      iterations: 200,
      warmup: 20,
      stressCreatives: 0,
      creatives,
    });
    assert.equal(report.pass, true);
    const serving = report.results.find(
      (r) => r.name === "serving_caller_creatives",
    );
    assert.ok(serving);
    assert.equal(serving.served, 200); // measured iterations only
    assert.equal(serving.lastReason, null);
    assert.ok(serving.p95Ms < 300);
    assert.ok(!report.results.some((r) => r.name.startsWith("stress_")));
  });

  test("fake clock over target fails every scenario, still exact counts", () => {
    const report = runAdsNextPerf({
      iterations: 10,
      warmup: 0,
      stressCreatives: 0,
      now: fakeClock(400),
    });
    assert.equal(report.pass, false);
    for (const result of report.results) {
      assert.equal(result.p95Ms, 400);
      assert.equal(result.count, 10);
      assert.equal(result.pass, false);
    }
    assert.ok(formatPerfReport(report).includes("FAIL all scenarios") === false);
    assert.ok(formatPerfReport(report).includes("FAIL at least one scenario"));
  });
});

describe("no network surface", () => {
  test("perf.mjs imports no http/net/dns/child_process, no fetch", () => {
    const src = readFileSync(
      new URL("../src/ads/perf.mjs", import.meta.url),
      "utf8",
    );
    assert.ok(!/node:(http|https|net|dns|child_process)/.test(src));
    assert.ok(!/\bfetch\s*\(/.test(src));
    assert.ok(!/XMLHttpRequest|WebSocket/.test(src));
  });
});
