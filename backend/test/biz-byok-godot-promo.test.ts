import { test } from "node:test";
import assert from "node:assert/strict";
import {
  auditByokRoute, godotReadiness, auditPromoOffer, BizRefillError,
} from "../src/biz-byok-godot-promo.ts";
import { PROMO_BADGE } from "../src/provider.ts";

const byok = (over: Record<string, unknown> = {}) => ({
  provider: "google", model: "gemini-3.6-flash",
  key_source: "user_own_key", key_env_ref: "GOOGLE_API_KEY",
  route: "direct_cli_to_provider", ads_enabled: false,
  pool_funded: false, busker_cap_usd_micros: null,
  badge_shown: false, region: "US", ...over,
});
const godot = (over: Record<string, unknown> = {}) => ({
  templates: 54, engine_pass: 54, engine_fail: 0, engine_skip: 0,
  installer_smoke_ok: true, first_task_e2e_ok: true,
  licence_decided: false, assets_cleared: false,
  provider_cleared: false, ...over,
});
const promo = (over: Record<string, unknown> = {}) => ({
  model: "vendor/model:free", allowlisted: true,
  cost_usd_micros: 0, badge: PROMO_BADGE, opt_in: true,
  expires_on: "2027-01-31", today: "2026-12-23",
  pool_funded: false, ...over,
});

test("clean BYOK route audits clean, authorises nothing", () => {
  const r = auditByokRoute(byok());
  assert.equal(r.clean, true);
  assert.deepEqual(r.violations, []);
  assert.equal(r.route_authorized, false);
  assert.equal(r.spend_authorized, false);
  assert.equal(r.serve_authorized, false);
});

test("BYOK violations: ads, pool, cap, resale, backend route", () => {
  const r = auditByokRoute(byok({
    ads_enabled: true, pool_funded: true,
    busker_cap_usd_micros: 1000, key_source: "subscription_oauth",
    route: "via_busker_backend", provider: "unknownco",
  }));
  assert.equal(r.clean, false);
  assert.deepEqual(r.violations, [
    "ads_on_byok_route", "busker_cap_on_byok",
    "key_source_not_user_own_key", "pool_funds_byok",
    "provider_not_allowlisted", "route_not_direct",
  ]);
});

test("DeepSeek BYOK needs badge and region exclusion", () => {
  const noBadge = auditByokRoute(byok({ provider: "deepseek" }));
  assert.deepEqual(noBadge.violations, ["deepseek_badge_missing"]);
  const eea = auditByokRoute(byok({
    provider: "deepseek", badge_shown: true, region: "EEA",
  }));
  assert.deepEqual(eea.violations, ["deepseek_region_excluded"]);
  const ok = auditByokRoute(byok({
    provider: "deepseek", badge_shown: true,
  }));
  assert.equal(ok.clean, true);
});

test("BYOK refuses key values, identity keys, junk shapes", () => {
  assert.throws(() => auditByokRoute(byok({
    key_env_ref: "sk-live-value",
  })), BizRefillError);
  assert.throws(() => auditByokRoute({ ...byok(), api_key: "x" }),
    BizRefillError);
  assert.throws(() => auditByokRoute(byok({ ads_enabled: "no" })),
    BizRefillError);
  assert.throws(() => auditByokRoute(null), BizRefillError);
  const promoModel = auditByokRoute(byok({ model: "v/m:free" }));
  assert.deepEqual(promoModel.violations,
    ["promo_model_on_byok_route"]);
});

test("Godot readiness: coherent counts, blockers named", () => {
  const r = godotReadiness(godot());
  assert.equal(r.ready_for_beta, false);
  assert.deepEqual(r.blockers, [
    "assets_not_cleared", "licence_d1_undecided",
    "provider_not_cleared",
  ]);
  assert.equal(r.ship_authorized, false);
  const ready = godotReadiness(godot({
    licence_decided: true, assets_cleared: true,
    provider_cleared: true,
  }));
  assert.equal(ready.ready_for_beta, true);
  assert.equal(ready.ship_authorized, false);
});

test("Godot readiness refuses incoherent counts and junk", () => {
  assert.throws(() => godotReadiness(godot({ engine_pass: 53 })),
    BizRefillError);
  assert.throws(() => godotReadiness(godot({ templates: -1 })),
    BizRefillError);
  const failing = godotReadiness(godot({
    engine_pass: 52, engine_fail: 2, installer_smoke_ok: false,
  }));
  assert.ok(failing.blockers.includes("engine_failures"));
  assert.ok(failing.blockers.includes("installer_smoke_not_ok"));
});

test("clean $0 promo offer is offerable, authorises nothing", () => {
  const r = auditPromoOffer(promo());
  assert.equal(r.offerable, true);
  assert.deepEqual(r.violations, []);
  assert.equal(r.serve_authorized, false);
  assert.equal(r.spend_authorized, false);
  assert.equal(r.pool_change_authorized, false);
});

test("promo violations: cost, badge, opt-in, expiry, pool", () => {
  const r = auditPromoOffer(promo({
    cost_usd_micros: 1, badge: "free model", opt_in: false,
    expires_on: "2026-12-22", pool_funded: true,
    allowlisted: false, model: "vendor/paid-1",
  }));
  assert.equal(r.offerable, false);
  assert.deepEqual(r.violations, [
    "badge_not_canonical", "model_not_allowlisted",
    "model_not_promo_shaped", "offer_expired",
    "opt_in_missing", "pool_funds_promo", "promo_cost_nonzero",
  ]);
});

test("promo refuses junk dates and extra keys", () => {
  assert.throws(() => auditPromoOffer(promo({
    expires_on: "2027-02-30",
  })), BizRefillError);
  assert.throws(() => auditPromoOffer({ ...promo(), email: "a@b.c" }),
    BizRefillError);
});
