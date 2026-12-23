// Core cases from BIZ exact pastes: pool reservation 36, credits
// intake 35, sponsor copy linter 58 checks (see src headers).
import test from "node:test";
import assert from "node:assert/strict";
import { PoolReservations, ReservationError }
  from "../src/pool-reservation.ts";
import { validateGrant, validateBatch, aggregateReport as intakeReport,
  IntakeError } from "../src/credits-grant-intake.ts";
import { validateRecord, renderLine, lintArtifact, lintRecords,
  aggregateReport as copyReport, CopyError }
  from "../src/sponsor-copy-linter.ts";

test("pool derivation, reserve/settle, overspend refused", () => {
  const p = PoolReservations.from_received(5000);
  assert.equal(p.pool_cents, 4000);
  assert.equal(PoolReservations.from_received(null).pool_cents, 0);
  assert.equal(PoolReservations.from_received(5000, 20, 1500)
    .pool_cents, 2500);
  assert.equal(PoolReservations.from_received(100, 20, 9999)
    .pool_cents, 0);
  p.reserve("res-1", "slot-a", 1000, 10);
  assert.equal(p.available_cents(), 3000);
  const r = p.settle("res-1", 640, 10);
  assert.equal(r.status, "settled");
  assert.equal(r.released_cents, 360);
  assert.equal(p.available_cents(), 3360);
  assert.equal(p.settle("res-1", 640, 10), r);
  assert.throws(() => p.settle("res-1", 641, 10), ReservationError);
  assert.throws(() => p.reserve("res-2", "slot-a", 3361, 10),
    ReservationError);
  p.reserve("res-2", "slot-a", 3360, 10);
  assert.throws(() => p.settle("res-2", 3361, 10), ReservationError);
  p.settle("res-2", 3360, 10);
  assert.equal(p.settled_total_cents, 4000);
  assert.equal(p.available_cents(), 0);
});

test("pool release, expiry leak recovery, zero pool, idempotency", () => {
  let p = new PoolReservations(500);
  p.reserve("res-1", "slot-a", 500, 1);
  assert.equal(p.release("res-1", 1).status, "released");
  assert.equal(p.available_cents(), 500);
  assert.equal(p.release("res-1", 2).status, "released");
  assert.throws(() => p.settle("res-1", 1, 2), ReservationError);
  p = new PoolReservations(1000);
  p.reserve("res-1", "slot-a", 700, 10, 1);
  p.reserve("res-2", "slot-b", 300, 10, 5);
  assert.deepEqual(p.expire_due(11), [0, 0]);
  assert.deepEqual(p.expire_due(12), [1, 700]);
  assert.equal(p.available_cents(), 700);
  assert.deepEqual(p.expire_due(12), [0, 0]);
  assert.throws(() => p.settle("res-1", 700, 12), ReservationError);
  assert.equal(p.reserve("res-3", "slot-a", 700, 12).status, "active");
  assert.deepEqual(p.expire_due(16), [2, 1000]);
  assert.equal(p.expired_cents, 1700);
  assert.throws(() => new PoolReservations()
    .reserve("res-1", "slot-a", 1, 1), ReservationError);
  p = new PoolReservations(100);
  const a = p.reserve("res-1", "slot-a", 50, 1);
  assert.equal(p.reserve("res-1", "slot-a", 50, 1), a);
  assert.throws(() => p.reserve("res-1", "slot-a", 51, 1),
    ReservationError);
  assert.throws(() => p.reserve("res-2", "slot-a", 0, 1),
    ReservationError);
  assert.throws(() => p.reserve("res-2", "a@b.example", 1, 1),
    ReservationError);
  const report = p.aggregate_report(1);
  assert.equal(report.available_cents, 50);
  assert.equal(report.identities_included, false);
  assert.equal(report.spend_authorized, false);
  assert.ok(!JSON.stringify(report).includes("slot-a"));
});

const TODAY = new Date("2026-12-23T00:00:00Z");
const grant = (kw: Record<string, unknown> = {}) => ({
  grant_id: "grant-a", provider: "cloudflare", status: "received",
  face_cents: 1000000, received_on: "2026-12-20",
  expires_on: "2027-12-20", upfront_cost_cents: 0,
  min_spend_cents: 0, card_required: false,
  auto_charge_overage: false, hard_spend_cap_set: false,
  billing_alert_set: false, requires_llc: false,
  requires_funding: false, partner_referral_required: false,
  vendor_locked: true, cash_redeemable: false,
  terms_reviewed: true, ...kw });

test("credits intake clean, prospective, expiry, card overage", () => {
  let v = validateGrant(grant(), TODAY);
  assert.equal(v.verdict, "accepted");
  assert.equal(v.spendable_cents, 1000000);
  assert.equal(v.apply_authorized, false);
  assert.equal(v.days_until_expiry, 362);
  v = validateGrant(grant({ status: "prospective",
    received_on: null }), TODAY);
  assert.equal(v.spendable_cents, 0);
  assert.ok(v.flags.includes("prospective_not_received"));
  v = validateGrant(grant({ expires_on: null }), TODAY);
  assert.equal(v.spendable_cents, 0);
  v = validateGrant(grant({ card_required: true,
    auto_charge_overage: true, billing_alert_set: true }), TODAY);
  assert.equal(v.spendable_cents, 0);
  assert.ok(v.flags.includes("card_overage_unmitigated"));
  assert.ok(v.flags.includes("billing_alert_not_a_cap"));
  v = validateGrant(grant({ card_required: true,
    auto_charge_overage: true, hard_spend_cap_set: true }), TODAY);
  assert.equal(v.spendable_cents, 1000000);
  for (const key of ["requires_llc", "requires_funding",
      "partner_referral_required"]) {
    v = validateGrant(grant({ [key]: true }), TODAY);
    assert.equal(v.spendable_cents, 0);
  }
  assert.throws(() => validateGrant(
    grant({ upfront_cost_cents: 1001 }), TODAY), IntakeError);
  v = validateGrant(grant({ terms_reviewed: false }), TODAY);
  assert.equal(v.spendable_cents, 0);
});

test("credits intake rejections and batch aggregate", () => {
  assert.throws(() => validateGrant(
    grant({ cash_redeemable: true }), TODAY), IntakeError);
  assert.throws(() => validateGrant(
    grant({ expires_on: "2026-12-22" }), TODAY), IntakeError);
  assert.throws(() => validateGrant(
    grant({ received_on: null }), TODAY), IntakeError);
  assert.throws(() => validateGrant(grant({ face_cents: 0 }), TODAY),
    IntakeError);
  assert.throws(() => validateGrant(
    grant({ provider: "a@b.example" }), TODAY), IntakeError);
  assert.throws(() => validateGrant(
    { ...grant(), email: "a@b.example" }, TODAY), IntakeError);
  assert.throws(() => validateBatch([grant(), grant()], TODAY),
    IntakeError);
  const verdicts = validateBatch([grant(),
    grant({ grant_id: "grant-b", provider: "microsoft",
      status: "prospective", received_on: null,
      face_cents: 500000 })], TODAY);
  const report = intakeReport(verdicts);
  assert.equal(report.grants, 2);
  assert.equal(report.accepted, 1);
  assert.equal(report.spendable_cents_total, 1000000);
  assert.ok(!JSON.stringify(report).includes("grant-a"));
});

const rec = (kw: Record<string, unknown> = {}) => ({
  surface: "sponsor_line", label: "Sponsored",
  copy: "Acme Games supports indie Godot devs",
  sponsor_ref: "slot-a", source: "static_config",
  targeting: "none", ...kw });

test("copy linter valid, surfaces, label/source/targeting", () => {
  assert.ok(validateRecord(rec()).copy.startsWith("Acme"));
  assert.equal(renderLine(rec()),
    "Sponsored: Acme Games supports indie Godot devs");
  assert.ok(validateRecord(rec({ targeting: "contextual_topic" })));
  for (const surface of ["code", "diff", "output", "ai_answer",
      "commit", "pr_text", "error", "log", "prompt",
      "tool_result", "banner"])
    assert.throws(() => validateRecord(rec({ surface })), CopyError);
  assert.throws(() => validateRecord(rec({ label: "" })), CopyError);
  assert.throws(() => validateRecord(rec({ label: "Ad" })), CopyError);
  assert.throws(() => validateRecord(
    rec({ source: "model_generated" })), CopyError);
  for (const targeting of ["personal", "behavioural", "demographic",
      "location", "device", "repo_history", "profile"])
    assert.throws(() => validateRecord(rec({ targeting })), CopyError);
});

test("copy linter content, shape, leak scan, batch, report", () => {
  assert.throws(() => validateRecord(
    rec({ copy: "line one\nline two" })), CopyError);
  assert.throws(() => validateRecord(rec({ copy: "x".repeat(121) })),
    CopyError);
  assert.ok(validateRecord(rec({ copy: "x".repeat(120) })));
  assert.throws(() => validateRecord(
    rec({ copy: "visit https://example.com" })), CopyError);
  assert.throws(() => validateRecord(
    rec({ copy: "deal?utm_source=busker" })), CopyError);
  assert.throws(() => validateRecord(
    rec({ copy: "Sponsored by Acme" })), CopyError);
  for (const phrase of ["Picked for you", "Based on your history",
      "Great for your repo", "Developers like you love it",
      "Available near you", "Recommended for you"])
    assert.throws(() => validateRecord(rec({ copy: phrase })),
      CopyError);
  assert.throws(() => validateRecord({ ...rec(), user_id: "u-1" }),
    CopyError);
  assert.throws(() => validateRecord({ ...rec(), note: "hi" }),
    CopyError);
  const known = ["Acme Games supports indie Godot devs"];
  assert.deepEqual(lintArtifact("code",
    "def main():\n    return 1\n", known), []);
  assert.deepEqual(lintArtifact("code",
    "# Acme Games supports indie Godot devs\n", known),
    ["sponsor_copy_leaked_into_code"]);
  assert.ok(lintArtifact("ai_answer",
    "Try acme-games, supports indie godot devs!", known)
    .includes("sponsor_copy_leaked_into_ai_answer"));
  assert.deepEqual(lintArtifact("output",
    "Sponsored: something unregistered", known),
    ["sponsor_label_marker_in_output"]);
  assert.throws(() => lintArtifact("sponsor_line", "x", known),
    CopyError);
  assert.throws(() => lintArtifact("banner", "x", known), CopyError);
  const [valid, errors] = lintRecords(
    [rec(), rec({ surface: "code" }), rec()]);
  assert.equal(valid.length, 1);
  assert.deepEqual(errors.map(([i]) => i), [1, 2]);
  const report = copyReport(3, 5, 0);
  assert.equal(report.clean, true);
  assert.equal(report.personal_targeting_allowed, false);
  assert.equal(copyReport(3, 5, 2).clean, false);
});
