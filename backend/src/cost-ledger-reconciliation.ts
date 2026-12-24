// Cost ledger reconciliation integration (core product): the pure
// reconcileCostLedger in data-core.ts was never wired to live data,
// so /v1/transparency published usage_ledger spend unverified
// against the audit cost ledger (ledger_events). This loader reads
// one day's global-scope ledger events from D1 and reconciles them
// against the same usage_ledger route aggregates transparency
// reports. Global scope only: user-scope events mirror the same
// request for per-user accounting, and summing both scopes would
// double-count paid settles. Aggregates only in the result —
// discrepancy kinds, never request/provider ids. Anything
// unreadable, junk, or over the row bound is null (fail closed:
// no reconciliation figure is invented, and a missing figure never
// reads as "matched").

// PASS 355 selective hardening (nordicnode0012@gmail.com
// Space59 vs main 23ef369, crosscheck ce1c55ce body bounded;
// repo-native, not verbatim): this loader's D1 read was
// unbounded standalone (only the transparency caller raced
// it), so any other caller hung on a wedged binding. Now the
// read races RECONCILIATION_DB_TIMEOUT_MS (lower-only, junk
// reads nothing and returns null), a late landing is ignored
// and a late rejection swallowed. Event bodies are bounded
// in validateLedgerEvent before any copy/regex work.

import { boundedOp } from "./bounded-body.ts";
import { validateUsageRows } from "./data-core.ts";
import { reconcileLedger } from "./ledger.ts";
import type { NightlyDb } from "./nightly.ts";

/** Hard bound on one day's global ledger events read for a single
 * reconciliation. Over the bound the day cannot be verified from
 * this surface, so the result is null rather than a partial sum
 * presented as the day's total. */
export const RECONCILIATION_MAX_EVENTS = 10_000;
export const RECONCILIATION_DB_TIMEOUT_MS = 2_000;

export interface CostLedgerReconciliationReport {
  day: string;
  /** usage_ledger route-aggregate spend for the day. */
  usageSpendUsdMicros: number;
  /** Paid settles in ledger_events (global scope) for the day. */
  ledgerPaidSettledUsdMicros: number;
  /** Part of the settled figure charged as a worst case
   * (cost_source reserved_unknown / provider_over_cap): estimates,
   * labelled, never hidden inside the reported total. */
  ledgerEstimatedUsdMicros: number;
  ledgerEstimatedSettles: number;
  /** usageSpend - ledgerPaidSettled. Non-zero means the two
   * ledgers disagree about what yesterday cost. */
  deltaUsdMicros: number;
  matched: boolean;
  discrepancyCount: number;
  /** Sorted unique discrepancy kinds (prefixes only, no ids). */
  discrepancyKinds: string[];
}

const EVENT_COLUMNS =
  "event_id, request_id, scope, kind, funding, amount_usd_micros," +
  " ceiling_usd_micros, actual_usd_micros, day, provider_request_id," +
  " model, reason, ts";

/**
 * Reconcile one day: usage route aggregates (unknown input,
 * strictly validated) vs that day's global-scope ledger_events.
 * Returns null on junk usage rows, a junk/unreadable ledger row, a
 * DB failure, or more than RECONCILIATION_MAX_EVENTS events.
 * Never throws.
 */
export async function loadCostLedgerReconciliation(
  db: NightlyDb,
  day: string,
  usageRowsInput: unknown,
  options: { dbTimeoutMs?: number } = {},
): Promise<CostLedgerReconciliationReport | null> {
  const rows = validateUsageRows(usageRowsInput);
  if (!rows) return null;
  let timeoutMs: unknown;
  try {
    timeoutMs = (options as { dbTimeoutMs?: unknown } | null)
      ?.dbTimeoutMs;
  } catch {
    return null;
  }
  if (timeoutMs !== undefined &&
      (!Number.isSafeInteger(timeoutMs) || (timeoutMs as number) < 1 ||
        (timeoutMs as number) > RECONCILIATION_DB_TIMEOUT_MS)) {
    return null;
  }
  const bound = timeoutMs === undefined
    ? RECONCILIATION_DB_TIMEOUT_MS
    : (timeoutMs as number);
  let events: unknown[];
  try {
    const result = await boundedOp(
      db
        .prepare(
          `SELECT ${EVENT_COLUMNS} FROM ledger_events` +
            " WHERE day = ? AND scope = 'global' LIMIT ?",
        )
        .bind(day, RECONCILIATION_MAX_EVENTS + 1)
        .all<Record<string, unknown>>(),
      bound,
      "reconciliation_db_timed_out",
    );
    events = result.results;
  } catch {
    return null;
  }
  if (!Array.isArray(events) || events.length > RECONCILIATION_MAX_EVENTS) {
    return null;
  }
  let reconciled;
  try {
    // Throws on any junk event or a non-real day: a corrupt ledger
    // row must refuse the whole figure, not be skipped silently.
    reconciled = reconcileLedger(events, day);
  } catch {
    return null;
  }
  const usageSpend = rows.reduce((n, r) => n + r.costUsdMicros, 0);
  if (!Number.isSafeInteger(usageSpend)) return null;
  const delta = usageSpend - reconciled.paidSettledMicros;
  const kinds = [
    ...new Set(
      reconciled.discrepancies.map((d) => d.split(":")[0] ?? d),
    ),
  ].sort();
  return {
    day,
    usageSpendUsdMicros: usageSpend,
    ledgerPaidSettledUsdMicros: reconciled.paidSettledMicros,
    ledgerEstimatedUsdMicros: reconciled.paidEstimatedMicros,
    ledgerEstimatedSettles: reconciled.paidEstimatedSettles,
    deltaUsdMicros: delta,
    matched: delta === 0 && reconciled.discrepancies.length === 0,
    discrepancyCount: reconciled.discrepancies.length,
    discrepancyKinds: kinds,
  };
}
