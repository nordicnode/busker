import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decideKill, encodeKillState, KillSwitchRuntime, KILL_SURFACES,
  SponsorCreditsRolloverPool, renderOpenBooksWaitlistCsv,
  openBooksWaitlistReport,
} from "../src/biz-core-kill-sponsor-openbooks.ts";

const state = (kw = {}) => ({ switch_version: 5, issued_day: 100,
  expires_day: 103, global_kill: false, min_safe_version: 2,
  surface_killed: Object.fromEntries(KILL_SURFACES.map((s) => [s, false])),
  ...kw });
const killed = (flags: Record<string, boolean>) => state({
  surface_killed: { ...state().surface_killed, ...flags } });

test("kill check: all-clear, surface/global kill, stale, rollback, version", () => {
  assert.equal(decideKill(state(), "pool_inference", 101, 3).allowed, true);
  assert.equal(decideKill(killed({ promo_models: true }), "promo_models", 101, 3).reason, "surface_kill_active");
  assert.equal(decideKill(killed({ promo_models: true }), "pool_inference", 101, 3).allowed, true);
  assert.equal(decideKill(state({ global_kill: true }), "waitlist_join", 101, 3).allowed, false);
  assert.equal(decideKill(state(), "pool_inference", 104, 3).reason, "state_stale_denied");
  assert.equal(decideKill(state(), "pool_inference", 99, 3).allowed, false);
  assert.equal(decideKill(state(), "pool_inference", 101, 1).reason, "client_version_blocked");
  assert.equal(decideKill(state(), "pool_inference", 101, 3, 6).reason, "switch_version_rollback_denied");
  assert.equal(decideKill(null, "pool_inference", 101, 3).allowed, false);
  assert.equal(decideKill(state({ expires_day: 108 }), "pool_inference", 101, 3).allowed, false);
  assert.equal(decideKill(state(), "byok_direct", 101, 3).reason, "unknown_surface_denied");
  assert.throws(() => encodeKillState(state({ global_kill: "no" })));
  assert.ok(encodeKillState(state()).endsWith("\n"));
});

test("runtime KV: dict/JSON/bytes ok, every failure denies, watermark rises", async () => {
  const rt = (value: unknown, kw?: number) =>
    new KillSwitchRuntime(async () => value, undefined, kw ?? null);
  assert.equal((await rt(state()).decide("pool_inference", 101, 3)).allowed, true);
  assert.equal((await rt(JSON.stringify(state())).decide("sponsor_line", 101, 3)).reason, "all_clear");
  assert.equal((await rt(new TextEncoder().encode(JSON.stringify(state())))
    .decide("lab_data", 101, 3)).allowed, true);
  assert.equal((await rt(null).decide("pool_inference", 101, 3)).reason, "kv_missing_denied");
  assert.equal((await rt("{bad").decide("pool_inference", 101, 3)).allowed, false);
  assert.equal((await rt("x".repeat(16385)).decide("pool_inference", 101, 3)).reason, "kv_value_oversize_denied");
  const throwing = new KillSwitchRuntime(async () => { throw new Error("kv down"); });
  assert.equal((await throwing.decide("pool_inference", 101, 3)).reason, "kv_get_failed_denied");
  let value: unknown = state({ switch_version: 6, global_kill: true });
  const mono = new KillSwitchRuntime(async () => value);
  assert.equal((await mono.decide("pool_inference", 101, 3)).allowed, false);
  value = state(); // rolled-back all-clear v5 must not resurrect
  assert.equal((await mono.decide("pool_inference", 101, 3)).reason, "switch_version_rollback_denied");
  const report = await rt(killed({ promo_models: true })).aggregateReport(101, 3);
  assert.deepEqual([report.surfaces, report.allowed, report.denied], [5, 4, 1]);
  assert.equal((await rt(null).aggregateReport(101, 3)).allowed, 0);
});

const payment = (kw = {}) => ({ payment_id: "pay-a", sponsor_ref: "sponsor-a",
  amount_cents: 5000, status: "received_cleared", term_start_day: 100,
  term_days: 7, received_day: 100, ...kw });
const grant = (kw = {}) => ({ grant_id: "grant-a", provider_ref: "provider-a",
  remaining_cents: 1000, status: "received", received_day: 100,
  expires_day: 130, terms_reviewed: true, overage_risk_mitigated: true, ...kw });

test("sponsor earned-release, unpaid zero, overlap, credits eligibility", () => {
  const p = new SponsorCreditsRolloverPool();
  p.addSponsorPayment(payment());
  assert.equal(p.availableToAllocate(100, "provider-a").total_cents, 0);
  assert.equal(p.availableToAllocate(103, "provider-a").sponsor_cents, 1715);
  assert.equal(p.availableToAllocate(107, "provider-a").sponsor_cents, 4000);
  const q = new SponsorCreditsRolloverPool();
  q.addSponsorPayment(payment({ status: "unpaid", received_day: null }));
  assert.equal(q.availableToAllocate(107, "provider-a").total_cents, 0);
  q.addSponsorPayment(payment({ payment_id: "pay-b" }));
  assert.throws(() => q.addSponsorPayment(payment({ payment_id: "pay-c", term_start_day: 103 })));
  assert.equal(q.addSponsorPayment(payment({ payment_id: "pay-d",
    term_start_day: 107, received_day: 107 })).recorded, true);
  const c = new SponsorCreditsRolloverPool();
  c.addCreditsGrant(grant());
  assert.equal(c.availableToAllocate(100, "provider-a").credits_cents, 1000);
  assert.equal(c.availableToAllocate(100, "provider-b").credits_cents, 0);
  for (const over of [{ status: "prospective", received_day: null },
    { terms_reviewed: false }, { overage_risk_mitigated: false },
    { expires_day: null }, { expires_day: 99 }]) {
    const g = new SponsorCreditsRolloverPool();
    g.addCreditsGrant(grant(over));
    assert.equal(g.availableToAllocate(100, "provider-a").credits_cents, 0);
  }
});

test("rollover buckets: credits first, vendor lock, 7-day expiry, refund, cap", () => {
  const p = new SponsorCreditsRolloverPool();
  p.addSponsorPayment(payment()); p.addCreditsGrant(grant());
  const a = p.allocate("alloc-a", 107, "provider-a", 1500);
  assert.deepEqual([a.credits_cents, a.sponsor_cents], [1000, 500]);
  assert.equal(p.availableToAllocate(107, "provider-a").total_cents, 3500);
  assert.throws(() => p.allocate("alloc-b", 107, "provider-a", 3501));
  assert.equal(p.allocate("alloc-a", 107, "provider-a", 1500).duplicate, true);
  assert.equal(p.usable(107, "provider-b"), 500);
  assert.equal(p.recordUsage("use-a", "slot-a", "provider-b", 107, 500).sponsor_cents, 500);
  assert.throws(() => p.recordUsage("use-b", "slot-a", "provider-b", 107, 1));
  assert.equal(p.recordUsage("use-c", "slot-a", "provider-a", 107, 1000).credits_cents, 1000);
  const r = new SponsorCreditsRolloverPool();
  r.addSponsorPayment(payment()); r.allocate("alloc-a", 107, "provider-a", 4000);
  assert.equal(r.usable(114, "provider-a"), 4000);
  assert.equal(r.usable(115, "provider-a"), 0);
  assert.equal(r.allocate("alloc-b", 115, "provider-a", 4000).allocated, true);
  const f = new SponsorCreditsRolloverPool();
  f.addSponsorPayment(payment()); f.allocate("alloc-a", 107, "provider-a", 1000);
  f.recordUsage("use-a", "slot-a", "provider-a", 107, 400);
  f.reverseSponsorPayment("pay-a", "chargeback", 108);
  assert.equal(f.availableToAllocate(108, "provider-a").sponsor_cents, 0);
  assert.equal(f.aggregateReport(108).settled_sponsor_cents, 400);
  const cap = new SponsorCreditsRolloverPool(300);
  cap.addSponsorPayment(payment()); cap.allocate("alloc-a", 107, "provider-a", 4000);
  cap.recordUsage("use-a", "slot-a", "provider-a", 107, 300);
  assert.throws(() => cap.recordUsage("use-b", "slot-a", "provider-a", 107, 1));
  const dark = new SponsorCreditsRolloverPool();
  dark.addSponsorPayment(payment()); dark.setDataKnown(false);
  assert.equal(dark.availableToAllocate(107, "provider-a").total_cents, 0);
  assert.throws(() => dark.allocate("alloc-a", 107, "provider-a", 1));
  assert.throws(() => new SponsorCreditsRolloverPool()
    .addSponsorPayment(payment({ amount_cents: 4999 })));
});

const books = (kw = {}) => ({ sponsor_model: "flat_community_support_not_cpm",
  sponsor_price_cents_per_week: 5000, revenue_data_missing: false,
  sponsor_weeks_received: 1, sponsor_weeks_unpaid: 1, sponsor_weeks_refunded: 0,
  sponsor_days_delivered: 3, sponsor_days_undelivered: 4,
  gross_received_cents: 5000, refunded_cents: 0, earned_revenue_cents: 2144,
  unearned_liability_cents: 2856, clawback_reserve_cents: 429,
  pool_budget_cents: 1715, pool_used_cents: 1000, pool_remaining_cents: 715,
  pool_users: 2, pool_requests: 9, pool_tokens: 12345, fixed_costs_cents: 100,
  other_costs_cents: 50, operating_costs_cents: 150, net_cents: 1994,
  out_of_pocket_cents: 0, monthly_cap_cents: 1000, identities_included: false,
  spend_authorized: false, publish_authorized: false,
  external_send_authorized: false, ...kw });
const waitlist = (kw = {}) => ({ total_joined: 3,
  by_interest: { godot: 2, indie_game_dev: 1, general_coding: 0 },
  by_joined_day: { "10": 2, "11": 1 }, max_size: null,
  identities_included: false, outreach_authorized: false,
  external_send_authorized: false, ...kw });

test("open books + waitlist CSV: deterministic, re-derived, aggregate only", () => {
  const csv = renderOpenBooksWaitlistCsv(books(), waitlist());
  assert.ok(csv.startsWith("section,metric,value\n") && csv.endsWith("\n"));
  assert.ok(csv.includes("open_books,pool_remaining_cents,715\n"));
  assert.ok(csv.includes("waitlist,interest_godot,2\n"));
  assert.ok(!csv.includes("sponsor-a") && !csv.includes("@"));
  assert.equal(csv, renderOpenBooksWaitlistCsv(books(), waitlist()));
  for (const over of [{ gross_received_cents: 4999 }, { pool_remaining_cents: 716 },
    { sponsor_model: "cpm" }, { monthly_cap_cents: 2000 },
    { pool_used_cents: 1716, pool_remaining_cents: 0 }])
    assert.throws(() => renderOpenBooksWaitlistCsv(books(over), waitlist()));
  assert.throws(() => renderOpenBooksWaitlistCsv(books(),
    waitlist({ total_joined: 4 })));
  assert.throws(() => renderOpenBooksWaitlistCsv(books(),
    waitlist({ outreach_authorized: true })));
  assert.throws(() => renderOpenBooksWaitlistCsv(
    { ...books(), sponsor_ref: "sponsor-a" }, waitlist()));
  const report = openBooksWaitlistReport(books(), waitlist());
  assert.deepEqual([report.rows, report.open_books_rows, report.waitlist_rows,
    report.pool_remaining_cents], [32, 25, 7, 715]);
});
