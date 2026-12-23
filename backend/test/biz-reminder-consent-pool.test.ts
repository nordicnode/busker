// Core cases from BIZ exact pastes: renewal reminder 32, consent
// receipt ledger 39, pool daily snapshot 44 checks (src headers).
import test from "node:test";
import assert from "node:assert/strict";
import { planReminders, assessRenewal,
  aggregateReport as reminderReport, ReminderError }
  from "../src/sponsor-renewal-reminder.ts";
import { ConsentLedger, verifyChain, receiptHash, GENESIS,
  ReceiptError } from "../src/lab-consent-receipt-ledger.ts";
import { derivedPoolCents, validateSnapshot, validateSeries,
  aggregateReport as poolReport, SnapshotError }
  from "../src/pool-daily-snapshot.ts";

const term = (kw = {}) => ({ sponsor_ref: "slot-a",
  term_start_day: 100, payment_status: "received_cleared",
  amount_cents: 5000, auto_charge: false,
  sent_reminder_offsets: [] as number[], ...kw });
const pay = (kw = {}) => ({ payment_id: "pay-a",
  sponsor_ref: "slot-a", payment_status: "received_cleared",
  amount_cents: 5000, received_day: 105, auto_charge: false, ...kw });

test("reminder schedule, due/missed/sent, manual only", () => {
  const plan = planReminders([term()], 100);
  const e = plan.schedule[0]!;
  assert.equal(e.expiry_day, 107);
  assert.deepEqual(e.reminders.map((r) =>
    [r.offset_days, r.reminder_day, r.state]),
    [[3, 104, "upcoming"], [1, 106, "upcoming"]]);
  assert.equal(planReminders([term()], 104).due_today, 1);
  assert.equal(planReminders([term()], 105).missed, 1);
  const expired = planReminders([term()], 107);
  assert.equal(expired.schedule[0]!.next_reminder_day, null);
  assert.equal(expired.missed, 2);
  assert.equal(planReminders(
    [term({ sent_reminder_offsets: [3] })], 104).due_today, 0);
  assert.equal(plan.external_send_authorized, false);
  const report = reminderReport(planReminders([term()], 104));
  assert.equal(report.due_today, 1);
  assert.ok(!JSON.stringify(report).includes("slot-a"));
});

test("reminder exclusions, overlap, auto-charge, shape", () => {
  const plan = planReminders([term({ payment_status: "unpaid" }),
    term({ sponsor_ref: "slot-b", term_start_day: 107,
      payment_status: "refunded" })], 100);
  assert.deepEqual(plan.excluded.map((x) => x.reason),
    ["unpaid_no_reminder", "refunded_no_reminder"]);
  assert.equal(planReminders([term(),
    term({ sponsor_ref: "slot-b", term_start_day: 107 })], 100)
    .schedule.length, 2);
  assert.throws(() => planReminders([term(),
    term({ sponsor_ref: "slot-b", term_start_day: 103 })], 100),
    ReminderError);
  assert.throws(() => planReminders([term({ auto_charge: true })], 100),
    ReminderError);
  assert.throws(() => planReminders([term({ amount_cents: 4999 })], 100),
    ReminderError);
  assert.throws(() => planReminders(
    [{ ...term(), email: "a@b.example" }], 100), ReminderError);
  assert.throws(() => planReminders(
    [{ ...term(), cpm: 100 }], 100), ReminderError);
  assert.throws(() => planReminders(
    [term({ sent_reminder_offsets: [3, 3] })], 100), ReminderError);
});

test("manual renewal extends or reactivates, unpaid renews nothing", () => {
  const early = assessRenewal(term(), pay());
  assert.deepEqual([early.renewed, early.reason,
    early.new_term_start_day, early.new_expiry_day, early.gap_days],
    [true, "extended_no_gap", 107, 114, 0]);
  const late = assessRenewal(term(), pay({ received_day: 110 }));
  assert.deepEqual([late.reason, late.new_term_start_day, late.gap_days],
    ["reactivated_after_gap", 110, 3]);
  for (const s of ["unpaid", "refunded"]) {
    const r = assessRenewal(term(), pay({ payment_status: s }));
    assert.equal(r.renewed, false);
    assert.equal(r.charge_attempted, false);
  }
  assert.throws(() => assessRenewal(term(), pay({ amount_cents: 5001 })),
    ReminderError);
  assert.throws(() => assessRenewal(term(),
    pay({ sponsor_ref: "slot-b" })), ReminderError);
});

test("consent ledger epochs, idempotence, labs only", () => {
  const led = new ConsentLedger();
  assert.equal(led.consented("repo-a", "lab-a", "session_traces"), false);
  const g1 = led.grant("repo-a", "lab-a", "session_traces", 10);
  assert.equal(g1.epoch, 1);
  assert.equal(g1.prev_hash, GENESIS);
  assert.deepEqual(led.grant("repo-a", "lab-a", "session_traces", 11), g1);
  assert.equal(led.receipts.length, 1);
  const r1 = led.revoke("repo-a", "lab-a", "session_traces", 12)!;
  assert.equal(r1.prev_hash, g1.hash);
  assert.equal(led.revoke("repo-a", "lab-a", "session_traces", 13), null);
  const g2 = led.grant("repo-a", "lab-a", "session_traces", 14);
  assert.equal(g2.epoch, 2);
  assert.equal(led.epoch("repo-a", "lab-a", "session_traces"), 2);
  assert.throws(() => led.grant("repo-a", "lab-a", "tool_calls", 16,
    "sponsor"), ReceiptError);
  assert.throws(() => led.grant("repo-a", "lab-a", "everything", 16),
    ReceiptError);
  assert.throws(() => led.grant("repo-a", "lab-a", "tool_calls", 1),
    ReceiptError);
});

test("consent chain tamper, forge, round trip, report", () => {
  const led = new ConsentLedger();
  led.grant("repo-a", "lab-a", "session_traces", 10);
  led.revoke("repo-a", "lab-a", "session_traces", 12);
  led.grant("repo-a", "lab-a", "session_traces", 14);
  led.grant("repo-a", "lab-a", "outcomes", 15);
  led.grant("repo-b", "lab-a", "session_traces", 15);
  const records = led.toRecords();
  const clone = ConsentLedger.fromRecords(structuredClone(records));
  assert.equal(clone.head_hash, led.head_hash);
  const bad = structuredClone(records); bad[0]!.day = 9;
  assert.throws(() => ConsentLedger.fromRecords(bad), ReceiptError);
  const swapped = structuredClone(records);
  [swapped[1], swapped[2]] = [swapped[2]!, swapped[1]!];
  assert.throws(() => ConsentLedger.fromRecords(swapped), ReceiptError);
  assert.throws(() => verifyChain(records.slice(0, -1), led.head_hash),
    ReceiptError);
  const forge = (rows: [string, number, number][]) => {
    const out: Record<string, unknown>[] = []; let prev = GENESIS;
    rows.forEach(([action, epoch, day], i) => {
      const rec: Record<string, unknown> = { seq: i + 1,
        repo_ref: "repo-a", lab_ref: "lab-a", scope: "outcomes",
        epoch, action, day, prev_hash: prev };
      rec.hash = receiptHash(rec); prev = rec.hash as string;
      out.push(rec);
    });
    return out;
  };
  assert.throws(() => verifyChain(
    forge([["grant", 1, 1], ["grant", 2, 2]])), ReceiptError);
  assert.throws(() => verifyChain(forge([["grant", 2, 1]])), ReceiptError);
  assert.ok(verifyChain(
    forge([["grant", 1, 1], ["revoke", 1, 2], ["grant", 2, 3]])));
  const report = led.aggregateReport();
  assert.deepEqual([report.receipts, report.grants, report.revokes,
    report.active_consents, report.chain_verified], [5, 4, 1, 3, true]);
  assert.ok(!JSON.stringify(report).includes("repo-a"));
});

const row = (kw = {}) => ({ user_ref: "slot-a", opted_in: false,
  allocated_cents: 500, used_cents: 400, ...kw });
const snap = (kw = {}) => ({ date: "2026-12-23",
  received_cents: 5000 as number | null, already_spent_cents: 0,
  rollover_in_cents: 0, rollover_age_days: 0,
  per_user_cap_cents: 500, daily_pool_cents: 4000,
  rollover_out_cents: 3600, expired_cents: 0,
  allocations: [row()], ...kw });

test("pool derived, valid, honest zero, missing fails closed", () => {
  assert.equal(derivedPoolCents(5000, 0), 4000);
  assert.equal(derivedPoolCents(501, 0), 400);
  assert.equal(derivedPoolCents(null, 0), 0);
  const v = validateSnapshot(snap());
  assert.deepEqual([v.daily_pool_cents, v.used_cents,
    v.rollover_out_cents, v.users], [4000, 400, 3600, 1]);
  assert.equal(v.spend_authorized, false);
  assert.equal(validateSnapshot(snap({ received_cents: 0,
    daily_pool_cents: 0, rollover_out_cents: 0,
    allocations: [] })).daily_pool_cents, 0);
  assert.equal(validateSnapshot(snap({ received_cents: null,
    daily_pool_cents: 0, rollover_out_cents: 0,
    allocations: [] })).received_data_missing, true);
  assert.throws(() => validateSnapshot(snap({ received_cents: null })),
    SnapshotError);
  assert.throws(() => validateSnapshot(snap({ daily_pool_cents: 4001 })),
    SnapshotError);
});

test("pool caps, rollover expiry, shape", () => {
  assert.throws(() => validateSnapshot(snap({
    allocations: [row({ allocated_cents: 501, used_cents: 0 })],
    rollover_out_cents: 4000 })), SnapshotError);
  assert.equal(validateSnapshot(snap({
    allocations: [row({ opted_in: true, allocated_cents: 1500,
      used_cents: 1500 })], rollover_out_cents: 2500 })).used_cents, 1500);
  const aged = validateSnapshot(snap({ rollover_in_cents: 1000,
    rollover_age_days: 7, rollover_out_cents: 3000,
    expired_cents: 600 }));
  assert.deepEqual([aged.expired_cents, aged.rollover_out_age_days],
    [600, 1]);
  assert.throws(() => validateSnapshot(snap({
    rollover_in_cents: 100, rollover_age_days: 8 })), SnapshotError);
  assert.throws(() => validateSnapshot(
    { ...snap(), email: "a@b.example" }), SnapshotError);
  assert.throws(() => validateSnapshot(snap({ date: "2026-02-30" })),
    SnapshotError);
  assert.throws(() => validateSnapshot(snap({
    allocations: [row(), row()], rollover_out_cents: 3200 })),
    SnapshotError);
});

test("pool series chain and aggregate report", () => {
  const day2 = snap({ date: "2026-12-24", already_spent_cents: 400,
    rollover_in_cents: 3600, rollover_age_days: 1,
    daily_pool_cents: 3600, rollover_out_cents: 3200 });
  const days = validateSeries([snap(), day2]);
  assert.equal(days[1]!.rollover_out_age_days, 2);
  assert.throws(() => validateSeries(
    [snap(), { ...day2, date: "2026-12-25" }]), SnapshotError);
  assert.throws(() => validateSeries(
    [snap(), { ...day2, already_spent_cents: 0,
      daily_pool_cents: 4000, rollover_out_cents: 3600 }]),
    SnapshotError);
  const report = poolReport([snap(), day2]);
  assert.deepEqual([report.days, report.used_cents_total,
    report.final_rollover_out_cents], [2, 800, 3200]);
  assert.ok(!JSON.stringify(report).includes("slot-a"));
});
