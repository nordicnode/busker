// PASS 370 selective (nordicnode0012@gmail.com Space index
// ab583d2f handler fail-closed, funding 7b21732a totals
// frozen vs main deaf605; repo-native, not verbatim): junk
// funding rows fund nothing and open no gate, shared/result
// totals are frozen, and scheduled/queue handlers fail
// closed on throwing bindings. Pool $0, serving disabled.
import assert from "node:assert/strict";
import test from "node:test";
import { consumeAnalyticsBatch } from "../src/analytics.ts";
import { runNightlyPool, type NightlyDb } from "../src/nightly.ts";
import { EMPTY_POOL, loadDailyPaidPool } from "../src/pool.ts";
import {
  settlementToRevenueLedgerRow,
  sponsorPoolConfigView,
} from "../src/sponsor-pool-usage.ts";

const TODAY = "2026-12-24";
const YESTERDAY = "2026-12-23";
const sponsorRow = {
  source: "sponsor",
  amount_usd_micros: 10_000_000,
  refunded_usd_micros: 0,
  received_at: `${YESTERDAY}T12:00:00Z`,
  period_start: null,
  period_end: null,
};

function fakeDb(revenue: unknown[], credits: unknown[] = []): NightlyDb {
  const statement = (sql: string) => ({
    bind: () => statement(sql),
    all: async <T>() => ({
      results: (sql.includes("FROM revenue_ledger")
        ? revenue
        : credits) as T[],
    }),
    first: async <T>() => null as T | null,
    run: async () => ({}),
  });
  return { prepare: (sql: string) => statement(sql) };
}

function fakeKv() {
  const store = new Map<string, string>();
  return {
    store,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
  };
}

async function nightly(revenue: unknown[], credits: unknown[] = []) {
  const kv = fakeKv();
  const result = await runNightlyPool(
    {
      DB: fakeDb(revenue, credits),
      CONFIG: kv,
      FIXED_INFRA_USD_MICROS_PER_DAY: "0",
    },
    TODAY,
  );
  return { kv, result };
}

test("pass370 junk credits row funds nothing, pool $0 written", async () => {
  const { kv, result } = await nightly([sponsorRow], [{
    amount_usd_micros: "500000",
    spent_usd_micros: 0,
    received_at: `${YESTERDAY}T09:00:00Z`,
    expires_at: null,
  }]);
  assert.equal(result.poolUsdMicros, 0);
  assert.equal(result.ok, false);
  assert.equal(result.error, "nightly_funding_row_invalid");
  const record = JSON.parse(kv.store.get("daily-paid-pool") ?? "{}");
  assert.equal(record.daily_paid_pool_usd_micros, 0);
});

test("pass370 junk sponsor row opens no gate", async () => {
  const { result } = await nightly([
    { ...sponsorRow, amount_usd_micros: "10000000" },
  ]);
  assert.equal(result.poolUsdMicros, 0);
  assert.equal(result.sponsorGateOpen, false);
});

test("pass370 fractional/negative/junk-date funding rows fail closed", async () => {
  for (const row of [
    { ...sponsorRow, refunded_usd_micros: 1.5 },
    { ...sponsorRow, amount_usd_micros: -1 },
    { ...sponsorRow, received_at: "2026-02-30" },
    { ...sponsorRow, period_start: "junk" },
    { ...sponsorRow, source: "Sponsor!" },
    null,
  ]) {
    const { result } = await nightly([row]);
    assert.equal(result.poolUsdMicros, 0);
    assert.equal(result.error, "nightly_funding_row_invalid");
  }
});

test("pass370 valid funding still computes, totals frozen", async () => {
  const { result } = await nightly([sponsorRow], [{
    amount_usd_micros: 2_000_000,
    spent_usd_micros: 500_000,
    received_at: `${YESTERDAY}T09:00:00Z`,
    expires_at: null,
  }]);
  assert.equal(result.poolUsdMicros, 1_000_000);
  assert.equal(result.creditsAllottedUsdMicros, 1_500_000);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.providers), true);
  assert.throws(() => {
    (result as { poolUsdMicros: number }).poolUsdMicros = 9;
  });
});

test("pass370 shared EMPTY_POOL frozen, later $0 reads unpoisoned", async () => {
  assert.equal(Object.isFrozen(EMPTY_POOL), true);
  assert.equal(Object.isFrozen(EMPTY_POOL.providers), true);
  assert.throws(() => {
    (EMPTY_POOL as { poolUsdMicros: number }).poolUsdMicros = 1_000_000;
  });
  const pool = await loadDailyPaidPool(
    { CONFIG: { get: async () => null } } as never,
    TODAY,
  );
  assert.equal(pool.poolUsdMicros, 0);
});

test("pass370 sponsor preview and terms frozen", () => {
  const view = sponsorPoolConfigView();
  assert.equal(Object.isFrozen(view), true);
  assert.equal(view.record_authorized, false);
  const preview = settlementToRevenueLedgerRow({
    sponsor_ref: "sponsor-a",
    source: "sponsor",
    period_start: YESTERDAY,
    period_end: YESTERDAY,
    expected_cents: 5000,
    received_cents: 5000,
    fees_cents: 0,
    cleared: true,
  }, YESTERDAY);
  assert.equal(Object.isFrozen(preview), true);
  if (preview.row) assert.equal(Object.isFrozen(preview.row), true);
  assert.equal(preview.spend_authorized, false);
});

test("pass370 queue consumer fails closed on bad batch/bindings", async () => {
  assert.deepEqual(
    await consumeAnalyticsBatch("junk" as never, null as never),
    { accepted: 0, dropped: 0, retried: 0 },
  );
  let acked = 0;
  const message = {
    body: { event: "signup", tier: "free", day: TODAY, count: 1 },
    ack: () => { acked++; },
    retry: () => { throw new Error("must not retry a dropped batch"); },
  };
  const dropped = await consumeAnalyticsBatch(
    [message] as never,
    null as never,
    TODAY,
  );
  assert.deepEqual(dropped, { accepted: 0, dropped: 1, retried: 0 });
  assert.equal(acked, 1);
  const poison = {
    get body(): unknown { throw new Error("poison"); },
    ack: () => { throw new Error("poison ack"); },
    retry: () => undefined,
  };
  assert.deepEqual(
    await consumeAnalyticsBatch([poison, message] as never, null as never, TODAY),
    { accepted: 0, dropped: 2, retried: 0 },
  );
});
