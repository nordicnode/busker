// Revenue-pegged daily paid pool (ADR-0007, plan 5.6/9.5).
//
// Busker must never lose money: paid-model inference for Free/Guest is
// funded only by revenue and credits already received, never by Mikey.
// A nightly job computes today's pool from the revenue ledger and writes
// it to KV (key "daily-paid-pool"); the request path only reads it.
//
//   daily_paid_pool = yesterday's recognised revenue x (1 - holdback)
//                   + unspent inference credits allotted to today
//                   + unused pool rolled over (at most 7 days old)
//                   - fixed infra cost per day
//
// Fail closed everywhere: missing/unreadable revenue, credits, or infra
// figures, a missing/garbled/stale KV record, or the sponsor-first gate
// still being shut (no sponsor/ad network has actually paid yet) all
// mean a pool of exactly $0. Free/Guest then fall back to $0 promo
// models or BYOK; they are never hard-stopped without that message.
// All amounts are integer micro-dollars.

export const DAILY_PAID_POOL_KV_KEY = "daily-paid-pool";
export const MAX_ROLLOVER_DAYS = 7;
/**
 * Share of recognised revenue held back from the pool (basis points).
 * Covers refunds, chargebacks and ad-network clawbacks that can arrive
 * after the money was already spent on inference. 2000 = 20%.
 */
export const DEFAULT_REVENUE_HOLDBACK_BPS = 2000;

export interface DailyPaidPool {
  /** UTC day the pool applies to, YYYY-MM-DD. */
  day: string;
  poolUsdMicros: number;
  yesterdayRevenueUsdMicros: number | null;
  creditsAllottedUsdMicros: number | null;
  fixedInfraUsdMicros: number | null;
  /** Providers serving paid routes today; empty until one is configured. */
  providers: string[];
}

export const EMPTY_POOL: DailyPaidPool = {
  day: "",
  poolUsdMicros: 0,
  yesterdayRevenueUsdMicros: null,
  creditsAllottedUsdMicros: null,
  fixedInfraUsdMicros: null,
  providers: [],
};

function isValidMicros(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export interface PoolInputs {
  /** Confirmed revenue received yesterday (ads + sponsors + Plus). */
  yesterdayRevenueUsdMicros: number | null;
  /** Unspent inference credits allotted to today. */
  creditsAllottedUsdMicros: number | null;
  /** Fixed infra cost charged against today. */
  fixedInfraUsdMicros: number | null;
  /** Unused pool from previous days, already age-filtered (see below). */
  rolloverUsdMicros?: number | null;
  /**
   * Sponsor-first gate: true only once at least one direct sponsor or
   * ad network has actually paid (money received, not just signed).
   */
  sponsorGateOpen: boolean;
  /** Revenue holdback in basis points; defaults to 2000 (20%). */
  revenueHoldbackBps?: number;
}

/**
 * Compute today's pool. Any missing/invalid input, or a shut sponsor
 * gate, yields 0 (fail closed). Never negative; no debt carry-forward
 * is possible because yesterday's overspend is not an input.
 */
export function computeDailyPaidPoolUsdMicros(inputs: PoolInputs): number {
  if (!inputs.sponsorGateOpen) return 0;
  const revenue = inputs.yesterdayRevenueUsdMicros;
  const credits = inputs.creditsAllottedUsdMicros;
  const infra = inputs.fixedInfraUsdMicros;
  const rollover = inputs.rolloverUsdMicros ?? 0;
  if (!isValidMicros(revenue) || !isValidMicros(credits)) return 0;
  if (!isValidMicros(infra) || !isValidMicros(rollover)) return 0;
  const bps = inputs.revenueHoldbackBps ?? DEFAULT_REVENUE_HOLDBACK_BPS;
  // An invalid holdback fails closed to holding back everything.
  const holdback =
    Number.isFinite(bps) && bps >= 0 && bps <= 10_000 ? bps : 10_000;
  const spendableRevenue = Math.floor((revenue * (10_000 - holdback)) / 10_000);
  return Math.max(0, Math.floor(spendableRevenue + credits + rollover - infra));
}

export interface RevenueEntry {
  amountUsdMicros: number;
  /** Refunded / clawed back so far; reduces what is recognised. */
  refundedUsdMicros?: number;
  /** YYYY-MM-DD the money arrived. */
  receivedDay: string;
  /**
   * Inclusive service period the payment covers (e.g. a month-long
   * sponsorship). Omitted means recognised entirely on receivedDay.
   */
  periodStartDay?: string | null;
  periodEndDay?: string | null;
}

const DAY_MS = 86_400_000;
const dayMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);

/**
 * Revenue recognised on `day`: each payment is spread evenly across the
 * days of the period it pays for, never before the money arrived. A
 * $300 month-long sponsorship funds about $10/day for 30 days instead
 * of $300 on one day. Refunds reduce the amount spread. Invalid entries
 * fund nothing.
 */
export function recognisedRevenueUsdMicros(
  entries: readonly RevenueEntry[],
  day: string,
): number {
  const target = dayMs(day);
  if (!Number.isFinite(target)) return 0;
  let total = 0;
  for (const e of entries) {
    const received = dayMs(e.receivedDay);
    if (!Number.isFinite(received) || !isValidMicros(e.amountUsdMicros)) continue;
    const refunded = isValidMicros(e.refundedUsdMicros) ? e.refundedUsdMicros : 0;
    const net = Math.max(0, e.amountUsdMicros - refunded);
    if (net === 0) continue;
    const start = e.periodStartDay ? dayMs(e.periodStartDay) : received;
    const end = e.periodEndDay ? dayMs(e.periodEndDay) : start;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    const days = Math.round((end - start) / DAY_MS) + 1;
    // Nothing is spendable before the money is in hand; period days that
    // passed before receipt are forfeited, never back-filled.
    if (target < Math.max(start, received) || target > end) continue;
    total += net / days;
  }
  return Math.floor(total);
}

export interface RolloverEntry {
  /** Day the unused pool was allotted to, YYYY-MM-DD. */
  day: string;
  unusedUsdMicros: number;
}

/**
 * Sum unused pool that may roll into `today`: entries allotted at most
 * MAX_ROLLOVER_DAYS ago. Older, future-dated, or invalid entries are
 * dropped, so unused pool can never accumulate indefinitely.
 */
export function rolloverUsdMicros(
  entries: readonly RolloverEntry[],
  today: string,
): number {
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(todayMs)) return 0;
  let total = 0;
  for (const entry of entries) {
    const dayMs = Date.parse(`${entry.day}T00:00:00Z`);
    if (!Number.isFinite(dayMs) || !isValidMicros(entry.unusedUsdMicros)) {
      continue;
    }
    const ageDays = (todayMs - dayMs) / 86_400_000;
    if (ageDays >= 1 && ageDays <= MAX_ROLLOVER_DAYS) {
      total += entry.unusedUsdMicros;
    }
  }
  return Math.floor(total);
}

/**
 * Parse the KV pool record written by the nightly job:
 *   { "day": "2026-12-24", "daily_paid_pool_usd_micros": 123456,
 *     "yesterday_revenue_usd_micros": 200000,
 *     "credits_allotted_usd_micros": 0,
 *     "fixed_infra_usd_micros": 16667,
 *     "providers": ["deepseek-direct"] }
 * Anything missing, garbled, or for a different day than `today` fails
 * closed to a $0 pool: a stale record must never fund today's spend.
 */
export function parseDailyPaidPool(
  value: unknown,
  today: string,
): DailyPaidPool {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return EMPTY_POOL;
  }
  const raw = value as Record<string, unknown>;
  if (raw.day !== today) return EMPTY_POOL;
  if (!isValidMicros(raw.daily_paid_pool_usd_micros)) return EMPTY_POOL;
  const optional = (v: unknown): number | null =>
    isValidMicros(v) ? Math.floor(v) : null;
  return {
    day: today,
    poolUsdMicros: Math.floor(raw.daily_paid_pool_usd_micros),
    yesterdayRevenueUsdMicros: optional(raw.yesterday_revenue_usd_micros),
    creditsAllottedUsdMicros: optional(raw.credits_allotted_usd_micros),
    fixedInfraUsdMicros: optional(raw.fixed_infra_usd_micros),
    providers: Array.isArray(raw.providers)
      ? raw.providers.filter(
          (p): p is string => typeof p === "string" && p.length > 0,
        )
      : [],
  };
}

/** Read today's pool from KV. Absent key or read error -> $0. Never throws. */
export async function loadDailyPaidPool(
  env: { CONFIG: KVNamespace },
  today: string = new Date().toISOString().slice(0, 10),
): Promise<DailyPaidPool> {
  let stored: unknown;
  try {
    stored = await env.CONFIG.get(DAILY_PAID_POOL_KV_KEY, {
      type: "json",
      cacheTtl: 30,
    });
  } catch {
    return EMPTY_POOL;
  }
  if (stored === null) return EMPTY_POOL;
  return parseDailyPaidPool(stored, today);
}

/**
 * Split today's pool across active Free users. Zero/unknown active
 * users, or an empty pool, means a $0 share (promo/BYOK fallback).
 */
export function perUserShareUsdMicros(
  poolUsdMicros: number,
  activeFreeUsers: number,
): number {
  if (!isValidMicros(poolUsdMicros) || poolUsdMicros === 0) return 0;
  if (!Number.isFinite(activeFreeUsers) || activeFreeUsers <= 0) return 0;
  return Math.floor(poolUsdMicros / activeFreeUsers);
}
