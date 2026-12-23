// Core cases from BIZ exact pastes: payment guard 33, lab deletion
// queue 38, monthly cap guard 31 checks (see src headers).
import test from "node:test";
import assert from "node:assert/strict";
import { PaymentGuard, PaymentError } from "../src/payment-event-guard.ts";
import { DeletionQueue, DeletionError } from "../src/lab-deletion-queue.ts";
import { monthlyPosition, checkCharge, validateItems,
  amortiseAnnualCents, monthOf, aggregateReport, CapError }
  from "../src/monthly-cap-guard.ts";

const ev = (eid: string, kind: string, amount = 5000,
  kw: Record<string, unknown> = {}) => ({ event_id: eid,
  payment_id: "pay-a", sponsor_ref: "slot-a", type: kind,
  amount_cents: amount, day: 10, seq: 1, ...kw });

test("payment received, replay, refund/chargeback, pool reserve", () => {
  const g = new PaymentGuard();
  assert.equal(g.apply(ev("evt-1", "payment_received")).status,
    "received_cleared");
  assert.equal(g.pool_cents(), 4000);
  assert.ok(g.serving_allowed("pay-a"));
  assert.equal(g.pool_cents(1500), 2500);
  assert.equal(g.pool_cents(99999), 0);
  assert.equal(g.pool_cents(0, false), 0);
  assert.equal(g.apply(ev("evt-1", "payment_received")).status, "duplicate");
  assert.equal(g.apply(ev("evt-2", "payment_received", 5000,
    { seq: 2 })).status, "duplicate");
  assert.equal(g.net_received_cents(), 5000);
  assert.equal(g.apply(ev("evt-3", "payment_refunded", 2000,
    { seq: 3 })).status, "partially_reversed");
  assert.equal(g.pool_cents(), 2400);
  assert.ok(!g.serving_allowed("pay-a"));
  assert.equal(g.apply(ev("evt-4", "payment_chargeback", 3000,
    { seq: 4 })).status, "fully_reversed");
  assert.equal(g.pool_cents(), 0);
});

test("payment out-of-order, failed, conflict freeze, validation", () => {
  let g = new PaymentGuard();
  assert.equal(g.apply(ev("evt-1", "payment_refunded", 5000,
    { seq: 2 })).status, "pending_reversal");
  assert.equal(g.apply(ev("evt-2", "payment_received", 5000,
    { seq: 1 })).status, "stale_rejected");
  assert.equal(g.apply(ev("evt-3", "payment_received", 5000,
    { seq: 3 })).status, "fully_reversed");
  assert.equal(g.pool_cents(), 0);
  g = new PaymentGuard();
  g.apply(ev("evt-1", "payment_chargeback", 1000));
  g.apply(ev("evt-2", "payment_received", 5000, { seq: 2 }));
  assert.equal(g.net_received_cents(), 4000);
  assert.equal(g.pool_cents(), 3200);
  g = new PaymentGuard();
  g.apply(ev("evt-1", "payment_failed"));
  assert.equal(g.pool_cents(), 0);
  g.apply(ev("evt-2", "payment_received", 5000, { seq: 2 }));
  assert.equal(g.apply(ev("evt-3", "payment_failed", 5000,
    { seq: 3 })).status, "ignored");
  assert.equal(g.pool_cents(), 4000);
  g = new PaymentGuard();
  g.apply(ev("evt-1", "payment_received"));
  assert.equal(g.apply(ev("evt-1", "payment_refunded", 5000,
    { seq: 2 })).status, "conflict_frozen");
  assert.ok(g.frozen && g.pool_cents() === 0);
  assert.equal(g.apply(ev("evt-9", "payment_received", 5000,
    { payment_id: "pay-b", sponsor_ref: "slot-b" })).status,
    "conflict_frozen");
  g = new PaymentGuard();
  g.apply(ev("evt-1", "payment_received"));
  g.apply(ev("evt-2", "payment_received", 5000,
    { payment_id: "pay-b", sponsor_ref: "slot-b" }));
  assert.equal(g.pool_cents(), 8000);
  const report = g.aggregate_report();
  assert.ok(!JSON.stringify(report).includes("slot-a"));
  assert.equal(report.payments, 2);
  assert.throws(() => new PaymentGuard().apply(
    ev("evt-1", "payment_received", 4999)), PaymentError);
  assert.throws(() => new PaymentGuard().apply(
    ev("evt-1", "payment_refunded", 5001)), PaymentError);
  assert.throws(() => new PaymentGuard().apply(
    ev("evt-1", "payment_promised")), PaymentError);
  assert.throws(() => new PaymentGuard().apply(
    { ...ev("evt-1", "payment_received"), email: "a@b.example" }),
    PaymentError);
  assert.throws(() => new PaymentGuard().apply(
    ev("evt-1", "payment_refunded", 0)), PaymentError);
});

test("lab deletion revoke, lifecycle, aggregate, re-grant", () => {
  const q = new DeletionQueue();
  assert.throws(() => q.enqueue("b-1", "repo-a", "lab-a",
    "session_traces", 10, 1), DeletionError);
  assert.deepEqual(q.revoke("repo-a", 1), [0, 0, []]);
  assert.equal(q.grant("repo-a"), 1);
  assert.equal(q.grant("repo-a"), 1);
  assert.throws(() => q.enqueue("b-1", "repo-a", "lab-a",
    "session_traces", 10, 1, "sponsor"), DeletionError);
  q.enqueue("b-1", "repo-a", "lab-a", "session_traces", 10, 1);
  q.enqueue("b-2", "repo-a", "lab-a", "session_traces", 5, 2);
  q.enqueue("b-3", "repo-a", "lab-b", "outcomes", 7, 2);
  q.enqueue("b-4", "repo-a", "lab-a", "tool_calls", 3, 3);
  q.enqueue("b-5", "repo-a", "lab-b", "session_traces", 4, 3);
  for (const b of ["b-1", "b-2", "b-3"]) q.mark_sent(b, 4);
  assert.equal(q.mark_sent("b-1", 5).sent_day, 4);
  const [dropped, records, ids] = q.revoke("repo-a", 10);
  assert.deepEqual([dropped, records], [2, 7]);
  assert.equal(ids.length, 2);
  const byLab = new Map(ids.map((i) => q.requests.get(i)!)
    .map((r) => [r.lab_ref, r]));
  assert.equal(byLab.get("lab-a")!.record_count, 15);
  assert.equal(byLab.get("lab-b")!.record_count, 7);
  assert.ok(ids.every((i) => q.requests.get(i)!.due_day === 40));
  assert.deepEqual(q.revoke("repo-a", 11), [0, 0, []]);
  assert.throws(() => q.mark_sent("b-4", 11), DeletionError);
  const rid = byLab.get("lab-a")!.request_id;
  assert.throws(() => q.acknowledge(rid, 12), DeletionError);
  q.mark_request_sent(rid, 12);
  assert.equal(q.mark_request_sent(rid, 13).attempts, 1);
  q.acknowledge(rid, 14);
  assert.equal(q.acknowledge(rid, 15).ack_day, 14);
  q.complete(rid, 20);
  assert.equal(q.complete(rid, 21).completed_day, 20);
  assert.throws(() => q.fail(rid, 22), DeletionError);
  const rid2 = byLab.get("lab-b")!.request_id;
  q.mark_request_sent(rid2, 12); q.fail(rid2, 13);
  assert.equal(q.mark_request_sent(rid2, 14).attempts, 2);
  assert.equal(q.aggregate_report(40).requests_overdue, 0);
  assert.equal(q.aggregate_report(41).requests_overdue, 1);
  const report = q.aggregate_report(41);
  assert.equal(report.batches_dropped, 2);
  assert.equal(report.records_deleted_confirmed, 15);
  assert.ok(!JSON.stringify(report).includes("repo-a"));
  assert.equal(q.grant("repo-a"), 2);
  q.enqueue("b-7", "repo-a", "lab-a", "session_traces", 9, 50);
  q.mark_sent("b-7", 51);
  const [, , ids2] = q.revoke("repo-a", 52);
  assert.equal(ids2.length, 1);
  assert.equal(q.requests.get(ids2[0]!)!.epoch, 2);
});

test("monthly cap position, charge, flags, report", () => {
  const items = [
    { item_id: "domain", kind: "fixed",
      monthly_cents: amortiseAnnualCents(1200) },
    { item_id: "workers", kind: "fixed", monthly_cents: 0 }];
  assert.equal(amortiseAnnualCents(1250), 105);
  const pos = monthlyPosition("2026-12", items, 0);
  assert.ok(pos.within_cap && pos.net_out_of_pocket_cents === 100);
  assert.equal(pos.headroom_cents, 900);
  assert.ok(!pos.auto_recharge && !pos.spend_authorized);
  assert.ok(checkCharge("2026-12", items, 0, 900).allowed);
  const over = checkCharge("2026-12", items, 0, 901);
  assert.ok(!over.allowed && over.reason === "would_breach_cap");
  assert.ok(checkCharge("2026-12", items, 5000, 5900).allowed);
  const missing = checkCharge("2026-12", items, null, 901);
  assert.ok(!missing.allowed && missing.received_data_missing);
  assert.equal(monthlyPosition("2026-12", items, null).received_cents, 0);
  assert.equal(checkCharge("2026-12", items, 0, null).reason,
    "unknown_amount_fail_closed");
  assert.throws(() => monthlyPosition("2026-12",
    [{ item_id: "mystery", kind: "fixed", monthly_cents: null }], 0),
    CapError);
  for (const flag of ["auto_recharge", "overage_billing",
      "metered_overage", "auto_renew_paid"])
    assert.throws(() => validateItems([{ item_id: "workers",
      kind: "fixed", monthly_cents: 500, [flag]: true }]), CapError);
  assert.equal(validateItems([{ item_id: "workers", kind: "fixed",
    monthly_cents: 500, auto_recharge: false }])[0]!.monthly_cents, 500);
  const big = [{ item_id: "workers", kind: "fixed", monthly_cents: 1500 }];
  assert.equal(monthlyPosition("2026-12", big, 0).headroom_cents, -500);
  assert.ok(!checkCharge("2026-12", big, 0, 1).allowed);
  assert.ok(monthlyPosition("2026-12", big, 500).within_cap);
  assert.ok(!monthlyPosition("2026-12", items, 0, 950).within_cap);
  assert.equal(monthOf("2026-12-23"), "2026-12");
  assert.throws(() => monthOf("23-12-2026"), CapError);
  assert.throws(() => validateItems([{ item_id: "a@b.example",
    kind: "fixed", monthly_cents: 1 }]), CapError);
  assert.throws(() => validateItems(items.concat(items[0]!)), CapError);
  const report = aggregateReport([monthlyPosition("2026-11", items, 0),
    monthlyPosition("2026-12", big, 0)]);
  assert.equal(report.months, 2);
  assert.equal(report.months_over_cap, 1);
  assert.equal(report.worst_net_cents, 1500);
  assert.throws(() => aggregateReport(
    [monthlyPosition("2026-12", items, 0),
     monthlyPosition("2026-11", items, 0)]), CapError);
});
