// PASS 269 selective hardening: dep getter flips/throws fail
// closed, expired claims refused, stale pool never funds spend,
// reserve decision single-read, provider model mismatch refused,
// route-entry getters snapshotted, KV undefined closed, mock
// envelope validated.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  loadRuntimeConfig,
  parseRuntimeConfig,
} from "../src/runtime-config.ts";
import { parseKillSwitchOverride } from "../src/kill-switch.ts";
import { createMockProvider } from "../src/provider.ts";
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

test("route-entry getters snapshotted once in both config parsers", () => {
  for (const parse of [
    (v: unknown) => parseRuntimeConfig(v).valid,
    (v: unknown) => !parseKillSwitchOverride(v, {
      paused: false, signupsEnabled: false, disabledRoutes: new Set(),
    }).paused,
  ]) {
    let reads = 0;
    const routes: unknown[] = [];
    Object.defineProperty(routes, "0", {
      enumerable: true,
      get() { reads += 1; return reads === 1 ? "route-a" : "bad route!"; },
    });
    routes.length = 1;
    // First (snapshot) read wins; later flips never seen.
    assert.equal(parse({ paused: false, disabled_routes: routes }), true);
    assert.equal(reads, 1);
  }
});

test("KV undefined is garbled/closed, null is bootstrap", async () => {
  const env = (v: unknown) => ({
    CONFIG: { get: async () => v } as unknown as KVNamespace,
  });
  assert.equal((await loadRuntimeConfig(env(undefined))).valid, false);
  assert.equal((await loadRuntimeConfig(env(undefined))).paused, true);
  assert.equal((await loadRuntimeConfig(env(null))).seeded, false);
});

test("mock validates envelope; promo max-cost exactly $0", async () => {
  const mock = createMockProvider();
  const good = {
    sessionId: "s1", route: "r1", mode: "promo" as const,
    maxCostUsdMicros: 0, model: "a/b:free",
    messages: [{ role: "user", content: "hi" }],
  };
  assert.equal((await mock.complete(good)).model, "a/b:free");
  for (const bad of [
    { ...good, maxCostUsdMicros: 1 },
    { ...good, sessionId: "bad id" },
    { ...good, route: "" },
    { ...good, mode: "byok" },
    { ...good, maxCostUsdMicros: Number.NaN },
    { ...good, model: "bad model" },
  ]) {
    await assert.rejects(mock.complete(bad as never));
  }
});

test("expired/junk-dated claims never admit spend", async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const claims of [
    { sub: "u1", tier: "plus", typ: "session", iat: now - 1000, exp: now - 1 },
    { sub: "u1", tier: "plus", typ: "session", iat: "x", exp: now + 900 },
    { sub: "u1", tier: "plus", typ: "session", exp: now + 900 },
    { sub: "u1", tier: "plus", typ: "session", iat: now + 900, exp: now },
  ]) {
    const { deps, calls } = makeDeps({ authenticate: async () => claims });
    assert.equal((await handleCompletions(req(), deps)).status, 503);
    assert.equal(calls.provider, 0);
    assert.equal(calls.reserve, 0);
  }
  const live = {
    sub: "u1", tier: "plus", typ: "session", iat: now, exp: now + 900,
  };
  const { deps } = makeDeps({ authenticate: async () => live });
  assert.equal((await handleCompletions(req(), deps)).status, 200);
});

test("stale/future pool never funds spend or usage", async () => {
  for (const day of ["2026-12-22", "2026-12-24"]) {
    const { deps, calls } = makeDeps({
      loadPool: async () => ({
        day, poolUsdMicros: 1_000_000, yesterdayRevenueUsdMicros: 0,
        creditsAllottedUsdMicros: 0, fixedInfraUsdMicros: 0, providers: [],
      }),
    });
    assert.equal((await handleCompletions(req(), deps)).status, 503);
    assert.equal(calls.reserve, 0);
    const usage = await handleUsage(
      new Request("http://x/v1/usage"), deps,
    );
    assert.equal(usage.status, 503);
  }
});

test("throwing dep getters fail closed, never uncaught", async () => {
  const evil = (key: string) => {
    const { deps, calls } = makeDeps();
    Object.defineProperty(deps as object, key, {
      get() { throw new Error("boom"); },
    });
    return { deps, calls };
  };
  for (const key of ["authenticate", "alerts", "sessionTracker"]) {
    const { deps, calls } = evil(key);
    const res = await handleCompletions(req(), deps);
    assert.ok([200, 503].includes(res.status), key);
    if (key !== "sessionTracker") assert.equal(res.status, 503, key);
    if (key === "authenticate") assert.equal(calls.provider, 0);
  }
  const { deps } = evil("loadActiveFreeUsers");
  const usage = await handleUsage(new Request("http://x/v1/usage"), deps);
  assert.equal(usage.status, 200);
  assert.equal(
    ((await usage.json()) as Record<string, unknown>).active_free_users,
    null,
  );
});

test("reserve decision and provider complete are single-read", async () => {
  let allowedReads = 0;
  const decision: Record<string, unknown> = { reservationId: "res1" };
  Object.defineProperty(decision, "allowed", {
    enumerable: true,
    get() { allowedReads += 1; return allowedReads === 1; },
  });
  let completeReads = 0;
  const provider: Record<string, unknown> = {};
  Object.defineProperty(provider, "complete", {
    enumerable: true,
    get() {
      completeReads += 1;
      return completeReads === 1
        ? async () => ({
          text: "done", model: "a/b", provider: "mock",
          costUsdMicros: 500, cachedTokens: 0, inputTokens: 1,
          outputTokens: 1,
        })
        : async () => { throw new Error("flipped"); };
    },
  });
  const { deps, calls } = makeDeps({
    provider,
    budget: {
      reserve: async () => { calls.reserve += 1; return decision; },
      settle: async () => { calls.settle += 1; },
    },
  });
  assert.equal((await handleCompletions(req(), deps)).status, 200);
  assert.equal(allowedReads, 1);
  assert.equal(completeReads, 1);
  assert.equal(calls.settle, 1);
});

test("provider model mismatch refused in promo and paid", async () => {
  const promo = makeDeps({
    promo: { models: ["a/b:free"], badge: "Promo: may log/train. Opt-in only." },
  });
  const resPromo = await handleCompletions(
    req({ ...base, mode: "promo", max_cost_usd_micros: 0, promo_opt_in: true }),
    promo.deps,
  );
  assert.equal(resPromo.status, 502); // provider returned a/b

  // Server-owned agent: the paid model is the server's, so a client
  // naming one is refused at parse, before any reserve or provider.
  const paid = makeDeps();
  const resPaid = await handleCompletions(
    req({ ...base, model: "other/model" }), paid.deps,
  );
  assert.equal(resPaid.status, 400);
  assert.equal(
    ((await resPaid.json()) as Record<string, unknown>).reason, "client_model",
  );
  assert.deepEqual(paid.calls, { reserve: 0, settle: 0, provider: 0 });

  // A provider answering on a model the server would never pick
  // (promo-shaped on the paid route) is still refused, settled once.
  const wrong = makeDeps({
    provider: {
      complete: async () => ({
        text: "done", model: "x/model:free", provider: "mock",
        costUsdMicros: 500, cachedTokens: 0, inputTokens: 1, outputTokens: 1,
      }),
    },
  });
  const resWrong = await handleCompletions(req(), wrong.deps);
  assert.equal(resWrong.status, 502);
  assert.equal(wrong.calls.settle, 1); // settled once, nothing echoed
});

test("paid model mismatch settles the provider's real cost, not $0", async () => {
  // Regression: a validated provider result for a different model
  // was thrown into the provider-error path and settled at $0,
  // releasing a reservation the provider had actually spent.
  // (Server-owned model: the mismatch is now a provider answering
  // on a promo-shaped model the paid route never requests.)
  const settled: [string, number][] = [];
  const paid = makeDeps({
    budget: {
      reserve: async () => ({ allowed: true, reservationId: "res1" }),
      settle: async (id: string, amt: number) => { settled.push([id, amt]); },
    },
    provider: {
      complete: async () => ({
        text: "done", model: "x/model:free", provider: "mock",
        costUsdMicros: 500, cachedTokens: 0, inputTokens: 1, outputTokens: 1,
      }),
    },
  });
  const res = await handleCompletions(req(), paid.deps);
  assert.equal(res.status, 502);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.error, "provider_error");
  assert.equal("completion" in body, false);
  assert.deepEqual(settled, [["res1", 500]]);

  // Reported cost above the reservation is still capped at it.
  const capped: [string, number][] = [];
  const over = makeDeps({
    budget: {
      reserve: async () => ({ allowed: true, reservationId: "res1" }),
      settle: async (id: string, amt: number) => { capped.push([id, amt]); },
    },
    provider: {
      complete: async () => ({
        text: "done", model: "x/model:free", provider: "mock",
        costUsdMicros: 99_999, cachedTokens: 0, inputTokens: 1,
        outputTokens: 1,
      }),
    },
  });
  const res2 = await handleCompletions(req(), over.deps);
  assert.equal(res2.status, 502);
  assert.deepEqual(capped, [["res1", 10_000]]);
});
