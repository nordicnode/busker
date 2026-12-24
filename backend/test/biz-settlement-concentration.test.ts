// BIZ settlement/concentration (nordicnode0010@gmail.com), selective
// repo-native landing; see src header. Inert: nothing settles, spends,
// bills or serves; uncleared money is $0, house is never revenue.
import test from "node:test";
import assert from "node:assert/strict";
import { validateSettlement, assessConcentration, BizSettlementError }
  from "../src/biz-settlement-concentration.ts";

const settle = (kw = {}) => ({ sponsor_ref: "slot-a",
  source: "sponsor", period_start: "2026-12-21",
  period_end: "2026-12-27", expected_cents: 5000,
  received_cents: 5000, fees_cents: 0, cleared: true, ...kw });
const row = (ref: string, cents: number, kw = {}) =>
  ({ sponsor_ref: ref, source: "sponsor",
    received_cents: cents, cleared: true, ...kw });

test("settled flat fee: 20% reserve held, rest pool-eligible", () => {
  const s = validateSettlement(settle());
  assert.equal(s.status, "settled");
  assert.equal(s.clawback_reserve_cents, 1000);
  assert.equal(s.pool_eligible_cents, 4000);
  assert.equal(s.settle_authorized, false);
  assert.equal(s.spend_authorized, false);
});

test("fees reduce net before reserve; reserve rounds up", () => {
  const s = validateSettlement(settle(
    { received_cents: 5001, fees_cents: 176 }));
  assert.equal(s.status, "overpaid");
  assert.equal(s.overpaid_cents, 1);
  assert.equal(s.net_received_cents, 4825);
  assert.equal(s.clawback_reserve_cents, 965);
  assert.equal(s.pool_eligible_cents, 3860);
});

test("shortfall and uncleared money fund nothing extra", () => {
  const short = validateSettlement(settle({ received_cents: 3000 }));
  assert.equal(short.status, "shortfall");
  assert.equal(short.shortfall_cents, 2000);
  assert.equal(short.pool_eligible_cents, 2400);
  const pending = validateSettlement(settle({ cleared: false }));
  assert.equal(pending.status, "unreceived");
  assert.equal(pending.pool_eligible_cents, 0);
  assert.equal(pending.clawback_reserve_cents, 0);
});

test("house is never revenue", () => {
  const s = validateSettlement(settle({ source: "house",
    expected_cents: 0, received_cents: 0 }));
  assert.equal(s.status, "house_never_revenue");
  assert.equal(s.pool_eligible_cents, 0);
  assert.throws(() => validateSettlement(settle({ source: "house" })),
    BizSettlementError);
  assert.throws(() => assessConcentration(
    [row("house-a", 100, { source: "house" })]), BizSettlementError);
});

test("junk settlement refuses whole", () => {
  for (const bad of [
    settle({ expected_cents: 0 }),
    settle({ received_cents: -1 }),
    settle({ received_cents: 50.5 }),
    settle({ received_cents: Number.NaN }),
    settle({ fees_cents: 5001 }),
    settle({ cleared: "yes" }),
    settle({ sponsor_ref: "Slot A!" }),
    settle({ period_end: "2026-12-20" }),
    settle({ period_start: "2026-02-30" }),
    settle({ email: "a@b.example" }),
    { ...settle(), extra: 1 },
    null, [], "x",
  ]) assert.throws(() => validateSettlement(bad), BizSettlementError);
  const evil = settle();
  Object.defineProperty(evil, "received_cents",
    { enumerable: true, get() { throw new Error("boom"); } });
  assert.throws(() => validateSettlement(evil), BizSettlementError);
});

test("concentration: single sponsor is dependency", () => {
  const c = assessConcentration([row("slot-a", 5000)]);
  assert.equal(c.verdict, "concentrated");
  assert.equal(c.single_sponsor_dependency, true);
  assert.equal(c.top_share_bps, 10000);
  assert.equal(c.hhi, 10000);
  assert.equal(c.pool_authorized, false);
  assert.equal(c.serve_authorized, false);
});

test("concentration: diversified cleared base, uncleared ignored", () => {
  const rows = Array.from({ length: 10 },
    (_, i) => row(`slot-${i}`, 1000));
  rows.push(row("slot-pending", 999999, { cleared: false }));
  const c = assessConcentration(rows);
  assert.equal(c.sponsors, 10);
  assert.equal(c.total_cleared_cents, 10000);
  assert.equal(c.top_share_bps, 1000);
  assert.equal(c.hhi, 1000);
  assert.equal(c.verdict, "diversified");
  assert.equal(c.single_sponsor_dependency, false);
});

test("concentration: moderate band and deterministic top tie-break", () => {
  const c = assessConcentration(
    [row("slot-b", 2500), row("slot-a", 2500),
     row("slot-c", 2500), row("slot-d", 2500)]);
  assert.equal(c.hhi, 2500);
  assert.equal(c.verdict, "moderate");
  assert.equal(c.top_sponsor_ref, "slot-a");
});

test("concentration: no cleared revenue is no_revenue, $0", () => {
  const c = assessConcentration(
    [row("slot-a", 5000, { cleared: false }),
     row("house-a", 0, { source: "house" })]);
  assert.equal(c.verdict, "no_revenue");
  assert.equal(c.total_cleared_cents, 0);
  assert.equal(c.top_sponsor_ref, null);
});

test("junk concentration refuses whole", () => {
  for (const bad of [
    [], "x", null,
    [row("slot-a", 100), row("slot-a", 100)],
    [row("slot-a", -5)],
    [row("slot-a", 100, { cleared: 1 })],
    [{ ...row("slot-a", 100), sponsor_name: "Acme" }],
  ]) assert.throws(() => assessConcentration(bad), BizSettlementError);
});
