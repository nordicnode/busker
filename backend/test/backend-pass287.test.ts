// PASS 287 selective hardening: unmatchable disabled-route
// entries fail closed in both config parsers, completions need
// a non-empty user turn, missing settle port refuses pre-spend.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateCapacity,
  parseKillSwitchConfig,
  parseKillSwitchOverride,
} from "../src/kill-switch.ts";
import { parseRuntimeConfig } from "../src/runtime-config.ts";
import { createMockProvider } from "../src/provider.ts";
import { handleCompletions, parseCompletionRequest } from "../src/routes.ts";

test("wildcard/unmatchable disabled routes fail closed, parsers agree", () => {
  for (const entry of ["*", "route!", "route\u009b31m", "route\u202e", "a//b", "-route"]) {
    const value = { paused: false, disabled_routes: [entry] };
    assert.equal(parseRuntimeConfig(value).valid, false, entry);
    assert.equal(parseRuntimeConfig(value).paused, true, entry);
    const kill = parseKillSwitchOverride(value, parseKillSwitchConfig({}));
    assert.equal(kill.paused, true, entry);
    assert.equal(kill.disabledRoutes.size, 0, entry);
  }
  assert.equal(
    parseKillSwitchConfig({ MODEL_ROUTES_DISABLED: "route-a,*" }).paused,
    true,
  );
  const ok = { paused: false, disabled_routes: ["route-a"] };
  assert.deepEqual(parseRuntimeConfig(ok).disabledRoutes, ["route-a"]);
  assert.deepEqual(
    [...parseKillSwitchOverride(ok, parseKillSwitchConfig({})).disabledRoutes],
    ["route-a"],
  );
  assert.equal(
    evaluateCapacity(
      { paused: false, signupsEnabled: false, disabledRoutes: new Set() },
      { tier: "byok", route: "*", poolUsdMicros: 0, committedTodayUsdMicros: 0 },
    ).allowed,
    false,
  );
});

test("completions without a non-empty user turn are refused", async () => {
  const base = { session_id: "s1", mode: "paid", max_cost_usd_micros: 100 };
  for (const messages of [
    [{ role: "system", content: "be brief" }],
    [{ role: "assistant", content: "done" }],
    [{ role: "tool", content: "result" }],
    [{ role: "user", content: "   " }],
    [{ role: "system", content: "x" }, { role: "user", content: "" }],
  ]) {
    assert.equal(parseCompletionRequest({ ...base, messages }), null);
  }
  assert.ok(parseCompletionRequest({
    ...base,
    messages: [
      { role: "system", content: "x" },
      { role: "user", content: "hi" },
      { role: "tool", content: "result" },
    ],
  }));
  await assert.rejects(
    createMockProvider().complete({
      sessionId: "s1", route: "default", mode: "paid",
      messages: [{ role: "system", content: "x" }],
      maxCostUsdMicros: 100,
    }),
    /invalid provider request/,
  );
});

test("missing settle port refuses before reserve or provider", async () => {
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
      // settle deliberately absent
    },
    today: () => "2026-12-23",
    newReservationId: () => "res1",
    provider: {
      complete: async () => {
        calls.provider += 1;
        return {
          text: "done", model: "a/b", provider: "mock", costUsdMicros: 1,
          cachedTokens: 0, inputTokens: 1, outputTokens: 1,
        };
      },
    },
    poolEnabled: true,
  };
  const res = await handleCompletions(
    new Request("http://x/v1/agent/completions", {
      method: "POST",
      body: JSON.stringify({
        session_id: "s1", mode: "paid", max_cost_usd_micros: 100,
        agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
      }),
      headers: { "content-type": "application/json" },
    }),
    deps as never,
  );
  assert.equal(res.status, 503);
  assert.equal(calls.reserve, 0);
  assert.equal(calls.provider, 0);
});
