import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeDailyPaidPoolUsdMicros,
  loadDailyPaidPool,
  parseDailyPaidPool,
  perUserShareUsdMicros,
  rolloverUsdMicros,
} from "../src/pool.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";

const TODAY = "2026-12-24";

test("pool = yesterday revenue + credits + rollover - infra, floored at 0", () => {
  assert.equal(
    computeDailyPaidPoolUsdMicros({
      yesterdayRevenueUsdMicros: 1_000_000, // $1.00
      creditsAllottedUsdMicros: 500_000,
      rolloverUsdMicros: 100_000,
      fixedInfraUsdMicros: 166_667,
      sponsorGateOpen: true,
    }),
    1_433_333,
  );
  // Infra exceeding revenue never makes a negative pool (no debt).
  assert.equal(
    computeDailyPaidPoolUsdMicros({
      yesterdayRevenueUsdMicros: 10,
      creditsAllottedUsdMicros: 0,
      fixedInfraUsdMicros: 999_999,
      sponsorGateOpen: true,
    }),
    0,
  );
});

test("missing ledger figures fail closed to a $0 pool", () => {
  for (const inputs of [
    { yesterdayRevenueUsdMicros: null, creditsAllottedUsdMicros: 0, fixedInfraUsdMicros: 0 },
    { yesterdayRevenueUsdMicros: 100, creditsAllottedUsdMicros: null, fixedInfraUsdMicros: 0 },
    { yesterdayRevenueUsdMicros: 100, creditsAllottedUsdMicros: 0, fixedInfraUsdMicros: null },
    { yesterdayRevenueUsdMicros: Number.NaN, creditsAllottedUsdMicros: 0, fixedInfraUsdMicros: 0 },
    { yesterdayRevenueUsdMicros: -5, creditsAllottedUsdMicros: 0, fixedInfraUsdMicros: 0 },
  ]) {
    assert.equal(
      computeDailyPaidPoolUsdMicros({ ...inputs, sponsorGateOpen: true }),
      0,
    );
  }
});

test("sponsor-first gate: no sponsor/ad payment yet means $0 pool", () => {
  assert.equal(
    computeDailyPaidPoolUsdMicros({
      yesterdayRevenueUsdMicros: 10_000_000,
      creditsAllottedUsdMicros: 10_000_000,
      fixedInfraUsdMicros: 0,
      sponsorGateOpen: false,
    }),
    0,
  );
});

test("rollover counts at most 7 days back, drops older/future/invalid", () => {
  assert.equal(
    rolloverUsdMicros(
      [
        { day: "2026-12-23", unusedUsdMicros: 100 },
        { day: "2026-12-17", unusedUsdMicros: 200 }, // exactly 7 days
        { day: "2026-12-16", unusedUsdMicros: 400 }, // 8 days: dropped
        { day: "2026-12-25", unusedUsdMicros: 800 }, // future: dropped
        { day: "banana", unusedUsdMicros: 1600 },
        { day: "2026-12-23", unusedUsdMicros: -1 },
      ],
      TODAY,
    ),
    300,
  );
});

test("KV pool record: missing, garbled, or stale day reads as $0", async () => {
  const kv = (stored: unknown) =>
    ({ get: async () => stored }) as unknown as KVNamespace;
  assert.equal((await loadDailyPaidPool({ CONFIG: kv(null) }, TODAY)).poolUsdMicros, 0);
  assert.equal((await loadDailyPaidPool({ CONFIG: kv("banana") }, TODAY)).poolUsdMicros, 0);
  assert.equal(
    parseDailyPaidPool({ day: "2026-12-23", daily_paid_pool_usd_micros: 999 }, TODAY)
      .poolUsdMicros,
    0,
  );
  const ok = parseDailyPaidPool(
    {
      day: TODAY,
      daily_paid_pool_usd_micros: 123_456,
      yesterday_revenue_usd_micros: 200_000,
      providers: ["deepseek-direct", 42],
    },
    TODAY,
  );
  assert.equal(ok.poolUsdMicros, 123_456);
  assert.equal(ok.yesterdayRevenueUsdMicros, 200_000);
  assert.deepEqual(ok.providers, ["deepseek-direct"]);
  const down = {
    get: async () => {
      throw new Error("kv down");
    },
  } as unknown as KVNamespace;
  assert.equal((await loadDailyPaidPool({ CONFIG: down }, TODAY)).poolUsdMicros, 0);
});

test("pool = 0 blocks all paid Free/Guest requests with fallback message", () => {
  const budget = new PoolBudget(TODAY, 0);
  for (const tier of ["free", "guest"]) {
    const decision = budget.reserve({
      reservationId: `r-${tier}`,
      tier,
      maxCostUsdMicros: 1,
    });
    assert.equal(decision.allowed, false);
    if (!decision.allowed) {
      assert.equal(decision.reason, "paid_pool_empty");
      assert.match(decision.message, /promo model|BYOK/);
    }
  }
});

test("BYOK is unaffected by an empty or exhausted pool", () => {
  const budget = new PoolBudget(TODAY, 0);
  assert.deepEqual(
    budget.reserve({ reservationId: "byok-1", tier: "byok", maxCostUsdMicros: 999_999 }),
    { allowed: true, reservationId: null },
  );
  assert.equal(budget.reservedUsdMicros, 0);
  assert.equal(budget.spentUsdMicros, 0);
});

test("concurrent reservations cannot overspend beyond one request's max cost", async () => {
  const pool = 100_000; // $0.10
  const maxCost = 30_000; // $0.03 per request
  const budget = new PoolBudget(TODAY, pool);
  // 20 requests race; reserve() is synchronous, so they serialise.
  const decisions = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      Promise.resolve().then(() =>
        budget.reserve({
          reservationId: `r-${i}`,
          tier: "free",
          maxCostUsdMicros: maxCost,
        }),
      ),
    ),
  );
  const allowed = decisions.filter((d) => d.allowed).length;
  // 4 reservations commit $0.12 (crossing the pool by < one max cost);
  // the 5th onwards see committed >= pool and are refused.
  assert.equal(allowed, 4);
  assert.ok(budget.reservedUsdMicros <= pool + maxCost);
  assert.ok(budget.reservedUsdMicros - pool < maxCost);
});

test("settle releases the unused part of a reservation", () => {
  const budget = new PoolBudget(TODAY, 50_000);
  assert.equal(
    budget.reserve({ reservationId: "a", tier: "free", maxCostUsdMicros: 50_000 }).allowed,
    true,
  );
  assert.equal(
    budget.reserve({ reservationId: "b", tier: "free", maxCostUsdMicros: 1 }).allowed,
    false,
  );
  budget.settle("a", 10_000);
  assert.equal(budget.spentUsdMicros, 10_000);
  assert.equal(
    budget.reserve({ reservationId: "b", tier: "free", maxCostUsdMicros: 40_000 }).allowed,
    true,
  );
});

test("per-user share splits the pool, $0 when pool or users unknown", () => {
  assert.equal(perUserShareUsdMicros(1_000_000, 4), 250_000);
  assert.equal(perUserShareUsdMicros(0, 4), 0);
  assert.equal(perUserShareUsdMicros(1_000_000, 0), 0);
});
