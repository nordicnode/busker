// PASS 278 selective hardening: reserve id bound to the request,
// paid cost above reservation refused (not clamped), promo badge
// must carry log/train + opt-in warning, provider results are
// token-bounded and control-escape-free, capacity pool cap.
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateCapacity } from "../src/kill-switch.ts";
import { validateProviderResult } from "../src/provider.ts";
import { handleCompletions } from "../src/routes.ts";

const base = {
  session_id: "s1", mode: "paid", max_cost_usd_micros: 10_000,
  messages: [{ role: "user", content: "hi" }],
};
const req = (body: unknown = base) =>
  new Request("http://x/v1/agent/completions", {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });

function makeDeps(over: Record<string, unknown> = {}) {
  const calls = { reserve: 0, settle: [] as [string, number][], provider: 0 };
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
      settle: async (id: string, amount: number) => {
        calls.settle.push([id, amount]);
      },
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

test("reserve decision naming another id never reaches provider", async () => {
  const { deps, calls } = makeDeps({
    budget: {
      reserve: async () => ({ allowed: true, reservationId: "other" }),
      settle: async () => {},
    },
  });
  const res = await handleCompletions(req(), deps);
  assert.equal(res.status, 503);
  assert.equal(calls.provider, 0);
});

// POLICY CHANGE (zero-loss settle): the completion is still refused,
// never clamped into a paid-for answer (PASS278), but the provider
// demonstrably spent at least the reservation, so the pool is
// charged the FULL reservation (cost_source=provider_over_cap), not
// $0. Spend still never exceeds the reservation (ADR-0008).
test("paid cost above reservation refused, settles full reservation, not clamped", async () => {
  const { deps, calls } = makeDeps({
    provider: {
      complete: async () => ({
        text: "done", model: "a/b", provider: "mock",
        costUsdMicros: 10_001, cachedTokens: 0,
        inputTokens: 1, outputTokens: 1,
      }),
    },
  });
  const res = await handleCompletions(req(), deps);
  assert.equal(res.status, 502);
  assert.deepEqual(calls.settle, [["res1", 10_000]]);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.cost_source, "provider_over_cap");
  assert.equal(body.cost_usd_micros, 10_000);
  assert.equal("completion" in body, false);
});

test("promo badge without log/train + opt-in warning is not configured", async () => {
  for (const badge of ["Free promo!", "Promo: may log/train.", "Promo. Opt-in."]) {
    const { deps, calls } = makeDeps({
      promo: { models: ["a/b:free"], badge },
    });
    const res = await handleCompletions(
      req({ ...base, mode: "promo", max_cost_usd_micros: 0, promo_opt_in: true, model: "a/b:free" }),
      deps,
    );
    assert.equal(res.status, 501, badge);
    assert.equal(calls.provider, 0);
  }
  const ok = makeDeps({
    promo: {
      models: ["a/b:free"],
      badge: "Promo model: $0, provider may log/train on prompts. Opt-in only.",
    },
    provider: {
      complete: async () => ({
        text: "done", model: "a/b:free", provider: "mock",
        costUsdMicros: 0, cachedTokens: 0, inputTokens: 1, outputTokens: 1,
      }),
    },
  });
  const res = await handleCompletions(
    req({ ...base, mode: "promo", max_cost_usd_micros: 0, promo_opt_in: true, model: "a/b:free" }),
    ok.deps,
  );
  assert.equal(res.status, 200);
});

test("provider result token bounds and control escapes refused", () => {
  const good = {
    text: "line\n\tok", model: "a/b", provider: "mock",
    costUsdMicros: 0, cachedTokens: 0, inputTokens: 1, outputTokens: 1,
  };
  assert.ok(validateProviderResult(good));
  assert.equal(
    validateProviderResult({ ...good, inputTokens: 10_000_001 }), null,
  );
  assert.equal(
    validateProviderResult({ ...good, outputTokens: 10_000_001 }), null,
  );
  assert.equal(
    validateProviderResult({ ...good, text: "esc\u001b[31mred" }), null,
  );
  assert.equal(validateProviderResult({ ...good, text: "nul\u0000" }), null);
});

test("capacity pool above $1/day hard cap is unknown, even Plus", () => {
  const config = {
    paused: false, signupsEnabled: false, disabledRoutes: new Set<string>(),
  };
  for (const tier of ["free", "plus", "byok"]) {
    assert.deepEqual(
      evaluateCapacity(config, {
        tier, route: "default",
        poolUsdMicros: 1_000_001, committedTodayUsdMicros: 0,
      }),
      { allowed: false, reason: "capacity_unknown" },
      tier,
    );
  }
  assert.deepEqual(
    evaluateCapacity(config, {
      tier: "free", route: "default",
      poolUsdMicros: 1_000_000, committedTodayUsdMicros: 0,
    }),
    { allowed: true },
  );
});
