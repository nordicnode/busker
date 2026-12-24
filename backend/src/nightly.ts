import {
  computeDailyPaidPoolUsdMicros,
  DAILY_PAID_POOL_KV_KEY,
  DAILY_POOL_HARD_CAP_USD_MICROS,
  recognisedRevenueUsdMicros,
  type RevenueEntry,
} from "./pool.ts";

// Nightly daily-paid-pool job (ADR-0007/0008, plan 5.6/9.5).
//
// Reads only money/credits already received (revenue_ledger / credits),
// recognises revenue across its service period, applies the default
// 20% clawback holdback in pool.ts, and writes KV key
// "daily-paid-pool" for the request path. Every failure writes (or
// leaves, if KV itself is down) a $0 pool: stale records already fail
// closed in parseDailyPaidPool, and a fresh $0 record is written
// whenever computation cannot be trusted.
//
// Conservative allotment rules, chosen so the same money can never
// fund the pool twice:
// - credits are allotted once, on the day after receipt, at their
//   then-unspent amount; older unspent credits are not re-allotted
//   until spend tracking against the credits table exists;
// - rollover is yesterday's unused pool capped at yesterday's base
//   funding (recognised revenue after holdback + credits - infra),
//   so rolled-over money cannot compound or outlive its 7-day window;
//   in practice it rolls at most once, which under-uses the pool
//   rather than risking spend beyond received revenue.
// PASS 326 selective hardening (nordicnode0012@gmail.com Space59
// PASS 326 tar c85bf516 vs 29ccfb9, revenue-pool 8b9ec504 spec bdccd3ef;
// Space publishes no read/download actions, so repo-native
// port, not verbatim): D1 funding reads are bounded in time
// and rows. A hung revenue/credits query previously hung the
// nightly job forever (no fresh $0 record, cron slot wedged);
// now it times out fail-closed to a $0 pool record, a late
// landing is ignored and a late rejection swallowed. Funding
// row sets are LIMIT-capped: past the cap the ledger is not
// partially counted, the pool is $0.
//
// PASS 370 selective hardening (nordicnode0012@gmail.com
// Space index ab583d2f handler fail-closed, funding
// 7b21732a totals frozen vs main deaf605; repo-native, not
// verbatim): funding rows are snapshotted once and strictly
// validated before any total is computed. D1 is typeless, so
// a TEXT amount previously coerced through subtraction: a
// junk credits row funded the pool and a junk sponsor row
// opened the gate. Any junk funding row now fails the whole
// computation closed to a fresh $0 record (never partially
// counted), credit totals are BigInt-summed past float
// precision, rollover figures must be safe integers, and
// the result totals are frozen for callers.
//
// PASS 328 selective hardening (nordicnode0012@gmail.com Space59
// PASS 328 tar 0bb78086 vs 8987c83, nightly 3a469ee5, repo-native):
// nightly write ops are bounded in time. A hung CONFIG.put or
// pool_days insert previously wedged the cron job forever (no
// fresh $0 record, slot never freed); now each write races
// NIGHTLY_OP_TIMEOUT_MS (lower-only override), a timeout fails
// closed to a $0 result with a bounded $0 write attempt, a late
// landing is ignored and a late rejection swallowed. D1 funding
// reads are bounded separately (PASS 326).

export interface NightlyDb {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      all<T>(): Promise<{ results: T[] }>;
      first<T>(): Promise<T | null>;
      run(): Promise<unknown>;
    };
    all<T>(): Promise<{ results: T[] }>;
    first<T>(): Promise<T | null>;
    run(): Promise<unknown>;
  };
}

export interface NightlyEnv {
  DB: NightlyDb;
  CONFIG: {
    put(key: string, value: string): Promise<void>;
  };
  FIXED_INFRA_USD_MICROS_PER_DAY?: string;
  PAID_PROVIDERS?: string;
}

interface RevenueRow {
  source: string;
  amount_usd_micros: number;
  refunded_usd_micros: number | null;
  received_at: string;
  period_start: string | null;
  period_end: string | null;
}

interface CreditRow {
  amount_usd_micros: number;
  spent_usd_micros: number | null;
  received_at: string;
  expires_at: string | null;
}

interface PoolDayRow {
  pool_usd_micros: number;
  base_pool_usd_micros: number;
}

export interface NightlyResult {
  day: string;
  /** Capped at the $1/day hard cap the KV reader enforces. */
  poolUsdMicros: number;
  /** Computed pool before the hard cap; over-cap is reported,
   * never written to KV (the reader would refuse it as $0)
   * and never spendable until the cap itself is raised. */
  uncappedPoolUsdMicros: number;
  overCapUsdMicros: number;
  yesterdayRevenueUsdMicros: number | null;
  creditsAllottedUsdMicros: number | null;
  fixedInfraUsdMicros: number | null;
  rolloverUsdMicros: number;
  sponsorGateOpen: boolean;
  providers: string[];
  ok: boolean;
  error: string | null;
}

const DAY_MS = 86_400_000;

/** Hard ceiling for one D1 funding read; callers may only lower it. */
export const POOL_DB_READ_TIMEOUT_MS = 2_000;
/** Funding rows counted at most; one more row fails closed to $0. */
export const NIGHTLY_MAX_FUNDING_ROWS = 100_000;

export interface NightlyOptions {
  /** Lower-only: safe integer 1..POOL_DB_READ_TIMEOUT_MS. */
  dbReadTimeoutMs?: number;
  /** Lower-only: safe integer 1..NIGHTLY_OP_TIMEOUT_MS. */
  opTimeoutMs?: number;
}

const D1_TIMED_OUT = Symbol("nightly_d1_timed_out");

async function boundedD1<T>(
  read: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  // A late rejection after the timeout wins must never surface
  // as an unhandled rejection in the cron isolate.
  void Promise.resolve(read).catch(() => {});
  const signal = AbortSignal.timeout(timeoutMs);
  const raced = await Promise.race([
    read,
    new Promise<typeof D1_TIMED_OUT>((resolve) => {
      if (signal.aborted) resolve(D1_TIMED_OUT);
      else {
        signal.addEventListener("abort", () => resolve(D1_TIMED_OUT), {
          once: true,
        });
      }
    }),
  ]);
  if (raced === D1_TIMED_OUT) throw new Error("pool_db_unavailable");
  return raced;
}

function isMicros(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isDayPrefix(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 10) return false;
  const day = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) &&
    new Date(ms).toISOString().slice(0, 10) === day;
}

/** Snapshot one revenue row once, strictly. Null = junk row:
 * the caller fails the whole pool closed, never counts the
 * rest around it. */
function snapshotRevenueRow(row: unknown): RevenueRow | null {
  try {
    const r = row as Record<string, unknown> | null;
    if (!r || typeof r !== "object") return null;
    const source = r.source;
    const amount = r.amount_usd_micros;
    const refunded = r.refunded_usd_micros;
    const receivedAt = r.received_at;
    const periodStart = r.period_start;
    const periodEnd = r.period_end;
    if (typeof source !== "string" ||
        !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(source)) return null;
    if (!isMicros(amount)) return null;
    if (refunded !== null && refunded !== undefined &&
        !isMicros(refunded)) return null;
    if (!isDayPrefix(receivedAt)) return null;
    for (const period of [periodStart, periodEnd]) {
      if (period !== null && period !== undefined &&
          !isDayPrefix(period)) return null;
    }
    return {
      source,
      amount_usd_micros: amount,
      refunded_usd_micros: refunded ?? null,
      received_at: receivedAt,
      period_start: (periodStart as string | null) ?? null,
      period_end: (periodEnd as string | null) ?? null,
    };
  } catch {
    return null;
  }
}

function snapshotCreditRow(row: unknown): CreditRow | null {
  try {
    const r = row as Record<string, unknown> | null;
    if (!r || typeof r !== "object") return null;
    const amount = r.amount_usd_micros;
    const spent = r.spent_usd_micros;
    const receivedAt = r.received_at;
    const expiresAt = r.expires_at;
    if (!isMicros(amount)) return null;
    if (spent !== null && spent !== undefined && !isMicros(spent)) {
      return null;
    }
    if (!isDayPrefix(receivedAt)) return null;
    if (expiresAt !== null && expiresAt !== undefined &&
        !isDayPrefix(expiresAt)) return null;
    return {
      amount_usd_micros: amount,
      spent_usd_micros: spent ?? null,
      received_at: receivedAt,
      expires_at: (expiresAt as string | null) ?? null,
    };
  } catch {
    return null;
  }
}

function fundingRows<T>(value: unknown): T[] {
  const results = (value as { results?: unknown } | null)?.results;
  if (!Array.isArray(results) || results.length > NIGHTLY_MAX_FUNDING_ROWS) {
    throw new Error("nightly_funding_rows_unbounded");
  }
  return results as T[];
}

/** Hard ceiling for one nightly write op; callers may only lower it. */
export const NIGHTLY_OP_TIMEOUT_MS = 2_000;

const NIGHTLY_OP_TIMED_OUT = Symbol("busker.nightly.op_timed_out");

export function resolveNightlyOpTimeoutMs(value: unknown): number {
  if (value === undefined) return NIGHTLY_OP_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1 ||
    (value as number) > NIGHTLY_OP_TIMEOUT_MS
  ) {
    throw new Error("pool_bad_op_timeout");
  }
  return value as number;
}

/** Race one nightly write against its bound. Timeout throws
 * nightly_op_timed_out into the caller's fail-closed path; a
 * late landing is ignored and a late rejection swallowed. */
async function boundedNightlyOp<T>(
  op: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const tracked = Promise.resolve(op);
  tracked.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raced = await Promise.race([
      tracked,
      new Promise<typeof NIGHTLY_OP_TIMED_OUT>((resolve) => {
        timer = setTimeout(
          () => resolve(NIGHTLY_OP_TIMED_OUT),
          timeoutMs,
        );
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    if (raced === NIGHTLY_OP_TIMED_OUT) {
      throw new Error("nightly_op_timed_out");
    }
    return raced;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function addDays(day: string, delta: number): string {
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + delta * DAY_MS).toISOString().slice(0, 10);
}

function parseNonNegativeInt(value: string | undefined): number | null {
  if (value === undefined || !/^\d+$/.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function parseProviders(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(p));
}

function zeroResult(day: string, error: string | null): NightlyResult {
  return Object.freeze({
    day,
    poolUsdMicros: 0,
    uncappedPoolUsdMicros: 0,
    overCapUsdMicros: 0,
    yesterdayRevenueUsdMicros: null,
    creditsAllottedUsdMicros: null,
    fixedInfraUsdMicros: null,
    rolloverUsdMicros: 0,
    sponsorGateOpen: false,
    providers: [],
    ok: error === null,
    error,
  }) as NightlyResult;
}

async function writePoolRecord(
  env: NightlyEnv,
  result: NightlyResult,
  timeoutMs: number,
): Promise<void> {
  await boundedNightlyOp(
    Promise.resolve(env.CONFIG.put(
      DAILY_PAID_POOL_KV_KEY,
      JSON.stringify({
        day: result.day,
        daily_paid_pool_usd_micros: result.poolUsdMicros,
        yesterday_revenue_usd_micros: result.yesterdayRevenueUsdMicros,
        credits_allotted_usd_micros: result.creditsAllottedUsdMicros,
        fixed_infra_usd_micros: result.fixedInfraUsdMicros,
        providers: result.providers,
      }),
    )),
    timeoutMs,
  );
}

/**
 * Compute and publish today's pool. Never throws; any unreadable
 * ledger, invalid infra figure, or shut sponsor gate yields $0.
 */
export async function runNightlyPool(
  env: NightlyEnv,
  today: string = new Date().toISOString().slice(0, 10),
  options: NightlyOptions = {},
): Promise<NightlyResult> {
  const yesterday = addDays(today, -1);
  if (!yesterday) return zeroResult(today, "invalid_day");
  let opTimeoutMs: number;
  try {
    opTimeoutMs = resolveNightlyOpTimeoutMs(
      (options as NightlyOptions | null)?.opTimeoutMs,
    );
  } catch {
    // Junk bound is garbled config: $0, with the $0 write itself
    // bounded by the default ceiling, ledger never read.
    const bad = zeroResult(today, "pool_bad_op_timeout");
    try {
      await writePoolRecord(env, bad, NIGHTLY_OP_TIMEOUT_MS);
    } catch { /* stale record already fails closed */ }
    return bad;
  }
  let dbReadTimeoutMs: unknown;
  try {
    dbReadTimeoutMs = options?.dbReadTimeoutMs ?? POOL_DB_READ_TIMEOUT_MS;
  } catch {
    dbReadTimeoutMs = null;
  }
  if (
    !Number.isSafeInteger(dbReadTimeoutMs) ||
    (dbReadTimeoutMs as number) < 1 ||
    (dbReadTimeoutMs as number) > POOL_DB_READ_TIMEOUT_MS
  ) {
    const bad = zeroResult(today, "pool_bad_db_timeout");
    try {
      await writePoolRecord(env, bad, opTimeoutMs);
    } catch { /* stale record already fails closed */ }
    return bad;
  }
  const timeoutMs = dbReadTimeoutMs as number;
  let result: NightlyResult;
  try {
    const fixedInfra = parseNonNegativeInt(
      env.FIXED_INFRA_USD_MICROS_PER_DAY,
    );
    if (fixedInfra === null) {
      result = zeroResult(today, "fixed_infra_unconfigured");
      await writePoolRecord(env, result, opTimeoutMs);
      return result;
    }

    const revenueRows = fundingRows<RevenueRow>(await boundedD1(
      env.DB.prepare(
        "SELECT source, amount_usd_micros, refunded_usd_micros, received_at," +
          " period_start, period_end FROM revenue_ledger" +
          " WHERE substr(received_at, 1, 10) <= ? LIMIT ?",
      )
        .bind(yesterday, NIGHTLY_MAX_FUNDING_ROWS + 1)
        .all<RevenueRow>(),
      timeoutMs,
    ));
    const creditRows = fundingRows<CreditRow>(await boundedD1(
      env.DB.prepare(
        "SELECT amount_usd_micros, spent_usd_micros, received_at, expires_at" +
          " FROM credits WHERE substr(received_at, 1, 10) = ? LIMIT ?",
      )
        .bind(yesterday, NIGHTLY_MAX_FUNDING_ROWS + 1)
        .all<CreditRow>(),
      timeoutMs,
    ));

    const revenueSnapshot = revenueRows.map(snapshotRevenueRow);
    const creditSnapshot = creditRows.map(snapshotCreditRow);
    if (revenueSnapshot.some((row) => row === null) ||
        creditSnapshot.some((row) => row === null)) {
      throw new Error("nightly_funding_row_invalid");
    }
    const revenue = revenueSnapshot as RevenueRow[];
    const credits = creditSnapshot as CreditRow[];

    const entries: RevenueEntry[] = revenue.map((row) => ({
      amountUsdMicros: row.amount_usd_micros,
      refundedUsdMicros: row.refunded_usd_micros ?? 0,
      receivedDay: String(row.received_at).slice(0, 10),
      periodStartDay: row.period_start,
      periodEndDay: row.period_end,
    }));
    const recognised = recognisedRevenueUsdMicros(entries, yesterday);

    // Sponsor-first gate: a direct sponsor or ad network must actually
    // have paid (net of refunds) before paid Free models turn on.
    const sponsorGateOpen = revenue.some(
      (row) =>
        (row.source === "sponsor" || row.source === "ads") &&
        row.amount_usd_micros - (row.refunded_usd_micros ?? 0) > 0,
    );

    let creditsTotal = 0n;
    for (const row of credits) {
      if (row.expires_at && row.expires_at.slice(0, 10) < today) {
        continue;
      }
      const unspent =
        row.amount_usd_micros - (row.spent_usd_micros ?? 0);
      if (unspent > 0) creditsTotal += BigInt(unspent);
    }
    if (creditsTotal > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("nightly_funding_row_invalid");
    }
    const creditsAllotted = Number(creditsTotal);

    // Rollover: yesterday's unused pool, capped at yesterday's base
    // funding so it cannot compound. Missing pool_days (first run, or
    // migration not applied) means no rollover, never invented money.
    let rollover = 0;
    try {
      const prior = await boundedD1(env.DB.prepare(
        "SELECT pool_usd_micros, base_pool_usd_micros FROM pool_days" +
          " WHERE day = ?",
      )
        .bind(yesterday)
        .first<PoolDayRow>(), timeoutMs);
      if (prior && isMicros(prior.pool_usd_micros) &&
          isMicros(prior.base_pool_usd_micros)) {
        const spentRow = await boundedD1(env.DB.prepare(
          "SELECT COALESCE(SUM(cost_usd_micros), 0) AS spent" +
            " FROM usage_ledger WHERE substr(ts, 1, 10) = ?",
        )
          .bind(yesterday)
          .first<{ spent: number }>(), timeoutMs);
        if (isMicros(spentRow?.spent)) {
          const unused = Math.max(
            0, prior.pool_usd_micros - spentRow.spent);
          rollover = Math.min(unused, prior.base_pool_usd_micros);
        }
      }
    } catch {
      rollover = 0;
    }

    const uncappedPool = computeDailyPaidPoolUsdMicros({
      yesterdayRevenueUsdMicros: recognised,
      creditsAllottedUsdMicros: creditsAllotted,
      fixedInfraUsdMicros: fixedInfra,
      rolloverUsdMicros: rollover,
      sponsorGateOpen,
    });
    const uncappedBase = computeDailyPaidPoolUsdMicros({
      yesterdayRevenueUsdMicros: recognised,
      creditsAllottedUsdMicros: creditsAllotted,
      fixedInfraUsdMicros: fixedInfra,
      rolloverUsdMicros: 0,
      sponsorGateOpen,
    });
    // Cap at the $1/day hard cap every reader enforces. Before
    // this, a sponsor week computed a multi-dollar pool, wrote
    // it to KV, and parseDailyPaidPool refused the record, so
    // usage/config/completions all saw $0: received sponsor
    // money funded nothing. Over-cap stays visible in the
    // result, unspendable until the cap itself is raised.
    const pool = Math.min(uncappedPool, DAILY_POOL_HARD_CAP_USD_MICROS);
    const basePool = Math.min(
      uncappedBase, DAILY_POOL_HARD_CAP_USD_MICROS);

    result = Object.freeze({
      day: today,
      poolUsdMicros: pool,
      uncappedPoolUsdMicros: uncappedPool,
      overCapUsdMicros: uncappedPool - pool,
      yesterdayRevenueUsdMicros: recognised,
      creditsAllottedUsdMicros: creditsAllotted,
      fixedInfraUsdMicros: fixedInfra,
      rolloverUsdMicros: rollover,
      sponsorGateOpen,
      providers: Object.freeze(
        pool > 0 ? parseProviders(env.PAID_PROVIDERS) : [],
      ) as unknown as string[],
      ok: true,
      error: null,
    }) as NightlyResult;

    await writePoolRecord(env, result, opTimeoutMs);

    // Audit row for tomorrow's rollover. Failure here only loses
    // rollover (conservative); the KV record above is authoritative.
    try {
      await boundedNightlyOp(Promise.resolve(env.DB.prepare(
        "INSERT INTO pool_days (day, pool_usd_micros, base_pool_usd_micros," +
          " yesterday_revenue_usd_micros, credits_allotted_usd_micros," +
          " fixed_infra_usd_micros, rollover_usd_micros, computed_at)" +
          " VALUES (?, ?, ?, ?, ?, ?, ?, ?)" +
          " ON CONFLICT(day) DO UPDATE SET" +
          " pool_usd_micros = excluded.pool_usd_micros," +
          " base_pool_usd_micros = excluded.base_pool_usd_micros," +
          " yesterday_revenue_usd_micros = excluded.yesterday_revenue_usd_micros," +
          " credits_allotted_usd_micros = excluded.credits_allotted_usd_micros," +
          " fixed_infra_usd_micros = excluded.fixed_infra_usd_micros," +
          " rollover_usd_micros = excluded.rollover_usd_micros," +
          " computed_at = excluded.computed_at",
      )
        .bind(
          today,
          pool,
          basePool,
          recognised,
          creditsAllotted,
          fixedInfra,
          rollover,
          new Date().toISOString(),
        )
        .run()), opTimeoutMs);
    } catch {
      // Conservative: no audit row, no rollover tomorrow. A hung
      // insert times out here instead of wedging the cron job.
    }
    return result;
  } catch (error) {
    result = zeroResult(
      today,
      error instanceof Error ? error.message : "nightly_failed",
    );
    try {
      await writePoolRecord(env, result, opTimeoutMs);
    } catch {
      // KV down too: yesterday's record is stale-dated and the request
      // path already fails closed to $0 on it.
    }
    return result;
  }
}
