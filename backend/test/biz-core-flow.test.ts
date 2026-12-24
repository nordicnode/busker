// BIZ core flow: sponsor e2e, Open Books aggregate, waitlist.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sponsorPoolUsageFlow, openBooksAggregateFlow, waitlistJoinFlow,
  BizCoreError,
} from "../src/biz-core-flow.ts";

const week = (over: Record<string, unknown> = {}) => ({
  sponsor_ref: "sponsor-a", source: "sponsor",
  period_start: "2026-12-21", period_end: "2026-12-27",
  expected_cents: 5000, received_cents: 5000, fees_cents: 0,
  cleared: true, ...over,
});
const flow = (over: Record<string, unknown> = {}) => ({
  day: "2026-12-23", settlements: [week()],
  credits_allotted_cents: 0, fixed_infra_cents: 17,
  active_free_users: 100, providers: ["provider-a"], ...over,
});

test("sponsor week funds pool, capped at $1/day, share split", () => {
  const r = sponsorPoolUsageFlow(flow());
  assert.equal(r.sponsor_gate_open, true);
  // 5000c - 20% reserve = 4000c over 7 days = 571c/day recognised.
  assert.equal(r.recognised_eligible_cents, 571);
  assert.equal(r.computed_pool_usd_micros, (571 - 17) * 10_000);
  assert.equal(r.daily_paid_pool_usd_micros, 1_000_000);
  assert.equal(r.over_cap_usd_micros, (571 - 17) * 10_000 - 1_000_000);
  assert.equal(r.per_user_share_usd_micros, 10_000);
  assert.equal(r.fallback, "paid_pool");
  assert.deepEqual(r.providers, ["provider-a"]);
  assert.equal(r.spend_authorized, false);
  assert.equal(r.serve_authorized, false);
});

test("uncleared, house-only and out-of-period fund $0", () => {
  for (const settlements of [
    [week({ cleared: false })],
    [week({ source: "house", expected_cents: 0,
      received_cents: 0 })],
    [],
  ]) {
    const r = sponsorPoolUsageFlow(flow({ settlements }));
    assert.equal(r.sponsor_gate_open, false);
    assert.equal(r.daily_paid_pool_usd_micros, 0);
    assert.equal(r.fallback, "promo_or_byok");
    assert.deepEqual(r.providers, []);
  }
  const late = sponsorPoolUsageFlow(flow({ day: "2026-12-28" }));
  assert.equal(late.recognised_eligible_cents, 0);
  assert.equal(late.daily_paid_pool_usd_micros, 0);
});

test("missing credits/infra fail closed; junk refuses", () => {
  for (const over of [{ credits_allotted_cents: null },
    { fixed_infra_cents: null }]) {
    assert.equal(
      sponsorPoolUsageFlow(flow(over)).daily_paid_pool_usd_micros, 0);
  }
  assert.throws(() => sponsorPoolUsageFlow(flow({ email: "x@y.z" })),
    BizCoreError);
  assert.throws(() => sponsorPoolUsageFlow(
    flow({ settlements: [week(), week()] })), BizCoreError);
  assert.throws(() => sponsorPoolUsageFlow(
    flow({ providers: ["provider-a", "provider-a"] })),
  BizCoreError);
  assert.throws(() => sponsorPoolUsageFlow(flow({ day: "2026-02-30" })),
    BizCoreError);
});

test("small pool splits across users, zero users means $0 share", () => {
  const small = flow({
    settlements: [week({ expected_cents: 70, received_cents: 70 })],
    fixed_infra_cents: 0, active_free_users: 4,
  });
  const r = sponsorPoolUsageFlow(small);
  // 70c - 14c reserve = 56c / 7 = 8c/day = 80,000 micros.
  assert.equal(r.daily_paid_pool_usd_micros, 80_000);
  assert.equal(r.per_user_share_usd_micros, 20_000);
  const none = sponsorPoolUsageFlow(
    { ...small, active_free_users: 0 });
  assert.equal(none.per_user_share_usd_micros, 0);
  assert.equal(none.fallback, "promo_or_byok");
});

const books = (over: Record<string, unknown> = {}) => ({
  as_of: "2026-12-23", settlements: [week()],
  cost_cents: 100, pool_spend_cents: 50, month_net_cents: -500,
  sponsor_weeks_sold: 1, sponsor_weeks_delivered: 0,
  active_sponsor: true, providers: [], ...over,
});

test("open books aggregate derives from cleared settlements", () => {
  const r = openBooksAggregateFlow(books()) as {
    page: { revenue_cents: number; pool: { balance_cents: number;
      allocation_cents: number } };
    publish_authorized: boolean;
  };
  assert.equal(r.page.revenue_cents, 5000);
  assert.equal(r.page.pool.allocation_cents, 4000);
  assert.equal(r.page.pool.balance_cents, 5000 - 100 - 1000 - 50);
  assert.equal(r.publish_authorized, false);
});

test("open books excludes uncleared and refuses overspend", () => {
  const r = openBooksAggregateFlow(books({
    settlements: [week({ cleared: false })],
    cost_cents: 0, pool_spend_cents: 0, active_sponsor: false,
    sponsor_weeks_sold: 0,
  })) as { page: { revenue_cents: number } };
  assert.equal(r.page.revenue_cents, 0);
  assert.throws(() => openBooksAggregateFlow(
    books({ pool_spend_cents: 999_999 })), Error);
  assert.throws(() => openBooksAggregateFlow(
    books({ sponsor_name: "Acme" })), BizCoreError);
});

const join = (over: Record<string, unknown> = {}) => ({
  state: "waitlist", signups_available: false, consent: true,
  github_age_days: 90, queue_length: 41, ...over,
});

test("waitlist preview: position shown, nobody joined", () => {
  const r = waitlistJoinFlow(join());
  assert.equal(r.outcome, "waitlist_preview_only");
  assert.equal(r.position_preview, 42);
  assert.equal(r.joined, false);
  assert.equal(r.join_route, "/v1/waitlist/join");
  assert.deepEqual(r.collects, []);
});

test("waitlist gates: paused, consent, github age, inert open", () => {
  assert.equal(waitlistJoinFlow(join({ state: "paused" })).outcome,
    "paused_no_join");
  assert.equal(waitlistJoinFlow(join({ consent: false })).outcome,
    "consent_required");
  assert.equal(waitlistJoinFlow(join({ github_age_days: 29 })).outcome,
    "ineligible_github_age");
  assert.equal(waitlistJoinFlow(join({ github_age_days: null })).outcome,
    "ineligible_github_age");
  const open = waitlistJoinFlow(join(
    { state: "open", signups_available: true }));
  assert.equal(open.outcome, "ready_to_join_but_inert");
  assert.equal(open.joined, false);
  assert.throws(() => waitlistJoinFlow(join({ email: "x@y.z" })),
    BizCoreError);
  assert.throws(() => waitlistJoinFlow(join({ state: "soon" })),
    BizCoreError);
});
