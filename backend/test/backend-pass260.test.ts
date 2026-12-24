// PASS 260 selective hardening: present KV wins over bootstrap,
// single-read config, junk deps fail closed, settle exactly once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRuntimeConfig, waitlistView } from "../src/runtime-config.ts";
import {
  evaluateCapacity,
  parseKillSwitchConfig,
  parseKillSwitchOverride,
} from "../src/kill-switch.ts";
import { validateProviderResult } from "../src/provider.ts";
import {
  handleCompletions,
  handleUsage,
  parseCompletionRequest,
} from "../src/routes.ts";

test("present KV wins over bootstrap vars entirely, parsers agree", () => {
  const fallback = parseKillSwitchConfig({
    SIGNUPS_ENABLED: "true",
    MODEL_ROUTES_DISABLED: "route-a",
  });
  assert.equal(fallback.signupsEnabled, true);
  const kill = parseKillSwitchOverride({ paused: false }, fallback);
  assert.equal(kill.paused, false);
  assert.equal(kill.signupsEnabled, false);
  assert.equal(kill.disabledRoutes.size, 0);
  const runtime = parseRuntimeConfig({ paused: false });
  assert.equal(runtime.signupsEnabled, kill.signupsEnabled);
  assert.deepEqual(runtime.disabledRoutes, [...kill.disabledRoutes]);
  // Bootstrap vars junk-safe: a junk route entry is an unreadable
  // operator disable and fails closed (PASS 272), never dropped.
  const junk = parseKillSwitchConfig({
    SIGNUPS_ENABLED: "yes",
    MODEL_ROUTES_DISABLED: `ok-route, bad route, ${"x".repeat(129)}, a\tb`,
  } as never);
  assert.equal(junk.signupsEnabled, false);
  assert.equal(junk.paused, true);
  assert.deepEqual([...junk.disabledRoutes], []);
  assert.equal(parseKillSwitchConfig(null as never).signupsEnabled, false);
});

test("evaluateCapacity junk config/input fails closed, never bypasses", () => {
  const ok = parseKillSwitchConfig({});
  const input = {
    tier: "plus", route: "r1", poolUsdMicros: 0, committedTodayUsdMicros: 0,
  };
  assert.deepEqual(evaluateCapacity(ok, input), { allowed: true });
  for (const [config, inp] of [
    [null, input],
    [{ paused: "no", signupsEnabled: false, disabledRoutes: new Set() }, input],
    [{ paused: false, signupsEnabled: false, disabledRoutes: null }, input],
    [ok, { ...input, tier: "banned" }],
    [ok, { ...input, route: "bad route" }],
    [ok, { ...input, poolUsdMicros: -1 }],
    [ok, { ...input, committedTodayUsdMicros: Number.NaN }],
    [ok, null],
  ] as [never, never][]) {
    assert.equal(evaluateCapacity(config, inp).allowed, false);
  }
});

test("config fields read once; waitlist requires strict booleans", () => {
  let reads = 0;
  const shifting: Record<string, unknown> = {};
  Object.defineProperty(shifting, "paused", {
    enumerable: true,
    get() { reads += 1; return reads === 1 ? false : true; },
  });
  shifting.signups_enabled = true;
  const runtime = parseRuntimeConfig(shifting);
  assert.equal(runtime.valid, true);
  assert.equal(runtime.paused, false);
  assert.equal(
    waitlistView({ valid: "yes", signupsEnabled: "yes", paused: false } as never)
      .state,
    "paused",
  );
  assert.equal(
    waitlistView({ valid: true, signupsEnabled: true, paused: false } as never)
      .state,
    "open",
  );
});

test("completion/provider getters cannot shift validated values", () => {
  const evil: Record<string, unknown> = {
    session_id: "s1", mode: "paid", max_cost_usd_micros: 100,
    agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
  };
  Object.defineProperty(evil, "mode", {
    enumerable: true,
    get() { throw new Error("boom"); },
  });
  assert.equal(parseCompletionRequest(evil), null);
  const result: Record<string, unknown> = {
    text: "ok", model: "a/b", provider: "mock", cachedTokens: 0,
    inputTokens: 1, outputTokens: 1,
  };
  Object.defineProperty(result, "costUsdMicros", {
    enumerable: true,
    get() { throw new Error("boom"); },
  });
  assert.equal(validateProviderResult(result), null);
});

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
  const settled: [string, number][] = [];
  const calls = { reserve: 0, provider: 0 };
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
      settle: async (id: string, amt: number) => { settled.push([id, amt]); },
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
  return { deps: deps as never, settled, calls };
}

test("auth/kill-switch throws and junk claims fail closed, no reserve", async () => {
  for (const over of [
    { authenticate: async () => { throw new Error("down"); } },
    { authenticate: async () => ({ sub: "u1", tier: "banned", typ: "session" }) },
    { authenticate: async () => ({ sub: "u1", tier: "free", typ: "refresh" }) },
    { loadKillSwitch: async () => { throw new Error("kv down"); } },
    { loadKillSwitch: async () => ({ paused: "no", disabledRoutes: new Set() }) },
  ]) {
    const { deps, calls } = makeDeps(over);
    assert.equal((await handleCompletions(req(), deps)).status, 503);
    assert.equal(calls.reserve, 0);
    assert.equal(calls.provider, 0);
  }
});

test("junk pool / reserve never reaches provider; usage fails closed", async () => {
  for (const over of [
    { loadPool: async () => { throw new Error("kv down"); } },
    {
      loadPool: async () => ({
        day: "2026-12-23", poolUsdMicros: Number.NaN,
        yesterdayRevenueUsdMicros: 0, creditsAllottedUsdMicros: 0,
        fixedInfraUsdMicros: 0, providers: [],
      }),
    },
    { newReservationId: () => "bad id" },
    {
      budget: {
        reserve: async () => { throw new Error("do down"); },
        settle: async () => {},
      },
    },
    {
      budget: {
        reserve: async () => ({ allowed: true, reservationId: null }),
        settle: async () => {},
      },
    },
    {
      budget: {
        reserve: async () => ({ allowed: "yes", reservationId: "res1" }),
        settle: async () => {},
      },
    },
  ]) {
    const { deps, calls } = makeDeps(over);
    assert.equal((await handleCompletions(req(), deps)).status, 503);
    assert.equal(calls.provider, 0);
  }
  const { deps } = makeDeps({
    loadPool: async () => ({
      day: "not-a-day", poolUsdMicros: 5, yesterdayRevenueUsdMicros: null,
      creditsAllottedUsdMicros: null, fixedInfraUsdMicros: null, providers: [],
    }),
  });
  const usage = await handleUsage(new Request("http://x/v1/usage"), deps);
  assert.equal(usage.status, 503);
});

test("settle attempted exactly once; failed settle never retries as $0", async () => {
  const settled: [string, number][] = [];
  const { deps } = makeDeps({
    budget: {
      reserve: async () => ({ allowed: true, reservationId: "res1" }),
      settle: async (id: string, amt: number) => {
        settled.push([id, amt]);
        throw new Error("settle down");
      },
    },
  });
  const res = await handleCompletions(req(), deps);
  assert.equal(res.status, 502);
  assert.deepEqual(settled, [["res1", 500]]);
  assert.equal((await res.text()).includes("done"), false);

  const settled2: [string, number][] = [];
  const failing = makeDeps({
    provider: { complete: async () => { throw new Error("down"); } },
    budget: {
      reserve: async () => ({ allowed: true, reservationId: "res1" }),
      settle: async (id: string, amt: number) => {
        settled2.push([id, amt]);
        throw new Error("settle down");
      },
    },
  });
  assert.equal((await handleCompletions(req(), failing.deps)).status, 502);
  // POLICY CHANGE: a provider throw after dispatch is unknown cost,
  // so the one settle attempt is the FULL reservation (was $0). A
  // failed settle is still never retried, as $0 or otherwise.
  assert.deepEqual(settled2, [["res1", 10_000]]);
});
