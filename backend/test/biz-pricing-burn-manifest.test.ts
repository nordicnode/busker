// Core cases from BIZ reports: pricing 44, burn 36, manifest 42
// checks (src headers). Selective repo-native, not verbatim.
import test from "node:test";
import assert from "node:assert/strict";
import { auditPricing, aggregateReport as pricingReport,
  PricingAuditError } from "../src/sponsor-slot-pricing-audit.ts";
import { forecastBurn, aggregateReport as burnReport,
  BurnForecastError } from "../src/credits-burn-forecast.ts";
import { validateManifest, aggregateReport as manifestReport,
  ManifestError } from "../src/lab-batch-manifest.ts";

const slot = (kw = {}) => ({ slot_ref: "slot-a",
  sponsor_ref: "sponsor-a", slot_kind: "sponsor",
  term_start_day: 100, price_cents: 5000,
  pricing_model: "flat_weekly", impressions_promised: false,
  clicks_promised: false, auto_charge: false,
  payment_status: "received_cleared", ...kw });

test("pricing: flat 5000 compliant, revenue received only", () => {
  const a = auditPricing([slot(),
    slot({ slot_ref: "slot-b", term_start_day: 107 }),
    slot({ slot_ref: "slot-c", term_start_day: 114,
      payment_status: "unpaid" }),
    slot({ slot_ref: "slot-house", slot_kind: "house",
      sponsor_ref: "house-a", price_cents: 0,
      pricing_model: "house", payment_status: "unpaid" })]);
  assert.equal(a.ok, true);
  assert.equal(a.revenue_cents, 10000);
  assert.equal(a.bill_authorized, false);
  const r = pricingReport(a);
  assert.ok(!JSON.stringify(r).includes("sponsor-a"));
});

test("pricing: CPM/CPC, promised, wrong price, overlap flagged", () => {
  for (const [kw, code] of [
    [{ pricing_model: "cpm" }, "performance_pricing_forbidden"],
    [{ pricing_model: "per_click" },
      "performance_pricing_forbidden"],
    [{ pricing_model: "monthly" },
      "pricing_model_not_flat_weekly"],
    [{ price_cents: 4999 }, "price_not_flat_5000_cents"],
    [{ impressions_promised: true }, "impressions_promised"],
    [{ clicks_promised: true }, "clicks_promised"],
    [{ auto_charge: true }, "auto_charge_forbidden"],
  ] as const) {
    const a = auditPricing([slot(kw)]);
    assert.equal(a.ok, false, code);
    assert.ok(a.violations.some((v) => v.code === code), code);
    assert.equal(a.revenue_cents, 0, code);
  }
  const overlap = auditPricing([slot(),
    slot({ slot_ref: "slot-b", term_start_day: 103 })]);
  assert.ok(overlap.violations.some(
    (v) => v.code === "overlapping_paid_terms_max_1_per_week"));
  const house = auditPricing([slot({ slot_kind: "house",
    price_cents: 5000, pricing_model: "house" })]);
  assert.ok(house.violations.some(
    (v) => v.code === "house_slot_priced"));
  assert.equal(house.revenue_cents, 0);
});

test("pricing: junk shape and forbidden keys throw", () => {
  assert.throws(() => auditPricing([{ ...slot(), cpm: 1 }]),
    PricingAuditError);
  assert.throws(() => auditPricing([{ ...slot(), email: "a@b" }]),
    PricingAuditError);
  assert.throws(() => auditPricing([slot({ price_cents: 50.5 })]),
    PricingAuditError);
  assert.throws(() => auditPricing([slot(), slot()]),
    PricingAuditError);
  assert.throws(() => auditPricing("nope"), PricingAuditError);
});

const grant = (kw = {}) => ({ grant_id: "grant-a",
  provider: "provider-a", status: "received",
  remaining_cents: 1000, expires_day: 110, ...kw });
const params = (kw = {}) => ({ today_day: 100, horizon_days: 5,
  daily_burn_cents: 300, ...kw });

test("burn: soonest-expiry first, shortfall never cash-filled", () => {
  const f = forecastBurn([grant(),
    grant({ grant_id: "grant-b", provider: "provider-b",
      remaining_cents: 500, expires_day: 102 })], params());
  assert.equal(f.usable_cents, 1500);
  assert.equal(f.burned_cents, 1500);
  assert.equal(f.shortfall_cents, 0);
  assert.equal(f.remaining_cents, 0);
  const short = forecastBurn([grant({ remaining_cents: 400 })],
    params());
  assert.equal(short.burned_cents, 400);
  assert.equal(short.shortfall_cents, 1100);
  assert.equal(short.first_shortfall_day, 101);
  assert.equal(short.cash_fill_cents, 0);
  assert.equal(short.spend_authorized, false);
  assert.ok(!JSON.stringify(burnReport(short)).includes("grant-a"));
});

test("burn: prospective/expired/unknown excluded, waste counted", () => {
  const f = forecastBurn([grant(),
    grant({ grant_id: "grant-p", status: "prospective" }),
    grant({ grant_id: "grant-x", expires_day: 99 }),
    grant({ grant_id: "grant-u", expires_day: null }),
    grant({ grant_id: "grant-w", remaining_cents: 900,
      expires_day: 101 })],
    params({ daily_burn_cents: 100, horizon_days: 5 }));
  assert.deepEqual(f.excluded.map((e) => e.reason).sort(),
    ["expired", "prospective_not_received", "unknown_expiry"]);
  // grant-w: burns 100 on day100 + 100 on day101, 700 waste day102.
  assert.equal(f.expiring_unused_cents, 700);
  assert.equal(f.usable_cents, 1900);
});

test("burn: junk throws", () => {
  assert.throws(() => forecastBurn([grant()], params(
    { horizon_days: 0 })), BurnForecastError);
  assert.throws(() => forecastBurn([grant()], params(
    { daily_burn_cents: -1 })), BurnForecastError);
  assert.throws(() => forecastBurn(
    [{ ...grant(), api_key: "x" }], params()), BurnForecastError);
  assert.throws(() => forecastBurn([grant(), grant()], params()),
    BurnForecastError);
});

const record = (kw = {}) => ({ record_ref: "record-a",
  consent_receipt_ref: "receipt-a", consent_status: "active",
  scrubbed: true, preview_shown: true, training_allowed: true,
  size_bytes: 1024, sha256: "a".repeat(64), ...kw });
const manifest = (kw = {}) => ({ batch_id: "batch-a",
  lab_ref: "lab-a", recipient_kind: "lab", created_day: 100,
  consent_version: 1, consideration_status: "received",
  consideration_cents: 2500, records: [record()], ...kw });

test("manifest: lab batch eligible, sends nothing", () => {
  const v = validateManifest(manifest({ records: [record(),
    record({ record_ref: "record-b",
      consent_receipt_ref: "receipt-b",
      sha256: "b".repeat(64), size_bytes: 2048 })] }));
  assert.equal(v.eligible, true);
  assert.equal(v.record_count, 2);
  assert.equal(v.total_bytes, 3072);
  assert.equal(v.received_consideration_cents, 2500);
  assert.equal(v.send_authorized, false);
  assert.ok(!JSON.stringify(manifestReport(v)).includes("lab-a"));
});

test("manifest: sponsor recipient and bad records ineligible", () => {
  for (const [kw, reason] of [
    [{ recipient_kind: "sponsor" }, "recipient_not_lab"],
    [{ recipient_kind: "advertiser" }, "recipient_not_lab"],
    [{ records: [] }, "empty_batch"],
    [{ records: [record({ consent_status: "revoked" })] },
      "revoked_consent_present"],
    [{ records: [record({ scrubbed: false })] },
      "unscrubbed_record_present"],
    [{ records: [record({ preview_shown: false })] },
      "preview_not_shown"],
    [{ records: [record({ training_allowed: false })] },
      "training_not_allowed_route"],
    [{ consideration_status: "prospective" },
      "consideration_not_received"],
  ] as const) {
    const v = validateManifest(manifest(kw));
    assert.equal(v.eligible, false, reason);
    assert.ok(v.reasons.includes(reason), reason);
    assert.equal(v.send_authorized, false);
  }
  const prospective = validateManifest(manifest(
    { consideration_status: "prospective" }));
  assert.equal(prospective.received_consideration_cents, 0);
});

test("manifest: junk, forbidden content keys, dupes throw", () => {
  assert.throws(() => validateManifest(manifest(
    { records: [{ ...record(), prompt: "x" }] })), ManifestError);
  assert.throws(() => validateManifest(manifest(
    { records: [record({ sha256: "XYZ" })] })), ManifestError);
  assert.throws(() => validateManifest(manifest(
    { records: [record(), record()] })), ManifestError);
  assert.throws(() => validateManifest(
    { ...manifest(), sponsor_ref: "sponsor-a" }), ManifestError);
});
