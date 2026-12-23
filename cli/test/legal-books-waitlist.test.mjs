// Open Books export gate + waitlist consent gate. Repo-native
// tests for nordicnode008@gmail.com's 2026-12-23 reports (export
// 8,204 B sha256 8a2a4676..., ok21; waitlist 4,644 B sha256
// 669448d2..., ok16). Exact pastes never arrived HAL-side.

import assert from "node:assert/strict";
import test from "node:test";

import {
  OPEN_BOOKS_EXPORT_KIND,
  validateOpenBooksExport,
} from "../src/busker/open-books-export.mjs";
import {
  assessWaitlistJoin,
  transitionWaitlist,
  waitlistMailable,
  WAITLIST_PENDING_TTL_MS,
} from "../src/busker/waitlist.mjs";

function sampleExport(overrides = {}) {
  return {
    kind: OPEN_BOOKS_EXPORT_KIND, version: 1, month: "2026-12",
    as_of: "2027-01-05", currency: "USD",
    cash_received_net_micros: 5_000_000, credits_granted_micros: 2_000_000,
    credits_expired_micros: 500_000, inference_cost_micros: 3_000_000,
    hosting_domain_tools_micros: 1_000_000,
    fees_refunds_clawbacks_micros: 250_000, out_of_pocket_micros: 0,
    reserve_held_micros: 1_000_000, reserve_released_micros: 400_000,
    net_month_micros: 2_250_000, revenue_micros: 5_000_000,
    house_served: 100, house_viewable: 80, house_clicked: 5,
    reconciled: true, variance_micros: 0, zero_activity: false,
    ...overrides,
  };
}

test("valid export is internal-only without recorded approval", () => {
  const r = validateOpenBooksExport(sampleExport());
  assert.equal(r.ok, true);
  assert.equal(r.publishable, false);
  assert.equal(Object.isFrozen(r.record), true);
});

test("publication requires strict true approval", () => {
  assert.equal(validateOpenBooksExport(sampleExport(),
    { publicationApproved: true }).publishable, true);
  assert.equal(validateOpenBooksExport(sampleExport(),
    { publicationApproved: "true" }).publishable, false);
});

test("unknown identity fields refuse the whole export", () => {
  for (const extra of [
    { sponsor_name: "Acme" }, { counterparty: "x" }, { note: "hi" },
    { account_id: "a1" }, { email: "a@b.example" },
  ]) {
    assert.equal(validateOpenBooksExport(
      { ...sampleExport(), ...extra }).ok, false);
  }
});

test("missing fields, junk, throwing getters fail closed", () => {
  const missing = sampleExport(); delete missing.revenue_micros;
  assert.equal(validateOpenBooksExport(missing).ok, false);
  assert.equal(validateOpenBooksExport(null).ok, false);
  assert.equal(validateOpenBooksExport([]).ok, false);
  const evil = sampleExport();
  Object.defineProperty(evil, "month", { enumerable: true,
    get() { throw new Error("boom"); } });
  assert.equal(validateOpenBooksExport(evil).ok, false);
});

test("unreconciled or variance exports nothing", () => {
  assert.equal(validateOpenBooksExport(
    sampleExport({ reconciled: false })).reason, "not_reconciled");
  assert.equal(validateOpenBooksExport(
    sampleExport({ variance_micros: 1 })).reason, "variance_nonzero");
});

test("revenue must be cash net; credits/house are not revenue", () => {
  assert.equal(validateOpenBooksExport(sampleExport({
    revenue_micros: 7_000_000 })).reason, "revenue_not_cash_net");
});

test("spend cannot exceed received plus credits plus capped pocket", () => {
  assert.equal(validateOpenBooksExport(sampleExport({
    inference_cost_micros: 9_000_000,
    net_month_micros: -3_750_000 })).reason, "spend_exceeds_received");
});

test("out-of-pocket cap is $10/month in micros", () => {
  assert.equal(validateOpenBooksExport(sampleExport({
    out_of_pocket_micros: 10_000_001 })).reason,
    "out_of_pocket_cap_breached");
});

test("net, funnel, credits and reserve arithmetic must agree", () => {
  assert.equal(validateOpenBooksExport(sampleExport({
    net_month_micros: 1 })).reason, "net_mismatch");
  assert.equal(validateOpenBooksExport(sampleExport({
    house_clicked: 81 })).reason, "house_funnel_invalid");
  assert.equal(validateOpenBooksExport(sampleExport({
    credits_expired_micros: 2_000_001 })).reason,
    "credits_expired_exceeds_granted");
  assert.equal(validateOpenBooksExport(sampleExport({
    reserve_released_micros: 1_000_001 })).reason,
    "reserve_released_exceeds_held");
});

test("floats, bad months/dates and zero-activity lies refuse", () => {
  assert.equal(validateOpenBooksExport(sampleExport({
    inference_cost_micros: 1.5 })).ok, false);
  assert.equal(validateOpenBooksExport(sampleExport({
    month: "2026-13" })).ok, false);
  assert.equal(validateOpenBooksExport(sampleExport({
    as_of: "2026-02-30" })).ok, false);
  assert.equal(validateOpenBooksExport(sampleExport({
    zero_activity: true })).reason, "zero_activity_mismatch");
});

const JOIN = {
  signupsOpen: true, paused: false, email: "person@example.com",
  consent: true, purpose: "launch_updates", ageAttested: true,
};

test("valid join is pending double opt-in, address never echoed", () => {
  const r = assessWaitlistJoin(JOIN);
  assert.equal(r.ok, true);
  assert.equal(r.state, "pending");
  assert.equal(r.doubleOptInRequired, true);
  assert.equal(r.shareWithSponsorsOrAdvertisers, false);
  assert.equal(JSON.stringify(r).includes("person@example.com"), false);
});

test("closed or paused signups collect nothing; junk never opens", () => {
  assert.equal(assessWaitlistJoin(
    { ...JOIN, signupsOpen: false }).reason, "signups_closed");
  assert.equal(assessWaitlistJoin(
    { ...JOIN, signupsOpen: "true" }).reason, "signups_closed");
  assert.equal(assessWaitlistJoin(
    { ...JOIN, paused: true }).reason, "paused");
  assert.equal(assessWaitlistJoin(
    { ...JOIN, paused: undefined }).reason, "paused");
});

test("consent must be explicit, single-purpose, unbundled", () => {
  assert.equal(assessWaitlistJoin(
    { ...JOIN, consent: false }).reason, "consent_missing");
  assert.equal(assessWaitlistJoin(
    { ...JOIN, purpose: "marketing" }).reason, "purpose_not_allowed");
  assert.equal(assessWaitlistJoin(
    { ...JOIN, marketingConsent: true }).reason,
    "bundled_marketing_consent");
  assert.equal(assessWaitlistJoin(
    { ...JOIN, ageAttested: false }).reason, "age_not_attested");
});

test("bad addresses and throwing getters fail closed", () => {
  for (const email of ["", "nope", "a@b", "a b@c.example", "a@@c.example"]) {
    assert.equal(assessWaitlistJoin({ ...JOIN, email }).ok, false);
  }
  const evil = { ...JOIN };
  Object.defineProperty(evil, "consent", { enumerable: true,
    get() { throw new Error("boom"); } });
  assert.equal(assessWaitlistJoin(evil).ok, false);
});

test("confirm needs pending, unexpired, well-formed token", () => {
  const base = { state: "pending", action: "confirm",
    token: "a".repeat(32), createdAtMs: 1_000, nowMs: 2_000 };
  assert.deepEqual(transitionWaitlist(base),
    { ok: true, state: "confirmed" });
  assert.equal(transitionWaitlist(
    { ...base, token: "short" }).reason, "token_invalid");
  assert.equal(transitionWaitlist({ ...base,
    nowMs: 1_000 + WAITLIST_PENDING_TTL_MS + 1 }).reason, "pending_expired");
  assert.equal(transitionWaitlist(
    { ...base, state: "confirmed" }).reason, "not_pending");
});

test("withdrawal always wins and is terminal; expiry deletes", () => {
  for (const state of ["pending", "confirmed", "expired", "withdrawn"]) {
    assert.deepEqual(transitionWaitlist({ state, action: "withdraw",
      createdAtMs: 1_000, nowMs: 2_000 }),
      { ok: true, state: "withdrawn", deleteEntry: true });
  }
  assert.equal(transitionWaitlist({ state: "withdrawn", action: "confirm",
    token: "a".repeat(32), createdAtMs: 1_000, nowMs: 2_000 }).reason,
    "withdrawn_terminal");
  assert.deepEqual(transitionWaitlist({ state: "pending", action: "expire",
    createdAtMs: 1_000, nowMs: 1_000 + WAITLIST_PENDING_TTL_MS + 1 }),
    { ok: true, state: "expired", deleteEntry: true });
});

test("only confirmed entries inside retention are mailable", () => {
  const day = 24 * 60 * 60 * 1000;
  assert.equal(waitlistMailable({ state: "confirmed",
    confirmedAtMs: 0, nowMs: 364 * day }), true);
  assert.equal(waitlistMailable({ state: "confirmed",
    confirmedAtMs: 0, nowMs: 366 * day }), false);
  assert.equal(waitlistMailable({ state: "pending",
    confirmedAtMs: 0, nowMs: 0 }), false);
  assert.equal(waitlistMailable(null), false);
});
