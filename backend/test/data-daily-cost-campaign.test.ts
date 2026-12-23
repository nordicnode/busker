import { test } from "node:test";
import assert from "node:assert/strict";
import { dailyRollup, costVerdict, campaignAggregate }
  from "../src/data-daily-cost-campaign.ts";

test("daily rollup sums consecutive days", () => {
  const r = dailyRollup({ days: [
    { day: "2026-12-22", requests: 100, errors: 2, active_users: 10 },
    { day: "2026-12-23", requests: 300, errors: 3, active_users: 20 },
  ] });
  assert.deepEqual(r, { days: 2, requests: 400, errors: 5, error_bps: 125,
    active_user_days: 30, publish_authorized: false });
});
test("daily rollup refuses gaps, dupes, junk, identity fields", () => {
  const row = { day: "2026-12-22", requests: 1, errors: 0, active_users: 1 };
  assert.equal(dailyRollup({ days: [row,
    { ...row, day: "2026-12-24" }] }), null);
  assert.equal(dailyRollup({ days: [row, row] }), null);
  assert.equal(dailyRollup({ days: [{ ...row, day: "2026-02-31" }] }), null);
  assert.equal(dailyRollup({ days: [{ ...row, errors: 2 }] }), null);
  assert.equal(dailyRollup({ days: [{ ...row, email: "x" }] }), null);
  assert.equal(dailyRollup({ days: [] }), null);
  assert.equal(dailyRollup(null), null);
});
test("cost verdict zero-loss, credits never cash, cap junk refused", () => {
  const ok = costVerdict({ revenue_received_cents: 5000,
    credits_received_cents: 1000, spend_cents: 5500,
    out_of_pocket_cents: 500, active_users: 11 });
  assert.equal(ok?.within_funding, true);
  assert.equal(ok?.net_cash_cents, -500);
  assert.equal(ok?.cost_per_active_user_cents, 500);
  assert.equal(ok?.spend_authorized, false);
  const over = costVerdict({ revenue_received_cents: 0,
    credits_received_cents: 0, spend_cents: 1,
    out_of_pocket_cents: 0, active_users: 0 });
  assert.equal(over?.within_funding, false);
  assert.equal(over?.over_cents, 1);
  assert.equal(over?.cost_per_active_user_cents, null);
  assert.equal(costVerdict({ revenue_received_cents: 0,
    credits_received_cents: 0, spend_cents: 0,
    out_of_pocket_cents: 1001, active_users: 0 }), null);
  assert.equal(costVerdict({ revenue_received_cents: -1,
    credits_received_cents: 0, spend_cents: 0,
    out_of_pocket_cents: 0, active_users: 0 }), null);
});
test("campaign flat fee, received only, house separate", () => {
  const r = campaignAggregate({ weeks: 2, fee_received_cents: 10000,
    viewable: 1000, clicks: 25, house_viewable: 500 });
  assert.equal(r?.confirmed, true);
  assert.equal(r?.click_bps, 250);
  assert.equal(r?.house_viewable, 500);
  assert.equal(r?.serve_authorized, false);
  const short = campaignAggregate({ weeks: 1, fee_received_cents: 4999,
    viewable: 0, clicks: 0, house_viewable: 0 });
  assert.equal(short?.confirmed, false);
  assert.equal(short?.shortfall_cents, 1);
  assert.equal(campaignAggregate({ weeks: 1, fee_received_cents: 5000,
    viewable: 1, clicks: 2, house_viewable: 0 }), null);
  assert.equal(campaignAggregate({ weeks: 1.5, fee_received_cents: 5000,
    viewable: 0, clicks: 0, house_viewable: 0 }), null);
});
