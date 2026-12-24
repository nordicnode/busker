// PASS 266 selective hardening: junk bootstrap vars, strict
// has(), parser size agreement, promo/mock re-validation,
// snapshotted claims/kill-switch, pinned-disabled route refused,
// junk poolEnabled fails closed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRuntimeConfig } from "../src/runtime-config.ts";
import {
  evaluateCapacity,
  parseKillSwitchConfig,
  parseKillSwitchOverride,
} from "../src/kill-switch.ts";
import {
  createMockProvider,
  isPromoModel,
  parsePromoConfig,
  providerFromEnv,
} from "../src/provider.ts";
import { handleCompletions } from "../src/routes.ts";

test("junk bootstrap route vars fail closed, never enable routes", () => {
  for (const vars of [
    { MODEL_ROUTES_DISABLED: 42 },
    { MODEL_ROUTES_DISABLED: "x".repeat(16_385) },
    {
      MODEL_ROUTES_DISABLED: Array.from(
        { length: 129 },
        (_, i) => `route-${i}`,
      ).join(","),
    },
  ]) {
    assert.equal(parseKillSwitchConfig(vars as never).paused, true);
  }
  const ok = parseKillSwitchConfig({ MODEL_ROUTES_DISABLED: "route-a" });
  assert.equal(ok.paused, false);
  assert.deepEqual([...ok.disabledRoutes], ["route-a"]);
});

test("evaluateCapacity requires strict-boolean has()", () => {
  const input = {
    tier: "plus", route: "r1", poolUsdMicros: 0,
    committedTodayUsdMicros: 0,
  };
  for (const has of [() => 0, () => "", () => undefined, () => "no"]) {
    const config = { paused: false, signupsEnabled: false, disabledRoutes: { has } };
    assert.equal(evaluateCapacity(config as never, input).allowed, false);
  }
  const disabled = {
    paused: false, signupsEnabled: false,
    disabledRoutes: { has: () => true },
  };
  assert.deepEqual(evaluateCapacity(disabled as never, input), {
    allowed: false, reason: "route_disabled",
  });
});

test("config parsers agree at the size boundary", () => {
  // Pad a route list so the snapshot sits near 16 KiB; both
  // parsers must reach the same valid/paused verdict.
  for (const pad of [15_900, 16_100, 16_200, 16_300]) {
    const routes = [];
    let remaining = pad;
    while (remaining > 0) {
      const len = Math.min(120, remaining);
      routes.push("r".repeat(len) + routes.length);
      remaining -= len + 4;
    }
    const value = { paused: false, disabled_routes: routes.slice(0, 128) };
    const runtime = parseRuntimeConfig(value);
    const kill = parseKillSwitchOverride(value, parseKillSwitchConfig({}));
    assert.equal(runtime.valid, !kill.paused, `pad ${pad}`);
    if (runtime.valid) {
      assert.deepEqual(
        [...runtime.disabledRoutes].sort(),
        [...kill.disabledRoutes].sort(),
      );
    }
  }
});

test("promo allowlist re-validated at use; mock/env junk-safe", async () => {
  assert.equal(isPromoModel(parsePromoConfig("a/b:free"), "a/b:free"), true);
  // Hand-built config smuggling a paid model is not a $0 allowlist.
  assert.equal(
    isPromoModel({ models: ["a/b:free", "paid/model"], badge: "x" }, "a/b:free"),
    false,
  );
  assert.equal(isPromoModel({ models: [], badge: "x" }, "a/b:free"), false);
  const mock = createMockProvider();
  await assert.rejects(
    mock.complete({
      sessionId: "s1", route: "r1", mode: "promo", maxCostUsdMicros: 0,
      messages: [{ role: "root", content: "hi" }],
    }),
  );
  await assert.rejects(
    mock.complete({
      sessionId: "s1", route: "r1", mode: "promo", maxCostUsdMicros: 0,
      messages: Array.from({ length: 6 }, () => ({
        role: "user", content: "x".repeat(200_000),
      })),
    }),
  );
  const evilEnv = {};
  Object.defineProperty(evilEnv, "BUSKER_MOCK_PROVIDER", {
    get() { throw new Error("boom"); },
  });
  assert.equal(providerFromEnv(evilEnv), null);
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
      settle: async () => {},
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

test("getter-flipped claims/kill-switch cannot admit spend", async () => {
  let tierReads = 0;
  const claims: Record<string, unknown> = { sub: "u1", typ: "session" };
  Object.defineProperty(claims, "tier", {
    enumerable: true,
    get() { tierReads += 1; return tierReads === 1 ? "free" : "plus"; },
  });
  const a = makeDeps({ authenticate: async () => claims });
  const resA = await handleCompletions(req(), a.deps);
  assert.equal(resA.status, 200);
  // Snapshotted as free: reserved against the pool, not Plus bypass.
  assert.equal(a.calls.reserve, 1);

  let pausedReads = 0;
  const kill: Record<string, unknown> = { disabledRoutes: new Set() };
  Object.defineProperty(kill, "paused", {
    enumerable: true,
    get() { pausedReads += 1; return pausedReads === 1 ? true : false; },
  });
  const b = makeDeps({ loadKillSwitch: async () => kill });
  assert.equal((await handleCompletions(req(), b.deps)).status, 503);
  assert.equal(b.calls.provider, 0);
});

test("pinned route disabled since pinning is refused", async () => {
  const { deps, calls } = makeDeps({
    loadKillSwitch: async () => ({
      paused: false, signupsEnabled: false,
      disabledRoutes: new Set(["pinned-route"]),
    }),
    routePins: { pin: () => "pinned-route" },
  });
  const res = await handleCompletions(req(), deps);
  assert.equal(res.status, 503);
  assert.equal(
    ((await res.json()) as Record<string, unknown>).error,
    "route_disabled",
  );
  assert.equal(calls.reserve, 0);
  assert.equal(calls.provider, 0);
});

test("junk poolEnabled fails closed; promo badge control refused", async () => {
  for (const poolEnabled of ["true", 1, null, {}]) {
    const { deps, calls } = makeDeps({ poolEnabled });
    assert.equal((await handleCompletions(req(), deps)).status, 503);
    assert.equal(calls.reserve, 0);
  }
  const { deps, calls } = makeDeps({
    promo: { models: ["a/b:free"], badge: "free\u0007stuff" },
  });
  const res = await handleCompletions(
    req({ ...base, mode: "promo", max_cost_usd_micros: 0, promo_opt_in: true }),
    deps,
  );
  assert.equal(res.status, 501);
  assert.equal(calls.provider, 0);
});
