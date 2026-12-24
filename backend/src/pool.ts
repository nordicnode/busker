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
// PASS 272 selective hardening (nordicnode0012@gmail.com Space
// 52 files PASS 272 tar df2eb319 vs 426cc23, repo-native, not
// verbatim): pool record fields snapshotted once, amounts must
// be safe integers (never floored into validity), a pool above
// the $1/day hard cap or present-but-junk revenue/credits/infra
// figures read as $0, providers bounded/sane/deduped, and a
// throwing CONFIG getter reads as $0.
// PASS 296 selective hardening (Space PASS 296 tar 3ba64153 vs
// e1b3402, repo-native): the reader key agrees with the nightly
// writer (fixed_infra_usd_micros); the infra figure was silently
// lost to a misspelled key, so usage/transparency reported null.

export const DAILY_PAID_POOL_KV_KEY = "daily-paid-pool";
export const MAX_ROLLOVER_DAYS = 7;
/** $1/day interim hard cap: the KV reader, runtime config and
 * per-user share all refuse a pool above this, so the nightly
 * writer must cap at it too (an uncapped record read back as
 * $0, so a real sponsor week funded nothing). */
export const DAILY_POOL_HARD_CAP_USD_MICROS = 1_000_000;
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

// PASS 370 selective hardening (nordicnode0012@gmail.com
// Space index ab583d2f handler fail-closed, funding
// 7b21732a totals frozen vs main deaf605; repo-native, not
// verbatim): the shared $0 pool is frozen. Every fail-closed
// read returns this one object, so a caller mutating it (or
// its providers) would have poisoned every later $0 read
// into a funded pool.
export const EMPTY_POOL: DailyPaidPool = Object.freeze({
  day: "",
  poolUsdMicros: 0,
  yesterdayRevenueUsdMicros: null,
  creditsAllottedUsdMicros: null,
  fixedInfraUsdMicros: null,
  providers: Object.freeze([]) as unknown as string[],
});

// PASS 275 selective hardening (nordicnode0012@gmail.com Space 52
// files PASS 275 tar 9c6c92d5 vs 82dcd9a; Space publishes no
// read/download actions, so repo-native port, not verbatim):
// micros are safe integers only (fractional/huge values overflowed
// to an infinite pool), the sponsor gate opens only on strict
// true (a truthy "false" string opened it), every input is
// snapshotted once under try/catch, days are strict YYYY-MM-DD
// round-trips, junk refunds void an entry instead of counting as
// $0 refunded, and duplicate rollover days cannot double-count.
function isValidMicros(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function strictDayMs(day: unknown): number {
  if (typeof day !== "string" || !DAY_RE.test(day)) return Number.NaN;
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(ms)) return Number.NaN;
  return new Date(ms).toISOString().slice(0, 10) === day ? ms : Number.NaN;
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
  let gate: unknown, revenue: unknown, credits: unknown;
  let infra: unknown, rollover: unknown, bpsRaw: unknown;
  try {
    gate = inputs?.sponsorGateOpen;
    revenue = inputs?.yesterdayRevenueUsdMicros;
    credits = inputs?.creditsAllottedUsdMicros;
    infra = inputs?.fixedInfraUsdMicros;
    rollover = inputs?.rolloverUsdMicros ?? 0;
    bpsRaw = inputs?.revenueHoldbackBps;
  } catch {
    return 0;
  }
  if (gate !== true) return 0;
  if (!isValidMicros(revenue) || !isValidMicros(credits)) return 0;
  if (!isValidMicros(infra) || !isValidMicros(rollover)) return 0;
  const bps = bpsRaw ?? DEFAULT_REVENUE_HOLDBACK_BPS;
  // An invalid holdback fails closed to holding back everything.
  const holdback =
    Number.isSafeInteger(bps) && (bps as number) >= 0 && (bps as number) <= 10_000
      ? (bps as number)
      : 10_000;
  // BigInt: revenue * 10_000 overflows float precision long before
  // the safe-integer bound, and an imprecise pool can overspend.
  const spendable =
    (BigInt(revenue) * BigInt(10_000 - holdback)) / 10_000n;
  const pool = spendable + BigInt(credits) + BigInt(rollover) - BigInt(infra);
  if (pool <= 0n) return 0;
  return pool > BigInt(Number.MAX_SAFE_INTEGER) ? 0 : Number(pool);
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
  const target = strictDayMs(day);
  if (!Number.isFinite(target) || !Array.isArray(entries)) return 0;
  if (entries.length > 100_000) return 0;
  let total = 0;
  for (const e of entries) {
    let amount: unknown, refundedRaw: unknown, receivedDay: unknown;
    let periodStart: unknown, periodEnd: unknown;
    try {
      amount = e?.amountUsdMicros;
      refundedRaw = e?.refundedUsdMicros;
      receivedDay = e?.receivedDay;
      periodStart = e?.periodStartDay;
      periodEnd = e?.periodEndDay;
    } catch {
      continue;
    }
    const received = strictDayMs(receivedDay);
    if (!Number.isFinite(received) || !isValidMicros(amount)) continue;
    // A junk refund figure voids the entry: treating it as $0
    // refunded would recognise money that may have been clawed back.
    if (refundedRaw !== undefined && !isValidMicros(refundedRaw)) continue;
    const refunded = refundedRaw === undefined ? 0 : refundedRaw;
    const net = Math.max(0, amount - refunded);
    if (net === 0) continue;
    if (
      (periodStart !== undefined && periodStart !== null &&
        !Number.isFinite(strictDayMs(periodStart))) ||
      (periodEnd !== undefined && periodEnd !== null &&
        !Number.isFinite(strictDayMs(periodEnd)))
    ) {
      continue;
    }
    const start = periodStart ? strictDayMs(periodStart) : received;
    const end = periodEnd ? strictDayMs(periodEnd) : start;
    if (end < start) continue;
    const days = Math.round((end - start) / DAY_MS) + 1;
    if (days > 3660) continue;
    // Nothing is spendable before the money is in hand; period days that
    // passed before receipt are forfeited, never back-filled.
    if (target < Math.max(start, received) || target > end) continue;
    total += net / days;
    if (!Number.isFinite(total) || total > Number.MAX_SAFE_INTEGER) return 0;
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
  const todayMs = strictDayMs(today);
  if (!Number.isFinite(todayMs) || !Array.isArray(entries)) return 0;
  if (entries.length > 100_000) return 0;
  // One allotment per day: duplicates take the max, never the sum,
  // so a repeated record cannot double-count unused pool.
  const byDay = new Map<string, number>();
  for (const entry of entries) {
    let day: unknown, unused: unknown;
    try {
      day = entry?.day;
      unused = entry?.unusedUsdMicros;
    } catch {
      continue;
    }
    const dayMs = strictDayMs(day);
    if (!Number.isFinite(dayMs) || !isValidMicros(unused)) continue;
    const ageDays = (todayMs - dayMs) / 86_400_000;
    if (ageDays >= 1 && ageDays <= MAX_ROLLOVER_DAYS) {
      const key = day as string;
      byDay.set(key, Math.max(byDay.get(key) ?? 0, unused));
    }
  }
  let total = 0n;
  for (const v of byDay.values()) total += BigInt(v);
  return total > BigInt(Number.MAX_SAFE_INTEGER) ? 0 : Number(total);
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
// PASS 355 selective hardening (nordicnode0012@gmail.com
// Space59 vs main 23ef369, revenue-pool 5ab18039 body
// bounded; repo-native, not verbatim): the pool KV record
// was read as runtime-parsed JSON with no body bound, and
// parseDailyPaidPool ignored extra fields however large, so
// a poisoned multi-megabyte record was parsed whole on the
// request path and still funded the pool. Now the record is
// read as text under POOL_KV_MAX_BODY_BYTES (oversize reads
// $0, never parsed), and the parsed body itself is bounded:
// key count, string lengths, and array shapes are refused
// whole past the caps, fields snapshotted once.
export const POOL_KV_MAX_BODY_BYTES = 16_384;
const POOL_RECORD_MAX_KEYS = 32;
const POOL_RECORD_MAX_STRING = 1_024;

const SANE_PROVIDER = /^[A-Za-z0-9][A-Za-z0-9._\-/:]*$/;
function isSafeMicros(v: unknown, max: number): v is number {
  return Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max;
}

export function parseDailyPaidPool(
  value: unknown,
  today: string,
): DailyPaidPool {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return EMPTY_POOL;
    }
    const input = value as Record<string, unknown>;
    const keys = Object.keys(input);
    if (keys.length > POOL_RECORD_MAX_KEYS) return EMPTY_POOL;
    // Single-read snapshot of the whole bounded body.
    const raw: Record<string, unknown> = {};
    for (const k of keys) {
      if (k.length > 128) return EMPTY_POOL;
      const v = input[k];
      if (typeof v === "string" && v.length > POOL_RECORD_MAX_STRING) {
        return EMPTY_POOL;
      }
      if (Array.isArray(v) && v.length > 64) return EMPTY_POOL;
      if (v !== null && typeof v === "object" && !Array.isArray(v)) {
        return EMPTY_POOL;
      }
      raw[k] = v;
    }
    const day = raw.day;
    const pool = raw.daily_paid_pool_usd_micros;
    const yesterday = raw.yesterday_revenue_usd_micros;
    const credits = raw.credits_allotted_usd_micros;
    const infra = raw.fixed_infra_usd_micros;
    const providersRaw = raw.providers;
    if (!Number.isFinite(strictDayMs(today))) return EMPTY_POOL;
    if (day !== today) return EMPTY_POOL;
    if (!isSafeMicros(pool, DAILY_POOL_HARD_CAP_USD_MICROS))
      return EMPTY_POOL;
    for (const v of [yesterday, credits, infra]) {
      if (v !== undefined && v !== null && !isSafeMicros(v, 1_000_000_000)) {
        return EMPTY_POOL;
      }
    }
    let providers: string[] = [];
    if (providersRaw !== undefined && providersRaw !== null) {
      if (!Array.isArray(providersRaw) || providersRaw.length > 64) {
        return EMPTY_POOL;
      }
      const snapshot = [...providersRaw];
      if (snapshot.length > 64) return EMPTY_POOL;
      providers = [
        ...new Set(
          snapshot.filter(
            (p): p is string =>
              typeof p === "string" &&
              p.length >= 1 &&
              p.length <= 128 &&
              SANE_PROVIDER.test(p),
          ),
        ),
      ];
    }
    const optional = (v: unknown): number | null =>
      isSafeMicros(v, 1_000_000_000) ? v : null;
    return {
      day: today,
      poolUsdMicros: pool,
      yesterdayRevenueUsdMicros: optional(yesterday),
      creditsAllottedUsdMicros: optional(credits),
      fixedInfraUsdMicros: optional(infra),
      providers,
    };
  } catch {
    return EMPTY_POOL;
  }
}

/**
 * PASS 324 selective hardening (nordicnode0012@gmail.com Space59
 * vs main d805ca5, repo-native): the pool KV read is bounded. A
 * hanging CONFIG.get used to hang the whole request path; now it
 * races a timeout (lower-only: callers may tighten, never loosen
 * past the ceiling) and a timeout reads as a $0 pool, so paid
 * refuses 402 pool-exhausted with nothing reserved. A late KV
 * landing is ignored and a late rejection is swallowed.
 */
export const POOL_KV_READ_TIMEOUT_MS = 2_000;
const KV_READ_TIMED_OUT = Symbol("busker.pool.kv_read_timed_out");

export function resolvePoolKvReadTimeoutMs(value: unknown): number {
  if (value === undefined) return POOL_KV_READ_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1 ||
    (value as number) > POOL_KV_READ_TIMEOUT_MS
  ) {
    throw new Error("pool_bad_kv_timeout");
  }
  return value as number;
}

/** Read today's pool from KV. Absent key, read error, or a read
 * slower than the bounded timeout -> $0. Never throws on KV
 * state; a junk timeout option is a programmer error and throws
 * pool_bad_kv_timeout (lower-only, 1..POOL_KV_READ_TIMEOUT_MS). */
export async function loadDailyPaidPool(
  env: { CONFIG: KVNamespace },
  today: string = new Date().toISOString().slice(0, 10),
  options: { kvReadTimeoutMs?: number } = {},
): Promise<DailyPaidPool> {
  const timeoutMs = resolvePoolKvReadTimeoutMs(
    (options as { kvReadTimeoutMs?: unknown } | null)?.kvReadTimeoutMs,
  );
  let stored: unknown;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const config = env.CONFIG;
    const get = config?.get;
    if (typeof get !== "function") return EMPTY_POOL;
    const read = Promise.resolve(
      (get as (key: string, options: { type: "text"; cacheTtl: number }) => Promise<unknown>).call(config, DAILY_PAID_POOL_KV_KEY, {
        type: "text",
        cacheTtl: 30,
      }),
    );
    // A rejection landing after the timeout won must never surface
    // as an unhandled rejection.
    read.catch(() => undefined);
    stored = await Promise.race([
      read,
      new Promise<typeof KV_READ_TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(KV_READ_TIMED_OUT), timeoutMs);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
  } catch {
    return EMPTY_POOL;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  if (stored === null || stored === KV_READ_TIMED_OUT) return EMPTY_POOL;
  // Body bound before parse: oversize/non-text reads $0 and
  // is never JSON-parsed whole on the request path.
  if (typeof stored !== "string") return EMPTY_POOL;
  if (new TextEncoder().encode(stored).length >
      POOL_KV_MAX_BODY_BYTES) return EMPTY_POOL;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return EMPTY_POOL;
  }
  return parseDailyPaidPool(parsed, today);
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
  if (!Number.isSafeInteger(activeFreeUsers) || activeFreeUsers <= 0) return 0;
  return Math.floor(poolUsdMicros / activeFreeUsers);
}
