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
