import assert from "node:assert/strict";
import test from "node:test";
import {
  providerCacheMetrics,
  reconcileCostLedger,
  usagePoolTransparency,
} from "../src/data-core.ts";

const rows = [
  {
    route: "fireworks-flex", requests: 2, inputTokens: 1000,
    cachedTokens: 900, outputTokens: 50, costUsdMicros: 3000,
  },
  {
    route: "deepseek-direct", requests: 1, inputTokens: 500,
    cachedTokens: 500, outputTokens: 20, costUsdMicros: 1000,
  },
];

test("CORE1 provider cache metrics aggregate + alert floor", () => {
  const m = providerCacheMetrics(rows);
  assert.equal(m?.totals.requests, 3);
  assert.equal(m?.totals.cacheHitRateBps, 9333);
  assert.equal(m?.belowAlertFloor, false);
  assert.equal(m?.routes[0]?.route, "deepseek-direct");
  const low = providerCacheMetrics([
    { ...rows[0], cachedTokens: 100 },
  ]);
  assert.equal(low?.belowAlertFloor, true);
  assert.equal(providerCacheMetrics([])?.totals.cacheHitRateBps, null);
});

test("CORE1 junk fails closed", () => {
  for (const bad of [
    null, "x", [{ ...rows[0], cachedTokens: 1001 }],
    [{ ...rows[0], user_id: "u1" }], [rows[0], rows[0]],
    [{ ...rows[0], route: "Has Space" }],
    [{ ...rows[0], costUsdMicros: -1 }],
    [{ ...rows[0], inputTokens: 1.5 }],
  ]) assert.equal(providerCacheMetrics(bad), null);
});

test("CORE2 usage/pool transparency, $0 pool fail-closed shape", () => {
  const t = usagePoolTransparency(rows, 10_000);
  assert.equal(t?.spendUsdMicros, 4000);
  assert.equal(t?.remainingUsdMicros, 6000);
  assert.equal(t?.utilisationBps, 4000);
  assert.equal(t?.publishAuthorized, false);
  const zero = usagePoolTransparency(rows, 0);
  assert.equal(zero?.remainingUsdMicros, 0);
  assert.equal(zero?.overspendUsdMicros, 4000);
  assert.equal(zero?.utilisationBps, null);
  assert.equal(usagePoolTransparency(rows, -1), null);
  assert.equal(usagePoolTransparency(rows, "100"), null);
});

const settle = {
  event_id: "e2", request_id: "r1", scope: "global", kind: "settle",
  funding: "paid", amount_usd_micros: -6000, ceiling_usd_micros: 10_000,
  actual_usd_micros: 4000, day: "2026-12-22",
  provider_request_id: "p1", model: "m", reason: null,
  ts: "2026-12-22T01:00:00Z",
};
const reserve = {
  ...settle, event_id: "e1", kind: "reserve",
  amount_usd_micros: 10_000, actual_usd_micros: null,
  provider_request_id: null,
};

test("CORE3 cost ledger reconciliation matched + delta", () => {
  const ok = reconcileCostLedger(rows, [reserve, settle], "2026-12-22");
  assert.equal(ok?.matched, true);
  assert.equal(ok?.deltaUsdMicros, 0);
  const off = reconcileCostLedger(
    rows, [reserve, { ...settle, actual_usd_micros: 3500,
      amount_usd_micros: -6500 }], "2026-12-22",
  );
  assert.equal(off?.matched, false);
  assert.equal(off?.deltaUsdMicros, 500);
  assert.equal(reconcileCostLedger(rows, [{ junk: 1 }], "2026-12-22"), null);
  assert.equal(reconcileCostLedger(rows, [], "2026-02-30"), null);
});

import { seededUsageFixture, validateUsageRows } from "../src/data-core.ts";

test("CORE1 expanded: per-route floor, uncached, exact large bps", () => {
  const m = providerCacheMetrics(rows);
  assert.equal(m?.totals.uncachedTokens, 100);
  assert.deepEqual(m?.routesBelowAlertFloor, []);
  const mixed = providerCacheMetrics([
    ...rows,
    { route: "cold-route", requests: 1, inputTokens: 1000,
      cachedTokens: 100, outputTokens: 1, costUsdMicros: 1 },
  ]);
  assert.deepEqual(mixed?.routesBelowAlertFloor, ["cold-route"]);
  assert.equal(
    mixed?.routes.find((r) => r.route === "cold-route")
      ?.belowAlertFloor, true);
  // part*10000 overflows doubles at this scale; BigInt stays exact.
  const big = providerCacheMetrics([{
    route: "big", requests: 1,
    inputTokens: Number.MAX_SAFE_INTEGER,
    cachedTokens: Number.MAX_SAFE_INTEGER - 1,
    outputTokens: 0, costUsdMicros: 0,
  }]);
  assert.equal(big?.totals.cacheHitRateBps, 9999);
  // Totals overflow in any field refuses, not just cost/input.
  assert.equal(providerCacheMetrics([
    { route: "a", requests: Number.MAX_SAFE_INTEGER, inputTokens: 0,
      cachedTokens: 0, outputTokens: 0, costUsdMicros: 0 },
    { route: "b", requests: 1, inputTokens: 0,
      cachedTokens: 0, outputTokens: 0, costUsdMicros: 0 },
  ]), null);
});

test("CORE1 expanded: inconsistent + hostile rows fail closed", () => {
  assert.equal(validateUsageRows([
    { route: "x", requests: 0, inputTokens: 5, cachedTokens: 0,
      outputTokens: 0, costUsdMicros: 0 },
  ]), null);
  assert.equal(validateUsageRows([
    { route: "x", requests: 0, inputTokens: 0, cachedTokens: 0,
      outputTokens: 0, costUsdMicros: 0 },
  ])?.length, 1);
  const hostile = { ...rows[0] };
  Object.defineProperty(hostile, "requests", {
    enumerable: true,
    get() { throw new Error("boom"); },
  });
  assert.equal(providerCacheMetrics([hostile]), null);
});

test("CORE2 expanded: route shares + pool-zero flag", () => {
  const t = usagePoolTransparency(rows, 10_000);
  assert.equal(t?.poolZero, false);
  assert.deepEqual(
    t?.routes.map((r) => [r.route, r.shareOfSpendBps]),
    [["deepseek-direct", 2500], ["fireworks-flex", 7500]]);
  const zero = usagePoolTransparency([], 0);
  assert.equal(zero?.poolZero, true);
  assert.equal(zero?.spendUsdMicros, 0);
  assert.deepEqual(zero?.routes, []);
});

test("seed fixture: deterministic, synthetic, valid, bounded", () => {
  const a = seededUsageFixture(53);
  const b = seededUsageFixture(53);
  assert.deepEqual(a, b);
  assert.equal(a?.synthetic, true);
  assert.equal(a?.publishAuthorized, false);
  assert.equal(a?.rows.length, 3);
  assert.notDeepEqual(seededUsageFixture(54)?.rows, a?.rows);
  assert.ok(validateUsageRows(a?.rows));
  assert.ok(providerCacheMetrics(a?.rows));
  assert.equal(seededUsageFixture(-1), null);
  assert.equal(seededUsageFixture(1.5), null);
  assert.equal(seededUsageFixture(53, 0), null);
  assert.equal(seededUsageFixture(53, 65), null);
  assert.equal(seededUsageFixture(53, 64)?.rows.length, 64);
});
