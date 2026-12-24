// PASS 272 selective hardening: junk bootstrap route entries
// fail closed, throwing CONFIG getters fail closed, mock
// messages snapshotted, promo over-bound config off, session
// claim lifetime bounded, over-cap pool never funds spend,
// budget/guest dep getters snapshotted, strict pool record.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  loadKillSwitchConfig,
  parseKillSwitchConfig,
} from "../src/kill-switch.ts";
import { loadRuntimeConfig } from "../src/runtime-config.ts";
import {
  createMockProvider,
  isPromoModel,
  parsePromoConfig,
} from "../src/provider.ts";
import { loadDailyPaidPool, parseDailyPaidPool } from "../src/pool.ts";
import { handleCompletions, handleUsage } from "../src/routes.ts";

const base = {
  session_id: "s1", mode: "paid", max_cost_usd_micros: 10_000,
  agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
};
const req = (body: unknown = base) =>
  new Request("http://x/v1/agent/completions", {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });

function makeDeps(over: Record<string, unknown> = {}) {
  const calls = { reserve: 0, settle: 0, provider: 0 };
  const deps = {
    loadKillSwitch: async () => ({
      paused: false, signupsEnabled: false, disabledRoutes: new Set<string>(),
    }),
    loadPool: async () => ({
      day: "2026-12-23", poolUsdMicros: 1_000_000,
      yesterdayRevenueUsdMicros: 0, creditsAllottedUsdMicros: 0,
      fixedInfraUsdMicros: 0, providers: [],
    }),
    budget: {
      reserve: async () => {
        calls.reserve += 1;
        return { allowed: true, reservationId: "res1" };
      },
      settle: async () => { calls.settle += 1; },
    },
    today: () => "2026-12-23",
    newReservationId: () => "res1",
    provider: {
      complete: async () => {
        calls.provider += 1;
        return {
          text: "done", model: "a/b", provider: "mock", costUsdMicros: 500,
          cachedTokens: 0, inputTokens: 1, outputTokens: 1,
        };
      },
    },
    poolEnabled: true,
    ...over,
  };
  return { deps: deps as never, calls };
}

test("junk bootstrap route entry fails closed, never dropped", () => {
  assert.equal(
    parseKillSwitchConfig({ MODEL_ROUTES_DISABLED: "route-a" }).paused,
    false,
  );
  assert.equal(parseKillSwitchConfig({}).paused, false);
  assert.equal(
    parseKillSwitchConfig({ MODEL_ROUTES_DISABLED: "" }).paused, false,
  );
  for (const bad of ["route-a,bad route", "route-a,,route-b", ",", "x".repeat(129)]) {
    assert.equal(
      parseKillSwitchConfig({ MODEL_ROUTES_DISABLED: bad }).paused,
      true,
      bad,
    );
  }
});

test("throwing CONFIG getter fails closed in all loaders", async () => {
  const env: Record<string, unknown> = {};
  Object.defineProperty(env, "CONFIG", {
    get() { throw new Error("boom"); },
  });
  assert.equal(
    (await loadKillSwitchConfig(env as never)).paused, true,
  );
  assert.equal((await loadRuntimeConfig(env as never)).paused, true);
  assert.equal(
    (await loadDailyPaidPool(env as never, "2026-12-23")).poolUsdMicros,
    0,
  );
  const junk = { CONFIG: { get: "nope" } };
  assert.equal(
    (await loadKillSwitchConfig(junk as never)).paused, true,
  );
  assert.equal((await loadRuntimeConfig(junk as never)).valid, false);
});

test("mock messages snapshotted once; promo over-bound config off", async () => {
  let reads = 0;
  const request: Record<string, unknown> = {
    sessionId: "s1", route: "r1", mode: "promo",
    maxCostUsdMicros: 0, model: "a/b:free",
  };
  Object.defineProperty(request, "messages", {
    enumerable: true,
    get() {
      reads += 1;
      return reads === 1
        ? [{ role: "user", content: "hi" }]
        : [{ role: "user", content: "x".repeat(300_000) }];
    },
  });
  const result = await createMockProvider().complete(request as never);
  assert.equal(result.model, "a/b:free");
  assert.equal(reads, 1);

  const many = Array.from({ length: 65 }, (_, i) => `a/m${i}:free`).join(",");
  assert.deepEqual(parsePromoConfig(many).models, []);
  assert.equal(
    isPromoModel(
      { models: Array.from({ length: 65 }, () => "a/b:free"), badge: "b" },
      "a/b:free",
    ),
    false,
  );
});

test("long-lived session claims never admit spend", async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const claims of [
    { sub: "u1", tier: "plus", typ: "session", iat: now - 86_400, exp: now + 900 },
    { sub: "u1", tier: "plus", typ: "session", iat: now, exp: now + 86_400 },
  ]) {
    const { deps, calls } = makeDeps({ authenticate: async () => claims });
    assert.equal((await handleCompletions(req(), deps)).status, 503);
    assert.equal(calls.provider, 0);
  }
  const live = {
    sub: "u1", tier: "plus", typ: "session", iat: now, exp: now + 900,
  };
  const { deps } = makeDeps({ authenticate: async () => live });
  assert.equal((await handleCompletions(req(), deps)).status, 200);
});

test("pool above $1/day hard cap never funds spend or usage", async () => {
  const { deps, calls } = makeDeps({
    loadPool: async () => ({
      day: "2026-12-23", poolUsdMicros: 1_000_001,
      yesterdayRevenueUsdMicros: 0, creditsAllottedUsdMicros: 0,
      fixedInfraUsdMicros: 0, providers: [],
    }),
  });
  assert.equal((await handleCompletions(req(), deps)).status, 503);
  assert.equal(calls.reserve, 0);
  const usage = await handleUsage(new Request("http://x/v1/usage"), deps);
  assert.equal(usage.status, 503);
});

test("budget reserve/settle getters snapshotted once", async () => {
  let reserveReads = 0;
  let settleReads = 0;
  const budget: Record<string, unknown> = {};
  Object.defineProperty(budget, "reserve", {
    enumerable: true,
    get() {
      reserveReads += 1;
      return reserveReads === 1
        ? async () => ({ allowed: true, reservationId: "res1" })
        : async () => { throw new Error("flipped"); };
    },
  });
  Object.defineProperty(budget, "settle", {
    enumerable: true,
    get() {
      settleReads += 1;
      return settleReads === 1
        ? async () => {}
        : async () => { throw new Error("flipped"); };
    },
  });
  const { deps, calls } = makeDeps({ budget });
  assert.equal((await handleCompletions(req(), deps)).status, 200);
  assert.equal(reserveReads, 1);
  assert.equal(settleReads, 1);
  assert.equal(calls.provider, 1);
});

test("strict pool record: fractional/over-cap/junk figures read $0", () => {
  const today = "2026-12-23";
  const good = {
    day: today, daily_paid_pool_usd_micros: 123_456,
    yesterday_revenue_usd_micros: 200_000,
    providers: ["deepseek-direct", "deepseek-direct", 42, "bad provider"],
  };
  const ok = parseDailyPaidPool(good, today);
  assert.equal(ok.poolUsdMicros, 123_456);
  assert.deepEqual(ok.providers, ["deepseek-direct"]);
  for (const bad of [
    { ...good, daily_paid_pool_usd_micros: 123_456.5 },
    { ...good, daily_paid_pool_usd_micros: 1_000_001 },
    { ...good, yesterday_revenue_usd_micros: "lots" },
    { ...good, credits_allotted_usd_micros: -1 },
    { ...good, providers: Array.from({ length: 65 }, () => "a/b") },
  ]) {
    assert.equal(parseDailyPaidPool(bad, today).poolUsdMicros, 0);
  }
  // Getter-flipped pool amount: first read wins, shipped as read.
  let reads = 0;
  const evil: Record<string, unknown> = { day: today };
  Object.defineProperty(evil, "daily_paid_pool_usd_micros", {
    enumerable: true,
    get() { reads += 1; return reads === 1 ? 500 : 999_999; },
  });
  assert.equal(parseDailyPaidPool(evil, today).poolUsdMicros, 500);
  assert.equal(reads, 1);
});
