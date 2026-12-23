import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CreditsPool,
  OUT_OF_POCKET_CAP_CENTS,
} from "../src/credits-rollover.ts";
import {
  LEDGER_GENESIS,
  LEDGER_HEADER,
  LedgerError,
  ledgerEntryHash,
  validateLedger,
  validateLedgerCsv,
  type LedgerRow,
} from "../src/open-books-ledger.ts";

test("credits pool fails closed when received data missing/invalid", () => {
  assert.equal(new CreditsPool().spendableCents(), 0);
  assert.equal(new CreditsPool(null).allocate(1, 100), 0);
  assert.equal(new CreditsPool(-5).spendableCents(), 0);
  assert.equal(new CreditsPool(10_000, -1).spendableCents(), 0);
  assert.equal(OUT_OF_POCKET_CAP_CENTS, 1000);
});

test("credits spendable deducts undelivered and 20% clawback", () => {
  const pool = new CreditsPool(10_000, 1_000);
  assert.equal(pool.clawbackReserveCents(), 2_000);
  assert.equal(pool.spendableCents(), 7_000);
});

test("credits allocate/available/spend FIFO, no debt", () => {
  const pool = new CreditsPool(10_000);
  assert.equal(pool.allocate(1, 5_000), 5_000);
  assert.equal(pool.allocate(2, 5_000), 3_000); // capped at spendable 8000
  assert.equal(pool.availableCents(2), 8_000);
  assert.equal(pool.spend(2, 8_001), false); // refused in full
  assert.equal(pool.availableCents(2), 8_000);
  assert.equal(pool.spend(2, 6_000), true); // FIFO: day1 gone, day2 left 2000
  assert.equal(pool.availableCents(2), 2_000);
  assert.equal(pool.spend(2, 0), false);
  assert.equal(pool.spendableCents(), 2_000);
});

test("credits buckets expire after 7-day rollover window", () => {
  const pool = new CreditsPool(10_000);
  pool.allocate(1, 4_000);
  assert.equal(pool.availableCents(8), 4_000); // age 7 still live
  assert.equal(pool.availableCents(9), 0); // age 8 expired
  assert.equal(pool.expire(9), 4_000);
  assert.equal(pool.buckets.length, 0);
});

function chained(
  partials: Array<Partial<LedgerRow>>,
): LedgerRow[] {
  let prev = LEDGER_GENESIS;
  return partials.map((p, i) => {
    const row = {
      date: "2026-12-23",
      entry_id: `e${i + 1}`,
      kind: "revenue",
      category: "sponsor",
      amount_cents: "1000",
      currency: "USD",
      counterparty_class: "sponsor",
      memo_code: "flat_support",
      prev_hash: prev,
      entry_hash: "",
      ...p,
    } as LedgerRow;
    row.entry_hash = ledgerEntryHash(prev, row);
    prev = row.entry_hash;
    return row;
  });
}

test("ledger validates hash-chained zero-loss summary", () => {
  const rows = chained([
    { kind: "revenue", amount_cents: "10000" },
    { kind: "cost", category: "infra", counterparty_class: "infra", amount_cents: "500" },
    { kind: "reserve", category: "clawback", counterparty_class: "other_aggregate", amount_cents: "2000" },
    { kind: "pool_allocation", category: "pool", counterparty_class: "other_aggregate", amount_cents: "7500" },
    { kind: "pool_spend", category: "inference", counterparty_class: "other_aggregate", amount_cents: "3000" },
  ]);
  const s = validateLedger(rows);
  assert.equal(s.entries, 5);
  assert.equal(s.netCents, 9_500);
  assert.equal(s.poolAvailableCents, 4_500);
  assert.equal(s.headHash, rows[4]!.entry_hash);
});

test("ledger rejects pool spend before revenue received (pool $0)", () => {
  const rows = chained([
    { kind: "pool_spend", category: "inference", counterparty_class: "other_aggregate", amount_cents: "1" },
  ]);
  assert.throws(() => validateLedger(rows), LedgerError);
});

test("ledger rejects monthly net below -$10 cap", () => {
  const rows = chained([
    { kind: "cost", category: "infra", counterparty_class: "infra", amount_cents: "1001" },
  ]);
  assert.throws(() => validateLedger(rows), /monthly net below/);
});

test("ledger rejects tampered hash, duplicate id, email, bad kind", () => {
  const good = chained([{ kind: "revenue" }]);
  const tampered = [{ ...good[0]!, amount_cents: "9999" }];
  assert.throws(() => validateLedger(tampered), /entry_hash mismatch/);
  const dup = chained([{ kind: "revenue" }, { kind: "revenue", entry_id: "e1" }]);
  assert.throws(() => validateLedger(dup), /duplicate/);
  const email = chained([{ memo_code: "a@b.example" }]);
  assert.throws(() => validateLedger(email), /personal data/);
  const kind = chained([{ kind: "cpm" }]);
  assert.throws(() => validateLedger(kind), /bad kind/);
});

test("ledger CSV exact header, quoted fields, forbidden columns", () => {
  const rows = chained([
    { kind: "revenue", amount_cents: "2000", memo_code: "flat,support" },
  ]);
  const csv = [
    LEDGER_HEADER.join(","),
    LEDGER_HEADER.map((k) => {
      const v = rows[0]![k];
      return v.includes(",") ? `"${v}"` : v;
    }).join(","),
  ].join("\n") + "\n";
  assert.equal(validateLedgerCsv(csv).revenueCents, 2000);
  assert.throws(() => validateLedgerCsv(""), /header required/);
  assert.throws(
    () => validateLedgerCsv("date,email\n2026-12-23,x\n"),
    /personal-data columns forbidden/,
  );
  assert.throws(
    () => validateLedgerCsv("date,entry_id\n2026-12-23,e1\n"),
    /header must be exactly/,
  );
});
