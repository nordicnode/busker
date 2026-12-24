import assert from "node:assert/strict";
import { test } from "node:test";
import {
  consumeAnalyticsBatch,
  parseAnalyticsMessage,
} from "../src/analytics.ts";
import { loadKillSwitchConfig } from "../src/kill-switch.ts";
import { runNightlyPool, type NightlyDb } from "../src/nightly.ts";
import { handleCompletions } from "../src/routes.ts";
import { handleTransparency } from "../src/transparency.ts";
import { EMPTY_POOL } from "../src/pool.ts";

const TODAY = "2026-12-24";
const YESTERDAY = "2026-12-23";

interface FakeTables {
  revenue?: unknown[];
  credits?: unknown[];
  poolDay?: unknown;
  spent?: number;
  spendByRoute?: unknown[];
  failOn?: string;
  runs?: { sql: string; values: unknown[] }[];
}

function fakeDb(tables: FakeTables): NightlyDb {
  const statement = (sql: string, values: unknown[] = []) => ({
    bind: (...bound: unknown[]) => statement(sql, bound),
    all: async <T>() => {
      if (tables.failOn && sql.includes(tables.failOn)) {
        throw new Error("db down");
      }
      if (sql.includes("FROM revenue_ledger")) {
        return { results: (tables.revenue ?? []) as T[] };
      }
      if (sql.includes("FROM credits")) {
        return { results: (tables.credits ?? []) as T[] };
      }
      if (sql.includes("GROUP BY route")) {
        return { results: (tables.spendByRoute ?? []) as T[] };
      }
      return { results: [] as T[] };
    },
    first: async <T>() => {
      if (sql.includes("FROM pool_days")) {
        return (tables.poolDay ?? null) as T | null;
      }
      if (sql.includes("FROM usage_ledger")) {
        return { spent: tables.spent ?? 0 } as T;
      }
      return null;
    },
    run: async () => {
      if (tables.failOn && sql.includes(tables.failOn)) {
        throw new Error("db down");
      }
      tables.runs?.push({ sql, values });
      return {};
    },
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

const sponsorRow = {
  source: "sponsor",
  amount_usd_micros: 10_000_000, // $10 received yesterday
  refunded_usd_micros: 0,
  received_at: `${YESTERDAY}T12:00:00Z`,
  period_start: null,
  period_end: null,
};

test("nightly: recognised revenue, 20% holdback, credits, infra -> KV pool", async () => {
  const kv = fakeKv();
  const tables: FakeTables = {
    revenue: [sponsorRow],
    credits: [
      {
        amount_usd_micros: 2_000_000,
        spent_usd_micros: 500_000,
        received_at: `${YESTERDAY}T09:00:00Z`,
        expires_at: null,
      },
    ],
    runs: [],
  };
  const result = await runNightlyPool(
    {
      DB: fakeDb(tables),
      CONFIG: kv,
      FIXED_INFRA_USD_MICROS_PER_DAY: "333334",
      PAID_PROVIDERS: "deepseek-direct",
    },
    TODAY,
  );
  // $10 * 0.8 + $1.50 credits - $0.333334 infra = $9.166666
  // computed, capped at the $1/day hard cap every reader
  // enforces (an uncapped KV record read back as $0).
  assert.equal(result.uncappedPoolUsdMicros, 9_166_666);
  assert.equal(result.poolUsdMicros, 1_000_000);
  assert.equal(result.overCapUsdMicros, 8_166_666);
  assert.equal(result.sponsorGateOpen, true);
  assert.deepEqual(result.providers, ["deepseek-direct"]);
  const record = JSON.parse(kv.store.get("daily-paid-pool") ?? "{}");
  assert.equal(record.day, TODAY);
  assert.equal(record.daily_paid_pool_usd_micros, 1_000_000);
  assert.equal(record.yesterday_revenue_usd_micros, 10_000_000);
  assert.ok(tables.runs?.some((r) => r.sql.includes("INSERT INTO pool_days")));
});

test("nightly: sponsor gate shut and missing infra both fail closed to $0", async () => {
  const kv = fakeKv();
  const noSponsor = await runNightlyPool(
    {
      DB: fakeDb({
        revenue: [{ ...sponsorRow, source: "plus" }],
        credits: [],
      }),
      CONFIG: kv,
      FIXED_INFRA_USD_MICROS_PER_DAY: "0",
    },
    TODAY,
  );
  assert.equal(noSponsor.poolUsdMicros, 0);
  assert.equal(noSponsor.sponsorGateOpen, false);

  const noInfra = await runNightlyPool(
    { DB: fakeDb({ revenue: [sponsorRow] }), CONFIG: kv },
    TODAY,
  );
  assert.equal(noInfra.poolUsdMicros, 0);
  assert.equal(noInfra.error, "fixed_infra_unconfigured");
  const record = JSON.parse(kv.store.get("daily-paid-pool") ?? "{}");
  assert.equal(record.daily_paid_pool_usd_micros, 0);
});

test("nightly: ledger read failure writes a fresh $0 record", async () => {
  const kv = fakeKv();
  const result = await runNightlyPool(
    {
      DB: fakeDb({ failOn: "FROM revenue_ledger" }),
      CONFIG: kv,
      FIXED_INFRA_USD_MICROS_PER_DAY: "0",
    },
    TODAY,
  );
  assert.equal(result.poolUsdMicros, 0);
  assert.equal(result.ok, false);
  const record = JSON.parse(kv.store.get("daily-paid-pool") ?? "{}");
  assert.deepEqual(
    [record.day, record.daily_paid_pool_usd_micros],
    [TODAY, 0],
  );
});

test("nightly: rollover capped at yesterday's base, cannot compound", async () => {
  const kv = fakeKv();
  const result = await runNightlyPool(
    {
      DB: fakeDb({
        revenue: [sponsorRow],
        credits: [],
        poolDay: { pool_usd_micros: 20_000_000, base_pool_usd_micros: 3_000_000 },
        spent: 1_000_000,
      }),
      CONFIG: kv,
      FIXED_INFRA_USD_MICROS_PER_DAY: "0",
    },
    TODAY,
  );
  // Unused was $19 but base was $3, so rollover is $3, not $19.
  assert.equal(result.rolloverUsdMicros, 3_000_000);
  assert.equal(result.uncappedPoolUsdMicros, 8_000_000 + 3_000_000);
  assert.equal(result.poolUsdMicros, 1_000_000);
});

test("analytics: valid counters accepted, prompt-bearing dropped", async () => {
  assert.deepEqual(
    parseAnalyticsMessage(
      { event: "request_complete", tier: "free", route: "deepseek-direct", count: 2 },
      TODAY,
    ),
    {
      day: TODAY,
      event: "request_complete",
      tier: "free",
      route: "deepseek-direct",
      model: "",
      count: 2,
    },
  );
  for (const bad of [
    { event: "request_complete", prompt: "secret" },
    { event: "request_complete", code: "x" },
    { event: "request_complete", path: "/home/user/repo" },
    { event: "nope" },
    { event: "signup", count: 0 },
    { event: "signup", count: 1001 },
    { event: "signup", day: "2999-01-01" },
    { event: "signup", route: "has spaces" },
    "not json",
    { event: "signup", model: "x".repeat(5000) },
  ]) {
    assert.equal(parseAnalyticsMessage(bad, TODAY), null);
  }

  const tables: FakeTables = { runs: [] };
  const outcomes: string[] = [];
  const message = (body: unknown) => ({
    body,
    ack: () => outcomes.push("ack"),
    retry: () => outcomes.push("retry"),
  });
  const result = await consumeAnalyticsBatch(
    [
      message({ event: "signup", tier: "free" }),
      message({ event: "signup", prompt: "no" }),
    ],
    fakeDb(tables),
    TODAY,
  );
  assert.deepEqual(result, { accepted: 1, dropped: 1, retried: 0 });
  assert.deepEqual(outcomes, ["ack", "ack"]);
  assert.equal(tables.runs?.length, 1);

  const retried = await consumeAnalyticsBatch(
    [message({ event: "signup" })],
    fakeDb({ failOn: "analytics_counters" }),
    TODAY,
  );
  assert.deepEqual(retried, { accepted: 0, dropped: 0, retried: 1 });
});

test("transparency: aggregates only, nulls on ledger failure", async () => {
  const pool = {
    ...EMPTY_POOL,
    day: TODAY,
    poolUsdMicros: 5_000_000,
    fixedInfraUsdMicros: 333_334,
    providers: ["deepseek-direct"],
  };
  const ok = await handleTransparency({
    loadPool: async () => pool,
    db: fakeDb({
      revenue: [sponsorRow],
      spendByRoute: [{ route: "deepseek-direct", cost: 1_000_000 }],
    }),
    today: () => TODAY,
  });
  const body = (await ok.json()) as Record<string, unknown>;
  assert.equal(body.yesterday_revenue_usd_micros, 10_000_000);
  assert.deepEqual(body.revenue_by_source_usd_micros, { sponsor: 10_000_000 });
  assert.equal(body.inference_spend_usd_micros, 1_000_000);
  assert.equal(body.net_usd_micros, 10_000_000 - 1_000_000 - 333_334);
  assert.equal(body.daily_paid_pool_usd_micros, 5_000_000);

  const down = await handleTransparency({
    loadPool: async () => ({ ...EMPTY_POOL, day: TODAY }),
    db: fakeDb({ failOn: "FROM revenue_ledger" }),
    today: () => TODAY,
  });
  const downBody = (await down.json()) as Record<string, unknown>;
  assert.equal(downBody.yesterday_revenue_usd_micros, null);
  assert.equal(downBody.net_usd_micros, null);
  assert.equal(downBody.daily_paid_pool_usd_micros, 0);
});

test("kill-switch flip proof: KV flip pauses every mode, flip back restores", async () => {
  const store = new Map<string, unknown>();
  const env = {
    CONFIG: {
      get: async (key: string) => store.get(key) ?? null,
    } as unknown as KVNamespace,
    SIGNUPS_ENABLED: "false",
    MODEL_ROUTES_DISABLED: "",
  };
  const deps = {
    loadKillSwitch: () => loadKillSwitchConfig(env),
    loadPool: async () => ({ ...EMPTY_POOL, day: TODAY }),
    budget: {
      reserve: async () => ({
        allowed: false as const,
        reason: "paid_pool_empty" as const,
        message: "empty",
      }),
      settle: async () => {},
    },
    today: () => TODAY,
    newReservationId: () => "res-1",
  };
  const request = () =>
    new Request("https://busker.test/v1/agent/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        session_id: "s1",
        mode: "byok",
        agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
      }),
    });

  store.set("kill-switch", { paused: false });
  assert.equal((await handleCompletions(request(), deps)).status, 200);

  // The flip: one KV write, no redeploy. BYOK pauses too.
  store.set("kill-switch", { paused: true });
  const paused = await handleCompletions(request(), deps);
  assert.equal(paused.status, 503);
  assert.equal(
    ((await paused.json()) as Record<string, unknown>).error,
    "kill_switch_paused",
  );

  store.set("kill-switch", { paused: false });
  assert.equal((await handleCompletions(request(), deps)).status, 200);
});
