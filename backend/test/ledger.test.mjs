// Open Books internal ledger tests: zero revenue at house-only
// launch, public fields blocked pending Mikey's decision,
// fail-closed budget, append-only corrections, never-collect.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  OUT_OF_POCKET_CAP_MINOR, PUBLIC_MONTH_FIELDS, createLedger,
  validateLedgerEntry,
} from "../src/ads/ledger.mjs";

const base = {
  entryId: "e1", month: "2026-12", date: "2026-12-23",
  kind: "house_delivery", amountMinor: 0, served: 10, viewable: 8,
  clicked: 1, recordedBy: "hal", recordedAt: "2026-12-23",
};
const cash = (over = {}) => ({
  entryId: "c1", month: "2026-12", date: "2026-12-20",
  kind: "cash_received", amountMinor: 5000, recordedBy: "hal",
  recordedAt: "2026-12-20", ...over,
});
const reconciled = (ledger, amountMinor = 0) => ledger.append({
  entryId: "r1", month: "2026-12", date: "2026-12-31",
  kind: "reconciliation", amountMinor, recordedBy: "hal",
  recordedAt: "2027-01-05",
});

test("house-only launch: zero revenue, delivery separate counters", () => {
  const ledger = createLedger();
  assert.equal(ledger.append(base).ok, true);
  const s = ledger.monthSummary("2026-12");
  assert.equal(s.revenueMinor, 0);
  assert.equal(s.cashReceivedNetMinor, 0);
  assert.deepEqual(s.houseDelivery, { served: 10, viewable: 8, clicked: 1 });
  assert.equal(s.netMonthMinor, 0);
});

test("house delivery with money and suppressed revenue kinds refused", () => {
  const ledger = createLedger();
  assert.ok(ledger.append({ ...base, amountMinor: 100 }).reasons
    .includes("house_delivery_not_zero"));
  for (const kind of ["direct_revenue", "affiliate_revenue",
      "sponsor_revenue", "gravity_revenue"])
    assert.ok(ledger.append(cash({ kind })).reasons
      .includes("suppressed_revenue_kind"), kind);
  assert.equal(ledger.entries().length, 0);
});

test("public summary blocked without Mikey decision (OB-P14)", () => {
  const ledger = createLedger();
  ledger.append(base); reconciled(ledger);
  assert.deepEqual(ledger.publicSummary("2026-12", { asOf: "2027-02-01" }),
    { ok: false, reason: "public_fields_mikey_decision_pending" });
  // Partial decision still blocked.
  assert.equal(ledger.publicSummary("2026-12",
    { publicApprovedBy: "mikey", asOf: "2027-02-01" }).ok, false);
});

test("public projection is allowlist-only, monthly, delayed", () => {
  const ledger = createLedger();
  ledger.append(cash({ counterparty: "Secret Co", notes: "private terms" }));
  reconciled(ledger);
  const decision = { publicApprovedBy: "mikey",
    publicApprovedAt: "2027-01-10" };
  // Too early: month end + 15 days not reached.
  assert.equal(ledger.publicSummary("2026-12",
    { ...decision, asOf: "2027-01-14" }).reason,
    "month_not_closed_or_delay");
  const result = ledger.publicSummary("2026-12",
    { ...decision, asOf: "2027-01-15" });
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result.summary).sort(),
    [...PUBLIC_MONTH_FIELDS].sort());
  assert.equal(result.summary.cashReceivedNetUsd, 50);
  const text = JSON.stringify(result.summary);
  assert.ok(!text.includes("Secret") && !text.includes("private terms"));
});

test("budget fail-closed: unreconciled, variance, unverified, no funds", () => {
  const ledger = createLedger();
  ledger.append(cash());
  assert.equal(ledger.paidInferenceBudget("2026-12").reason,
    "not_reconciled");
  reconciled(ledger, 1);
  assert.equal(ledger.paidInferenceBudget("2026-12").reason,
    "variance_nonzero");
  const clean = createLedger();
  clean.append(cash()); reconciled(clean);
  assert.equal(clean.paidInferenceBudget("2026-12").budgetMinor, 5000);
  clean.append(cash({ entryId: "u1", status: "unverified" }));
  assert.equal(clean.paidInferenceBudget("2026-12").reason,
    "unverified_entries");
  const empty = createLedger();
  reconciled(empty);
  assert.deepEqual(empty.paidInferenceBudget("2026-12"),
    { budgetMinor: 0, reason: "no_received_funds" });
});

test("pending/forecast never count as received", () => {
  const ledger = createLedger();
  ledger.append(cash({ status: "pending" }));
  ledger.append(cash({ entryId: "c2", status: "forecast" }));
  reconciled(ledger);
  assert.equal(ledger.monthSummary("2026-12").revenueMinor, 0);
  assert.equal(ledger.paidInferenceBudget("2026-12").budgetMinor, 0);
});

test("append-only: duplicates refused, reversal cancels, original kept", () => {
  const ledger = createLedger();
  ledger.append(cash({ externalRef: "pay-1" }));
  assert.ok(ledger.append(cash()).reasons.includes("duplicate_entry_id"));
  assert.ok(ledger.append(cash({ entryId: "c9", externalRef: "pay-1" }))
    .reasons.includes("duplicate_external_ref"));
  assert.equal(ledger.append({
    entryId: "rev1", month: "2026-12", date: "2026-12-21",
    kind: "reversal", amountMinor: 5000, reversesEntryId: "c1",
    recordedBy: "hal", recordedAt: "2026-12-21",
  }).ok, true);
  assert.equal(ledger.monthSummary("2026-12").revenueMinor, 0);
  assert.equal(ledger.entries().length, 2); // original preserved
});

test("out-of-pocket cap breach flagged and budget zero", () => {
  const ledger = createLedger();
  ledger.append(cash({ kind: "out_of_pocket",
    amountMinor: OUT_OF_POCKET_CAP_MINOR + 1 }));
  reconciled(ledger);
  const s = ledger.monthSummary("2026-12");
  assert.equal(s.outOfPocketCapBreached, true);
  assert.equal(ledger.paidInferenceBudget("2026-12").reason,
    "out_of_pocket_cap_breached");
});

test("never-collect and unknown fields refused (OB-P11)", () => {
  assert.ok(validateLedgerEntry({ ...base, notes: "mail a@b.example" })
    .includes("never_collect_field"));
  assert.ok(validateLedgerEntry({ ...base, prompt: "hi" })
    .some((r) => r.startsWith("unknown_field")));
  assert.ok(validateLedgerEntry({ ...base, install_day_hash: "x" })
    .length > 0);
  assert.ok(validateLedgerEntry(cash({ amountMinor: 10.5 }))
    .includes("amount_invalid")); // integer minor units only
  assert.ok(validateLedgerEntry(cash({ currency: "EUR" }))
    .includes("currency_not_usd"));
});

test("zero-activity month explicit, sign-preserving rounding", () => {
  const ledger = createLedger();
  reconciled(ledger);
  const decision = { publicApprovedBy: "mikey",
    publicApprovedAt: "2027-01-10", asOf: "2027-02-01" };
  const zero = ledger.publicSummary("2026-12", decision);
  assert.equal(zero.summary.zeroCheck, "checked, $0 activity");
  assert.equal(zero.summary.cashReceivedNetUsd, 0);
  const small = createLedger();
  small.append(cash({ kind: "inference_cost", amountMinor: 40 }));
  reconciled(small);
  const result = small.publicSummary("2026-12", decision);
  assert.equal(result.summary.netMonthUsd, -0.4); // not rounded to $0
});

test("no network/storage/env/clock in source", () => {
  const source = readFileSync(
    new URL("../src/ads/ledger.mjs", import.meta.url), "utf8");
  assert.ok(!/fetch\(|node:http|node:net|node:dns|process\.env|Date\.now/
    .test(source));
});
