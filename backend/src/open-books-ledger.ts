// OpenBooks CSV ledger validator/summariser (BIZ lane,
// nordicnode0010@gmail.com). Ported from exact paste delivery
// busker_openbooks_ledger_20261223_v1.py (6,037 bytes, SHA-256
// 4f16e92f94c71c9b1843420889483e5ec010c5ab116b96774d31107e66c0642c).
//
// Aggregate-only, no personal data. Zero-loss rules enforced:
// - paid pool spend never exceeds revenue received minus costs minus
//   reserve at any point in chronological order (fail closed: pool
//   is $0 until revenue/credits are actually received and recorded);
// - monthly net (revenue - costs) never below -$10.00 (hard
//   out-of-pocket cap);
// - append-only hash chain:
//   entry_hash = sha256(prev_hash + "|" + canonical fields).
//
// Validation only: publishes nothing, moves no money. The daily
// record builder in open-books.ts is unchanged.

import { isValidUtcDay, sha256Hex } from "./open-books.ts";

export const LEDGER_HEADER = [
  "date", "entry_id", "kind", "category", "amount_cents",
  "currency", "counterparty_class", "memo_code",
  "prev_hash", "entry_hash",
] as const;
export type LedgerField = (typeof LEDGER_HEADER)[number];
export type LedgerRow = Record<LedgerField, string>;

/** Ledger CSV format version. v2 (2026-12-23, ADR-0009 follow-up)
 * adds kind `pool_spend_estimated`: paid pool spend settled as a
 * worst case (cost_source reserved_unknown / provider_over_cap),
 * published as its own line. It counts toward pool spend exactly
 * like `pool_spend` (totals and zero-loss checks unchanged). The
 * header is unchanged, so a v1 file (no estimated rows) still
 * validates as-is. */
export const LEDGER_FORMAT_VERSION = 2;
export const LEDGER_ESTIMATED_SPEND_KIND = "pool_spend_estimated";
export const LEDGER_KINDS = new Set([
  "revenue", "cost", "pool_allocation", "pool_spend", "reserve",
  LEDGER_ESTIMATED_SPEND_KIND,
]);
export const LEDGER_COUNTERPARTY_CLASSES = new Set([
  "sponsor", "lab", "processor", "infra", "entity", "other_aggregate",
]);
export const LEDGER_FORBIDDEN_HEADERS = new Set([
  "name", "email", "phone", "address", "user",
  "user_id", "username", "account", "card", "ip",
]);
export const LEDGER_GENESIS = "0".repeat(64);
export const LEDGER_MONTHLY_CAP_CENTS = 1000; // $10/month hard cap

const EMAIL_RE = /[^@\s]+@[^@\s]+\.[^@\s]+/;

export class LedgerError extends Error {}

export function ledgerEntryHash(prevHash: string, row: LedgerRow): string {
  const canonical = LEDGER_HEADER.slice(0, -2).map((k) => row[k]).join("|");
  return sha256Hex(`${prevHash}|${canonical}`);
}

export interface LedgerSummary {
  entries: number;
  revenueCents: number;
  costsCents: number;
  netCents: number;
  reserveCents: number;
  poolAllocatedCents: number;
  /** Total pool spend, estimates included (unchanged meaning). */
  poolSpentCents: number;
  /** v2 split of poolSpentCents: provider-reported vs estimated. */
  poolSpentReportedCents: number;
  poolSpentEstimatedCents: number;
  poolAvailableCents: number;
  headHash: string;
}

/** Validate ledger rows; returns summary or throws LedgerError. */
export function validateLedger(rows: readonly LedgerRow[]): LedgerSummary {
  const seenIds = new Set<string>();
  let prevHash = LEDGER_GENESIS;
  const totals = new Map<string, number>();
  const monthlyNet = new Map<string, number>();
  let cumRevenue = 0;
  let cumCost = 0;
  let cumReserve = 0;
  let cumPoolSpend = 0;
  let lastDate: string | null = null;

  rows.forEach((row, index) => {
    const i = index + 2; // line 1 is the header
    const keys = Object.keys(row ?? {});
    if (keys.length !== LEDGER_HEADER.length
      || !LEDGER_HEADER.every((k) => keys.includes(k))) {
      throw new LedgerError(`line ${i}: columns must be exactly ${LEDGER_HEADER}`);
    }
    for (const value of Object.values(row)) {
      if (typeof value !== "string") {
        throw new LedgerError(`line ${i}: all fields must be strings`);
      }
      if (EMAIL_RE.test(value)) {
        throw new LedgerError(`line ${i}: personal data (email-like) forbidden`);
      }
    }
    if (!isValidUtcDay(row.date)) {
      throw new LedgerError(`line ${i}: bad date ${row.date}`);
    }
    if (lastDate !== null && row.date < lastDate) {
      throw new LedgerError(`line ${i}: dates must be non-decreasing (append-only)`);
    }
    lastDate = row.date;
    if (!row.entry_id || seenIds.has(row.entry_id)) {
      throw new LedgerError(`line ${i}: entry_id missing or duplicate`);
    }
    seenIds.add(row.entry_id);
    if (!LEDGER_KINDS.has(row.kind)) {
      throw new LedgerError(`line ${i}: bad kind ${row.kind}`);
    }
    if (!LEDGER_COUNTERPARTY_CLASSES.has(row.counterparty_class)) {
      throw new LedgerError(
        `line ${i}: counterparty_class must be aggregate, got ${row.counterparty_class}`,
      );
    }
    if (row.currency !== "USD") {
      throw new LedgerError(`line ${i}: currency must be USD`);
    }
    if (!/^\d+$/.test(row.amount_cents)
      || !Number.isSafeInteger(Number(row.amount_cents))) {
      throw new LedgerError(`line ${i}: amount_cents must be integer cents`);
    }
    const amount = Number(row.amount_cents);
    if (amount <= 0) {
      throw new LedgerError(
        `line ${i}: amount_cents must be > 0 (corrections are reversing entries, not negatives)`,
      );
    }
    if (row.prev_hash !== prevHash) {
      throw new LedgerError(`line ${i}: prev_hash breaks the chain`);
    }
    if (row.entry_hash !== ledgerEntryHash(prevHash, row)) {
      throw new LedgerError(`line ${i}: entry_hash mismatch (tamper or error)`);
    }
    prevHash = row.entry_hash;

    totals.set(row.kind, (totals.get(row.kind) ?? 0) + amount);
    const month = row.date.slice(0, 7);
    if (row.kind === "revenue") {
      cumRevenue += amount;
      monthlyNet.set(month, (monthlyNet.get(month) ?? 0) + amount);
    } else if (row.kind === "cost") {
      cumCost += amount;
      const net = (monthlyNet.get(month) ?? 0) - amount;
      monthlyNet.set(month, net);
      if (net < -LEDGER_MONTHLY_CAP_CENTS) {
        throw new LedgerError(
          `line ${i}: monthly net below -$10 cap in ${month}`,
        );
      }
    } else if (row.kind === "reserve") {
      cumReserve += amount;
    } else if (row.kind === "pool_spend"
      || row.kind === LEDGER_ESTIMATED_SPEND_KIND) {
      cumPoolSpend += amount;
      const available = cumRevenue - cumCost - cumReserve;
      if (cumPoolSpend > Math.max(0, available)) {
        throw new LedgerError(
          `line ${i}: pool spend exceeds received revenue minus costs minus reserve (zero-loss, fail closed)`,
        );
      }
    }
  });

  const poolAllocated = totals.get("pool_allocation") ?? 0;
  if (poolAllocated > Math.max(0, cumRevenue - cumCost - cumReserve)) {
    throw new LedgerError(
      "pool allocation exceeds revenue minus costs minus reserve (zero-loss, fail closed)",
    );
  }
  const revenue = totals.get("revenue") ?? 0;
  const costs = totals.get("cost") ?? 0;
  const poolSpentReported = totals.get("pool_spend") ?? 0;
  const poolSpentEstimated = totals.get(LEDGER_ESTIMATED_SPEND_KIND) ?? 0;
  const poolSpent = poolSpentReported + poolSpentEstimated;
  return {
    entries: rows.length,
    revenueCents: revenue,
    costsCents: costs,
    netCents: revenue - costs,
    reserveCents: totals.get("reserve") ?? 0,
    poolAllocatedCents: poolAllocated,
    poolSpentCents: poolSpent,
    poolSpentReportedCents: poolSpentReported,
    poolSpentEstimatedCents: poolSpentEstimated,
    poolAvailableCents: poolAllocated - poolSpent,
    headHash: prevHash,
  };
}

/** Minimal RFC 4180 CSV parser: quoted fields, "" escapes, CRLF. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(field); field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      rows.push(row); row = [];
    } else field += ch;
  }
  if (quoted) throw new LedgerError("unterminated quoted field");
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

/** Parse + validate ledger CSV text; header must be exact. */
export function validateLedgerCsv(text: string): LedgerSummary {
  const table = parseCsv(text);
  const header = table[0];
  if (!header) throw new LedgerError("empty file: header required");
  const bad = header
    .map((h) => h.trim().toLowerCase())
    .filter((h) => LEDGER_FORBIDDEN_HEADERS.has(h));
  if (bad.length > 0) {
    throw new LedgerError(`personal-data columns forbidden: ${bad.sort()}`);
  }
  if (header.length !== LEDGER_HEADER.length
    || !LEDGER_HEADER.every((k, idx) => header[idx] === k)) {
    throw new LedgerError(`header must be exactly ${LEDGER_HEADER}`);
  }
  const rows = table.slice(1).map((cells, index) => {
    if (cells.length !== LEDGER_HEADER.length) {
      throw new LedgerError(
        `line ${index + 2}: expected ${LEDGER_HEADER.length} columns, got ${cells.length}`,
      );
    }
    return Object.fromEntries(
      LEDGER_HEADER.map((k, idx) => [k, cells[idx]!]),
    ) as LedgerRow;
  });
  return validateLedger(rows);
}
