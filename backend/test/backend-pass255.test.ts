// PASS 255 selective hardening: config/provider/completions junk
// inputs fail closed; provider results validated before settle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRuntimeConfig, waitlistView } from "../src/runtime-config.ts";
import {
  parseKillSwitchConfig,
  parseKillSwitchOverride,
} from "../src/kill-switch.ts";
import {
  createMockProvider,
  isPromoModel,
  parsePromoConfig,
  providerFromEnv,
  SessionRoutePins,
  validateProviderResult,
} from "../src/provider.ts";
import { handleCompletions } from "../src/routes.ts";
import { parseAgentEnvelope } from "../src/agent/envelope.ts";

const fallback = parseKillSwitchConfig({});

test("config: unknown keys / junk routes / getters fail closed in both parsers", () => {
  for (const v of [
    { paused: false, pool_enable: true },
    { paused: false, spend_everything: true },
    { paused: false, disabled_routes: ["a b"] },
    { paused: false, disabled_routes: ["x".repeat(129)] },
    { paused: false, disabled_routes: Array(129).fill("r") },
    { paused: false, pool_enabled: "yes" },
    { paused: false, global_daily_cap_micro_usd: 1_000_001 },
  ]) {
    assert.equal(parseRuntimeConfig(v).valid, false, JSON.stringify(v));
    assert.equal(parseRuntimeConfig(v).paused, true);
    assert.equal(parseKillSwitchOverride(v, fallback).paused, true);
    assert.equal(parseKillSwitchOverride(v, fallback).signupsEnabled, false);
  }
  const evil = {};
  Object.defineProperty(evil, "paused", {
    enumerable: true,
    get() { throw new Error("boom"); },
  });
  assert.equal(parseRuntimeConfig(evil).paused, true);
  assert.equal(parseKillSwitchOverride(evil, fallback).paused, true);
  const ok = parseRuntimeConfig({ paused: false, disabled_routes: [" route-a "] });
  assert.equal(ok.valid, true);
  assert.deepEqual(ok.disabledRoutes, ["route-a"]);
  assert.equal(Object.isFrozen(ok.disabledRoutes), true);
  assert.equal(waitlistView(null as never).state, "paused");
});

test("provider: promo ids, pins, mock, env junk-safe", async () => {
  // Fail-closed tightening (promo allowlist wiring e2e): junk/
  // paid entries garble the WHOLE allowlist off, never dropped.
  const c = parsePromoConfig(
    "a/b:free, a/b:free, https://x/y:free, :free, /promo, x/promo-y, paid/model, a b/c:free",
  );
  assert.deepEqual(c.models, []);
  assert.equal(parsePromoConfig(42 as never).models.length, 0);
  assert.equal(isPromoModel(c, "a/b:free"), false);
  assert.equal(isPromoModel(
    parsePromoConfig("a/b:free, x/promo-y"), "a/b:free"), true);
  assert.equal(isPromoModel(null as never, "a/b:free"), false);
  const pins = new SessionRoutePins(Number.NaN);
  assert.equal(pins.pin("s1", "r1"), "r1");
  assert.equal(pins.pin("s1", "r2"), "r1");
  assert.equal(pins.pin("", "r3"), "r3");
  assert.equal(pins.size, 1);
  assert.equal(providerFromEnv(null as never), null);
  const mock = createMockProvider("bad model!");
  // PASS312: promo must name a promo-shaped model; an unnamed
  // promo request no longer returns the paid-shaped default.
  await assert.rejects(() =>
    mock.complete({
      sessionId: "s1", route: "r1", mode: "promo",
      messages: [{ role: "user", content: "hi" }], maxCostUsdMicros: 0,
    }),
  );
  const r = await mock.complete({
    sessionId: "s1", route: "r1", mode: "promo", model: "a/b:free",
    messages: [{ role: "user", content: "hi" }], maxCostUsdMicros: 0,
  });
  assert.equal(r.model, "a/b:free");
  await assert.rejects(() =>
    mock.complete({
      sessionId: "s1", route: "r1", mode: "promo",
      messages: [{ role: "user", content: 42 as never }],
      maxCostUsdMicros: 0,
    }),
  );
});

test("provider result validation rejects NaN/junk cost and tokens", () => {
  const good = {
    text: "ok", model: "a/b", provider: "mock", costUsdMicros: 5,
    cachedTokens: 1, inputTokens: 2, outputTokens: 3,
  };
  assert.deepEqual(validateProviderResult(good), good);
  for (const bad of [
    { ...good, costUsdMicros: Number.NaN },
    { ...good, costUsdMicros: -1 },
    { ...good, costUsdMicros: 1.5 },
    { ...good, cachedTokens: 3 },
    { ...good, text: 42 },
    { ...good, model: "a b" },
    null, [], "ok",
  ]) {
    assert.equal(validateProviderResult(bad), null);
  }
});

const base = {
  session_id: "s1", mode: "paid", max_cost_usd_micros: 10_000,
  agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
};

test("completion schema strict and bounded", () => {
  // Sponsored requests are the server-owned agent envelope now.
  assert.ok(parseAgentEnvelope(base).ok);
  for (const bad of [
    { ...base, api_key: "secret" },
    { ...base, session_id: "s 1" },
    { ...base, session_id: "x".repeat(129) },
    { ...base, tier: null },
    { ...base, route: "r 1" },
    { ...base, promo_opt_in: "yes" },
    { ...base, messages: [{ role: "admin", content: "hi" }] },
    { ...base, agent: "busker-godot@1", input: { type: "user_message", content: "hi", extra: 1 } },
    { ...base, messages: Array(257).fill({ role: "user", content: "hi" }) },
    { ...base, agent: "busker-godot@1", input: { type: "user_message", content: "x".repeat(200_001) } },
  ]) {
    assert.equal(parseAgentEnvelope(bad).ok, false);
  }
});

function deps(provider: unknown, claims?: unknown) {
  const settled: [string, number][] = [];
  return {
    settled,
    deps: {
      loadKillSwitch: async () => ({
        paused: false, signupsEnabled: false, disabledRoutes: new Set<string>(),
      }),
      loadPool: async () => ({
        day: "2026-12-23", poolUsdMicros: 1_000_000,
        yesterdayRevenueUsdMicros: 0, creditsAllottedUsdMicros: 0,
        fixedInfraUsdMicros: 0, providers: [],
      }),
      budget: {
        reserve: async () => ({ allowed: true, reservationId: "res1" }),
        settle: async (id: string, amt: number) => { settled.push([id, amt]); },
      },
      today: () => "2026-12-23",
      newReservationId: () => "res1",
      provider,
      promo: parsePromoConfig("a/b:free"),
      poolEnabled: true,
      ...(claims
        ? { authenticate: async () => claims }
        : {}),
    } as never,
  };
}
const req = (body: unknown) =>
  new Request("http://x/v1/agent/completions", {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
const junkResult = {
  text: "ok", model: "a/b", provider: "mock",
  costUsdMicros: Number.NaN, cachedTokens: 0, inputTokens: 1, outputTokens: 1,
};

// POLICY CHANGE (zero-loss settle, ADR-0007/0008): PASS255 settled a
// junk paid result at $0. But a junk result means the request
// already reached the provider and may have been billed, so a $0
// settle released money that might be spent (fail-open). A junk
// result now settles the FULL reservation, flagged
// cost_source=reserved_unknown; it is still never NaN, and the junk
// figure is never echoed.
test("paid junk provider result settles the full reservation, never NaN or $0", async () => {
  const { deps: d, settled } = deps({ complete: async () => junkResult });
  const res = await handleCompletions(req(base), d);
  assert.equal(res.status, 502);
  assert.deepEqual(settled, [["res1", 10_000]]);
  const text = await res.text();
  assert.match(text, /reserved_unknown/);
  assert.doesNotMatch(text, /NaN/);
});

test("promo/plus provider throw or junk is 502, not uncaught/echoed", async () => {
  const throwing = { complete: async () => { throw new Error("down"); } };
  const promo = { ...base, mode: "promo", max_cost_usd_micros: 0, promo_opt_in: true };
  assert.equal((await handleCompletions(req(promo), deps(throwing).deps)).status, 502);
  const plus = deps(
    { complete: async () => ({ ...junkResult, costUsdMicros: 999_999 }) },
    { sub: "u1", tier: "plus" },
  );
  const res = await handleCompletions(req(base), plus.deps);
  assert.equal(res.status, 502);
  assert.equal((await res.text()).includes("999999"), false);
});
