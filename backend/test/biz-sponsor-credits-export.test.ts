// BIZ sponsor47/credits46/export35 selective port tests.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildOpenBooksExport, CreditsRollover, CreditsRolloverError,
  OpenBooksExportError, SponsorConfigError, SponsorConfigRegistry,
  validateSponsorConfig,
} from "../src/biz-sponsor-credits-export.ts";

const sponsor = (over: Record<string, unknown> = {}) => ({
  sponsor_ref: "sponsor-a", status: "received_cleared",
  flat_cents: 5000, received_cents: 5000, start_day: 10,
  end_day: 17, copy: "Acme tools for Godot devs",
  surface: "cli_footer", targeting: "contextual", max_per_day: 3,
  opt_in_required: true, static_copy: true, ...over,
});

test("sponsor: received flat week registers and renders labelled", () => {
  const reg = new SponsorConfigRegistry();
  assert.equal(reg.register(sponsor()).reason,
    "config_registered_received");
  const line = reg.lineForDay(12, true);
  assert.equal(line.rendered_line,
    "Sponsored: Acme tools for Godot devs");
  assert.equal(line.pool_cents, 0);
  assert.equal(reg.lineForDay(12, false).reason, "opt_in_off_silent");
  assert.equal(reg.lineForDay(17, true).reason,
    "no_received_sponsor_silent");
});

test("sponsor: pending inert, refunded disabled, overlap denied", () => {
  const reg = new SponsorConfigRegistry();
  assert.equal(reg.register(sponsor({
    sponsor_ref: "sponsor-p", status: "pending",
    received_cents: 0 })).reason, "config_inert_not_received");
  assert.equal(reg.lineForDay(12, true).allowed, false);
  reg.register(sponsor());
  const overlap = reg.register(sponsor({
    sponsor_ref: "sponsor-b", start_day: 15, end_day: 22 }));
  assert.equal(overlap.allowed, false);
  assert.equal(overlap.reason, "max_one_sponsor_overlap_denied");
  assert.equal(reg.register(sponsor()).reason, "config_replay_noop");
  assert.equal(reg.register(sponsor({ copy: "Other copy" })).reason,
    "config_id_conflict");
  const reg2 = new SponsorConfigRegistry();
  assert.equal(reg2.register(sponsor({ status: "refunded" })).reason,
    "config_disabled_not_received");
});

test("sponsor: metric pricing, copy abuse, surfaces reject", () => {
  for (const bad of [
    sponsor({ cpm: 100 }), sponsor({ flat_cents: 4999 }),
    sponsor({ end_day: 18 }), sponsor({ copy: "see acme.com" }),
    sponsor({ copy: "Sponsored: hi" }),
    sponsor({ copy: "x".repeat(121) }),
    sponsor({ surface: "code" }), sponsor({ targeting: "personal" }),
    sponsor({ max_per_day: 4 }), sponsor({ opt_in_required: false }),
    sponsor({ email: "a@b.c" }),
  ]) assert.throws(() => validateSponsorConfig(bad),
    SponsorConfigError);
});

const grant = (over: Record<string, unknown> = {}) => ({
  grant_ref: "grant-a", provider_ref: "deepseek",
  status: "received_cleared", face_cents: 700, daily_cents: 100,
  received_day: 0, expiry_day: 30, ...over,
});

test("credits: tranches, vendor lock, rollover expiry", () => {
  const c = new CreditsRollover();
  assert.equal(c.addGrant(grant()).reason, "grant_registered_received");
  assert.equal(c.availableCents("deepseek", 0), 100);
  assert.equal(c.availableCents("deepseek", 6), 700);
  assert.equal(c.availableCents("openai", 6), 0);
  // Day-0 tranche rolls over at most 7 days.
  assert.equal(c.availableCents("deepseek", 7), 700);
  assert.equal(c.availableCents("deepseek", 8), 600);
});

test("credits: pending/unknown expiry/funding fail closed", () => {
  const c = new CreditsRollover();
  assert.equal(c.addGrant(grant({ status: "pending" })).reason,
    "grant_inert_not_received");
  assert.equal(c.availableCents("deepseek", 0), 0);
  const c2 = new CreditsRollover();
  assert.equal(c2.addGrant(grant({ expiry_day: null })).reason,
    "grant_unspendable_unknown_expiry");
  assert.equal(c2.availableCents("deepseek", 0), 0);
  const c3 = new CreditsRollover();
  c3.addGrant(grant());
  c3.fundingKnown = false;
  assert.equal(c3.availableCents("deepseek", 0), 0);
  assert.equal(c3.reserve({ reservation_ref: "r-1", day: 0,
    cents: 50, provider_ref: "deepseek" }).reason,
    "funding_unknown_fail_closed");
});

test("credits: reserve/settle cap, unknown actual, revoke", () => {
  const c = new CreditsRollover();
  c.addGrant(grant());
  assert.equal(c.reserve({ reservation_ref: "r-1", day: 0,
    cents: 150, provider_ref: "deepseek" }).allowed, false);
  assert.equal(c.reserve({ reservation_ref: "r-1", day: 0,
    cents: 80, provider_ref: "deepseek" }).allowed, true);
  assert.equal(c.settle("r-1", null, 0).reason,
    "actual_unknown_hold_kept");
  const s = c.settle("r-1", 120, 0);
  assert.equal(s.reason, "settled_capped_overrun_flagged");
  assert.equal(s.cents, 80);
  assert.equal(s.excess_charged_cents, 0);
  assert.equal(c.availableCents("deepseek", 0), 20);
  c.reserve({ reservation_ref: "r-2", day: 1, cents: 50,
    provider_ref: "deepseek" });
  assert.equal(c.settle("r-2", 10, 3).reason, "hold_expired_released");
  c.revoke("grant-a");
  assert.equal(c.availableCents("deepseek", 1), 0);
  assert.throws(() => c.addGrant(grant({ cash: 1 })),
    CreditsRolloverError);
});

const month = (over: Record<string, unknown> = {}) => ({
  month: "2026-12", revenue_known: true, sponsor_weeks_received: 2,
  gross_received_cents: 10000, refunded_cents: 0,
  earned_cents: 10000, unearned_cents: 0, reserve_cents: 2000,
  usage_spent_cents: 3000, pool_budget_cents: 5000,
  operating_cost_cents: 500, out_of_pocket_cents: 500, ...over,
});

test("export: deterministic csv/json with hash manifest", () => {
  const jan = month({ month: "2027-01" });
  const a = buildOpenBooksExport([month(), jan]);
  const b = buildOpenBooksExport([month(), jan]);
  assert.equal(a.csv, b.csv);
  assert.equal(a.csv_sha256, b.csv_sha256);
  assert.equal(a.totals.pool_budget_cents, 10000);
  assert.equal(a.has_gap, false);
  assert.ok(a.csv.includes("total,,4,20000"));
  assert.equal(a.published, false);
});

test("export: gaps withhold pool total, money re-derived", () => {
  const unknown = month({ month: "2027-01", revenue_known: false,
    sponsor_weeks_received: 0, gross_received_cents: 0,
    earned_cents: 0, reserve_cents: 0, usage_spent_cents: 0,
    pool_budget_cents: 0 });
  const out = buildOpenBooksExport([month(), unknown]);
  assert.equal(out.has_gap, true);
  assert.equal(out.totals.pool_budget_cents, 0);
  assert.equal(out.pool_total_withheld, true);
  const missing = buildOpenBooksExport(
    [month(), month({ month: "2027-02" })]);
  assert.equal(missing.has_gap, true);
  for (const bad of [
    [month({ gross_received_cents: 9999 })],
    [month({ reserve_cents: 1999, pool_budget_cents: 5001 })],
    [month({ pool_budget_cents: 4999 })],
    [month({ out_of_pocket_cents: 1001,
      operating_cost_cents: 2000 })],
    [month(), month()],
    [month({ month: "2027-01" }), month()],
    [month({ sponsor: "acme" })],
  ]) assert.throws(() => buildOpenBooksExport(bad),
    OpenBooksExportError);
});
