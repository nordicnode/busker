import assert from "node:assert/strict";
import { test } from "node:test";
import { handleTransparency } from "../src/transparency.ts";
import { EMPTY_POOL } from "../src/pool.ts";
import type { NightlyDb } from "../src/nightly.ts";

const TODAY = "2026-12-24";
const YESTERDAY = "2026-12-23";

// Fake D1 that answers by bound day, so yesterday/today spend can
// differ — the regression this guards is pool remaining computed
// from yesterday's spend against today's pool.
function fakeDb(opts: {
  revenue?: unknown[];
  spendByDay?: Record<string, unknown[]>;
  failOn?: string;
}): NightlyDb {
  const statement = (sql: string, values: unknown[] = []) => ({
    bind: (...bound: unknown[]) => statement(sql, bound),
    all: async <T>() => {
      if (opts.failOn && sql.includes(opts.failOn)) {
        throw new Error("db down");
      }
      if (sql.includes("FROM revenue_ledger")) {
        return { results: (opts.revenue ?? []) as T[] };
      }
      if (sql.includes("GROUP BY route")) {
        const day = String(values[0]);
        return { results: (opts.spendByDay?.[day] ?? []) as T[] };
      }
      return { results: [] as T[] };
    },
    first: async <T>() => null as T | null,
    run: async () => ({}),
  });
  return { prepare: (sql: string) => statement(sql) };
}

const row = (route: string, cost: number) => ({
  route,
  requests: 10,
  input_tokens: 100_000,
  cached_tokens: 95_000,
  output_tokens: 5_000,
  cost,
});

const pool = {
  ...EMPTY_POOL,
  day: TODAY,
  poolUsdMicros: 5_000_000,
  fixedInfraUsdMicros: 333_334,
  providers: ["deepseek-direct"],
};

test("pool remaining/utilisation use today's spend, not yesterday's", async () => {
  const res = await handleTransparency({
    loadPool: async () => pool,
    db: fakeDb({
      revenue: [{
        source: "sponsor",
        amount_usd_micros: 10_000_000,
        refunded_usd_micros: 0,
        received_at: `${YESTERDAY}T12:00:00Z`,
        period_start: null,
        period_end: null,
      }],
      spendByDay: {
        // Yesterday spent $4 of yesterday's pool; today only $1.
        [YESTERDAY]: [row("deepseek-direct", 4_000_000)],
        [TODAY]: [row("deepseek-direct", 1_000_000)],
      },
    }),
    today: () => TODAY,
  });
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.inference_spend_usd_micros, 4_000_000);
  assert.equal(body.today_inference_spend_usd_micros, 1_000_000);
  assert.deepEqual(body.today_spend_by_route_usd_micros, {
    "deepseek-direct": 1_000_000,
  });
  assert.equal(body.pool_spent_today_usd_micros, 1_000_000);
  assert.equal(body.pool_remaining_usd_micros, 4_000_000);
  assert.equal(body.pool_overspend_usd_micros, 0);
  assert.equal(body.pool_utilisation_bps, 2_000);
});

test("$0 pool with today's spend reports overspend, utilisation null", async () => {
  const res = await handleTransparency({
    loadPool: async () => ({ ...EMPTY_POOL, day: TODAY }),
    db: fakeDb({
      spendByDay: { [TODAY]: [row("deepseek-direct", 250_000)] },
    }),
    today: () => TODAY,
  });
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.daily_paid_pool_usd_micros, 0);
  assert.equal(body.pool_spent_today_usd_micros, 250_000);
  assert.equal(body.pool_remaining_usd_micros, 0);
  assert.equal(body.pool_overspend_usd_micros, 250_000);
  assert.equal(body.pool_utilisation_bps, null);
});

test("junk today rows null today's figures, never invented money", async () => {
  const res = await handleTransparency({
    loadPool: async () => pool,
    db: fakeDb({
      spendByDay: {
        [TODAY]: [{ route: "Bad Route!", cost: -5 }],
      },
    }),
    today: () => TODAY,
  });
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.today_inference_spend_usd_micros, null);
  assert.equal(body.today_spend_by_route_usd_micros, null);
  assert.equal(body.pool_spent_today_usd_micros, null);
  assert.equal(body.pool_remaining_usd_micros, null);
  assert.equal(body.pool_utilisation_bps, null);
  // The fail-closed pool figure itself still reports.
  assert.equal(body.daily_paid_pool_usd_micros, 5_000_000);
});

test("ledger failure nulls every aggregate including today's", async () => {
  const res = await handleTransparency({
    loadPool: async () => pool,
    db: fakeDb({ failOn: "FROM usage_ledger" }),
    today: () => TODAY,
  });
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.today_inference_spend_usd_micros, null);
  assert.equal(body.pool_remaining_usd_micros, null);
  assert.equal(body.yesterday_revenue_usd_micros, null);
  assert.equal(body.daily_paid_pool_usd_micros, 5_000_000);
});
