import {
  computeDailyPaidPoolUsdMicros,
  DAILY_PAID_POOL_KV_KEY,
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
  poolUsdMicros: number;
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
  return {
    day,
    poolUsdMicros: 0,
    yesterdayRevenueUsdMicros: null,
    creditsAllottedUsdMicros: null,
    fixedInfraUsdMicros: null,
    rolloverUsdMicros: 0,
    sponsorGateOpen: false,
    providers: [],
    ok: error === null,
    error,
  };
}

async function writePoolRecord(
  env: NightlyEnv,
  result: NightlyResult,
): Promise<void> {
  await env.CONFIG.put(
    DAILY_PAID_POOL_KV_KEY,
    JSON.stringify({
      day: result.day,
      daily_paid_pool_usd_micros: result.poolUsdMicros,
      yesterday_revenue_usd_micros: result.yesterdayRevenueUsdMicros,
      credits_allotted_usd_micros: result.creditsAllottedUsdMicros,
      fixed_infra_usd_micros: result.fixedInfraUsdMicros,
      providers: result.providers,
    }),
  );
}

/**
 * Compute and publish today's pool. Never throws; any unreadable
 * ledger, invalid infra figure, or shut sponsor gate yields $0.
 */
export async function runNightlyPool(
  env: NightlyEnv,
  today: string = new Date().toISOString().slice(0, 10),
): Promise<NightlyResult> {
  const yesterday = addDays(today, -1);
  if (!yesterday) return zeroResult(today, "invalid_day");

  let result: NightlyResult;
  try {
    const fixedInfra = parseNonNegativeInt(
      env.FIXED_INFRA_USD_MICROS_PER_DAY,
    );
    if (fixedInfra === null) {
      result = zeroResult(today, "fixed_infra_unconfigured");
      await writePoolRecord(env, result);
      return result;
    }

    const revenue = await env.DB.prepare(
      "SELECT source, amount_usd_micros, refunded_usd_micros, received_at," +
        " period_start, period_end FROM revenue_ledger" +
        " WHERE substr(received_at, 1, 10) <= ?",
    )
      .bind(yesterday)
      .all<RevenueRow>();
    const credits = await env.DB.prepare(
      "SELECT amount_usd_micros, spent_usd_micros, received_at, expires_at" +
        " FROM credits WHERE substr(received_at, 1, 10) = ?",
    )
      .bind(yesterday)
      .all<CreditRow>();

    const entries: RevenueEntry[] = revenue.results.map((row) => ({
      amountUsdMicros: row.amount_usd_micros,
      refundedUsdMicros: row.refunded_usd_micros ?? 0,
      receivedDay: String(row.received_at).slice(0, 10),
      periodStartDay: row.period_start,
      periodEndDay: row.period_end,
    }));
    const recognised = recognisedRevenueUsdMicros(entries, yesterday);

    // Sponsor-first gate: a direct sponsor or ad network must actually
    // have paid (net of refunds) before paid Free models turn on.
    const sponsorGateOpen = revenue.results.some(
      (row) =>
        (row.source === "sponsor" || row.source === "ads") &&
        row.amount_usd_micros - (row.refunded_usd_micros ?? 0) > 0,
    );

    let creditsAllotted = 0;
    for (const row of credits.results) {
      if (row.expires_at && String(row.expires_at).slice(0, 10) < today) {
        continue;
      }
      const unspent =
        row.amount_usd_micros - (row.spent_usd_micros ?? 0);
      if (Number.isFinite(unspent) && unspent > 0) {
        creditsAllotted += Math.floor(unspent);
      }
    }

    // Rollover: yesterday's unused pool, capped at yesterday's base
    // funding so it cannot compound. Missing pool_days (first run, or
    // migration not applied) means no rollover, never invented money.
    let rollover = 0;
    try {
      const prior = await env.DB.prepare(
        "SELECT pool_usd_micros, base_pool_usd_micros FROM pool_days" +
          " WHERE day = ?",
      )
        .bind(yesterday)
        .first<PoolDayRow>();
      if (prior) {
        const spentRow = await env.DB.prepare(
          "SELECT COALESCE(SUM(cost_usd_micros), 0) AS spent" +
            " FROM usage_ledger WHERE substr(ts, 1, 10) = ?",
        )
          .bind(yesterday)
          .first<{ spent: number }>();
        const spent = Math.max(0, Math.floor(spentRow?.spent ?? 0) || 0);
        const unused = Math.max(0, prior.pool_usd_micros - spent);
        rollover = Math.min(unused, Math.max(0, prior.base_pool_usd_micros));
      }
    } catch {
      rollover = 0;
    }

    const pool = computeDailyPaidPoolUsdMicros({
      yesterdayRevenueUsdMicros: recognised,
      creditsAllottedUsdMicros: creditsAllotted,
      fixedInfraUsdMicros: fixedInfra,
      rolloverUsdMicros: rollover,
      sponsorGateOpen,
    });
    const basePool = computeDailyPaidPoolUsdMicros({
      yesterdayRevenueUsdMicros: recognised,
      creditsAllottedUsdMicros: creditsAllotted,
      fixedInfraUsdMicros: fixedInfra,
      rolloverUsdMicros: 0,
      sponsorGateOpen,
    });

    result = {
      day: today,
      poolUsdMicros: pool,
      yesterdayRevenueUsdMicros: recognised,
      creditsAllottedUsdMicros: creditsAllotted,
      fixedInfraUsdMicros: fixedInfra,
      rolloverUsdMicros: rollover,
      sponsorGateOpen,
      providers: pool > 0 ? parseProviders(env.PAID_PROVIDERS) : [],
      ok: true,
      error: null,
    };

    await writePoolRecord(env, result);

    // Audit row for tomorrow's rollover. Failure here only loses
    // rollover (conservative); the KV record above is authoritative.
    try {
      await env.DB.prepare(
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
        .run();
    } catch {
      // Conservative: no audit row, no rollover tomorrow.
    }
    return result;
  } catch (error) {
    result = zeroResult(
      today,
      error instanceof Error ? error.message : "nightly_failed",
    );
    try {
      await writePoolRecord(env, result);
    } catch {
      // KV down too: yesterday's record is stale-dated and the request
      // path already fails closed to $0 on it.
    }
    return result;
  }
}
