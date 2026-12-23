// Core cases from BIZ exact pastes: OpenBooks page data 29,
// waitlist fairness audit 29, credits spend-down 31 checks
// (see src headers for bytes/sha256).
import test from "node:test";
import assert from "node:assert/strict";
import { buildPageData, renderJson, PageDataError }
  from "../src/open-books-page-data.ts";
import { audit, aggregateReport as waitlistReport, AuditError }
  from "../src/waitlist-fairness-audit.ts";
import { spendDownOrder, planSpend,
  aggregateReport as spendReport, SpendDownError }
  from "../src/credits-spend-down.ts";


interface Page { pool: { balance_cents: number; funded: boolean };
  sponsors: { pricing: string; names_included: boolean };
  month: { within_cap: boolean };
  credit_providers: { provider: string; expiry_known: boolean }[];
  credits_face_cents_total: number; publish_authorized: boolean;
  credits_are_cash: boolean; revenue_cents: number;
  revenue_data_missing: boolean; }
interface AuditR { fair: boolean;
  violations: { kind: string; victim_request_id: string | null }[]; }
interface WaitReport { violations: number;
  max_sponsors_per_week: number; }
interface Order { order: { grant_id: string;
    days_until_expiry: number }[];
  excluded: { reason: string }[]; eligible_cents_total: number;
  spend_authorized: boolean; }
interface Plan { allocations: { grant_id: string;
    allocate_cents: number }[]; fully_covered: boolean;
  shortfall_cents: number; other_provider_credits_used: boolean;
  shortfall_filled_from_card_or_cash: boolean; }
interface SpendReport { grants: number; eligible: number;
  exclusion_reasons: Record<string, number>; }

const base = (kw: Record<string, unknown> = {}) => ({
  as_of: "2026-12-23", revenue_cents: 0, cost_cents: 0,
  reserve_cents: 0, pool_allocation_cents: 0, pool_spend_cents: 0,
  month_net_cents: 0, sponsor_weeks_sold: 0,
  sponsor_weeks_delivered: 0, active_sponsor: false, providers: [],
  ...kw });

test("openbooks zero page, sponsor week, missing revenue", () => {
  const zero = buildPageData(base()) as unknown as Page;
  assert.equal(zero.pool.balance_cents, 0);
  assert.equal(zero.pool.funded, false);
  assert.equal(zero.publish_authorized, false);
  assert.equal(zero.credits_are_cash, false);
  const page = buildPageData(base({ revenue_cents: 5000,
    reserve_cents: 1000, pool_allocation_cents: 4000,
    month_net_cents: 5000, sponsor_weeks_sold: 1,
    active_sponsor: true })) as unknown as Page;
  assert.equal(page.pool.balance_cents, 4000);
  assert.equal(page.sponsors.pricing,
    "flat_community_support_not_cpm");
  assert.equal(page.sponsors.names_included, false);
  const missing = buildPageData(base({ revenue_cents: null })) as unknown as Page;
  assert.equal(missing.revenue_cents, 0);
  assert.equal(missing.revenue_data_missing, true);
  assert.throws(() => buildPageData(base({ revenue_cents: null,
    pool_allocation_cents: 1, pool_spend_cents: 1 })), PageDataError);
});

test("openbooks zero-loss and shape violations reject whole build", () => {
  assert.throws(() => buildPageData(base({ cost_cents: 1 })),
    PageDataError);
  assert.throws(() => buildPageData(base({ revenue_cents: 5000,
    pool_allocation_cents: 100, pool_spend_cents: 101 })),
    PageDataError);
  assert.throws(() => buildPageData(base({ month_net_cents: -1001 })),
    PageDataError);
  assert.equal((buildPageData(base({ month_net_cents: -1000 })) as unknown as Page)
    .month.within_cap, true);
  assert.throws(() => buildPageData(
    base({ sponsor_weeks_delivered: 1 })), PageDataError);
  assert.throws(() => buildPageData(base({ active_sponsor: true })),
    PageDataError);
  assert.throws(() => buildPageData(
    { ...base(), email: "a@b.example" }), PageDataError);
  assert.throws(() => buildPageData(
    { ...base(), pool_balance_cents: 999 }), PageDataError);
  assert.throws(() => buildPageData(base({ revenue_cents: true })),
    PageDataError);
  assert.throws(() => buildPageData(base({ revenue_cents: 1.5 })),
    PageDataError);
  assert.throws(() => buildPageData(base({ as_of: "2026-02-30" })),
    PageDataError);
});

test("openbooks providers sorted, memo totals, deterministic json", () => {
  const providers = [
    { provider: "microsoft", grants: 1, face_cents: 500000,
      spendable_cents: 0, soonest_expiry: null },
    { provider: "cloudflare", grants: 1, face_cents: 1000000,
      spendable_cents: 1000000, soonest_expiry: "2027-12-20" }];
  const page = buildPageData(base({ providers })) as unknown as Page;
  assert.deepEqual(page.credit_providers.map((p) => p.provider),
    ["cloudflare", "microsoft"]);
  assert.equal(page.credits_face_cents_total, 1500000);
  assert.equal(page.credit_providers[1]!.expiry_known, false);
  assert.throws(() => buildPageData(base({ providers: [
    { ...providers[0], spendable_cents: 500001 }] })), PageDataError);
  assert.throws(() => buildPageData(base({ providers: [
    { ...providers[1], soonest_expiry: "2026-12-22" }] })),
    PageDataError);
  assert.throws(() => buildPageData(base(
    { providers: [...providers, providers[0]] })), PageDataError);
  const text = renderJson(base({ providers }));
  assert.equal(text, renderJson(base(
    { providers: [...providers].reverse() })));
  assert.ok(text.endsWith("\n") && !text.includes("@"));
});

const rec = (rid: string, seq: number,
  kw: Record<string, unknown> = {}) => ({
  request_id: rid, sponsor_ref: `slot-${rid}`, seq,
  desired_start_day: 100, payment_status: "received_cleared",
  amount_cents: 5000, outcome: "booked", booked_start_day: 100,
  roll_forward: false, sponsor_chose_roll: false, ...kw });
const kinds = (r: AuditR) => r.violations.map((v) => v.kind);

test("waitlist fair queue, fifo, unpaid, roll-forward", () => {
  let r = audit([rec("req-a", 1),
    rec("req-b", 2, { outcome: "waitlisted", booked_start_day: null }),
    rec("req-c", 0, { payment_status: "unpaid", amount_cents: 0,
      outcome: "waitlisted", booked_start_day: null })]) as unknown as AuditR;
  assert.equal(r.fair, true);
  r = audit([rec("req-a", 1,
      { outcome: "waitlisted", booked_start_day: null }),
    rec("req-b", 2)]) as unknown as AuditR;
  assert.deepEqual(kinds(r), ["fifo_violation"]);
  assert.equal(r.violations[0]!.victim_request_id, "req-a");
  r = audit([rec("req-a", 1, { desired_start_day: 100,
      booked_start_day: 114 }),
    rec("req-b", 2, { desired_start_day: 107,
      booked_start_day: 107 })]) as unknown as AuditR;
  assert.deepEqual(kinds(r), ["fifo_violation"]);
  r = audit([rec("req-a", 1,
      { outcome: "waitlisted", booked_start_day: null }),
    rec("req-b", 2, { payment_status: "unpaid", amount_cents: 0 })]) as unknown as AuditR;
  assert.ok(kinds(r).includes("unpaid_occupying_slot"));
  assert.ok(kinds(r).includes("unpaid_blocking_paid"));
  r = audit([rec("req-a", 1, { desired_start_day: 93,
      booked_start_day: 100, roll_forward: true,
      sponsor_chose_roll: true }),
    rec("req-b", 2, { desired_start_day: 107,
      outcome: "waitlisted", booked_start_day: null })]) as unknown as AuditR;
  assert.equal(r.fair, true);
  r = audit([rec("req-a", 1,
      { outcome: "waitlisted", booked_start_day: null }),
    rec("req-b", 2, { desired_start_day: 93, booked_start_day: 100,
      roll_forward: true, sponsor_chose_roll: true })]) as unknown as AuditR;
  assert.deepEqual(kinds(r), ["roll_forward_displacement"]);
  r = audit([rec("req-a", 1, { desired_start_day: 93,
    booked_start_day: 100, roll_forward: true })]) as unknown as AuditR;
  assert.deepEqual(kinds(r), ["roll_forward_without_choice"]);
});

test("waitlist overlap, inert, non-flat, validation, aggregate", () => {
  let r = audit([rec("req-a", 1),
    rec("req-b", 2, { desired_start_day: 103,
      booked_start_day: 103 })]) as unknown as AuditR;
  assert.ok(kinds(r).includes("overlap_double_book"));
  r = audit([rec("req-a", 1),
    rec("req-b", 2, { desired_start_day: 107,
      booked_start_day: 107 })]) as unknown as AuditR;
  assert.equal(r.fair, true);
  r = audit([rec("req-a", 1, { outcome: "cancelled",
      booked_start_day: null }), rec("req-b", 2),
    rec("req-c", 3, { payment_status: "unpaid", amount_cents: 0,
      outcome: "expired", booked_start_day: null })]) as unknown as AuditR;
  assert.equal(r.fair, true);
  r = audit([rec("req-a", 1, { amount_cents: 4999 })]) as unknown as AuditR;
  assert.deepEqual(kinds(r), ["non_flat_amount"]);
  assert.throws(() => audit([rec("req-a", 1), rec("req-a", 2,
    { desired_start_day: 107, booked_start_day: 107 })]), AuditError);
  assert.throws(() => audit([{ ...rec("req-a", 1), cpm: 100 }]),
    AuditError);
  assert.throws(() => audit([{ ...rec("req-a", 1),
    email: "a@b.example" }]), AuditError);
  const report = waitlistReport(audit([
    rec("req-a", 1, { outcome: "waitlisted", booked_start_day: null }),
    rec("req-b", 2)])) as unknown as WaitReport;
  assert.equal(report.violations, 1);
  assert.equal(report.max_sponsors_per_week, 1);
  assert.ok(!JSON.stringify(report).includes("req-a"));
});

const TODAY = "2026-12-23";
const grant = (kw: Record<string, unknown> = {}) => ({
  grant_id: "grant-a", provider: "cloudflare", status: "received",
  remaining_cents: 100000, expires_on: "2027-06-30",
  card_required: false, auto_charge_overage: false,
  hard_spend_cap_set: false, billing_alert_set: false,
  vendor_locked: true, terms_reviewed: true, ...kw });
const grants = [grant({ grant_id: "grant-c",
    expires_on: "2027-12-31" }),
  grant({ grant_id: "grant-b", expires_on: "2027-01-31" }),
  grant({ grant_id: "grant-a", expires_on: "2027-01-31" })];

test("spend-down soonest first, allocation, vendor-locked shortfall", () => {
  const order = spendDownOrder(grants, TODAY) as unknown as Order;
  assert.deepEqual(order.order.map((o) => o.grant_id),
    ["grant-a", "grant-b", "grant-c"]);
  assert.equal(order.order[0]!.days_until_expiry, 39);
  assert.equal(order.eligible_cents_total, 300000);
  assert.equal(order.spend_authorized, false);
  let plan = planSpend(grants, "cloudflare", 150000, TODAY) as unknown as Plan;
  assert.deepEqual(plan.allocations.map(
    (a) => [a.grant_id, a.allocate_cents]),
    [["grant-a", 100000], ["grant-b", 50000]]);
  assert.equal(plan.fully_covered, true);
  plan = planSpend([...grants, grant({ grant_id: "grant-m",
    provider: "microsoft", remaining_cents: 999999 })],
    "cloudflare", 400000, TODAY) as unknown as Plan;
  assert.equal(plan.shortfall_cents, 100000);
  assert.equal(plan.other_provider_credits_used, false);
  assert.equal(plan.shortfall_filled_from_card_or_cash, false);
});

test("spend-down exclusions fail closed, hard cap mitigates", () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ expires_on: null }, "expiry_unknown_fail_closed"],
    [{ card_required: true, auto_charge_overage: true,
      billing_alert_set: true }, "card_overage_unmitigated"],
    [{ status: "prospective" }, "prospective_not_received"],
    [{ expires_on: "2026-12-22" }, "expired"],
    [{ terms_reviewed: false }, "terms_not_reviewed"],
    [{ vendor_locked: false }, "not_vendor_locked_unverified"],
    [{ remaining_cents: 0 }, "exhausted"]];
  for (const [kw, reason] of cases) {
    const out = spendDownOrder([grant(kw)], TODAY) as unknown as Order;
    assert.deepEqual(out.order, []);
    assert.equal(out.excluded[0]!.reason, reason);
  }
  assert.equal((spendDownOrder([grant({ card_required: true,
    auto_charge_overage: true, hard_spend_cap_set: true })],
    TODAY) as unknown as Order).order.length, 1);
  assert.equal((spendDownOrder(
    [grant({ expires_on: "2026-12-23" })], TODAY) as unknown as Order)
    .order[0]!.days_until_expiry, 0);
  const mixed = [grant({ grant_id: "grant-x", expires_on: null,
      remaining_cents: 999999 }),
    grant({ grant_id: "grant-y", expires_on: "2027-01-15",
      remaining_cents: 5000 })];
  const plan = planSpend(mixed, "cloudflare", 5000, TODAY) as unknown as Plan;
  assert.deepEqual(plan.allocations.map((a) => a.grant_id),
    ["grant-y"]);
  const report = spendReport([...mixed, ...grants], TODAY) as unknown as SpendReport;
  assert.equal(report.grants, 5);
  assert.equal(report.eligible, 4);
  assert.deepEqual(report.exclusion_reasons,
    { expiry_unknown_fail_closed: 1 });
  assert.ok(!JSON.stringify(report).includes("grant-a"));
});

test("spend-down validation rejects junk shapes", () => {
  assert.throws(() => spendDownOrder([grant(), grant()], TODAY),
    SpendDownError);
  assert.throws(() => spendDownOrder(
    [{ ...grant(), email: "a@b.example" }], TODAY), SpendDownError);
  assert.throws(() => spendDownOrder([grant(
    { remaining_cents: true })], TODAY), SpendDownError);
  assert.throws(() => spendDownOrder([grant(
    { remaining_cents: 1.5 })], TODAY), SpendDownError);
  assert.throws(() => spendDownOrder([grant(
    { expires_on: "2027-02-30" })], TODAY), SpendDownError);
  assert.throws(() => planSpend(grants, "cloudflare", 0, TODAY),
    SpendDownError);
  assert.throws(() => planSpend(grants, "a@b.example", 1, TODAY),
    SpendDownError);
});
