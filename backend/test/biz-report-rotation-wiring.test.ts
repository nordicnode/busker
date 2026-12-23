// Core cases from BIZ exact pastes: sponsor report 39, rotation 34,
// credits wiring 47 checks (see src headers for bytes/sha256).
import test from "node:test";
import assert from "node:assert/strict";
import { generateSponsorReport, renderSponsorReport, ReportError }
  from "../src/sponsor-report.ts";
import { chooseRotationAd, recordRotation, rotationFairnessReport,
  eligibleRotationAds, RotationError, type RotationAd,
  type RotationContext } from "../src/house-ad-rotation.ts";
import { checkCreditsExpiryWiring, validateWiringOutput }
  from "../src/credits-expiry-wiring.ts";
import { parseGrant, scanGrants } from "../src/credits-expiry.ts";

const daily = (days: number, impressions = 100, clicks = 5) =>
  Array.from({ length: days }, (_, day) => ({ day, impressions, clicks }));
const report = (kw = {}) => generateSponsorReport({ sponsor_ref: "slot-a",
  week_label: "W1", received_cents: 5000, served_days: 7,
  daily: daily(7), ...kw });

test("sponsor report full week, TBD metrics, aggregate render", () => {
  const r = report();
  assert.equal(r.paid && r.serving_allowed, true);
  assert.equal(r.impressions, 700); assert.equal(r.ctr_bps, 500);
  assert.equal(r.metrics_status, "TBD");
  assert.equal(r.under_delivered_by_metrics, null);
  assert.equal(r.earned_cents, 5000);
  assert.equal(r.clawback_reserve_cents, 1000);
  assert.match(renderSponsorReport(r), /CTR 5\.00%/);
  assert.match(renderSponsorReport(r), /no CPM promised/);
  const zero = report({ daily: daily(7, 0, 0) });
  assert.equal(zero.ctr_bps, null);
  assert.match(renderSponsorReport(zero), /CTR TBD/);
});
test("sponsor report shortfall remedy is sponsor choice", () => {
  const r = report({ served_days: 5, daily: daily(5) });
  assert.equal(r.under_delivered, true);
  assert.equal(r.remedy_status, "sponsor_choice_pending");
  assert.deepEqual(r.remedy_options,
    { roll_forward_days: 2, refund_cents: 1428 });
  assert.equal(r.earned_cents, 3572);
  assert.equal(report({ served_days: 5, daily: daily(5),
    remedy_choice: "refund" }).applied_refund_cents, 1428);
  assert.equal(report({ served_days: 5, daily: daily(5),
    remedy_choice: "roll_forward" }).applied_roll_forward_days, 2);
  const metrics = report({ daily: daily(7, 10, 0),
    metrics_threshold_impressions: 1000 });
  assert.deepEqual(metrics.remedy_options,
    { roll_forward_days: 7, refund_cents: 5000 });
});
test("sponsor report unpaid fails closed, bad shapes reject", () => {
  for (const received_cents of [0, 4999, null]) {
    const r = report({ received_cents, served_days: 5, daily: daily(5) });
    assert.equal(r.paid, false); assert.equal(r.earned_cents, 0);
    assert.equal(r.remedy_options.refund_cents, 0);
  }
  for (const kw of [{ pricing_model: "cpm" }, { price_cents: 6000 },
    { active_sponsor_count: 2 }, { active_sponsor_count: 0 },
    { week_label: "W11" }, { sponsor_ref: "a@b.example" },
    { received_cents: true }, { remedy_choice: "credit" },
    { daily: [{ day: 0, impressions: 1, clicks: 0, user_id: "u1" }] },
    { daily: [{ day: 0, impressions: 1, clicks: 2 }], served_days: 1 }])
    assert.throws(() => report(kw), ReportError);
});

const HOUSE: RotationAd[] = [{ ad_id: "house-alpha" },
  { ad_id: "house-beta" }, { ad_id: "house-gamma" }];
const PAID: RotationAd = { ad_id: "sponsor-slot", kind: "sponsor",
  amount_cents: 5000, payment_status: "received_cleared",
  paid_received_cents: 5000, week_start_day: 10 };
const ctx = (kw: Partial<RotationContext> = {}): RotationContext =>
  ({ day: 10, opt_in: true, ...kw });
test("rotation silence gates and fair least-shown", () => {
  assert.equal(chooseRotationAd(HOUSE, { day: 10 }), null);
  assert.equal(chooseRotationAd(HOUSE, ctx({ is_ci: true })), null);
  assert.equal(chooseRotationAd(HOUSE, ctx({ is_tty: false })), null);
  let c = ctx(); const seq: (string | null)[] = [];
  for (let i = 0; i < 9; i++) {
    const n = chooseRotationAd(HOUSE, c); seq.push(n);
    c = recordRotation(c, n as string);
  }
  assert.deepEqual(seq, ["house-alpha", "house-beta", "house-gamma",
    "house-alpha", "house-beta", "house-gamma",
    "house-alpha", "house-beta", "house-gamma"]);
  assert.equal(chooseRotationAd(HOUSE, c), null); // cap 3/day each
  assert.equal(chooseRotationAd(HOUSE,
    ctx({ shown_total: { "house-alpha": 5, "house-beta": 5 } })),
    "house-gamma");
});
test("rotation sponsor only paid flat in week, max1", () => {
  for (const bad of [{ ...PAID, payment_status: "issued" },
    { ...PAID, paid_received_cents: 4999 }])
    assert.equal(rotationFairnessReport([...HOUSE, bad], ctx())
      .sponsor_eligible, false);
  assert.equal(rotationFairnessReport([...HOUSE, PAID], ctx({ day: 16 }))
    .sponsor_eligible, true);
  assert.equal(rotationFairnessReport([...HOUSE, PAID], ctx({ day: 17 }))
    .sponsor_eligible, false);
  assert.throws(() => chooseRotationAd([...HOUSE, PAID,
    { ...PAID, ad_id: "sponsor-two", week_start_day: 12 }],
    ctx({ day: 12 })), RotationError);
  assert.throws(() => chooseRotationAd(
    [{ ad_id: "house-alpha", pricing_model: "cpm" }], ctx()), RotationError);
  assert.throws(() => chooseRotationAd(
    [{ ad_id: "house-alpha", frequency_cap_per_day: 4 }], ctx()),
    RotationError);
  const r = rotationFairnessReport(HOUSE,
    ctx({ shown_total: { "house-alpha": 2, "house-beta": 1 } }));
  assert.equal(r.spread, 2); assert.equal(r.share_bps["house-alpha"], 6666);
  assert.equal(r.impressions_guaranteed, false);
  assert.equal(eligibleRotationAds(HOUSE, ctx()).length, 3);
});

const grant = (kw = {}) => ({ grant_id: "g1", provider: "vendor-a",
  face_cents: 100000, remaining_cents: 40000, received_on: "2026-01-01",
  expires_on: "2027-12-23", ...kw });
const payload = (kw = {}) => ({ today: "2026-12-23", grants: [grant()], ...kw });
test("credits wiring happy, unknown, mixed fail-closed spendable", () => {
  const r = checkCreditsExpiryWiring(payload());
  assert.equal(r.ok, true); assert.equal(r.spendable_cents, 40000);
  assert.equal(r.spend_authorized, false);
  const unknown = checkCreditsExpiryWiring(
    payload({ grants: [grant({ expires_on: null })] }));
  assert.equal(unknown.ok, true); assert.equal(unknown.spendable_cents, 0);
  assert.equal(unknown.alerts[0]!.level, "UNKNOWN_DATA");
  const mixed = checkCreditsExpiryWiring(payload({ grants: [
    grant({ grant_id: "live" }),
    grant({ grant_id: "soon", expires_on: "2026-12-30",
      remaining_cents: 1000 }),
    grant({ grant_id: "gone", expires_on: "2026-12-01",
      remaining_cents: 2000 }),
    grant({ grant_id: "mystery", expires_on: null, remaining_cents: 3000 }),
  ] }));
  assert.equal(mixed.spendable_cents, 41000);
  assert.deepEqual(mixed.alerts.map((a) => a.grantId),
    ["mystery", "gone", "soon"]);
});
test("credits wiring invalid input and drift fail closed", () => {
  for (const p of [[grant()], { grants: [grant()] }, payload({ today: null }),
    payload({ note: "hi" }), payload({ email: "a@example.com" }),
    payload({ grants: [grant({ remaining_cents: true })] }),
    payload({ grants: [grant(), grant()] }),
    payload({ seen_keys: ["a@example.com"] }),
    payload({ expected_summary: { spendable_cents: 40000 } })]) {
    const r = checkCreditsExpiryWiring(p);
    assert.equal(r.ok, false); assert.equal(r.spendable_cents, 0);
    assert.equal(r.summary, null);
  }
  const good = checkCreditsExpiryWiring(payload()).summary;
  assert.equal(checkCreditsExpiryWiring(
    payload({ expected_summary: good })).ok, true);
  assert.equal(checkCreditsExpiryWiring(payload({
    expected_summary: { ...good, spendable_cents: 999999 } })).ok, false);
  const grants = [parseGrant(grant({ grant_id: "soon",
    expires_on: "2026-12-30", remaining_cents: 1000 }))];
  const { alerts, summary } = scanGrants(grants, "2026-12-23");
  const wiringSummary = { grants: 1,
    spendable_cents: summary.spendableCents,
    expiring_7d_cents: summary.expiring7dCents,
    expiring_30d_cents: summary.expiring30dCents,
    expiring_90d_cents: summary.expiring90dCents,
    expired_unspent_cents: summary.expiredUnspentCents,
    unknown_data_cents: summary.unknownDataCents };
  assert.deepEqual(validateWiringOutput(alerts, wiringSummary, grants,
    "2026-12-23"), []);
  assert.notEqual(validateWiringOutput(alerts,
    { ...wiringSummary, spendable_cents: 4000 }, grants,
    "2026-12-23").length, 0);
  const key = checkCreditsExpiryWiring(payload({
    grants: [grant({ expires_on: "2026-12-30" })] })).alerts[0]!.key;
  const seen = checkCreditsExpiryWiring(payload({
    grants: [grant({ expires_on: "2026-12-30" })], seen_keys: [key] }));
  assert.deepEqual(seen.alerts, []); assert.equal(seen.spendable_cents, 40000);
});
