// Sponsor received -> pool -> usage, the missing seam.
//
// The pieces already on main each worked alone: settlement
// validation (biz-settlement-concentration) counted only
// received-and-cleared sponsor money, the nightly job
// (nightly.ts) turned revenue_ledger rows into the KV pool
// record, and /v1/usage split that pool across server-counted
// active Free users. Nothing connected a validated settlement
// to a revenue_ledger row, and the nightly writer did not cap
// at the $1/day hard cap every reader enforces, so a real
// sponsor week computed a multi-dollar pool that
// parseDailyPaidPool refused: usage saw $0 and received money
// funded nothing. This module is the inert seam plus the
// public terms view; it writes no row, spends nothing, and
// authorises nothing. Recording a row stays an operator act
// until sponsor intake exists and Mikey authorises it.
//
// Amount convention: the ledger row carries NET received
// (received - fees). The nightly pool formula then applies
// its 20% clawback holdback, which is the same reserve the
// settlement layer reports; carrying pool_eligible instead
// would hold the reserve back twice.
import {
  validateSettlement,
} from "./biz-settlement-concentration.ts";
import { DAILY_POOL_HARD_CAP_USD_MICROS } from "./pool.ts";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface RevenueLedgerRow {
  source: "sponsor";
  amount_usd_micros: number;
  refunded_usd_micros: 0;
  received_at: string;
  period_start: string;
  period_end: string;
}

export interface SettlementLedgerPreview {
  /** Null unless cleared sponsor money actually arrived. */
  row: RevenueLedgerRow | null;
  sponsor_gate_open: boolean;
  net_received_cents: number;
  clawback_reserve_cents: number;
  pool_eligible_cents: number;
  preview_only: true;
  record_authorized: false;
  spend_authorized: false;
}

/** Map one settlement to the revenue_ledger row the nightly
 * job reads. Uncleared, house, and zero-net settlements map
 * to no row and a shut gate: only money received and cleared
 * can ever fund the pool (zero-loss). Junk throws via
 * validateSettlement; a junk received_day throws here. */
export function settlementToRevenueLedgerRow(
  settlement: unknown,
  receivedDay: unknown,
): SettlementLedgerPreview {
  if (typeof receivedDay !== "string" || !DATE.test(receivedDay)
      || new Date(`${receivedDay}T00:00:00Z`)
        .toISOString().slice(0, 10) !== receivedDay)
    throw new Error("received_day must be a real YYYY-MM-DD");
  const s = validateSettlement(settlement);
  const raw = settlement as Record<string, unknown>;
  const cleared = raw.cleared === true
    && s.status !== "unreceived"
    && s.status !== "house_never_revenue";
  const row: RevenueLedgerRow | null =
    cleared && s.net_received_cents > 0
      ? {
          source: "sponsor",
          amount_usd_micros: s.net_received_cents * 10_000,
          refunded_usd_micros: 0,
          received_at: receivedDay,
          period_start: raw.period_start as string,
          period_end: raw.period_end as string,
        }
      : null;
  return Object.freeze({
    row: row === null ? null : Object.freeze(row),
    sponsor_gate_open: row !== null,
    net_received_cents: s.net_received_cents,
    clawback_reserve_cents: s.clawback_reserve_cents,
    pool_eligible_cents: s.pool_eligible_cents,
    preview_only: true,
    record_authorized: false,
    spend_authorized: false,
  }) as SettlementLedgerPreview;
}

/** Public terms for /v1/config: how sponsor money may fund
 * the pool, stated without claiming any sponsor exists.
 * Aggregates only; no sponsor identity, no amounts owed. */
export function sponsorPoolConfigView() {
  return Object.freeze({
    funding: "received_cleared_only",
    house_is_revenue: false,
    clawback_holdback_bps: 2000,
    daily_hard_cap_usd_micros: DAILY_POOL_HARD_CAP_USD_MICROS,
    over_cap_spendable: false,
    empty_pool_fallback: "promo_or_byok",
    record_authorized: false,
  } as const);
}
