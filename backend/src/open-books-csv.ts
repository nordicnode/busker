// OpenBooks CSV generator (BIZ lane, nordicnode0010@gmail.com).
// Selective TS port of exact paste busker_openbooks_csv_generator_
// 20261223_v1.py (5,591 B, sha256 34658d57…) + tests (5,314 B,
// 3b12bfe5…, 13 tests). Aggregate entries -> hash-chained ledger CSV,
// validated whole by open-books-ledger.ts (PR #40) before emitting;
// invalid input emits nothing. Distinct from open-books-generator.ts
// (static site plan). Publishes nothing, moves no money.

import {
  LEDGER_COUNTERPARTY_CLASSES, LEDGER_GENESIS, LEDGER_HEADER,
  LEDGER_KINDS, LedgerError, ledgerEntryHash, validateLedger,
  type LedgerRow,
} from "./open-books-ledger.ts";

export class OpenBooksCsvError extends Error {}

const REQUIRED = ["date", "entry_id", "kind", "category", "amount_cents",
  "counterparty_class", "memo_code"];
const ALLOWED = new Set([...REQUIRED, "currency"]);
const CODE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function entry(raw: unknown, index: number): LedgerRow {
  const where = `entry ${index}`;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new OpenBooksCsvError(`${where}: must be an object`);
  }
  const e = raw as Record<string, unknown>;
  const unknown = Object.keys(e).filter((k) => !ALLOWED.has(k));
  if (unknown.length) {
    throw new OpenBooksCsvError(
      `${where}: unknown/personal fields ${unknown.sort().join(",")}`);
  }
  const missing = REQUIRED.filter((k) => !(k in e));
  if (missing.length) {
    throw new OpenBooksCsvError(`${where}: missing ${missing.join(",")}`);
  }
  for (const k of ["date", "entry_id", "kind", "category",
    "counterparty_class", "memo_code"]) {
    if (typeof e[k] !== "string" || !(e[k] as string).trim()) {
      throw new OpenBooksCsvError(`${where}: ${k} must be a non-empty string`);
    }
  }
  if (!ID_RE.test(e.entry_id as string)) {
    throw new OpenBooksCsvError(`${where}: entry_id must be a machine code`);
  }
  for (const k of ["category", "memo_code"]) {
    if (!CODE_RE.test(e[k] as string)) {
      throw new OpenBooksCsvError(`${where}: ${k} must be a machine code, no free text`);
    }
  }
  if (!LEDGER_KINDS.has(e.kind as string)) {
    throw new OpenBooksCsvError(`${where}: bad kind ${String(e.kind)}`);
  }
  if (!LEDGER_COUNTERPARTY_CLASSES.has(e.counterparty_class as string)) {
    throw new OpenBooksCsvError(
      `${where}: counterparty_class must be aggregate`);
  }
  if ((e.currency ?? "USD") !== "USD") {
    throw new OpenBooksCsvError(`${where}: currency must be USD`);
  }
  if (typeof e.amount_cents !== "number"
    || !Number.isInteger(e.amount_cents)) {
    throw new OpenBooksCsvError(`${where}: amount_cents must be integer cents`);
  }
  if (e.amount_cents <= 0) {
    throw new OpenBooksCsvError(`${where}: amount_cents must be > 0`);
  }
  return { date: e.date as string, entry_id: e.entry_id as string,
    kind: e.kind as string, category: e.category as string,
    amount_cents: String(e.amount_cents), currency: "USD",
    counterparty_class: e.counterparty_class as string,
    memo_code: e.memo_code as string, prev_hash: "", entry_hash: "" };
}

/** Entries -> validated ledger rows with hash chain filled in. */
export function generateLedgerRows(input: unknown): LedgerRow[] {
  let entries = input;
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    const keys = Object.keys(input);
    if (keys.length !== 1 || keys[0] !== "entries") {
      throw new OpenBooksCsvError(
        'top level must be a list or {"entries": [...]}');
    }
    entries = (input as { entries: unknown }).entries;
  }
  if (!Array.isArray(entries)) {
    throw new OpenBooksCsvError('top level must be a list or {"entries": [...]}');
  }
  const rows: LedgerRow[] = [];
  let prev = LEDGER_GENESIS;
  entries.forEach((raw, i) => {
    const row = entry(raw, i + 1);
    row.prev_hash = prev;
    row.entry_hash = ledgerEntryHash(prev, row);
    rows.push(row);
    prev = row.entry_hash;
  });
  try {
    validateLedger(rows); // zero-loss / cap / dates / duplicates
  } catch (err) {
    if (err instanceof LedgerError) throw new OpenBooksCsvError(err.message);
    throw err;
  }
  return rows;
}

/** Entries -> ledger CSV text (header only when empty: honest zero). */
export function generateLedgerCsv(input: unknown): string {
  const rows = generateLedgerRows(input);
  const lines = [LEDGER_HEADER.join(",")];
  for (const row of rows) lines.push(LEDGER_HEADER.map((k) => row[k]).join(","));
  return `${lines.join("\n")}\n`;
}
