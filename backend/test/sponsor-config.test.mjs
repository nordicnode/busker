import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  HOUSE_AD_SCHEMA_BYTES,
  HOUSE_AD_SCHEMA_ID,
  HOUSE_AD_SCHEMA_SHA256,
  isValidSponsorConfig,
  validateSponsorConfig,
} from "../src/ads/sponsor-config.mjs";

const valid = () => ({
  id: "sponsor-house-1",
  kind: "house",
  enabled: false,
  headline: "Sponsor Busker",
  body: null,
  url: null,
  placement: "status_line",
  pricing: { model: "flat", price_status: "TBD", amount_cents: null, currency: "USD" },
  targeting: { mode: "contextual", categories: ["godot", "cli"] },
  delivery: {
    label: "Sponsored", opt_in_required: true, frequency_cap_per_day: 6,
    ci_silent: true, non_tty_silent: true,
  },
  zero_loss: {
    paid_ads_enabled: false, revenue_received_cents: 0,
    credits_received_cents: 0, clawback_reserve_cents: 0,
    undelivered_liability_cents: 0, paid_pool_cents: 0,
    monthly_out_of_pocket_cap_cents: 1000,
  },
  separation: {
    copy_in_code: false, copy_in_output: false,
    copy_in_diff: false, copy_in_ai_answers: false,
  },
});

test("schema file is byte-exact peer delivery", () => {
  const bytes = readFileSync(new URL("../src/ads/house-ad-schema.json", import.meta.url));
  assert.equal(bytes.length, HOUSE_AD_SCHEMA_BYTES);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), HOUSE_AD_SCHEMA_SHA256);
  const schema = JSON.parse(bytes);
  assert.equal(schema.$id, HOUSE_AD_SCHEMA_ID);
  assert.equal(schema.properties.pricing.properties.model.const, "flat");
  assert.equal(schema.properties.pricing.properties.amount_cents.const, null);
  assert.equal(schema.properties.zero_loss.properties.paid_ads_enabled.const, false);
});

test("valid disabled flat TBD config passes", () => {
  assert.deepEqual(validateSponsorConfig(valid()), []);
  assert.equal(isValidSponsorConfig(valid()), true);
});

test("CPM model and CPM field rejected", () => {
  const cpm = valid(); cpm.pricing.model = "cpm";
  assert.ok(validateSponsorConfig(cpm).includes("pricing_model_not_flat"));
  const field = valid(); field.pricing.cpm_cents = 100;
  assert.ok(validateSponsorConfig(field).includes("pricing_unknown_field:cpm_cents"));
});

test("priced amount rejected while TBD", () => {
  const c = valid(); c.pricing.amount_cents = 5000;
  assert.ok(validateSponsorConfig(c).includes("amount_not_null_tbd"));
});

test("enabled before sponsor paid rejected", () => {
  const c = valid(); c.enabled = true; c.url = "https://sponsor.example.org/";
  assert.ok(validateSponsorConfig(c).includes("enabled_before_sponsor_paid"));
});

test("enabled after revenue received with real destination passes", () => {
  const c = valid();
  c.enabled = true; c.url = "https://sponsor.example.org/";
  c.zero_loss.revenue_received_cents = 10000;
  c.zero_loss.clawback_reserve_cents = 2000;
  c.zero_loss.paid_pool_cents = 8000;
  assert.deepEqual(validateSponsorConfig(c), []);
});

test("enabled with .example destination rejected", () => {
  const c = valid();
  c.enabled = true; c.url = "https://busker.example/sponsor";
  c.zero_loss.credits_received_cents = 500;
  assert.ok(validateSponsorConfig(c).includes("enabled_without_real_destination"));
});

test("paid pool cannot exceed received minus reserves", () => {
  const c = valid();
  c.zero_loss.revenue_received_cents = 1000;
  c.zero_loss.clawback_reserve_cents = 200;
  c.zero_loss.undelivered_liability_cents = 100;
  c.zero_loss.paid_pool_cents = 701;
  assert.ok(validateSponsorConfig(c).includes("paid_pool_exceeds_received"));
});

test("out-of-pocket cap over $10 rejected", () => {
  const c = valid(); c.zero_loss.monthly_out_of_pocket_cap_cents = 1001;
  assert.ok(validateSponsorConfig(c).includes("out_of_pocket_cap_over_10_usd"));
});

test("paid ads enabled rejected", () => {
  const c = valid(); c.zero_loss.paid_ads_enabled = true;
  assert.ok(validateSponsorConfig(c).includes("paid_ads_not_disabled"));
});

test("copy in model output/code/diff/answers rejected", () => {
  for (const field of ["copy_in_code", "copy_in_output", "copy_in_diff", "copy_in_ai_answers"]) {
    const c = valid(); c.separation[field] = true;
    assert.ok(validateSponsorConfig(c).includes(`separation_${field}_not_false`), field);
  }
});

test("non-contextual targeting and unknown category rejected", () => {
  const c = valid(); c.targeting.mode = "behavioural";
  assert.ok(validateSponsorConfig(c).includes("targeting_not_contextual"));
  const d = valid(); d.targeting.categories = ["godot", "prompt-content"];
  assert.ok(validateSponsorConfig(d).includes("categories_invalid"));
});

test("unknown top-level field and missing field rejected", () => {
  const c = valid(); c.tracking_id = "x";
  assert.ok(validateSponsorConfig(c).includes("config_unknown_field:tracking_id"));
  const d = valid(); delete d.pricing;
  assert.ok(validateSponsorConfig(d).includes("config_missing_field:pricing"));
});

test("delivery guards enforced", () => {
  const c = valid();
  c.delivery.opt_in_required = false; c.delivery.ci_silent = false;
  c.delivery.non_tty_silent = false; c.delivery.frequency_cap_per_day = 11;
  const errors = validateSponsorConfig(c);
  for (const e of ["opt_in_required_not_true", "ci_silent_not_true",
    "non_tty_silent_not_true", "frequency_cap_invalid"])
    assert.ok(errors.includes(e), e);
});

test("non-object and negative money fail closed", () => {
  assert.deepEqual(validateSponsorConfig(null), ["config_not_object"]);
  const c = valid(); c.zero_loss.paid_pool_cents = -1;
  assert.ok(validateSponsorConfig(c).includes("zero_loss_paid_pool_cents_invalid"));
});
