// Core cases from BIZ exact pastes: pool allocation 32, sponsor
// calendar 36, OpenBooks snapshot diff 38 checks (see src headers).
import test from "node:test";
import assert from "node:assert/strict";
import { availablePoolCents, allocatePool, poolAggregateReport,
  AllocationError } from "../src/pool-allocation.ts";
import { SponsorCalendar, CalendarError }
  from "../src/sponsor-calendar.ts";
import { validateSnapshot, diffSnapshots, diffSeries,
  renderSnapshotDiff, SnapshotError, GENESIS_HASH }
  from "../src/open-books-snapshot-diff.ts";

const users = (n: number, kw = {}) => Array.from({ length: n },
  (_, i) => ({ user_ref: `user-${String(i).padStart(3, "0")}`, ...kw }));

test("pool received-only, reserve ceil, fail closed", () => {
  assert.equal(availablePoolCents(5000), 4000);
  assert.equal(availablePoolCents(501), 400);
  assert.equal(availablePoolCents(5000, 1500), 2500);
  assert.equal(availablePoolCents(5000, 99999), 0);
  assert.equal(availablePoolCents(null), 0);
  assert.equal(availablePoolCents(0), 0);
  assert.throws(() => availablePoolCents(true as never), AllocationError);
  assert.throws(() => availablePoolCents(-1), AllocationError);
});
test("pool equal split, remainder, cap, opt-in draft weight", () => {
  const eq = allocatePool(5000, users(4), 10000);
  assert.deepEqual(Object.values(eq.allocations), [1000, 1000, 1000, 1000]);
  assert.equal(eq.total_allocated_cents, 4000);
  const rem = allocatePool(1250, users(3), 10000);
  assert.deepEqual(Object.values(rem.allocations).sort(), [333, 333, 334]);
  assert.equal(rem.allocations["user-000"], 334);
  const cap = allocatePool(100000, users(2), 500);
  assert.deepEqual(Object.values(cap.allocations), [500, 500]);
  assert.equal(cap.unallocated_cents, 79000);
  assert.equal(cap.debt_created, false);
  const opt = allocatePool(5000,
    [{ user_ref: "user-a" }, { user_ref: "user-b", opted_in: true }],
    10000);
  assert.deepEqual(opt.allocations, { "user-a": 1000, "user-b": 3000 });
  const optCap = allocatePool(100000,
    [{ user_ref: "user-a" }, { user_ref: "user-b", opted_in: true }], 500);
  assert.deepEqual(optCap.allocations, { "user-a": 500, "user-b": 1500 });
  assert.equal(optCap.opt_in_cap_cents, 1500);
});
test("pool demand/used ceilings, skew, missing money, rejections", () => {
  assert.deepEqual(allocatePool(5000,
    [{ user_ref: "user-a", demand_cents: 100 }, { user_ref: "user-b" }],
    10000).allocations, { "user-a": 100, "user-b": 3900 });
  assert.deepEqual(allocatePool(5000,
    [{ user_ref: "user-a", used_cents: 900 }, { user_ref: "user-b" }],
    1000).allocations, { "user-a": 100, "user-b": 1000 });
  assert.equal(allocatePool(5000, users(2, { demand_cents: 0 }), 1000)
    .total_allocated_cents, 0);
  const missing = allocatePool(null, users(3), 1000);
  assert.equal(missing.pool_cents, 0);
  assert.deepEqual(Object.values(missing.allocations), [0, 0, 0]);
  assert.equal(allocatePool(0, users(3, { opted_in: true }), 1000)
    .total_allocated_cents, 0);
  const none = allocatePool(5000, [], 1000);
  assert.equal(none.unallocated_cents, 4000);
  assert.deepEqual(allocatePool(12500,
    [{ user_ref: "user-a", opted_in: true }, { user_ref: "user-b" },
     { user_ref: "user-c" }], 1000).allocations,
    { "user-a": 3000, "user-b": 1000, "user-c": 1000 });
  for (const bad of [
    [{ user_ref: "a@b.example" }],
    [{ user_ref: "user-a", email: "a@b.example" }],
    [{ user_ref: "user-a", code: "x=1" }],
    [{ user_ref: "user-a", region: "us" }],
    [{ user_ref: "user-a" }, { user_ref: "user-a" }],
    [{ user_ref: "user-a", demand_cents: -1 }],
    [{ user_ref: "user-a", opted_in: "yes" }],
  ]) assert.throws(() => allocatePool(5000, bad, 1000), AllocationError);
  assert.throws(() => allocatePool(5000, users(1), true as never),
    AllocationError);
  const report = poolAggregateReport(allocatePool(5000, users(4), 10000));
  assert.ok(!JSON.stringify(report).includes("user-000"));
  assert.equal(report.identities_included, false);
  assert.equal(report.users_funded, 4);
  assert.equal(report.min_allocation_cents, 1000);
});

const paid = (cal: SponsorCalendar, rid: string, ref: string,
  start: number, today = 0) => cal.request(rid, ref, start, today,
  { payment_status: "received_cleared", received_cents: 5000 });

test("calendar paid confirms, no double-book, FIFO promotion", () => {
  const cal = new SponsorCalendar();
  const s = paid(cal, "req-a", "slot-a", 10);
  assert.equal(s.status, "confirmed");
  assert.equal(s.start_day + s.days, 17);
  assert.equal(paid(cal, "req-b", "slot-b", 17).status, "confirmed");
  assert.equal(cal.calendar()[0]?.max_sponsors_at_once, 1);
  assert.equal(cal.calendar()[0]?.price_cents, 5000);
  assert.equal(cal.calendar()[0]?.impressions_promised, false);

  const q = new SponsorCalendar();
  paid(q, "req-a", "slot-a", 10);
  const b = paid(q, "req-b", "slot-b", 12);
  const c = paid(q, "req-c", "slot-c", 10);
  assert.equal(b.status, "waitlisted");
  assert.equal(q.queuePosition("req-b"), 1);
  assert.equal(q.queuePosition("req-c"), 2);
  assert.equal(q.queuePosition("req-a"), null);
  assert.deepEqual(q.cancel("req-a", 0), ["req-b"]);
  assert.equal(b.status, "confirmed");
  assert.equal(c.status, "waitlisted");
  assert.equal(q.confirmed().length, 1);
});
test("calendar unpaid/partial/issued never confirm or block", () => {
  const cal = new SponsorCalendar();
  const u = cal.request("req-u", "slot-u", 10, 0);
  const p = cal.request("req-p", "slot-p", 10, 0,
    { payment_status: "received_cleared", received_cents: 4999 });
  const i = cal.request("req-i", "slot-i", 20, 0,
    { payment_status: "issued", received_cents: 5000 });
  assert.deepEqual([u.status, p.status, i.status],
    ["waitlisted", "waitlisted", "waitlisted"]);
  assert.equal(paid(cal, "req-a", "slot-a", 10).status, "confirmed");
  cal.markPaid("req-u", 5000, 0);
  assert.equal(u.status, "waitlisted");
  cal.cancel("req-a", 0);
  assert.equal(u.status, "confirmed");
  assert.equal(p.status, "waitlisted");
  const old = new SponsorCalendar();
  assert.equal(paid(old, "req-old", "slot-old", 5, 10).status, "expired");
  const w = old.request("req-w", "slot-w", 12, 10);
  old.promote(13);
  assert.equal(w.status, "expired");
});
test("calendar next-available, roll-forward, idempotency, rejects", () => {
  const cal = new SponsorCalendar();
  paid(cal, "req-a", "slot-a", 10);
  paid(cal, "req-b", "slot-b", 17);
  assert.equal(cal.nextAvailable(10), 24);
  assert.equal(cal.nextAvailable(0), 0);
  assert.equal(cal.nextAvailable(3), 3);
  assert.equal(cal.nextAvailable(4), 24);
  assert.deepEqual(cal.rollForward("req-a", 7, "roll_forward"),
    ["segment", 24, 31]);
  assert.deepEqual(cal.confirmed().map((s) => [s.sponsor_ref, s.start_day]),
    [["slot-a", 10], ["slot-b", 17], ["slot-a", 24]]);

  const ext = new SponsorCalendar();
  paid(ext, "req-a", "slot-a", 10);
  assert.deepEqual(ext.rollForward("req-a", 3, "roll_forward"),
    ["extended", 17, 20]);
  assert.throws(() => ext.rollForward("req-a", 2, "refund"), CalendarError);
  assert.throws(() => ext.rollForward("req-a", 2, null), CalendarError);
  assert.throws(() => ext.rollForward("req-a", 8, "roll_forward"),
    CalendarError);

  const idem = new SponsorCalendar();
  const a1 = paid(idem, "req-a", "slot-a", 10);
  assert.equal(paid(idem, "req-a", "slot-a", 10), a1);
  assert.equal(idem.slots.length, 1);
  assert.throws(() => paid(idem, "req-a", "slot-a", 20), CalendarError);
  assert.throws(() => idem.request("req-x", "slot-x", 30, 0,
    { pricing_model: "cpm" }), CalendarError);
  assert.throws(() => idem.request("req-x", "slot-x", 30, 0,
    { amount_cents: 6000 }), CalendarError);
  assert.throws(() => idem.request("req-x", "a@b.example", 30, 0),
    CalendarError);
  assert.throws(() => idem.request("req-x", "slot-x", true as never, 0),
    CalendarError);
  assert.throws(() => idem.cancel("req-zz", 0), CalendarError);
  assert.deepEqual(idem.cancel("req-a", 0), []);
  assert.deepEqual(idem.cancel("req-a", 0), []);
});

const H1 = "a".repeat(64), H2 = "b".repeat(64);
const snap = (kw = {}) => ({ date: "2026-12-23", entries: 0,
  revenue_cents: 0, cost_cents: 0, pool_allocation_cents: 0,
  pool_spend_cents: 0, reserve_cents: 0, month_net_cents: 0,
  head_hash: GENESIS_HASH, ...kw });
const paidSnap = snap({ date: "2026-12-24", entries: 3,
  revenue_cents: 5000, pool_allocation_cents: 4000, reserve_cents: 1000,
  month_net_cents: 5000, head_hash: H1 });

test("snapshot diff honest zero, paid week, spend, render", () => {
  const zero = diffSnapshots(snap(), snap({ date: "2026-12-24" }));
  assert.equal(zero.no_change, true);
  assert.equal(zero.consecutive, true);
  assert.ok(!Object.values(zero.deltas).some(Boolean));
  assert.equal(zero.pool_balance_after_cents, 0);
  assert.equal(zero.identities_included, false);
  assert.equal(zero.spend_authorized, false);
  const d = diffSnapshots(snap(), paidSnap);
  assert.equal(d.deltas.revenue_cents, 5000);
  assert.equal(d.deltas.entries, 3);
  assert.equal(d.pool_balance_after_cents, 4000);
  assert.equal(d.month_net_delta_cents, 5000);
  assert.equal(d.no_change, false);
  const spent = snap({ date: "2026-12-25", entries: 4,
    revenue_cents: 5000, pool_allocation_cents: 4000,
    pool_spend_cents: 1500, reserve_cents: 1000,
    month_net_cents: 5000, head_hash: H2 });
  assert.equal(diffSnapshots(paidSnap, spent).pool_balance_after_cents,
    2500);
  assert.throws(() => diffSnapshots(paidSnap, snap({ date: "2026-12-25",
    entries: 4, revenue_cents: 5000, pool_allocation_cents: 4000,
    pool_spend_cents: 4001, reserve_cents: 1000,
    month_net_cents: 5000, head_hash: H2 })), SnapshotError);
  assert.deepEqual(diffSeries([]), []);
  assert.deepEqual(diffSeries([snap()]), []);
  assert.equal(diffSeries([snap(), paidSnap, spent]).length, 2);
  assert.throws(() => diffSeries([paidSnap, snap()]), SnapshotError);
  const text = renderSnapshotDiff(d);
  assert.match(text, /revenue \+5000c/);
  assert.match(text, /balance 0c -> 4000c/);
  assert.match(text, /no user identities/);
  assert.match(renderSnapshotDiff(
    diffSnapshots(snap(), snap({ date: "2026-12-24" }))), /No change\./);
});
test("snapshot cap, append-only, hash, dates, shape fail closed", () => {
  assert.equal(validateSnapshot(snap({ entries: 1, month_net_cents: -1000,
    head_hash: H1 })).month_net_cents, -1000);
  assert.throws(() => validateSnapshot(snap({ month_net_cents: -1001 })),
    SnapshotError);
  assert.throws(() => diffSnapshots(paidSnap, snap({ date: "2026-12-25",
    entries: 3, revenue_cents: 4999, pool_allocation_cents: 4000,
    reserve_cents: 1000, month_net_cents: 4999, head_hash: H1 })),
    SnapshotError);
  assert.throws(() => diffSnapshots(paidSnap, snap({ date: "2026-12-25",
    entries: 2, revenue_cents: 5000, pool_allocation_cents: 4000,
    reserve_cents: 1000, month_net_cents: 5000, head_hash: H1 })),
    SnapshotError);
  assert.throws(() => diffSnapshots(snap(),
    snap({ date: "2026-12-24", head_hash: H1 })), SnapshotError);
  assert.throws(() => diffSnapshots(paidSnap, snap({ date: "2026-12-25",
    entries: 4, revenue_cents: 5000, pool_allocation_cents: 4000,
    reserve_cents: 1000, month_net_cents: 5000, head_hash: H1 })),
    SnapshotError);
  assert.throws(() => validateSnapshot(snap({ entries: 1 })),
    SnapshotError);
  assert.throws(() => validateSnapshot(snap({ head_hash: H1 })),
    SnapshotError);
  assert.throws(() => diffSnapshots(paidSnap, snap()), SnapshotError);
  assert.throws(() => diffSnapshots(snap(),
    { ...paidSnap, date: "2026-12-23" }), SnapshotError);
  const gap = diffSnapshots(snap(), snap({ date: "2026-12-27" }));
  assert.equal(gap.gap_days, 4);
  assert.equal(gap.consecutive, false);
  const roll = diffSnapshots(
    snap({ date: "2026-12-31", entries: 3, revenue_cents: 5000,
      pool_allocation_cents: 4000, reserve_cents: 1000,
      month_net_cents: 5000, head_hash: H1 }),
    snap({ date: "2027-01-01", entries: 3, revenue_cents: 5000,
      pool_allocation_cents: 4000, reserve_cents: 1000,
      month_net_cents: 0, head_hash: H1 }));
  assert.equal(roll.month_net_delta_cents, null);
  assert.equal(roll.no_change, true);
  for (const bad of [
    snap({ email: "a@b.example" }), snap({ note: "hi" }),
    snap({ revenue_cents: true }), snap({ revenue_cents: 1.5 }),
    snap({ cost_cents: -1 }), snap({ head_hash: "xyz" }),
    snap({ date: "2026-02-30" }), snap({ pool_balance_cents: 999 }),
  ]) assert.throws(() => validateSnapshot(bad), SnapshotError);
  const missing = { ...snap() } as Record<string, unknown>;
  delete missing.reserve_cents;
  assert.throws(() => validateSnapshot(missing), SnapshotError);
});
