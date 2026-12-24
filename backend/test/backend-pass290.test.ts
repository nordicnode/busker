// PASS 290 selective hardening (nordicnode0012@gmail.com Space
// 52 files PASS 290 tar 70f2e555 vs d265dbf; Space publishes no
// read/download actions, so repo-native port of its
// config/provider/completions intent, not verbatim): actual-body
// cap, empty-day pool shape, provider-result coherence, guest
// hold release on port failure. PASS255-284/287 not duplicated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleCompletions, handleUsage } from "../src/routes.ts";
import { validateProviderResult } from "../src/provider.ts";
import {
  authorizeGuestPoolRequest,
  GuestQuotaState,
} from "../src/guest-quota.ts";

const TODAY = "2026-12-23";

function deps(pool: Record<string, unknown>, calls = { reserve: 0 }) {
  return {
    loadKillSwitch: async () => ({
      paused: false,
      signupsEnabled: false,
      disabledRoutes: new Set<string>(),
    }),
    loadPool: async () => pool,
    budget: {
      reserve: async () => {
        calls.reserve += 1;
        return { allowed: true, reservationId: "res1" };
      },
      settle: async () => {},
    },
    today: () => TODAY,
    newReservationId: () => "res1",
    poolEnabled: true,
  };
}

function paidReq(): Request {
  return new Request("http://x/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      session_id: "s1",
      mode: "paid",
      max_cost_usd_micros: 1000,
      agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
    }),
  });
}

const emptyPool = {
  day: "",
  poolUsdMicros: 0,
  yesterdayRevenueUsdMicros: null,
  creditsAllottedUsdMicros: null,
  fixedInfraUsdMicros: null,
  providers: [] as string[],
};

test("empty-day pool carrying money never funds spend", async () => {
  for (const pool of [
    { ...emptyPool, poolUsdMicros: 500_000 },
    { ...emptyPool, yesterdayRevenueUsdMicros: 500_000 },
    { ...emptyPool, providers: ["a-direct"] },
  ]) {
    const calls = { reserve: 0 };
    const res = await handleCompletions(paidReq(), deps(pool, calls) as never);
    assert.equal(res.status, 503, JSON.stringify(pool));
    assert.equal(calls.reserve, 0);
  }
  // The genuine EMPTY_POOL shape still reads as $0 pool, not junk.
  const usage = await handleUsage(
    new Request("http://x/v1/usage"),
    deps({ ...emptyPool }) as never,
  );
  assert.equal(usage.status, 200);
});

test("pool figures capped, duplicate providers refused", async () => {
  const base = {
    day: TODAY,
    poolUsdMicros: 500_000,
    yesterdayRevenueUsdMicros: 1_000_000_001,
    creditsAllottedUsdMicros: null,
    fixedInfraUsdMicros: null,
    providers: ["a-direct"],
  };
  for (const pool of [
    base,
    { ...base, yesterdayRevenueUsdMicros: 10, providers: ["a-direct", "a-direct"] },
  ]) {
    const calls = { reserve: 0 };
    const res = await handleCompletions(paidReq(), deps(pool, calls) as never);
    assert.equal(res.status, 503);
    assert.equal(calls.reserve, 0);
  }
});

test("actual body over cap refused without declared length", async () => {
  const chunk = new TextEncoder().encode("x".repeat(1024 * 1024));
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < 9; i++) controller.enqueue(chunk);
      controller.close();
    },
  });
  const req = new Request("http://x/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
    // Node requires duplex for stream bodies; Workers accept it.
    duplex: "half",
  } as RequestInit);
  assert.equal(req.headers.get("content-length"), null);
  const calls = { reserve: 0 };
  const res = await handleCompletions(
    req,
    deps({ ...emptyPool, day: TODAY, poolUsdMicros: 500_000 }, calls) as never,
  );
  assert.equal(res.status, 413);
  assert.equal(calls.reserve, 0);
});

test("junk declared content-length refuses, never ignored", async () => {
  const req = new Request("http://x/v1/agent/completions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": "12x",
    },
    body: JSON.stringify({
      session_id: "s1",
      mode: "byok",
      agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
    }),
  });
  const res = await handleCompletions(req, deps({ ...emptyPool }) as never);
  assert.equal(res.status, 400);
});

test("provider result must be coherent to settle/echo", () => {
  const good = {
    text: "ok", model: "a/b", provider: "mock",
    costUsdMicros: 5, cachedTokens: 0, inputTokens: 2, outputTokens: 3,
  };
  assert.ok(validateProviderResult(good));
  for (const bad of [
    { ...good, text: "" },
    { ...good, inputTokens: 0 },
    { ...good, outputTokens: 0 },
  ]) {
    assert.equal(validateProviderResult(bad), null, JSON.stringify(bad));
  }
});

test("guest port failure releases the pool hold", async () => {
  let released = 0;
  const throwing = await authorizeGuestPoolRequest({
    poolUsdMicros: 500_000,
    reservePool: async () => ({
      allowed: true,
      release: async () => { released += 1; },
    }),
    reserveGuest: async () => { throw new Error("port down"); },
  });
  assert.deepEqual(
    { allowed: throwing.allowed, status: !throwing.allowed && throwing.status },
    { allowed: false, status: 503 },
  );
  assert.equal(released, 1);

  const junk = await authorizeGuestPoolRequest({
    poolUsdMicros: 500_000,
    reservePool: async () => ({
      allowed: true,
      release: async () => { released += 1; },
    }),
    reserveGuest: async () => ({ allowed: "yes" }) as never,
  });
  assert.equal(junk.allowed, false);
  assert.equal(released, 2);
});

test("junk guest pool/config never reserve or unbound quota", async () => {
  let reserved = 0;
  const res = await authorizeGuestPoolRequest({
    poolUsdMicros: Number.NaN,
    reservePool: async () => {
      reserved += 1;
      return { allowed: true, release: async () => {} };
    },
    reserveGuest: async () => { throw new Error("unreachable"); },
  });
  assert.equal(res.allowed, false);
  assert.equal(reserved, 0);

  const state = new GuestQuotaState({
    dailyRequests: 1e9,
    globalDailyRequests: Number.NaN,
  } as never);
  const decision = state.reserve({
    guest_key_hash: "a".repeat(64),
    request_id: "r1",
    day: TODAY,
  });
  assert.equal(decision.allowed, false);
});
