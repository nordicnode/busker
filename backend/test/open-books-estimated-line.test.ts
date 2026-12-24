// Open Books format v2 (ADR-0009 follow-up): estimated paid spend
// (worst-case settles: reserved_unknown + provider_over_cap) is its
// own line next to provider-reported spend. Totals are unchanged and
// still include the estimates. v1 stays readable or is rejected
// clearly.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildDailyRecord,
  OPEN_BOOKS_SCHEMA_VERSION,
  paidInferenceLines,
  reconcileDailyRecordWithLedger,
  validateDailyRecord,
  type DailyInput,
} from "../src/open-books.ts";
import { GENERATOR_VERSION, planStaticSite } from "../src/open-books-generator.ts";
import { generateLedgerCsv } from "../src/open-books-csv.ts";
import {
  LEDGER_ESTIMATED_SPEND_KIND,
  LEDGER_FORMAT_VERSION,
  validateLedgerCsv,
} from "../src/open-books-ledger.ts";
import {
  diffSnapshots,
  GENESIS_HASH,
  renderSnapshotDiff,
  SNAPSHOT_FORMAT_VERSION,
  SnapshotError,
  validateSnapshot,
} from "../src/open-books-snapshot-diff.ts";
import { costSourceReason, reconcileLedger } from "../src/ledger.ts";

type Rec = Record<string, unknown>;

const day = (over: Partial<DailyInput> = {}, ob: Partial<DailyInput["obligations"]> = {}): DailyInput => ({
  dayUtc: "2026-12-22", generation: 1, publishedAt: "2026-12-23T00:05:00Z",
  reconciliationStatus: "closed",
  received: { adCashMicros: 0, sponsorCashMicros: 2_500_000, creditsReceivedMicros: 0 },
  obligations: {
    paidInferenceCashMicros: 600_000, paidInferenceCreditMicros: 100_000,
    paidInferenceEstimatedMicros: 250_000,
    infraAccruedMicros: 333_334, clawbackReserveMicros: 0,
    refundsChargebacksMicros: 0, feesTaxesReserveMicros: 0,
    ...ob,
  },
  pool: {
    spendableStartMicros: 0, dailyPaidPoolMicros: 2_166_666,
    spendableEndMicros: 1_466_666, monthlySpentMicros: 1_033_334,
  },
  volume: {
    paidCallsDispatched: 12, byokCallsAttestedBand: "1_24",
    promoZeroCallsDispatched: 0, paidTokensIn: 100, paidTokensOut: 50,
    cachedTokens: 0, warmDenominatorTokens: 0, warmDenominatorFloorTokens: 1000,
    adImpressionsPaid: 0, adImpressionsHouse: 40, refusalsByReasonCode: {},
  },
  distinctAccounts: 100, largestPartyShareBps: 100,
  killSwitchStateAtClose: "normal", poolFrozen: false,
  ...over,
});

const v1Record = (): Rec => {
  const r = buildDailyRecord(day())!;
  const ob = { ...(r.obligations as Rec) };
  delete ob.paid_inference_reported_micros;
  delete ob.paid_inference_estimated_micros;
  return { ...r, schema_version: 1, obligations: ob };
};

// ---------------- daily record ----------------

test("v2 record: estimated is its own line, reported + estimated == unchanged total", () => {
  assert.equal(OPEN_BOOKS_SCHEMA_VERSION, 2);
  const r = buildDailyRecord(day())!;
  assert.ok(r);
  assert.equal(r.schema_version, 2);
  const ob = r.obligations as Record<string, number>;
  assert.equal(ob.paid_inference_cash_micros, 600_000, "total unchanged");
  assert.equal(ob.paid_inference_credit_micros, 100_000, "total unchanged");
  assert.equal(ob.paid_inference_estimated_micros, 250_000);
  assert.equal(ob.paid_inference_reported_micros, 450_000);
  assert.ok(validateDailyRecord(r));
  assert.deepEqual(paidInferenceLines(r), {
    schemaVersion: 2, totalMicros: 700_000, reportedMicros: 450_000, estimatedMicros: 250_000,
  });
});

test("v2 record: estimates above the total, or junk, publish nothing", () => {
  assert.equal(buildDailyRecord(day({}, { paidInferenceEstimatedMicros: 700_001 })), null);
  assert.equal(buildDailyRecord(day({}, { paidInferenceEstimatedMicros: -1 })), null);
  assert.equal(buildDailyRecord(day({}, { paidInferenceEstimatedMicros: 1.5 })), null);
  // All-estimated and none-estimated are both honest.
  assert.ok(buildDailyRecord(day({}, { paidInferenceEstimatedMicros: 700_000 })));
  assert.ok(buildDailyRecord(day({}, { paidInferenceEstimatedMicros: 0 })));
});

test("suppressed v2 day carries no obligations (unchanged banding)", () => {
  const r = buildDailyRecord(day({ distinctAccounts: 3 }))!;
  assert.equal(r.suppressed_small_day, true);
  assert.equal("obligations" in r, false);
  assert.ok(validateDailyRecord(r));
  assert.equal(paidInferenceLines(r), null);
  assert.equal(validateDailyRecord({ ...r, obligations: {} }), false);
});

test("v1 records stay readable; split is unknown (null), never 0", () => {
  const v1 = v1Record();
  assert.ok(validateDailyRecord(v1));
  assert.deepEqual(paidInferenceLines(v1), {
    schemaVersion: 1, totalMicros: 700_000, reportedMicros: null, estimatedMicros: null,
  });
});

test("records are rejected clearly: unknown version, mixed shapes, broken split", () => {
  const v2 = buildDailyRecord(day())!;
  for (const version of [0, 3, "2", null]) {
    assert.equal(validateDailyRecord({ ...v2, schema_version: version }), false, String(version));
  }
  // v1 label on a v2 body, v2 label on a v1 body.
  assert.equal(validateDailyRecord({ ...v2, schema_version: 1 }), false);
  assert.equal(validateDailyRecord({ ...v1Record(), schema_version: 2 }), false);
  const ob = v2.obligations as Rec;
  assert.equal(validateDailyRecord({ ...v2, obligations: { ...ob, paid_inference_estimated_micros: 1 } }), false);
  assert.equal(validateDailyRecord({ ...v2, obligations: { ...ob, extra_micros: 0 } }), false);
});

// ---------------- ledger reconciliation ----------------

const ev = (o: Rec) => ({
  event_id: "e1", request_id: "q1", scope: "global", kind: "reserve",
  funding: "paid", amount_usd_micros: 500_000, ceiling_usd_micros: 500_000,
  actual_usd_micros: null, day: "2026-12-22", provider_request_id: null,
  model: null, reason: null, ts: "2026-12-22T10:00:00Z", ...o,
});

test("record reconciles with the ledger: total and estimated line", () => {
  const ledger = reconcileLedger([
    ev({}),
    ev({ event_id: "e2", kind: "settle", amount_usd_micros: -250_000, actual_usd_micros: 250_000, ceiling_usd_micros: 500_000, reason: costSourceReason("provider_reported") }),
    ev({ event_id: "e3", request_id: "q2", ceiling_usd_micros: 200_000, amount_usd_micros: 200_000 }),
    ev({ event_id: "e4", request_id: "q2", kind: "settle", amount_usd_micros: 0, actual_usd_micros: 200_000, ceiling_usd_micros: 200_000, reason: costSourceReason("reserved_unknown") }),
    ev({ event_id: "e5", request_id: "q3", ceiling_usd_micros: 50_000, amount_usd_micros: 50_000 }),
    ev({ event_id: "e6", request_id: "q3", kind: "settle", amount_usd_micros: 0, actual_usd_micros: 50_000, ceiling_usd_micros: 50_000, reason: costSourceReason("provider_over_cap") }),
  ], "2026-12-22");
  assert.deepEqual(ledger.discrepancies, []);
  assert.equal(ledger.paidSettledMicros, 500_000);
  assert.equal(ledger.paidEstimatedMicros, 250_000);
  const record = buildDailyRecord(day({}, {
    paidInferenceCashMicros: 500_000, paidInferenceCreditMicros: 0,
    paidInferenceEstimatedMicros: ledger.paidEstimatedMicros,
  }))!;
  assert.deepEqual(reconcileDailyRecordWithLedger(record, ledger), []);
  const wrong = buildDailyRecord(day({}, {
    paidInferenceCashMicros: 500_000, paidInferenceCreditMicros: 0,
    paidInferenceEstimatedMicros: 0,
  }))!;
  assert.deepEqual(reconcileDailyRecordWithLedger(wrong, ledger), ["paid_inference_estimated_mismatch"]);
  assert.deepEqual(reconcileDailyRecordWithLedger(v1Record(), ledger),
    ["paid_inference_total_mismatch", "estimated_split_unknown_v1"]);
  assert.deepEqual(
    reconcileDailyRecordWithLedger(record, { paidSettledMicros: 1, paidEstimatedMicros: 2 }),
    ["ledger_invalid"]);
  assert.deepEqual(
    reconcileDailyRecordWithLedger(buildDailyRecord(day({ distinctAccounts: 2 }))!, ledger),
    ["record_unreadable_or_suppressed"]);
});

// ---------------- static generator ----------------

test("generator emits v2 data + manifest and shows the estimated line", () => {
  const result = planStaticSite([day()]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const manifest = JSON.parse(result.files.find((f) => f.path === "manifest.json")!.contents) as Rec;
  assert.equal(manifest.schema_version, 2);
  assert.equal(manifest.generator_version, GENERATOR_VERSION);
  assert.equal(GENERATOR_VERSION, 2);
  const data = JSON.parse(result.files.find((f) => f.path === "data/2026-12-22.g1.json")!.contents) as Rec;
  assert.equal((data.obligations as Rec).paid_inference_estimated_micros, 250_000);
  const html = result.files.find((f) => f.path === "days/2026-12-22.html")!.contents;
  assert.match(html, /Paid inference \(total\)<\/th><td>\$0\.7</);
  assert.match(html, /provider-reported<\/th><td>\$0\.45</);
  assert.match(html, /estimated \(worst case[^<]*<\/th><td>\$0\.25</);
});

test("generator rejects v1-shaped input clearly, never guesses the split", () => {
  const legacy = day() as unknown as Rec;
  const ob = { ...(legacy.obligations as Rec) };
  delete ob.paidInferenceEstimatedMicros;
  const r = planStaticSite([{ ...legacy, obligations: ob }]);
  assert.deepEqual(r, { ok: false, reasonCode: "legacy_input_missing_estimated", dayUtc: "2026-12-22" });
  const over = planStaticSite([day({}, { paidInferenceEstimatedMicros: 9_000_000 })]);
  assert.equal(over.ok === false && over.reasonCode, "record_null");
});

// ---------------- CSV ledger ----------------

const entries = (extra: Rec[] = []) => [
  { date: "2026-12-22", entry_id: "r1", kind: "revenue", category: "sponsor", amount_cents: 5000, counterparty_class: "sponsor", memo_code: "week" },
  { date: "2026-12-22", entry_id: "a1", kind: "pool_allocation", category: "pool", amount_cents: 4000, counterparty_class: "entity", memo_code: "daily" },
  { date: "2026-12-22", entry_id: "s1", kind: "pool_spend", category: "inference", amount_cents: 300, counterparty_class: "other_aggregate", memo_code: "provider_reported" },
  ...extra,
];

test("CSV v2: estimated spend is its own line; totals still include it", () => {
  assert.equal(LEDGER_FORMAT_VERSION, 2);
  const csv = generateLedgerCsv(entries([
    { date: "2026-12-22", entry_id: "s2", kind: LEDGER_ESTIMATED_SPEND_KIND, category: "inference", amount_cents: 200, counterparty_class: "other_aggregate", memo_code: "reserved_unknown" },
  ]));
  assert.match(csv, /,pool_spend_estimated,/);
  const s = validateLedgerCsv(csv);
  assert.equal(s.poolSpentCents, 500, "total includes the estimate");
  assert.equal(s.poolSpentReportedCents, 300);
  assert.equal(s.poolSpentEstimatedCents, 200);
  assert.equal(s.poolAvailableCents, 3500);
});

test("CSV v1 files (no estimated rows) still validate; estimate reads 0 rows", () => {
  const s = validateLedgerCsv(generateLedgerCsv(entries()));
  assert.equal(s.poolSpentCents, 300);
  assert.equal(s.poolSpentEstimatedCents, 0);
});

test("CSV zero-loss check counts estimated spend like real spend", () => {
  assert.throws(() => generateLedgerCsv([
    { date: "2026-12-22", entry_id: "r1", kind: "revenue", category: "sponsor", amount_cents: 100, counterparty_class: "sponsor", memo_code: "w" },
    { date: "2026-12-22", entry_id: "s1", kind: "pool_spend", category: "inference", amount_cents: 60, counterparty_class: "other_aggregate", memo_code: "x" },
    { date: "2026-12-22", entry_id: "s2", kind: LEDGER_ESTIMATED_SPEND_KIND, category: "inference", amount_cents: 41, counterparty_class: "other_aggregate", memo_code: "x" },
  ]), /zero-loss/);
});

// ---------------- snapshot diff ----------------

const H1 = "1".repeat(64);
const H2 = "2".repeat(64);
const snap = (o: Rec = {}) => ({
  date: "2026-12-22", entries: 3, revenue_cents: 5000, cost_cents: 0,
  pool_allocation_cents: 4000, pool_spend_cents: 300, reserve_cents: 1000,
  month_net_cents: 5000, head_hash: H1, ...o,
});

test("snapshot v2: estimated delta reported, v1 -> v2 is unknown not 0", () => {
  assert.equal(SNAPSHOT_FORMAT_VERSION, 2);
  const before = snap({ pool_spend_estimated_cents: 100 });
  const after = snap({ date: "2026-12-23", entries: 4, head_hash: H2, pool_spend_cents: 500, pool_spend_estimated_cents: 250 });
  const d = diffSnapshots(before, after);
  assert.equal(d.deltas.pool_spend_cents, 200, "total delta unchanged");
  assert.equal(d.pool_spend_estimated_delta_cents, 150);
  assert.deepEqual(d.format_versions, [2, 2]);
  assert.match(renderSnapshotDiff(d), /pool spend \+200c \(estimated \+150c\)/);
  const legacy = diffSnapshots(snap(), after);
  assert.equal(legacy.pool_spend_estimated_delta_cents, null);
  assert.match(renderSnapshotDiff(legacy), /estimated unknown/);
  // A plain v1 -> v1 diff is unchanged in shape and totals.
  assert.equal(diffSnapshots(snap(), snap({ date: "2026-12-23" })).no_change, true);
});

test("snapshot v2 fail closed: downgrade, shrinking or oversized estimate", () => {
  const v2 = snap({ pool_spend_estimated_cents: 100 });
  assert.throws(() => diffSnapshots(v2, snap({ date: "2026-12-23" })), /downgrade/);
  assert.throws(() => diffSnapshots(v2, snap({ date: "2026-12-23", pool_spend_estimated_cents: 99 })), SnapshotError);
  assert.throws(() => validateSnapshot(snap({ pool_spend_estimated_cents: 301 })), /exceeds total/);
  assert.throws(() => validateSnapshot(snap({ pool_spend_estimated_cents: -1 })), SnapshotError);
  assert.throws(() => diffSnapshots(v2, snap({ date: "2026-12-23", entries: 4, head_hash: H2, pool_spend_cents: 350, pool_spend_estimated_cents: 200 })), /grew more/);
  assert.throws(() => diffSnapshots(v2, snap({ pool_spend_estimated_cents: 101 })), /conflicting/);
  assert.equal(validateSnapshot(snap({ entries: 0, head_hash: GENESIS_HASH, pool_spend_cents: 0, pool_spend_estimated_cents: 0 })).pool_spend_estimated_cents, 0);
});
