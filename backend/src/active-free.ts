// Active Free server count + pool share (selective TS port of
// backend Space delta 48 files PASS 233 tar 2b731aef).
//
// The share denominator is server-counted only: a client-supplied
// count must never inflate or deflate a share. Peer delta counted
// distinct user-scope ledger settles; main's ledger_events has no
// user_id column, so this counts distinct Free users seen in the
// trailing 30 UTC days inclusive (INTERIM window) from users
// (migration 0001, index in 0009). Aggregate only, no id list.
// Broken/missing D1 throws: callers report share unknown (null),
// never a fabricated 0. Proven-empty is 0.
//
// Share = min($1/day cap, floor(pool / active)); the remainder is
// unallocated, so share * active <= pool always. A pool above the
// $1 interim cap is refused, never clamped.
//
// PASS 361 selective (nordicnode0012@gmail.com active-users
// b4df7eb1 D1 bounded, repo-native, not verbatim): the count
// query awaited D1 unbounded, so a hung D1 wedged every
// /v1/usage share read behind it. The query now races
// ACTIVE_FREE_DB_TIMEOUT_MS (lower-only dbTimeoutMs; junk
// config throws before any D1 call). Timeout/failure throws
// active_free_count_unavailable: share unknown, never a
// fabricated denominator. Late results are ignored.
import { boundedOp } from "./bounded-body.ts";

export const ACTIVE_FREE_WINDOW_DAYS = 30;
export const POOL_SHARE_MAX_POOL_USD_MICROS = 1_000_000; // $1/day
/** Hard ceiling for the count query; config may only lower it. */
export const ACTIVE_FREE_DB_TIMEOUT_MS = 2_000;

/** Lower-only count-query override, else null (fail closed). */
export function resolveActiveFreeDbTimeoutMs(
  value: unknown,
): number | null {
  if (value === undefined) return ACTIVE_FREE_DB_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || (value as number) < 1 ||
      (value as number) > ACTIVE_FREE_DB_TIMEOUT_MS) return null;
  return value as number;
}

export interface ActiveFreeCounter {
  countActiveFreeUsers(today: string): Promise<number>;
}

const DAY_MS = 86_400_000;

export function activeFreeWindowStart(today: string): string | null {
  const ms = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  // Trailing 30 UTC days inclusive: today and the 29 before it.
  return new Date(ms - (ACTIVE_FREE_WINDOW_DAYS - 1) * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

export function createD1ActiveFreeCounter(
  db: D1Database,
  opts: { dbTimeoutMs?: unknown } = {},
): ActiveFreeCounter {
  return {
    async countActiveFreeUsers(today) {
      const timeoutMs = resolveActiveFreeDbTimeoutMs(opts?.dbTimeoutMs);
      if (timeoutMs === null) {
        throw new Error("active_free_count_unavailable");
      }
      const start = activeFreeWindowStart(today);
      if (start === null) throw new Error("active_free_bad_day");
      let row: { n: number } | null;
      try {
        row = await boundedOp(
          (async () => db
            .prepare(
              `SELECT COUNT(*) AS n FROM users
                WHERE tier = 'free'
                  AND last_seen_at IS NOT NULL
                  AND substr(last_seen_at, 1, 10) >= ?
                  AND substr(last_seen_at, 1, 10) <= ?`,
            )
            .bind(start, today)
            .first<{ n: number }>())(),
          timeoutMs, "active_free_count_unavailable");
      } catch {
        throw new Error("active_free_count_unavailable");
      }
      if (!row || !Number.isSafeInteger(row.n) || row.n < 0) {
        throw new Error("active_free_count_unavailable");
      }
      return row.n;
    },
  };
}

export interface PoolShare {
  shareUsdMicros: number;
  remainderUsdMicros: number;
}

/**
 * Equal split with $1 cap. Throws on a pool above the interim cap
 * or an unknown/invalid denominator: unknown never becomes a
 * share. Zero active or zero pool: share 0, whole pool remainder.
 */
export function poolSharePerActiveUser(
  poolUsdMicros: number,
  activeFreeUsers: number,
): PoolShare {
  if (
    !Number.isInteger(poolUsdMicros) ||
    poolUsdMicros < 0 ||
    poolUsdMicros > POOL_SHARE_MAX_POOL_USD_MICROS
  ) {
    throw new Error("pool_share_pool_out_of_bounds");
  }
  if (!Number.isInteger(activeFreeUsers) || activeFreeUsers < 0) {
    throw new Error("pool_share_active_unknown");
  }
  if (poolUsdMicros === 0 || activeFreeUsers === 0) {
    return { shareUsdMicros: 0, remainderUsdMicros: poolUsdMicros };
  }
  const share = Math.min(
    POOL_SHARE_MAX_POOL_USD_MICROS,
    Math.floor(poolUsdMicros / activeFreeUsers),
  );
  return {
    shareUsdMicros: share,
    remainderUsdMicros: poolUsdMicros - share * activeFreeUsers,
  };
}
