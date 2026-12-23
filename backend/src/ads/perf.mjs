// GET /v1/ads/next p95 harness (B-021): local decision latency.
//
// Settled target: p95 decision < 300ms. This harness measures the
// in-process decision only — HTTP-shaped adapter (handleAdsNextRequest)
// plus JSON serialization of the response, and the waterfall decision
// — on the local machine. It deliberately excludes everything the
// host owns and must budget inside the same 300ms end-to-end: network,
// TLS, session lookup, D1/counter reads, and client rendering. A pass
// here proves the decision code is not the bottleneck; it is not an
// end-to-end latency claim.
//
// Launch state is placeholder-only: the default scenarios run the
// shipped PLACEHOLDER_HOUSE_CREATIVES (pending, .example,
// not_approved), so nothing serves and no destination is echoed. The
// serving path is measured only when the caller supplies its own
// creatives (tests use approved-shaped .example fixtures; production
// destinations/approver remain blocked, Mikey/HAL). Direct/paid tiers
// stay suppressed in the waterfall scenario; aggregate direct cap is
// Mikey #6 and is never invented here.
//
// No network, storage, or outreach. The only clock is the injectable
// monotonic timer used to measure (performance.now by default).

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { PLACEHOLDER_HOUSE_CREATIVES } from "./house.mjs";
import { ADS_NEXT_PATH, handleAdsNextRequest } from "./next.mjs";
import {
  WATERFALL_DECISION_BUDGET_MS,
  decideWaterfall,
} from "./waterfall.mjs";

// Single source of truth for the budget: waterfall.mjs.
export const ADS_NEXT_P95_TARGET_MS = WATERFALL_DECISION_BUDGET_MS;
export const PERF_DEFAULT_ITERATIONS = 2000;
export const PERF_DEFAULT_WARMUP = 200;
export const PERF_DEFAULT_STRESS_CREATIVES = 500;
// The stress scenario validates a long creative list per decision, so
// it runs fewer iterations by default; its p95 gate is unchanged.
export const PERF_STRESS_MAX_ITERATIONS = 500;

const isInt = (n) => Number.isInteger(n);
const defaultNow = () => globalThis.performance.now();

function assertPositiveInt(name, value) {
  if (!isInt(value) || value < 1)
    throw new RangeError(`${name} must be a positive integer`);
}
function assertNonNegativeInt(name, value) {
  if (!isInt(value) || value < 0)
    throw new RangeError(`${name} must be a non-negative integer`);
}
function assertTargetMs(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    throw new RangeError("targetMs must be a positive finite number");
}

// Nearest-rank percentile: the smallest sample such that at least p%
// of samples are <= it. Does not mutate the input.
export function percentile(samples, p) {
  if (!Array.isArray(samples) || samples.length === 0)
    throw new RangeError("samples must be a non-empty array");
  if (typeof p !== "number" || !Number.isFinite(p) || p <= 0 || p > 100)
    throw new RangeError("p must be in (0, 100]");
  for (const sample of samples)
    if (typeof sample !== "number" || !Number.isFinite(sample) || sample < 0)
      throw new RangeError("samples must be finite non-negative numbers");
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

export function summarizeSamples(samples) {
  // percentile() validates the samples.
  const p50 = percentile(samples, 50);
  let total = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const sample of samples) {
    total += sample;
    if (sample < min) min = sample;
    if (sample > max) max = sample;
  }
  return {
    count: samples.length,
    minMs: min,
    meanMs: total / samples.length,
    p50Ms: p50,
    p95Ms: percentile(samples, 95),
    p99Ms: percentile(samples, 99),
    maxMs: max,
  };
}

// Time a synchronous function. Warmup runs untimed (JIT) but still
// checked, so a fast-but-wrong path cannot pass. `check(result, i,
// phase)` runs after the timer stops, so assertion cost is not
// measured; phase is "warmup" or "measure".
// A throwing iteration, a non-monotonic clock, or a failing check is
// an error: it is counted, never hidden, and fails the gate.
export function measureSync(
  fn,
  {
    iterations = PERF_DEFAULT_ITERATIONS,
    warmup = PERF_DEFAULT_WARMUP,
    targetMs = ADS_NEXT_P95_TARGET_MS,
    now = defaultNow,
    check = null,
  } = {},
) {
  if (typeof fn !== "function") throw new TypeError("fn must be a function");
  assertPositiveInt("iterations", iterations);
  assertNonNegativeInt("warmup", warmup);
  assertTargetMs(targetMs);
  if (typeof now !== "function") throw new TypeError("now must be a function");
  if (check !== null && typeof check !== "function")
    throw new TypeError("check must be a function or null");

  let errors = 0;
  let firstError = null;
  const recordError = (err) => {
    errors += 1;
    if (firstError === null)
      firstError = err instanceof Error ? err.name : "unknown_error";
  };

  for (let i = 0; i < warmup; i++) {
    try {
      const result = fn(i);
      if (check) check(result, i, "warmup");
    } catch (err) {
      recordError(err);
    }
  }

  const samples = [];
  for (let i = 0; i < iterations; i++) {
    let result;
    let failed = false;
    const start = now();
    try {
      result = fn(i);
    } catch (err) {
      failed = true;
      recordError(err);
    }
    const elapsed = now() - start;
    if (
      typeof elapsed !== "number" ||
      !Number.isFinite(elapsed) ||
      elapsed < 0
    ) {
      recordError(new RangeError("clock_non_monotonic"));
    } else {
      samples.push(elapsed);
    }
    if (!failed && check) {
      try {
        check(result, i, "measure");
      } catch (err) {
        recordError(err);
      }
    }
  }

  const stats =
    samples.length > 0
      ? summarizeSamples(samples)
      : {
          count: 0,
          minMs: null,
          meanMs: null,
          p50Ms: null,
          p95Ms: null,
          p99Ms: null,
          maxMs: null,
        };
  return {
    iterations,
    warmup,
    targetMs,
    ...stats,
    errors,
    firstError,
    // Strictly under target, every iteration measured, zero errors.
    pass:
      errors === 0 &&
      stats.count === iterations &&
      stats.p95Ms !== null &&
      stats.p95Ms < targetMs,
  };
}

const BASE_CONTEXT = Object.freeze({
  enabled: true,
  plan: "guest",
  turnCount: 4,
  viewableTodayHouseTotal: 0,
  width: 120,
  tags: Object.freeze({
    lang: "en",
    engine: "claude",
    task: "coding",
    country: "US",
  }),
});

// One timed unit = adapter decision + JSON serialization, i.e. the
// response the host would send, minus transport. The parsed body is
// checked after timing: status, served count, and expected reason.
function adsNextScenario(name, context, { expectReason, expectServed }) {
  let served = 0;
  let lastReason = null;
  return {
    name,
    run: (i) =>
      JSON.stringify(
        handleAdsNextRequest({
          method: "GET",
          query: { lang: "en", country: "US" },
          ...context,
          index: i,
        }),
      ),
    check: (json, _i, phase) => {
      const parsed = JSON.parse(json);
      if (parsed.status !== 200)
        throw new Error(`unexpected_status_${parsed.status}`);
      lastReason = parsed.body.reason;
      if (phase === "measure" && parsed.body.ad) served += 1;
      if (expectReason !== undefined && lastReason !== expectReason)
        throw new Error(`unexpected_reason_${lastReason}`);
      if (expectServed !== undefined && Boolean(parsed.body.ad) !== expectServed)
        throw new Error("unexpected_served_state");
    },
    outcome: () => ({ served, lastReason }),
  };
}

function stressCreatives(count) {
  // Long placeholder list: validation scans every creative on every
  // decision, and every one is rejected not_approved, so the stress
  // scenario still serves nothing.
  const creatives = [];
  for (let i = 0; i < count; i++) {
    const base = PLACEHOLDER_HOUSE_CREATIVES[i % PLACEHOLDER_HOUSE_CREATIVES.length];
    creatives.push({ ...base, id: `house-${i}` });
  }
  return creatives;
}

// Run the local p95 harness over the launch-relevant decision paths.
// `creatives`, when supplied by the caller, adds a serving scenario
// (rotation index varies per iteration); omitted, only placeholder /
// fail-closed / waterfall / stress paths run and nothing serves.
// Returns a plain report; `pass` requires every scenario p95 strictly
// under targetMs with zero errors.
export function runAdsNextPerf({
  iterations = PERF_DEFAULT_ITERATIONS,
  warmup = PERF_DEFAULT_WARMUP,
  targetMs = ADS_NEXT_P95_TARGET_MS,
  stressCreatives: stressCount = PERF_DEFAULT_STRESS_CREATIVES,
  creatives = null,
  now = defaultNow,
} = {}) {
  assertPositiveInt("iterations", iterations);
  assertNonNegativeInt("warmup", warmup);
  assertTargetMs(targetMs);
  assertNonNegativeInt("stressCreatives", stressCount);
  if (creatives !== null && !Array.isArray(creatives))
    throw new TypeError("creatives must be an array or null");

  const scenarios = [
    adsNextScenario(
      "placeholder_launch",
      { ...BASE_CONTEXT },
      { expectReason: "no_approved_creative", expectServed: false },
    ),
    adsNextScenario(
      "disabled_default",
      { ...BASE_CONTEXT, enabled: false },
      { expectReason: "ads_disabled", expectServed: false },
    ),
    adsNextScenario(
      "kill_switch",
      { ...BASE_CONTEXT, killSwitch: true },
      { expectReason: "kill_switch", expectServed: false },
    ),
    adsNextScenario(
      "cap_reached",
      { ...BASE_CONTEXT, viewableTodayHouseTotal: 6 },
      { expectReason: "daily_cap_reached", expectServed: false },
    ),
    adsNextScenario(
      "plus_plan",
      { ...BASE_CONTEXT, plan: "plus" },
      { expectReason: "plan_not_free_or_guest", expectServed: false },
    ),
  ];

  if (creatives !== null) {
    scenarios.push(
      adsNextScenario(
        "serving_caller_creatives",
        { ...BASE_CONTEXT, creatives },
        { expectReason: null, expectServed: true },
      ),
    );
  }

  // Waterfall: direct/paid suppressed, house lowest, pacing + even
  // rotation over placeholders — still serves nothing at launch.
  let waterfallServed = 0;
  let waterfallReason = null;
  scenarios.push({
    name: "waterfall_placeholder",
    run: (i) =>
      JSON.stringify(
        decideWaterfall({
          ...BASE_CONTEXT,
          index: i,
          pacing: { remaining: 60, daysRemaining: 30 },
          shownCounts: { waitlist: 3, github: 1, plus: 2, sponsor: 0 },
        }),
      ),
    check: (json, _i, phase) => {
      const parsed = JSON.parse(json);
      waterfallReason = parsed.reason;
      if (phase === "measure" && parsed.ad) waterfallServed += 1;
      if (parsed.ad) throw new Error("placeholder_served");
      if (waterfallReason !== "no_approved_creative")
        throw new Error(`unexpected_reason_${waterfallReason}`);
      for (const tier of parsed.tiers)
        if (tier.tier !== "house" && tier.status !== "suppressed")
          throw new Error(`tier_not_suppressed_${tier.tier}`);
    },
    outcome: () => ({ served: waterfallServed, lastReason: waterfallReason }),
  });

  if (stressCount > 0) {
    const scenario = adsNextScenario(
      `stress_${stressCount}_placeholders`,
      { ...BASE_CONTEXT, creatives: stressCreatives(stressCount) },
      { expectReason: "no_approved_creative", expectServed: false },
    );
    scenario.iterations = Math.min(iterations, PERF_STRESS_MAX_ITERATIONS);
    scenario.warmup = Math.min(warmup, 50);
    scenarios.push(scenario);
  }

  const results = scenarios.map((scenario) => {
    const measured = measureSync(scenario.run, {
      iterations: scenario.iterations ?? iterations,
      warmup: scenario.warmup ?? warmup,
      targetMs,
      now,
      check: scenario.check,
    });
    return { name: scenario.name, ...measured, ...scenario.outcome() };
  });

  return {
    path: ADS_NEXT_PATH,
    scope: "local_decision_only",
    targetMs,
    iterations,
    warmup,
    results,
    pass: results.every((result) => result.pass),
  };
}

const fmt = (value) => (value === null ? "n/a" : value.toFixed(3));

export function formatPerfReport(report) {
  const lines = [
    `${report.path} p95 harness (local decision only; excludes ` +
      `network/session/D1/render) target p95 < ${report.targetMs}ms`,
  ];
  for (const result of report.results) {
    lines.push(
      `${result.pass ? "PASS" : "FAIL"} ${result.name}: ` +
        `n=${result.count}/${result.iterations} ` +
        `p50=${fmt(result.p50Ms)}ms p95=${fmt(result.p95Ms)}ms ` +
        `p99=${fmt(result.p99Ms)}ms max=${fmt(result.maxMs)}ms ` +
        `served=${result.served} reason=${result.lastReason ?? "none"} ` +
        `errors=${result.errors}`,
    );
  }
  lines.push(report.pass ? "PASS all scenarios" : "FAIL at least one scenario");
  return lines.join("\n");
}

// Local CLI: node src/ads/perf.mjs [--iterations N] [--warmup N]
// [--stress N]. Exit 0 only when every scenario p95 is under target.
const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const args = process.argv.slice(2);
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const value = Number.parseInt(args[i + 1], 10);
    if (flag === "--iterations") options.iterations = value;
    else if (flag === "--warmup") options.warmup = value;
    else if (flag === "--stress") options.stressCreatives = value;
    else throw new Error(`unknown argument: ${flag}`);
    i += 1;
  }
  const report = runAdsNextPerf(options);
  process.stdout.write(formatPerfReport(report) + "\n");
  if (!report.pass) process.exitCode = 1;
}
