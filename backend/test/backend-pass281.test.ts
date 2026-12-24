// PASS 281 selective hardening: future-dated claims, paid
// max-cost above today's whole pool, C1/bidi controls in echoed
// text, promo cache stats only after the $0 cost check.
import { test } from "node:test";
import assert from "node:assert/strict";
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

test("future-dated session claim never admits spend", async () => {
  const now = Math.floor(Date.now() / 1000);
  const { deps, calls } = makeDeps({
    authenticate: async () => ({
      sub: "u1", tier: "free", typ: "session",
      iat: now + 600, exp: now + 900,
    }),
  });
  const res = await handleCompletions(req(), deps);
  assert.equal(res.status, 503);
  assert.equal(calls.reserve, 0);
  assert.equal(calls.provider, 0);
});

test("paid max-cost above today's whole pool burns no reserve", async () => {
  const { deps, calls } = makeDeps({
    loadPool: async () => ({
      day: "2026-12-23", poolUsdMicros: 5_000,
      yesterdayRevenueUsdMicros: 0, creditsAllottedUsdMicros: 0,
      fixedInfraUsdMicros: 0, providers: [],
    }),
  });
  const res = await handleCompletions(req(), deps);
  assert.equal(res.status, 402);
  assert.equal(calls.reserve, 0);
  assert.equal(calls.provider, 0);
  assert.deepEqual(calls.settle, []);
});

test("C1 and bidi controls in provider text are refused", () => {
  const good = {
    text: "ok", model: "a/b", provider: "mock",
    costUsdMicros: 0, cachedTokens: 0, inputTokens: 1, outputTokens: 1,
  };
  assert.ok(validateProviderResult(good));
  for (const text of ["csi\u009b31mred", "bidi\u202eevil", "iso\u2066x\u2069"]) {
    assert.equal(validateProviderResult({ ...good, text }), null, text);
  }
});

test("promo badge carrying C1/bidi controls is not configured", async () => {
  const { deps, calls } = makeDeps({
    promo: {
      models: ["a/b:free"],
      badge: "Promo \u009b: may log/train. Opt-in only.",
    },
  });
  const res = await handleCompletions(
    req({ ...base, mode: "promo", max_cost_usd_micros: 0, promo_opt_in: true, model: "a/b:free" }),
    deps,
  );
  assert.equal(res.status, 501);
  assert.equal(calls.provider, 0);
});

test("promo nonzero cost records no cache turn", async () => {
  let recorded = 0;
  const { deps } = makeDeps({
    promo: {
      models: ["a/b:free"],
      badge: "Promo model: $0, provider may log/train on prompts. Opt-in only.",
    },
    provider: {
      complete: async () => ({
        text: "done", model: "a/b:free", provider: "mock",
        costUsdMicros: 1, cachedTokens: 0, inputTokens: 1, outputTokens: 1,
      }),
    },
    alerts: {
      observe: async () => {},
      paidGateBlocked: async () => false,
    },
    sessionTracker: {
      pin: () => ({ ok: false }),
      recordUsage: () => {
        recorded += 1;
        return { ok: false };
      },
    },
  });
  const res = await handleCompletions(
    req({ ...base, mode: "promo", max_cost_usd_micros: 0, promo_opt_in: true, model: "a/b:free" }),
    deps,
  );
  assert.equal(res.status, 502);
  assert.equal(recorded, 0);
});
