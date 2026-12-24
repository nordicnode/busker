// BYOK lockout fix: a signed-in BYOK-tier user must never be 503'd
// (validClaims used to refuse tier "byok" as "fail closed", so every
// logged-in BYOK user got auth_unavailable on completions and usage),
// must never draw the sponsor pool / a reservation / guest quota /
// the paid provider, and Busker must never accept their key.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";
import type { DailyPaidPool } from "../src/pool.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";
import {
  handleCompletions,
  handleUsage,
  type RouteDeps,
} from "../src/routes.ts";

const TODAY = "2026-12-24";

type Json = Record<string, unknown>;

function claims(tier: string) {
  const now = Math.floor(Date.now() / 1000);
  return { sub: "u-byok", tier, typ: "session", iat: now - 10, exp: now + 600 };
}

function harness(tier = "byok") {
  const pool: DailyPaidPool = {
    day: TODAY,
    poolUsdMicros: 1_000_000,
    yesterdayRevenueUsdMicros: 1_000_000,
    creditsAllottedUsdMicros: 0,
    fixedInfraUsdMicros: 0,
    providers: ["mock"],
  } as DailyPaidPool;
  const budgetState = new PoolBudget(TODAY, pool.poolUsdMicros);
  const calls = { reserve: 0, settle: 0, provider: 0, guest: 0, poolLoads: 0 };
  const d: RouteDeps = {
    loadKillSwitch: async () => parseKillSwitchConfig({}),
    loadPool: async () => { calls.poolLoads++; return pool; },
    budget: {
      reserve: async (input) => { calls.reserve++; return budgetState.reserve(input); },
      settle: async (id, actual) => { calls.settle++; budgetState.settle(id, actual); },
    },
    today: () => TODAY,
    newReservationId: () => "res-byok",
    authenticate: async () => claims(tier) as never,
    poolEnabled: true,
    provider: {
      complete: async () => {
        calls.provider++;
        return {
          text: "ok", model: "m1", provider: "mock",
          inputTokens: 1, outputTokens: 1, cachedTokens: 0, costUsdMicros: 5,
        };
      },
    } as never,
    guestQuota: {
      reserve: async () => { calls.guest++; return { allowed: true, remaining: 1 }; },
    } as never,
    loadActiveFreeUsers: async () => 4,
  };
  return { d, calls, budgetState };
}

function req(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://busker.test/v1/agent/completions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.e30.sig",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

const base = {
  session_id: "s1",
  max_cost_usd_micros: 10_000,
  agent: "busker-godot@1", input: { type: "user_message", content: "fix the bug" },
};

test("logged-in BYOK user in BYOK mode is not 503'd: byok_direct 200", async () => {
  const { d, calls, budgetState } = harness();
  const res = await handleCompletions(req({ ...base, mode: "byok" }), d);
  assert.equal(res.status, 200);
  const body = await res.json() as Json;
  assert.equal(body.status, "byok_direct");
  assert.equal(calls.reserve + calls.settle + calls.provider + calls.guest, 0);
  assert.equal(budgetState.reservedUsdMicros, 0);
  assert.equal(budgetState.spentUsdMicros, 0);
});

test("logged-in BYOK user asking for paid gets non-5xx byok_direct, never the pool", async () => {
  // Even when the body claims tier free/guest: the JWT tier wins.
  for (const bodyTier of [undefined, "free", "guest"]) {
    const { d, calls, budgetState } = harness();
    const res = await handleCompletions(
      req({ ...base, mode: "paid", ...(bodyTier ? { tier: bodyTier } : {}) }),
      d,
    );
    assert.ok(res.status < 500, `status ${res.status}`);
    assert.equal(res.status, 409);
    const body = await res.json() as Json;
    assert.equal(body.error, "byok_direct");
    assert.equal(body.status, "byok_direct");
    assert.deepEqual(body.fallback, ["byok"]);
    assert.match(String(body.message), /your own key/i);
    // Never touched pool, reservation, guest quota or paid provider.
    assert.equal(calls.poolLoads, 0);
    assert.equal(calls.reserve, 0);
    assert.equal(calls.settle, 0);
    assert.equal(calls.guest, 0);
    assert.equal(calls.provider, 0);
    assert.equal(budgetState.reservedUsdMicros, 0);
    assert.equal(budgetState.spentUsdMicros, 0);
  }
});

test("free tier still reserves against the pool (gate is BYOK-only)", async () => {
  const { d, calls } = harness("free");
  const res = await handleCompletions(req({ ...base, mode: "paid" }), d);
  assert.equal(res.status, 200);
  assert.equal(calls.reserve, 1);
  assert.equal(calls.settle, 1);
});

test("BYOK user can read /v1/usage (no 503) and has no pool share", async () => {
  const { d } = harness();
  const res = await handleUsage(
    new Request("https://busker.test/v1/usage", {
      headers: { authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.e30.sig" },
    }),
    d,
  );
  assert.equal(res.status, 200);
  const body = await res.json() as Json;
  assert.equal(body.tier, "byok");
  assert.equal(body.byok_direct, true);
  assert.equal(body.your_share_usd_micros, null);
  // Free users still get their share.
  const free = harness("free");
  const freeBody = await (await handleUsage(
    new Request("https://busker.test/v1/usage"), free.d,
  )).json() as Json;
  assert.equal(freeBody.your_share_usd_micros, 250_000);
  assert.equal(freeBody.byok_direct, undefined);
});

test("unknown and banned tiers still fail closed (not admitted as BYOK)", async () => {
  for (const tier of ["banned", "admin", "BYOK", ""]) {
    const { d, calls } = harness(tier);
    const res = await handleCompletions(req({ ...base, mode: "paid" }), d);
    assert.equal(res.status, 503, tier);
    assert.equal(calls.reserve + calls.provider, 0);
  }
});

test("BYOK key is never accepted in a body field", async () => {
  for (const field of [
    "api_key", "apiKey", "key", "openai_api_key", "GOOGLE_API_KEY",
    "byok_key", "provider_key", "authorization",
  ]) {
    for (const mode of ["byok", "paid", "promo"]) {
      const { d, calls } = harness(mode === "paid" ? "free" : "byok");
      const res = await handleCompletions(
        req({ ...base, mode, [field]: "sk-live-SECRET-123" }),
        d,
      );
      assert.equal(res.status, 400, `${field}/${mode}`);
      const text = await res.text();
      assert.match(text, /byok_key_not_accepted/);
      assert.doesNotMatch(text, /SECRET/);
      assert.equal(calls.reserve + calls.settle + calls.provider, 0);
    }
  }
});

test("BYOK key is never accepted in a header (incl. provider-shaped bearer)", async () => {
  const headerCases: Record<string, string>[] = [
    { "x-api-key": "sk-SECRET" },
    { "x-goog-api-key": "AIzaSECRET" },
    { "anthropic-api-key": "sk-ant-SECRET" },
    { "x-byok-key": "SECRET" },
    { authorization: "Bearer sk-or-v1-SECRET" },
    { authorization: "Bearer AIzaSyFAKESECRET" },
  ];
  for (const headers of headerCases) {
    let authCalled = false;
    const { d, calls } = harness();
    d.authenticate = async () => { authCalled = true; return claims("byok") as never; };
    const res = await handleCompletions(req({ ...base, mode: "byok" }, headers), d);
    assert.equal(res.status, 400, JSON.stringify(Object.keys(headers)));
    const text = await res.text();
    assert.match(text, /byok_key_not_accepted/);
    assert.doesNotMatch(text, /SECRET/);
    assert.equal(authCalled, false);
    assert.equal(calls.reserve + calls.provider, 0);
    const usage = await handleUsage(
      new Request("https://busker.test/v1/usage", { headers }), d,
    );
    assert.equal(usage.status, 400);
  }
});

test("kill-switch pause: BYOK-tier still gets byok_direct, never the pool (ADR-0004 amendment)", async () => {
  const { d, calls } = harness();
  d.loadKillSwitch = async () => ({
    paused: true, signupsEnabled: false, disabledRoutes: new Set<string>(),
  }) as never;
  const res = await handleCompletions(req({ ...base, mode: "paid" }), d);
  assert.equal(res.status, 409);
  assert.equal((await res.json() as Json).error, "byok_direct");
  assert.equal(calls.poolLoads + calls.reserve + calls.provider + calls.guest, 0);
  // Promo is not BYOK-direct: still paused for a BYOK account.
  const promo = await handleCompletions(req({ ...base, mode: "promo", max_cost_usd_micros: 0 }), d);
  assert.equal(promo.status, 503);
  assert.equal((await promo.json() as Json).error, "kill_switch_paused");
});
