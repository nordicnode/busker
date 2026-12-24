// PASS 353 selective (nordicnode0012@gmail.com Space59 PASS 353
// tar bc6168f2 vs 5fd87e2, budget-do 1648a77e body bounded,
// telemetry 480ea4e5 body/auth bounded; repo-native, not
// verbatim): budget DO storage ops bounded, reservation ids /
// state bounded, telemetry byte cap + getter-safe, auth request
// bodies bounded. All fail closed; pool $0, serving disabled.
import assert from "node:assert/strict";
import test from "node:test";
import {
  consumeAnalyticsBatch,
  parseAnalyticsMessage,
} from "../src/analytics.ts";
import {
  handleDevicePoll,
  handleRefresh,
  type AuthDeps,
} from "../src/auth/index.ts";
import {
  isBoundedReservationId,
  PoolBudget,
} from "../src/budget/pool-budget.ts";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";

test("oversize reservation id refuses; normal id still reserves", () => {
  const budget = new PoolBudget("2026-12-23", 10_000);
  const big = budget.reserve({
    reservationId: "x".repeat(129),
    tier: "free",
    maxCostUsdMicros: 100,
  });
  assert.equal(big.allowed, false);
  assert.equal(isBoundedReservationId("x".repeat(128)), true);
  assert.equal(isBoundedReservationId("has space"), false);
  assert.equal(isBoundedReservationId(""), false);
  const ok = budget.reserve({
    reservationId: "res-1",
    tier: "free",
    maxCostUsdMicros: 100,
  });
  assert.equal(ok.allowed, true);
  // Corrupt persisted state with an oversize id fails closed:
  // pool reads exhausted, nothing new admitted.
  const corrupt = PoolBudget.fromState({
    day: "2026-12-23",
    poolUsdMicros: 10_000,
    spentUsdMicros: 0,
    reservations: { ["y".repeat(500)]: 1 },
  });
  assert.equal(
    corrupt.reserve({
      reservationId: "res-2",
      tier: "free",
      maxCostUsdMicros: 1,
    }).allowed,
    false,
  );
});

test("telemetry byte cap counts bytes; getters ack-drop", async () => {
  // 2000 four-byte chars: 2000 code units (passed the old cap),
  // 8000 bytes (over the 4096 byte cap).
  const multibyte = JSON.stringify({
    event: "signup",
    route: "\u{1F600}".repeat(2000),
  });
  assert.ok(multibyte.length < 4096);
  assert.equal(parseAnalyticsMessage(multibyte, "2026-12-23"), null);
  // Throwing getter: dropped, batch continues.
  const poison: Record<string, unknown> = {};
  Object.defineProperty(poison, "event", {
    enumerable: true,
    get() {
      throw new Error("boom");
    },
  });
  assert.equal(parseAnalyticsMessage(poison, "2026-12-23"), null);
  const manyKeys: Record<string, unknown> = { event: "signup" };
  for (let i = 0; i < 50; i++) manyKeys[`k${i}`] = i;
  assert.equal(parseAnalyticsMessage(manyKeys, "2026-12-23"), null);
  let acked = 0;
  const result = await consumeAnalyticsBatch(
    [
      { body: poison, ack: () => acked++, retry: () => assert.fail() },
      {
        body: { event: "signup", tier: "free" },
        ack: () => acked++,
        retry: () => assert.fail(),
      },
    ],
    {
      prepare: () => ({
        bind: () => ({ run: async () => ({}) }),
      }),
    } as never,
    "2026-12-23",
  );
  assert.equal(result.dropped, 1);
  assert.equal(result.accepted, 1);
  assert.equal(acked, 2);
});

function deps(): AuthDeps {
  return {
    githubClientId: "client-id-fixture",
    jwtSecret: "test-fixture-secret-not-a-credential",
    fetchFn: (async () =>
      Response.json({ error: "authorization_pending" })) as never,
    loadKillSwitch: async () => ({
      ...parseKillSwitchConfig({}),
      signupsEnabled: true,
    }),
    users: {
      findByGithubId: async () => null,
      upsert: async (input: { id: string }) => ({
        id: input.id,
        tier: "free" as const,
      }),
    },
    nowSeconds: () => Math.floor(Date.now() / 1000),
    newUserId: () => "user-1",
  } as AuthDeps;
}

test("auth oversize bodies refuse invalid_request, never echo", async () => {
  const pad = "z".repeat(20_000);
  for (const [handler, path, key] of [
    [handleDevicePoll, "/v1/auth/device/poll", "device_code"],
    [handleRefresh, "/v1/auth/refresh", "refresh_token"],
  ] as const) {
    const res = await handler(
      new Request(`https://busker.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ [key]: pad }),
      }),
      deps(),
    );
    assert.equal(res.status, 400, path);
    const text = await res.text();
    assert.ok(!text.includes(pad.slice(0, 64)), path);
  }
  // Normal-sized body still reaches the handler logic.
  const ok = await handleDevicePoll(
    new Request("https://busker.test/v1/auth/device/poll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ device_code: "device-code-fixture" }),
    }),
    deps(),
  );
  assert.equal(ok.status, 202);
});
