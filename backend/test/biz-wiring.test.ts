// BIZ wiring (nordicnode0010@gmail.com, BYOK39/Godot26/promo34
// selective): the audits now decide live route/config answers.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  byokConfigView,
  byokWiring,
  godotConfigView,
  promoConfigView,
  promoWiring,
} from "../src/biz-wiring.ts";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";
import { createMockProvider, PROMO_BADGE } from "../src/provider.ts";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";

type Json = Record<string, unknown>;

test("BYOK wiring: allowlisted direct route, no ads/pool/cap", () => {
  const w = byokWiring("google/gemini-3.6-flash");
  assert.equal(w.direct_allowed, true);
  assert.deepEqual(w.violations, []);
  assert.equal(w.route, "direct_cli_to_provider");
  assert.equal(w.ads_enabled, false);
  assert.equal(w.pool_funded, false);
  assert.equal(w.busker_cap_usd_micros, null);
  assert.equal(w.key_env_ref, "GOOGLE_API_KEY");
  assert.equal(w.badge_required, false);
});

test("BYOK wiring: no model is the plain direct confirmation", () => {
  const w = byokWiring(null);
  assert.equal(w.direct_allowed, true);
  assert.equal(w.provider, null);
  assert.equal(w.key_env_ref, null);
});

test("BYOK wiring: promo-shaped model is not BYOK", () => {
  const w = byokWiring("google/gemini:free");
  assert.equal(w.direct_allowed, false);
  assert.deepEqual(w.violations, ["promo_model_on_byok_route"]);
  assert.equal(w.key_env_ref, null);
});

test("BYOK wiring: unknown provider and unqualified model refused", () => {
  assert.deepEqual(byokWiring("unknownco/model-1").violations,
    ["provider_not_allowlisted"]);
  assert.deepEqual(byokWiring("gemini-3.6-flash").violations,
    ["model_not_provider_qualified"]);
  assert.deepEqual(byokWiring("google/").violations,
    ["model_not_provider_qualified"]);
});

test("BYOK wiring: DeepSeek carries badge + region terms", () => {
  const w = byokWiring("deepseek/deepseek-chat");
  assert.equal(w.direct_allowed, true);
  assert.equal(w.badge_required, true);
  assert.deepEqual(w.excluded_regions, ["EEA", "UK", "CH"]);
  assert.equal(w.key_env_ref, "DEEPSEEK_API_KEY");
});

test("BYOK config view lists every provider with env ref only", () => {
  const view = byokConfigView();
  assert.equal(view.ads_enabled, false);
  assert.equal(view.pool_funded, false);
  assert.equal(view.busker_cap_usd_micros, null);
  assert.deepEqual(view.providers.map((p) => p.id),
    ["anthropic", "deepseek", "google", "openai", "openrouter"]);
  for (const p of view.providers)
    assert.match(p.key_env_ref, /^[A-Z][A-Z0-9_]+$/);
});

test("promo wiring: empty allowlist is off, never pool-funded", () => {
  const w = promoWiring({ models: [], badge: PROMO_BADGE },
    "a/b:free", true);
  assert.equal(w.configured, false);
  assert.equal(w.offerable, false);
  assert.ok(w.violations.includes("promo_not_configured"));
  assert.equal(w.cost_usd_micros, 0);
  assert.equal(w.pool_funded, false);
  assert.equal(w.opt_in_required, true);
});

test("promo wiring: allowlisted + opt-in is offerable at $0", () => {
  const config = { models: ["a/b:free"], badge: PROMO_BADGE };
  const w = promoWiring(config, "a/b:free", true);
  assert.equal(w.configured, true);
  assert.equal(w.offerable, true);
  assert.deepEqual(w.violations, []);
});

test("promo wiring: opt-in, allowlist, shape and badge all bind", () => {
  const config = { models: ["a/b:free"], badge: PROMO_BADGE };
  assert.deepEqual(promoWiring(config, "a/b:free", false).violations,
    ["opt_in_missing"]);
  assert.deepEqual(promoWiring(config, "a/c:free", true).violations,
    ["model_not_allowlisted"]);
  assert.ok(promoWiring(config, "a/paid-1", true).violations
    .includes("model_not_promo_shaped"));
  const unbadged = promoWiring(
    { models: ["a/b:free"], badge: "free model" }, "a/b:free", true);
  assert.equal(unbadged.configured, false);
  assert.equal(unbadged.offerable, false);
});

test("promo config view hides models it cannot badge", () => {
  const off = promoConfigView({ models: [], badge: PROMO_BADGE });
  assert.equal(off.enabled, false);
  assert.deepEqual(off.models, []);
  const unbadged = promoConfigView(
    { models: ["a/b:free"], badge: "free" });
  assert.equal(unbadged.enabled, false);
  assert.deepEqual(unbadged.models, []);
  const on = promoConfigView(
    { models: ["a/b:free"], badge: PROMO_BADGE });
  assert.equal(on.enabled, true);
  assert.deepEqual(on.models, ["a/b:free"]);
  assert.equal(on.badge, PROMO_BADGE);
  assert.equal(on.cost_usd_micros, 0);
});

test("Godot config view: v7 counts, blockers named, ship off", () => {
  const view = godotConfigView();
  assert.equal(view.pack, "godot-consolidated-v7");
  assert.equal(view.templates, 59);
  assert.equal(view.engine_pass, 59);
  assert.equal(view.engine_fail, 0);
  assert.equal(view.ready_for_beta, false);
  assert.equal(view.ship_authorized, false);
  assert.equal(view.publish_authorized, false);
  assert.ok(!view.blockers.includes("first_task_e2e_not_ok"));
  for (const blocker of ["licence_d1_undecided", "assets_not_cleared",
    "provider_not_cleared"])
    assert.ok(view.blockers.includes(blocker), blocker);
});

function deps(over: Partial<RouteDeps> = {}): RouteDeps {
  return {
    loadKillSwitch: async () => parseKillSwitchConfig({}),
    loadPool: async () => ({
      day: "2026-12-24", poolUsdMicros: 0,
      yesterdayRevenueUsdMicros: 0, creditsAllottedUsdMicros: 0,
      fixedInfraUsdMicros: 0, providers: [],
    }) as never,
    budget: {
      reserve: async () => { throw new Error("must not reserve"); },
      settle: async () => { throw new Error("must not settle"); },
    } as never,
    today: () => "2026-12-24",
    newReservationId: () => "res-1",
    ...over,
  };
}

function req(body: unknown): Request {
  return new Request("https://busker.test/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const base = {
  session_id: "s1",
  messages: [{ role: "user", content: "fix the bug" }],
};

test("route: BYOK named allowlisted model confirms with terms", async () => {
  const res = await handleCompletions(
    req({ ...base, mode: "byok", model: "anthropic/claude-x" }), deps());
  assert.equal(res.status, 200);
  const body = await res.json() as Json;
  assert.equal(body.status, "byok_direct");
  const byok = body.byok as Json;
  assert.equal(byok.direct_allowed, true);
  assert.equal(byok.ads_enabled, false);
  assert.equal(byok.pool_funded, false);
  assert.equal(byok.key_env_ref, "ANTHROPIC_API_KEY");
});

test("route: BYOK promo-shaped model refused 403, no reserve", async () => {
  const res = await handleCompletions(
    req({ ...base, mode: "byok", model: "vendor/model:free" }), deps());
  assert.equal(res.status, 403);
  const body = await res.json() as Json;
  assert.equal(body.error, "byok_route_not_allowed");
  assert.deepEqual(body.violations, [
    "promo_model_on_byok_route", "provider_not_allowlisted",
  ]);
});

test("route: promo opt-in refusal carries $0 terms + badge", async () => {
  const res = await handleCompletions(
    req({ ...base, mode: "promo", model: "a/b:free" }),
    deps({
      provider: createMockProvider("a/b:free"),
      promo: { models: ["a/b:free"], badge: PROMO_BADGE },
    }));
  assert.equal(res.status, 403);
  const body = await res.json() as Json;
  assert.equal(body.error, "promo_opt_in_required");
  const terms = body.promo_terms as Json;
  assert.equal(terms.cost_usd_micros, 0);
  assert.equal(terms.pool_funded, false);
  assert.equal(terms.badge, PROMO_BADGE);
});

test("route: promo success carries terms, cost stays $0", async () => {
  const res = await handleCompletions(
    req({
      ...base, mode: "promo", model: "a/b:free", promo_opt_in: true,
    }),
    deps({
      provider: createMockProvider("a/b:free"),
      promo: { models: ["a/b:free"], badge: PROMO_BADGE },
    }));
  assert.equal(res.status, 200);
  const body = await res.json() as Json;
  assert.equal(body.cost_usd_micros, 0);
  const terms = body.promo_terms as Json;
  assert.equal(terms.offerable, true);
  assert.equal(terms.pool_funded, false);
});
