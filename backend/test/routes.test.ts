import assert from "node:assert/strict";
import { test } from "node:test";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";
import { EMPTY_POOL, type DailyPaidPool } from "../src/pool.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";
import {
  handleAdsNext,
  handleCompletions,
  handleUsage,
  type RouteDeps,
} from "../src/routes.ts";

const TODAY = "2026-12-24";

interface Json {
  error?: string;
  status?: string;
  message?: string;
  fallback?: string[];
  daily_paid_pool_usd_micros?: number;
  your_share_usd_micros?: number | null;
  active_free_users?: number | null;
  yesterday_revenue_usd_micros?: number;
  paid_providers?: string[];
  last_request_cost_usd_micros?: number | null;
  ad: { kind: string; label: string; advertiser: string; headline: string };
}

function deps(overrides: Partial<RouteDeps> = {}): RouteDeps & {
  budgetState: PoolBudget;
} {
  const pool: DailyPaidPool = { ...EMPTY_POOL, day: TODAY };
  const budgetState = new PoolBudget(TODAY, pool.poolUsdMicros);
  return {
    loadKillSwitch: async () => parseKillSwitchConfig({}),
    loadPool: async () => pool,
    budget: {
      reserve: async (input) => budgetState.reserve(input),
      settle: async (id, actual) => budgetState.settle(id, actual),
    },
    today: () => TODAY,
    newReservationId: () => "res-1",
    budgetState,
    ...overrides,
  };
}

function completion(body: unknown): Request {
  return new Request("https://busker.test/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const paid = {
  session_id: "s1",
  mode: "paid",
  tier: "free",
  max_cost_usd_micros: 10_000,
  messages: [{ role: "user", content: "fix the bug" }],
};

test("kill-switch paused stops every mode, BYOK included", async () => {
  const d = deps({
    loadKillSwitch: async () => ({
      paused: true,
      signupsEnabled: false,
      disabledRoutes: new Set<string>(),
    }),
  });
  for (const mode of ["paid", "promo", "byok"]) {
    const res = await handleCompletions(completion({ ...paid, mode }), d);
    assert.equal(res.status, 503);
    assert.equal((await res.json() as Json).error, "kill_switch_paused");
  }
});

test("pool $0 blocks paid with clear promo/BYOK fallback", async () => {
  const res = await handleCompletions(completion(paid), deps());
  assert.equal(res.status, 402);
  const body = (await res.json()) as Json;
  assert.equal(body.error, "paid_pool_empty");
  assert.match(body.message ?? "", /promo model|BYOK/);
  assert.deepEqual(body.fallback, ["promo", "byok"]);
  assert.equal(body.daily_paid_pool_usd_micros, 0);
});

test("BYOK bypasses an empty pool and never reserves", async () => {
  const d = deps();
  const res = await handleCompletions(
    completion({ ...paid, mode: "byok", max_cost_usd_micros: 999_999 }),
    d,
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json() as Json).status, "byok_direct");
  assert.equal(d.budgetState.reservedUsdMicros, 0);
  assert.equal(d.budgetState.spentUsdMicros, 0);
});

test("paid request inside the pool reserves then settles at $0 (no provider yet)", async () => {
  const pool: DailyPaidPool = {
    ...EMPTY_POOL,
    day: TODAY,
    poolUsdMicros: 50_000,
    yesterdayRevenueUsdMicros: 80_000,
    providers: ["deepseek-direct"],
  };
  const budgetState = new PoolBudget(TODAY, pool.poolUsdMicros);
  const d = deps({
    loadPool: async () => pool,
    budget: {
      reserve: async (input) => budgetState.reserve(input),
      settle: async (id, actual) => budgetState.settle(id, actual),
    },
  });
  const res = await handleCompletions(completion(paid), d);
  assert.equal(res.status, 501);
  assert.equal((await res.json() as Json).error, "provider_not_configured");
  // Reservation was taken and settled at $0: nothing spent or held.
  assert.equal(budgetState.reservedUsdMicros, 0);
  assert.equal(budgetState.spentUsdMicros, 0);
});

test("malformed / OpenAI-shaped bodies are rejected", async () => {
  for (const body of [
    { model: "gpt-x", messages: [{ role: "user", content: "hi" }] },
    { session_id: "s1", mode: "paid", messages: [] },
    { ...paid, max_cost_usd_micros: 0 },
    { ...paid, tier: "plus" },
  ]) {
    const res = await handleCompletions(completion(body), deps());
    assert.equal(res.status, 400);
  }
});

test("usage share from server count only; client cannot inflate", async () => {
  const pool: DailyPaidPool = {
    ...EMPTY_POOL,
    day: TODAY,
    poolUsdMicros: 1_000_000,
    yesterdayRevenueUsdMicros: 1_400_000,
    providers: ["deepseek-direct"],
  };
  const res = await handleUsage(
    new Request("https://busker.test/v1/usage?active_free_users=4"),
    deps({
      loadPool: async () => pool,
      loadActiveFreeUsers: async () => 4,
    }),
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as Json;
  assert.equal(body.daily_paid_pool_usd_micros, 1_000_000);
  assert.equal(body.your_share_usd_micros, 250_000);
  assert.equal(body.yesterday_revenue_usd_micros, 1_400_000);
  assert.deepEqual(body.paid_providers, ["deepseek-direct"]);
  assert.equal(body.last_request_cost_usd_micros, null);
});

test("house ad is static, labelled Ad, advertiser Busker", async () => {
  const res = handleAdsNext();
  assert.equal(res.status, 200);
  const body = (await res.json()) as Json;
  assert.equal(body.ad.kind, "house");
  assert.equal(body.ad.label, "Ad");
  assert.equal(body.ad.advertiser, "Busker");
  assert.ok(body.ad.headline.length > 0 && body.ad.headline.length <= 160);
});

test("usage ignores client active_free_users when no server count", async () => {
  const pool: DailyPaidPool = { ...EMPTY_POOL, day: TODAY, poolUsdMicros: 1_000_000 };
  for (const q of ["1", "4", "999999"]) {
    const res = await handleUsage(
      new Request(`https://busker.test/v1/usage?active_free_users=${q}`),
      deps({ loadPool: async () => pool }),
    );
    const body = (await res.json()) as Json;
    assert.equal(body.active_free_users, null);
    assert.equal(body.your_share_usd_micros, null);
  }
});
