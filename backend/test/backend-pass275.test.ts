// PASS 275 selective hardening tests (nordicnode0012@gmail.com
// Space 52 files PASS 275 tar 9c6c92d5 vs 82dcd9a; repo-native
// port, not verbatim). Pool money math fails closed on junk.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeDailyPaidPoolUsdMicros,
  parseDailyPaidPool,
  perUserShareUsdMicros,
  recognisedRevenueUsdMicros,
  rolloverUsdMicros,
} from "../src/pool.ts";

const base = {
  yesterdayRevenueUsdMicros: 1_000_000,
  creditsAllottedUsdMicros: 0,
  fixedInfraUsdMicros: 0,
  sponsorGateOpen: true,
};

test("sponsor gate opens only on strict true", () => {
  for (const gate of ["false", "true", 1, {}, []]) {
    assert.equal(
      computeDailyPaidPoolUsdMicros({
        ...base,
        sponsorGateOpen: gate as unknown as boolean,
      }),
      0,
    );
  }
  assert.equal(computeDailyPaidPoolUsdMicros(base), 800_000);
});

test("fractional or huge micros never fund a pool", () => {
  for (const v of [1.5, 1e308, Number.MAX_SAFE_INTEGER + 1, Infinity]) {
    assert.equal(
      computeDailyPaidPoolUsdMicros({ ...base, yesterdayRevenueUsdMicros: v }),
      0,
    );
  }
  // Exact BigInt holdback at large scale, no float drift upward.
  assert.equal(
    computeDailyPaidPoolUsdMicros({
      ...base,
      yesterdayRevenueUsdMicros: 9_007_199_254_740_991,
      revenueHoldbackBps: 9999,
    }),
    900_719_925_474,
  );
});

test("throwing getters fail closed, never uncaught", () => {
  const evil = {
    get sponsorGateOpen(): boolean {
      throw new Error("boom");
    },
  };
  assert.equal(
    computeDailyPaidPoolUsdMicros(evil as never),
    0,
  );
  const evilRecord = {
    get day(): string {
      throw new Error("boom");
    },
  };
  assert.equal(parseDailyPaidPool(evilRecord, "2026-12-24").poolUsdMicros, 0);
});

test("junk refund voids the entry; strict days only", () => {
  assert.equal(
    recognisedRevenueUsdMicros(
      [{ amountUsdMicros: 1000, refundedUsdMicros: "x" as never, receivedDay: "2026-12-24" }],
      "2026-12-24",
    ),
    0,
  );
  assert.equal(
    recognisedRevenueUsdMicros(
      [{ amountUsdMicros: 1000, receivedDay: "2026-02-30" }],
      "2026-02-30",
    ),
    0,
  );
  assert.equal(recognisedRevenueUsdMicros(null as never, "2026-12-24"), 0);
});

test("duplicate rollover days take max, never sum", () => {
  assert.equal(
    rolloverUsdMicros(
      [
        { day: "2026-12-23", unusedUsdMicros: 100 },
        { day: "2026-12-23", unusedUsdMicros: 100 },
        { day: "2026-12-22", unusedUsdMicros: 50 },
      ],
      "2026-12-24",
    ),
    150,
  );
});

test("garbled pool record figures fail closed; providers bounded/sane", () => {
  assert.equal(
    parseDailyPaidPool(
      { day: "2026-12-24", daily_paid_pool_usd_micros: 500, yesterday_revenue_usd_micros: "lots" },
      "2026-12-24",
    ).poolUsdMicros,
    0,
  );
  const ok = parseDailyPaidPool(
    {
      day: "2026-12-24",
      daily_paid_pool_usd_micros: 500,
      providers: ["a-direct", "a-direct", "bad host", "x".repeat(200)],
    },
    "2026-12-24",
  );
  assert.deepEqual(ok.providers, ["a-direct"]);
  assert.equal(perUserShareUsdMicros(1000, 2.5), 0);
});
