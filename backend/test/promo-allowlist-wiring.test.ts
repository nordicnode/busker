// Promo allowlist wiring e2e (vs main 3c04164), fail closed:
// PROMO_MODELS parse -> /v1/config advertisement -> router/kill
// surfaces -> completions enforcement must all agree. Before
// this, junk allowlist entries were silently dropped, config
// advertised promo with no provider wired / while paused /
// with promo_models disabled, and disabling the promo_models
// route name did not stop promo completions at all.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  killWiring,
  promoConfigView,
  promoWiring,
  routerWiring,
} from "../src/biz-wiring.ts";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";
import {
  createMockProvider,
  parsePromoConfig,
  PROMO_BADGE,
  PROMO_KILL_SURFACE,
  validPromoAllowlist,
} from "../src/provider.ts";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";

type Json = Record<string, unknown>;

test("parse: valid list dedupes, empty is off", () => {
  assert.deepEqual(
    parsePromoConfig("a/b:free, x/promo-y, a/b:free").models,
    ["a/b:free", "x/promo-y"],
  );
  assert.deepEqual(parsePromoConfig("").models, []);
  assert.deepEqual(parsePromoConfig("   ").models, []);
  assert.deepEqual(parsePromoConfig(undefined).models, []);
});

test("parse: any junk/paid/empty entry garbles whole list off", () => {
  for (const raw of [
    "a/b:free, paid/model",
    "paid/model, a/b:free",
    "a/b:free,",
    ",a/b:free",
    "a/b:free,,x/promo-y",
    "a/b:free, junk",
    "a/b:free, vendor/promotional-1",
    "a/b:free, a/b:free ",
  ]) {
    // Last case is valid after trim; handled separately below.
    if (raw.endsWith("free ")) continue;
    assert.deepEqual(parsePromoConfig(raw).models, [], raw);
  }
  assert.deepEqual(
    parsePromoConfig("a/b:free, a/b:free ").models, ["a/b:free"]);
  const many = Array.from({ length: 65 }, (_, i) => `v/m${i}:free`)
    .join(",");
  assert.deepEqual(parsePromoConfig(many).models, []);
});

test("allowlist snapshot: junk entry or badge is not configured", () => {
  assert.equal(validPromoAllowlist(
    { models: ["a/b:free", "paid/model"], badge: PROMO_BADGE }), null);
  assert.equal(validPromoAllowlist(
    { models: ["a/b:free"], badge: "free" }), null);
  assert.deepEqual(validPromoAllowlist(
    { models: ["a/b:free"], badge: PROMO_BADGE }),
  { models: ["a/b:free"], badge: PROMO_BADGE });

  const w = promoWiring(
    { models: ["paid/model"], badge: PROMO_BADGE }, "paid/model", true);
  assert.equal(w.configured, false);
  assert.equal(w.offerable, false);
  const view = promoConfigView(
    { models: ["paid/model"], badge: PROMO_BADGE });
  assert.equal(view.enabled, false);
  assert.deepEqual(view.models, []);
  assert.equal(view.disabled_reason, "promo_not_configured");
});

test("config view gate: provider, pause, kill surface all bind", () => {
  const config = parsePromoConfig("a/b:free");
  const live = {
    providerConfigured: true, paused: false, disabledRoutes: [],
  };
  const on = promoConfigView(config, live);
  assert.equal(on.enabled, true);
  assert.deepEqual(on.models, ["a/b:free"]);
  assert.equal(on.disabled_reason, null);

  const noProvider = promoConfigView(config,
    { ...live, providerConfigured: false });
  assert.equal(noProvider.enabled, false);
  assert.deepEqual(noProvider.models, []);
  assert.equal(noProvider.disabled_reason, "provider_not_configured");

  const paused = promoConfigView(config, { ...live, paused: true });
  assert.equal(paused.enabled, false);
  assert.equal(paused.disabled_reason, "paused");

  const killed = promoConfigView(config,
    { ...live, disabledRoutes: [PROMO_KILL_SURFACE] });
  assert.equal(killed.enabled, false);
  assert.deepEqual(killed.models, []);
  assert.equal(killed.disabled_reason, "promo_models_disabled");

  // Junk gate values fail closed, never open.
  for (const gate of [
    { providerConfigured: "yes", paused: false, disabledRoutes: [] },
    { providerConfigured: true, paused: "no", disabledRoutes: [] },
    { providerConfigured: true, paused: false, disabledRoutes: "x" },
    { providerConfigured: true, paused: false, disabledRoutes: [42] },
    {},
  ]) {
    assert.equal(promoConfigView(config, gate).enabled, false,
      JSON.stringify(gate));
  }
});

test("router + kill surfaces honour promo_models disabled", () => {
  const live = {
    paused: false, poolEnabled: false, paidEnabled: true,
    poolUsdMicros: 0, dailyCapUsdMicros: 1_000_000,
    promoConfigured: true,
  };
  assert.equal(routerWiring(live).modes.promo.offerable, true);
  const killed = routerWiring(
    { ...live, disabledRoutes: [PROMO_KILL_SURFACE] });
  assert.equal(killed.modes.promo.offerable, false);
  assert.deepEqual(killed.fallback, ["byok"]);
  const junk = routerWiring({ ...live, disabledRoutes: "promo_models" });
  assert.equal(junk.modes.promo.offerable, false);
  assert.equal(junk.modes.paid.offerable, false);

  const killLive = {
    valid: true, paused: false, signupsEnabled: true,
    poolEnabled: true, paidEnabled: true, adsEnabled: true,
  };
  assert.equal(
    killWiring(killLive).surface_killed.promo_models, false);
  assert.equal(killWiring(
    { ...killLive, disabledRoutes: [PROMO_KILL_SURFACE] },
  ).surface_killed.promo_models, true);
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

const promoReq = () => new Request(
  "https://busker.test/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      session_id: "s1", mode: "promo",
      promo_opt_in: true,
      agent: "busker-godot@1",
      input: { type: "user_message", content: "fix the bug" },
    }),
  });

test("route: promo_models disabled stops promo, provider untouched",
  async () => {
    let calls = 0;
    const res = await handleCompletions(promoReq(), deps({
      loadKillSwitch: async () => ({
        paused: false, signupsEnabled: false,
        disabledRoutes: new Set([PROMO_KILL_SURFACE]),
      }),
      provider: {
        complete: async () => {
          calls++;
          throw new Error("must not dispatch");
        },
      },
      promo: parsePromoConfig("a/b:free"),
    }));
    assert.equal(res.status, 503);
    const body = await res.json() as Json;
    assert.equal(body.error, "route_disabled");
    assert.equal(body.route, PROMO_KILL_SURFACE);
    assert.equal(calls, 0);
  });

test("route: junk-entry allowlist is 501, provider untouched",
  async () => {
    let calls = 0;
    const res = await handleCompletions(promoReq(), deps({
      provider: {
        complete: async () => {
          calls++;
          throw new Error("must not dispatch");
        },
      },
      promo: { models: ["a/b:free", "paid/model"], badge: PROMO_BADGE },
    }));
    assert.equal(res.status, 501);
    assert.equal(
      ((await res.json()) as Json).error, "provider_not_configured");
    assert.equal(calls, 0);
  });

test("route: parsed allowlist + mock + opt-in runs at $0", async () => {
  const res = await handleCompletions(promoReq(), deps({
    provider: createMockProvider(),
    promo: parsePromoConfig("a/b:free"),
  }));
  assert.equal(res.status, 200);
  const body = await res.json() as Json;
  assert.equal(body.cost_usd_micros, 0);
  assert.equal(body.model, "a/b:free");
  assert.match(String(body.badge), /log\/train/i);
});

// index.ts imports cloudflare:workers (Durable Objects), so it
// cannot load under Node — the config composition is tested
// exactly as index.ts builds it, plus a source scan pinning
// that index actually passes the live gate (same pattern as
// hold-coordinator-wiring.test.ts).
test("config composition: promo advertised only when it can run",
  () => {
    const compose = (promoModels: string, gate: {
      providerConfigured: boolean; paused: boolean;
      disabledRoutes: string[];
    }) => {
      const promo = promoConfigView(
        parsePromoConfig(promoModels), gate);
      const router = routerWiring({
        paused: gate.paused, poolEnabled: false, paidEnabled: true,
        poolUsdMicros: 0, dailyCapUsdMicros: 1_000_000,
        promoConfigured: promo.enabled,
        disabledRoutes: gate.disabledRoutes,
      });
      const kill = killWiring({
        valid: true, paused: gate.paused, signupsEnabled: false,
        poolEnabled: false, paidEnabled: true, adsEnabled: false,
        disabledRoutes: gate.disabledRoutes,
      });
      return { promo, router, kill };
    };
    const live = {
      providerConfigured: true, paused: false, disabledRoutes: [],
    };

    let c = compose("a/b:free", { ...live, providerConfigured: false });
    assert.equal(c.promo.enabled, false);
    assert.equal(c.promo.disabled_reason, "provider_not_configured");
    assert.equal(c.router.modes.promo.offerable, false);

    c = compose("a/b:free", live);
    assert.equal(c.promo.enabled, true);
    assert.deepEqual(c.promo.models, ["a/b:free"]);
    assert.match(c.promo.badge, /opt-in/i);
    assert.equal(c.router.modes.promo.offerable, true);
    assert.equal(c.kill.surface_killed.promo_models, false);

    c = compose("a/b:free, paid/model", live);
    assert.equal(c.promo.enabled, false);
    assert.equal(c.promo.disabled_reason, "promo_not_configured");
    assert.equal(c.router.modes.promo.offerable, false);

    c = compose("a/b:free",
      { ...live, disabledRoutes: [PROMO_KILL_SURFACE] });
    assert.equal(c.promo.enabled, false);
    assert.equal(c.promo.disabled_reason, "promo_models_disabled");
    assert.equal(c.router.modes.promo.offerable, false);
    assert.equal(c.kill.surface_killed.promo_models, true);

    c = compose("a/b:free", { ...live, paused: true });
    assert.equal(c.promo.enabled, false);
    assert.equal(c.router.modes.promo.offerable, false);
    assert.equal(c.kill.surface_killed.promo_models, true);
  });

test("index wiring: config gate + one provider construction", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const index = readFileSync(join(here, "../src/index.ts"), "utf8");
  // routeDeps and /v1/config share providerForEnv: config
  // cannot advertise a provider completions do not have.
  assert.match(index, /provider: providerForEnv\(env\)/);
  assert.match(index,
    /promoConfigView\(parsePromoConfig\(env\.PROMO_MODELS\), \{/);
  assert.match(index,
    /providerConfigured: providerForEnv\(env\) !== null/);
  assert.match(index, /disabledRoutes: \[\.\.\.killSwitch\.disabledRoutes\]/);
  assert.match(index, /promoConfigured: promo\.enabled/);
});
