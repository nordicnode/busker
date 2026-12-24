// BIZ router/house/kill wiring (nordicnode0010@gmail.com,
// router31/house40/kill40 selective): config views decide what
// the CLI may offer; serving disabled, pool $0 fail-closed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { houseWiring, killWiring, routerWiring } from "../src/biz-wiring.ts";

const live = {
  paused: false, poolEnabled: true, paidEnabled: true,
  poolUsdMicros: 500_000, dailyCapUsdMicros: 1_000_000,
  promoConfigured: true, disabledRoutes: ["b-route", "a-route", "a-route"],
};

test("router: funded pool offers paid, capped at daily cap", () => {
  const r = routerWiring({ ...live, poolUsdMicros: 5_000_000 });
  assert.equal(r.modes.paid.offerable, true);
  assert.equal(r.modes.paid.capped_pool_usd_micros, 1_000_000);
  assert.deepEqual(r.fallback, ["paid", "promo", "byok"]);
  assert.deepEqual(r.disabled_routes, ["a-route", "b-route"]);
  assert.equal(r.openai_compatible_endpoint, false);
});

test("router: empty pool falls back to promo/byok, never spend", () => {
  const r = routerWiring({ ...live, poolUsdMicros: 0 });
  assert.equal(r.modes.paid.offerable, false);
  assert.equal(r.modes.paid.capped_pool_usd_micros, 0);
  assert.deepEqual(r.fallback, ["promo", "byok"]);
});

test("router: paused or junk kills paid+promo, BYOK stays direct", () => {
  for (const bad of [{ paused: true }, { paused: "no" },
    { poolEnabled: 1 }, { paidEnabled: null },
    { poolUsdMicros: Number.NaN }, { dailyCapUsdMicros: -5 }]) {
    const r = routerWiring({ ...live, ...bad });
    assert.equal(r.modes.paid.offerable, false, JSON.stringify(bad));
    assert.equal(r.modes.byok.offerable, true);
    assert.equal(r.modes.byok.pool_funded, false);
    assert.equal(r.modes.byok.ads_enabled, false);
  }
  assert.equal(routerWiring({ ...live, paused: true })
    .modes.promo.offerable, false);
});

test("house: disabled by default, terms state the caps", () => {
  const h = houseWiring({ adsEnabled: false, paused: false });
  assert.equal(h.enabled, false);
  assert.equal(h.serving_enabled, false);
  assert.deepEqual(h.tiers, ["free", "guest"]);
  assert.equal(h.plus_ads, false);
  assert.equal(h.byok_ads, false);
  assert.equal(h.viewable_cap_per_day, 6);
  assert.equal(h.per_ad_cap_per_day, 3);
  assert.equal(h.first_turns_suppressed, 3);
  assert.equal(h.placement, "outside_model_output");
  assert.equal(h.targeting, "coarse_local_tags_only");
  assert.equal(h.sponsor.pricing, "flat");
  assert.equal(h.sponsor.week_cents, 5000);
  assert.equal(h.sponsor.max_concurrent, 1);
  assert.equal(h.sponsor.requires_received_cleared, true);
});

test("house: pause or junk flag keeps serving off", () => {
  assert.equal(houseWiring({ adsEnabled: true, paused: true }).enabled, false);
  assert.equal(houseWiring({ adsEnabled: "yes", paused: false }).enabled, false);
  assert.equal(houseWiring({ adsEnabled: true, paused: false }).enabled, true);
});

test("kill: one live KV key, junk kills every surface", () => {
  const k = killWiring({ valid: false, paused: false, signupsEnabled: true,
    poolEnabled: true, paidEnabled: true, adsEnabled: true });
  assert.equal(k.kv_key, "kill-switch");
  assert.equal(k.paused, true);
  assert.equal(k.fail_closed, true);
  assert.equal(k.byok_direct_exempt, true);
  assert.ok(Object.values(k.surface_killed).every(Boolean));
});

test("kill: live flags map to surfaces, lab stays killed", () => {
  const k = killWiring({ valid: true, paused: false, signupsEnabled: true,
    poolEnabled: true, paidEnabled: false, adsEnabled: false });
  assert.equal(k.paused, false);
  assert.equal(k.surface_killed.pool_inference, true); // paid paused
  assert.equal(k.surface_killed.sponsor_line, true); // ads off
  assert.equal(k.surface_killed.promo_models, false);
  assert.equal(k.surface_killed.waitlist_join, false);
  assert.equal(k.surface_killed.lab_data, true);
});
