// DATA core wiring (nordicnode0011@gmail.com CORE1 56/56, CORE2
// 47/47, seed 53/53 reported; exact source not available HAL-side,
// selective repo-native landing, not verbatim; earlier CORE slice
// landed PR #139). Aggregates only: provider cache-hit metrics,
// usage/pool transparency, cost ledger reconciliation over
// usage_ledger-shaped rows, and a deterministic synthetic seed
// fixture. No per-user data, prompts, or payment references; junk
// fails closed (null), never invented figures. Pool $0 stays
// fail-closed; nothing here spends, serves, or publishes on its
// own authority. Seed rows are synthetic, never real usage.

import { reconcileLedger } from "./ledger.ts";

export interface UsageRow {
  route: string;
  requests: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsdMicros: number;
}

const ROUTE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_ROWS = 10_000;
/** B-018 alert floor: cache-hit rate below 85% is an incident. */
export const CACHE_ALERT_FLOOR_BPS = 8_500;

function isCount(v: unknown): v is number {
  return Number.isSafeInteger(v) && (v as number) >= 0;
}

/** Strict row validation; null refuses the whole input. Single-read
 * snapshot: throwing/flipping getters refuse, never throw. */
export function validateUsageRows(input: unknown): UsageRow[] | null {
  try {
    if (!Array.isArray(input) || input.length > MAX_ROWS) return null;
    const seen = new Set<string>();
    const rows: UsageRow[] = [];
    for (const raw of input) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        return null;
      }
      const r = raw as Record<string, unknown>;
      const keys = Object.keys(r).sort();
      const want = [
        "cachedTokens", "costUsdMicros", "inputTokens",
        "outputTokens", "requests", "route",
      ];
      if (keys.length !== want.length || keys.some((k, i) => k !== want[i])) {
        return null;
      }
      const route = r.route;
      const requests = r.requests;
      const inputTokens = r.inputTokens;
      const cachedTokens = r.cachedTokens;
      const outputTokens = r.outputTokens;
      const costUsdMicros = r.costUsdMicros;
      if (typeof route !== "string" || !ROUTE.test(route)) return null;
      if (seen.has(route)) return null;
      seen.add(route);
      if (
        !isCount(requests) || !isCount(inputTokens) ||
        !isCount(cachedTokens) || !isCount(outputTokens) ||
        !isCount(costUsdMicros)
      ) return null;
      if (cachedTokens > inputTokens) return null;
      // Consistency: tokens/cost with zero requests is corrupt
      // aggregate data, not a real route-day.
      if (requests === 0 &&
          (inputTokens > 0 || outputTokens > 0 || costUsdMicros > 0)) {
        return null;
      }
      rows.push({
        route, requests, inputTokens, cachedTokens,
        outputTokens, costUsdMicros,
      });
    }
    return rows.sort((a, b) => (a.route < b.route ? -1 : 1));
  } catch {
    return null;
  }
}

/** Exact floor bps via BigInt: part*10_000 overflows doubles long
 * before safe-integer inputs do. */
function bps(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Number((BigInt(part) * 10_000n) / BigInt(whole));
}

export interface RouteCacheMetrics extends UsageRow {
  cacheHitRateBps: number | null;
  uncachedTokens: number;
  belowAlertFloor: boolean;
}

export interface ProviderCacheMetrics {
  routes: RouteCacheMetrics[];
  totals: Omit<UsageRow, "route"> & {
    cacheHitRateBps: number | null;
    uncachedTokens: number;
  };
  /** B-018 alert floor: cumulative below 85% with any input tokens. */
  belowAlertFloor: boolean;
  routesBelowAlertFloor: string[];
}

/** CORE1: cache-hit/provider metrics aggregation. */
export function providerCacheMetrics(
  input: unknown,
): ProviderCacheMetrics | null {
  const rows = validateUsageRows(input);
  if (!rows) return null;
  const totals = {
    requests: 0, inputTokens: 0, cachedTokens: 0,
    outputTokens: 0, costUsdMicros: 0,
  };
  for (const r of rows) {
    totals.requests += r.requests;
    totals.inputTokens += r.inputTokens;
    totals.cachedTokens += r.cachedTokens;
    totals.outputTokens += r.outputTokens;
    totals.costUsdMicros += r.costUsdMicros;
    if (!Object.values(totals).every(Number.isSafeInteger)) return null;
  }
  const rate = bps(totals.cachedTokens, totals.inputTokens);
  const routes = rows.map((r) => {
    const routeRate = bps(r.cachedTokens, r.inputTokens);
    return {
      ...r,
      cacheHitRateBps: routeRate,
      uncachedTokens: r.inputTokens - r.cachedTokens,
      belowAlertFloor:
        routeRate !== null && routeRate < CACHE_ALERT_FLOOR_BPS,
    };
  });
  return {
    routes,
    totals: {
      ...totals,
      cacheHitRateBps: rate,
      uncachedTokens: totals.inputTokens - totals.cachedTokens,
    },
    belowAlertFloor: rate !== null && rate < CACHE_ALERT_FLOOR_BPS,
    routesBelowAlertFloor: routes
      .filter((r) => r.belowAlertFloor)
      .map((r) => r.route),
  };
}

export interface UsagePoolTransparency {
  poolUsdMicros: number;
  spendUsdMicros: number;
  remainingUsdMicros: number;
  overspendUsdMicros: number;
  utilisationBps: number | null;
  poolZero: boolean;
  spendByRouteUsdMicros: Record<string, number>;
  routes: Array<{
    route: string;
    spendUsdMicros: number;
    shareOfSpendBps: number | null;
  }>;
  publishAuthorized: false;
}

/** CORE2: usage/pool transparency data end-to-end (aggregate). */
export function usagePoolTransparency(
  input: unknown,
  poolUsdMicros: unknown,
): UsagePoolTransparency | null {
  const rows = validateUsageRows(input);
  if (!rows || !isCount(poolUsdMicros)) return null;
  const spendByRouteUsdMicros: Record<string, number> = {};
  let spend = 0;
  for (const r of rows) {
    spendByRouteUsdMicros[r.route] = r.costUsdMicros;
    spend += r.costUsdMicros;
    if (!Number.isSafeInteger(spend)) return null;
  }
  return {
    poolUsdMicros,
    spendUsdMicros: spend,
    remainingUsdMicros: Math.max(0, poolUsdMicros - spend),
    overspendUsdMicros: Math.max(0, spend - poolUsdMicros),
    utilisationBps: bps(spend, poolUsdMicros),
    poolZero: poolUsdMicros === 0,
    spendByRouteUsdMicros,
    routes: rows.map((r) => ({
      route: r.route,
      spendUsdMicros: r.costUsdMicros,
      shareOfSpendBps: bps(r.costUsdMicros, spend),
    })),
    publishAuthorized: false,
  };
}

export interface CostLedgerReconciliation {
  day: string;
  usageSpendUsdMicros: number;
  ledgerPaidSettledUsdMicros: number;
  deltaUsdMicros: number;
  matched: boolean;
  discrepancies: string[];
}

/** CORE3: usage_ledger spend vs cost-ledger paid settles for a day. */
export function reconcileCostLedger(
  input: unknown,
  events: unknown,
  day: unknown,
): CostLedgerReconciliation | null {
  const rows = validateUsageRows(input);
  if (!rows || !Array.isArray(events) || typeof day !== "string") {
    return null;
  }
  let result;
  try {
    result = reconcileLedger(events, day);
  } catch {
    return null;
  }
  const usageSpend = rows.reduce((n, r) => n + r.costUsdMicros, 0);
  if (!Number.isSafeInteger(usageSpend)) return null;
  const delta = usageSpend - result.paidSettledMicros;
  return {
    day,
    usageSpendUsdMicros: usageSpend,
    ledgerPaidSettledUsdMicros: result.paidSettledMicros,
    deltaUsdMicros: delta,
    matched: delta === 0 && result.discrepancies.length === 0,
    discrepancies: result.discrepancies,
  };
}

export interface SeededUsageFixture {
  synthetic: true;
  publishAuthorized: false;
  seed: number;
  rows: UsageRow[];
}

/** Seed: deterministic synthetic aggregate fixture (mulberry32) for
 * dashboard/transparency development. Same seed, same rows, every
 * run; labelled synthetic and never publishable as real usage.
 * Rows pass validateUsageRows by construction. */
export function seededUsageFixture(
  seed: unknown,
  routeCount: unknown = 3,
): SeededUsageFixture | null {
  if (!isCount(seed) || seed > 0xffff_ffff) return null;
  if (!isCount(routeCount) || routeCount < 1 || routeCount > 64) {
    return null;
  }
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b_79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const rows: UsageRow[] = [];
  for (let i = 0; i < routeCount; i++) {
    const requests = 1 + Math.floor(next() * 500);
    const inputTokens = requests * (500 + Math.floor(next() * 9_500));
    const cachedTokens = Math.floor(inputTokens * (0.8 + next() * 0.2));
    const outputTokens = requests * (20 + Math.floor(next() * 480));
    const costUsdMicros =
      Math.floor((inputTokens - cachedTokens) / 10) +
      Math.floor(outputTokens / 2);
    rows.push({
      route: `seed-route-${i + 1}`,
      requests, inputTokens, cachedTokens, outputTokens,
      costUsdMicros,
    });
  }
  const validated = validateUsageRows(rows);
  if (!validated) return null;
  return {
    synthetic: true,
    publishAuthorized: false,
    seed,
    rows: validated,
  };
}
