// Sponsor received -> pool -> usage, end to end and inert:
// settlement validation -> revenue_ledger row -> nightly KV
// pool record -> loadDailyPaidPool -> /v1/usage share. No
// row is recorded, nothing spends; fakes stand in for D1/KV.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  settlementToRevenueLedgerRow, sponsorPoolConfigView,
} from "../src/sponsor-pool-usage.ts";
import { runNightlyPool, type NightlyDb } from "../src/nightly.ts";
import { loadDailyPaidPool } from "../src/pool.ts";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";
import { handleUsage, type RouteDeps } from "../src/routes.ts";

const TODAY = "2026-12-23";
const week = (over: Record<string, unknown> = {}) => ({
  sponsor_ref: "sponsor-a", source: "sponsor",
  period_start: "2026-12-21", period_end: "2026-12-27",
  expected_cents: 5000, received_cents: 5000, fees_cents: 0,
  cleared: true, ...over,
});

function fakeDb(revenue: unknown[]): NightlyDb {
  const statement = (sql: string) => ({
    bind: () => statement(sql),
    all: async <T>() => ({
      results: (sql.includes("FROM revenue_ledger")
        ? revenue : []) as T[],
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
    get: async (key: string, options?: { type?: string }) => {
      const raw = store.get(key);
      if (raw === undefined) return null;
      return options?.type === "text" ? raw : JSON.parse(raw);
    },
  };
}

async function chain(
  settlement: unknown, infra: string, active: number,
) {
  const preview = settlementToRevenueLedgerRow(
    settlement, "2026-12-22");
  const kv = fakeKv();
  const nightly = await runNightlyPool({
    DB: fakeDb(preview.row ? [preview.row] : []),
    CONFIG: kv,
    FIXED_INFRA_USD_MICROS_PER_DAY: infra,
    PAID_PROVIDERS: "provider-a",
  }, TODAY);
  const pool = await loadDailyPaidPool(
    { CONFIG: kv } as never, TODAY);
  const budgetState = new PoolBudget(TODAY, pool.poolUsdMicros);
  const deps: RouteDeps = {
    loadKillSwitch: async () => parseKillSwitchConfig({}),
    loadPool: async () => pool,
    budget: {
      reserve: async (input) => budgetState.reserve(input),
      settle: async (id, actual) => budgetState.settle(id, actual),
    },
    today: () => TODAY,
    newReservationId: () => "res-1",
    loadActiveFreeUsers: async () => active,
    // Inert: pool/paid switches off, so usage reporting a
    // funded pool still authorises no spend.
    poolEnabled: false,
    paidEnabled: false,
  };
  const res = await handleUsage(
    new Request("https://busker.test/v1/usage"), deps);
  const usage = await res.json() as Record<string, unknown>;
  return { preview, nightly, pool, usage, budgetState };
}

test("sponsor week received -> capped pool -> usage share", async () => {
  const { preview, nightly, pool, usage, budgetState } =
    await chain(week(), "166667", 100);
  assert.equal(preview.sponsor_gate_open, true);
  assert.equal(preview.row?.amount_usd_micros, 50_000_000);
  assert.equal(preview.record_authorized, false);
  assert.equal(preview.spend_authorized, false);
  // Recognised yesterday: floor($50 / 7 days) = 7,142,857;
  // 20% holdback -> 5,714,285; minus infra -> 5,547,618
  // computed, capped at the $1/day hard cap readers enforce.
  assert.equal(nightly.yesterdayRevenueUsdMicros, 7_142_857);
  assert.equal(nightly.uncappedPoolUsdMicros, 5_547_618);
  assert.equal(nightly.poolUsdMicros, 1_000_000);
  assert.equal(nightly.overCapUsdMicros, 4_547_618);
  assert.equal(nightly.sponsorGateOpen, true);
  // The KV record must read back as the same pool, not $0.
  assert.equal(pool.poolUsdMicros, 1_000_000);
  assert.deepEqual(pool.providers, ["provider-a"]);
  assert.equal(usage.daily_paid_pool_usd_micros, 1_000_000);
  assert.equal(usage.your_share_usd_micros, 10_000);
  assert.equal(usage.active_free_users, 100);
  assert.equal(budgetState.spentUsdMicros, 0);
  assert.equal(budgetState.reservedUsdMicros, 0);
});

test("small sponsor week funds an uncapped pool exactly", async () => {
  const { nightly, usage } = await chain(
    week({ expected_cents: 70, received_cents: 70 }), "0", 4);
  // 70c over 7 days = 100,000 micros/day recognised,
  // 20% holdback -> 80,000 pool, 20,000 per active user.
  assert.equal(nightly.poolUsdMicros, 80_000);
  assert.equal(nightly.overCapUsdMicros, 0);
  assert.equal(usage.daily_paid_pool_usd_micros, 80_000);
  assert.equal(usage.your_share_usd_micros, 20_000);
});

test("uncleared and house settlements fund $0 end to end", async () => {
  for (const settlement of [
    week({ cleared: false }),
    week({ source: "house", expected_cents: 0, received_cents: 0 }),
  ]) {
    const { preview, nightly, pool, usage } =
      await chain(settlement, "0", 4);
    assert.equal(preview.row, null);
    assert.equal(preview.sponsor_gate_open, false);
    assert.equal(nightly.poolUsdMicros, 0);
    assert.equal(nightly.sponsorGateOpen, false);
    assert.equal(pool.poolUsdMicros, 0);
    assert.equal(usage.daily_paid_pool_usd_micros, 0);
    assert.equal(usage.your_share_usd_micros, 0);
  }
});

test("fees net off before the holdback, never double-held", async () => {
  const preview = settlementToRevenueLedgerRow(
    week({ fees_cents: 500 }), "2026-12-22");
  assert.equal(preview.net_received_cents, 4500);
  assert.equal(preview.clawback_reserve_cents, 900);
  assert.equal(preview.pool_eligible_cents, 3600);
  // Row carries net; nightly holdback is the same reserve.
  assert.equal(preview.row?.amount_usd_micros, 45_000_000);
  assert.throws(
    () => settlementToRevenueLedgerRow(week(), "2026-02-30"));
  assert.throws(
    () => settlementToRevenueLedgerRow(
      { ...week(), email: "x@y.z" }, "2026-12-22"));
});

test("config terms state received-only funding, no sponsor claimed", () => {
  const view = sponsorPoolConfigView();
  assert.equal(view.funding, "received_cleared_only");
  assert.equal(view.house_is_revenue, false);
  assert.equal(view.daily_hard_cap_usd_micros, 1_000_000);
  assert.equal(view.over_cap_spendable, false);
  assert.equal(view.record_authorized, false);
});
