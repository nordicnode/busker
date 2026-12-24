// PASS 296 selective hardening (nordicnode0012@gmail.com Space
// 52 files PASS 296 tar 3ba64153 vs e1b3402; Space publishes no
// read/download actions, so repo-native port of its
// config/provider/completions intent, not verbatim): pool-record
// infra key agreement, fatal UTF-8
// body decoding, provider-result/mock cost-ceiling coherence, and
// duplicate active reservation refusal. PASS255-290 not
// duplicated; PASS293 (whitespace result, mock promo/paid
// coherence, owner-bound pins, daily-cap binding) not duplicated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDailyPaidPool } from "../src/pool.ts";
import { handleCompletions } from "../src/routes.ts";
import {
  createMockProvider,
  validateProviderResult,
} from "../src/provider.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";

const TODAY = "2026-12-23";

test("pool record reads the fixed_infra key the nightly job writes", () => {
  const pool = parseDailyPaidPool(
    {
      day: TODAY,
      daily_paid_pool_usd_micros: 123_456,
      yesterday_revenue_usd_micros: 200_000,
      credits_allotted_usd_micros: 0,
      fixed_infra_usd_micros: 16_667,
      providers: ["deepseek-direct"],
    },
    TODAY,
  );
  assert.equal(pool.poolUsdMicros, 123_456);
  assert.equal(pool.fixedInfraUsdMicros, 16_667);
});

test("invalid UTF-8 in the completions body refuses, never mutates", async () => {
  const json = JSON.stringify({
    session_id: "s1",
    mode: "byok",
    agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
  });
  const bytes = new TextEncoder().encode(json);
  // Corrupt one content byte into an invalid UTF-8 sequence: a
  // non-fatal decoder would silently substitute U+FFFD and admit
  // a prompt the client never sent.
  const at = json.indexOf("hi");
  bytes[at] = 0xff;
  const res = await handleCompletions(
    new Request("http://x/v1/agent/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bytes,
    }),
    {
      loadKillSwitch: async () => ({
        paused: false,
        signupsEnabled: false,
        disabledRoutes: new Set<string>(),
      }),
      loadPool: async () => ({
        day: TODAY,
        poolUsdMicros: 0,
        yesterdayRevenueUsdMicros: null,
        creditsAllottedUsdMicros: null,
        fixedInfraUsdMicros: null,
        providers: [],
      }),
      budget: {
        reserve: async () => ({ allowed: true, reservationId: "res1" }),
        settle: async () => {},
      },
      today: () => TODAY,
      newReservationId: () => "res1",
    },
  );
  assert.equal(res.status, 400);
});

test("provider result cost/token figures must cohere with the text", () => {
  const good = {
    text: "ok", model: "a/b", provider: "mock",
    costUsdMicros: 5, cachedTokens: 0, inputTokens: 2, outputTokens: 3,
  };
  assert.ok(validateProviderResult(good));
  for (const bad of [
    // Above the $100 ceiling parseCompletionRequest admits: no
    // reservation in this backend can ever cover it.
    { ...good, costUsdMicros: 100_000_001 },
  ]) {
    assert.equal(validateProviderResult(bad), null, JSON.stringify(bad));
  }
});

test("mock envelope agrees with the parse ceiling", async () => {
  const mock = createMockProvider();
  const good = {
    sessionId: "s1", route: "r1", mode: "paid" as const,
    maxCostUsdMicros: 100_000_000,
    messages: [{ role: "user", content: "hi" }],
  };
  assert.ok(await mock.complete(good));
  await assert.rejects(
    mock.complete({ ...good, maxCostUsdMicros: 100_000_001 }),
    /invalid provider request/,
  );
});

test("duplicate active reservation id refuses instead of overwriting", () => {
  const budget = new PoolBudget(TODAY, 100_000);
  const first = budget.reserve({
    reservationId: "res1", tier: "free", maxCostUsdMicros: 60_000,
  });
  assert.equal(first.allowed, true);
  const dupe = budget.reserve({
    reservationId: "res1", tier: "free", maxCostUsdMicros: 60_000,
  });
  assert.equal(dupe.allowed, false);
  // The original hold is untouched: settling it spends once.
  budget.settle("res1", 60_000);
  assert.equal(budget.spentUsdMicros, 60_000);
  assert.equal(budget.reservedUsdMicros, 0);
});
