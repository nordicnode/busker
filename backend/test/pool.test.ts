import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeDailyPaidPoolUsdMicros,
  loadDailyPaidPool,
  parseDailyPaidPool,
  perUserShareUsdMicros,
  recognisedRevenueUsdMicros,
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
      revenueHoldbackBps: 0,
    }),
    1_433_333,
  );
  // Default 20% holdback applies to revenue only, not credits.
  assert.equal(
    computeDailyPaidPoolUsdMicros({
      yesterdayRevenueUsdMicros: 1_000_000,
      creditsAllottedUsdMicros: 500_000,
      rolloverUsdMicros: 100_000,
      fixedInfraUsdMicros: 166_667,
      sponsorGateOpen: true,
    }),
    1_233_333,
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

test("concurrent reservations can never overspend the pool", async () => {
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
  // Only 3 x $0.03 fit in $0.10; the 4th would cross the pool.
  assert.equal(allowed, 3);
  assert.ok(budget.reservedUsdMicros <= pool);
});

test("a request whose max cost exceeds what is left is refused", () => {
  const budget = new PoolBudget(TODAY, 50_000);
  const d = budget.reserve({ reservationId: "big", tier: "free", maxCostUsdMicros: 50_001 });
  assert.equal(d.allowed, false);
  if (!d.allowed) assert.equal(d.reason, "paid_pool_exhausted");
});

test("leaked reservations expire at full max cost", () => {
  const budget = new PoolBudget(TODAY, 100_000);
  budget.reserve({ reservationId: "leak", tier: "free", maxCostUsdMicros: 40_000, nowMs: 0 });
  budget.reserve({ reservationId: "fresh", tier: "free", maxCostUsdMicros: 10_000, nowMs: 590_000 });
  assert.equal(budget.expireStale(600_000, 600_000), 1);
  assert.equal(budget.spentUsdMicros, 40_000);
  assert.equal(budget.reservedUsdMicros, 10_000);
  // A late settle for the expired reservation is ignored (already charged).
  budget.settle("leak", 1);
  assert.equal(budget.spentUsdMicros, 40_000);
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
  assert.equal(
    budget.reserve({ reservationId: "c", tier: "free", maxCostUsdMicros: 40_001 }).allowed,
    false,
  );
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

test("prepaid sponsorship is spread across its period, not spent in a day", () => {
  const month = {
    amountUsdMicros: 300_000_000, // $300
    receivedDay: "2027-01-01",
    periodStartDay: "2027-01-01",
    periodEndDay: "2027-01-30", // 30 days
  };
  assert.equal(recognisedRevenueUsdMicros([month], "2027-01-01"), 10_000_000);
  assert.equal(recognisedRevenueUsdMicros([month], "2027-01-30"), 10_000_000);
  assert.equal(recognisedRevenueUsdMicros([month], "2027-01-31"), 0);
  assert.equal(recognisedRevenueUsdMicros([month], "2026-12-31"), 0);
});

test("refunds reduce recognised revenue; nothing before money arrives", () => {
  const late = {
    amountUsdMicros: 300_000_000,
    refundedUsdMicros: 150_000_000,
    receivedDay: "2027-01-16", // paid half-way through its period
    periodStartDay: "2027-01-01",
    periodEndDay: "2027-01-30",
  };
  assert.equal(recognisedRevenueUsdMicros([late], "2027-01-10"), 0);
  assert.equal(recognisedRevenueUsdMicros([late], "2027-01-16"), 5_000_000);
  // One-off payment with no period: all on the day received.
  assert.equal(
    recognisedRevenueUsdMicros([{ amountUsdMicros: 2_000_000, receivedDay: "2027-01-05" }], "2027-01-05"),
    2_000_000,
  );
  // Garbage entries fund nothing.
  assert.equal(
    recognisedRevenueUsdMicros([{ amountUsdMicros: -1, receivedDay: "2027-01-05" }], "2027-01-05"),
    0,
  );
});
