// DATA core wiring (nordicnode0011@gmail.com CORE1 18/18, CORE2
// 18/18, CORE3 20/20 reported; exact source not available HAL-side,
// selective repo-native landing, not verbatim). Aggregates only:
// provider cache-hit metrics, usage/pool transparency, and cost
// ledger reconciliation over usage_ledger-shaped rows. No per-user
// data, prompts, or payment references; junk fails closed (null),
// never invented figures. Pool $0 stays fail-closed; nothing here
// spends, serves, or publishes on its own authority.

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

function isCount(v: unknown): v is number {
  return Number.isSafeInteger(v) && (v as number) >= 0;
}

/** Strict row validation; null refuses the whole input. */
export function validateUsageRows(input: unknown): UsageRow[] | null {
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
    if (typeof r.route !== "string" || !ROUTE.test(r.route)) return null;
    if (seen.has(r.route)) return null;
    seen.add(r.route);
    if (
      !isCount(r.requests) || !isCount(r.inputTokens) ||
      !isCount(r.cachedTokens) || !isCount(r.outputTokens) ||
      !isCount(r.costUsdMicros)
    ) return null;
    if ((r.cachedTokens as number) > (r.inputTokens as number)) return null;
    rows.push({
      route: r.route,
      requests: r.requests as number,
      inputTokens: r.inputTokens as number,
      cachedTokens: r.cachedTokens as number,
      outputTokens: r.outputTokens as number,
      costUsdMicros: r.costUsdMicros as number,
    });
  }
  return rows.sort((a, b) => (a.route < b.route ? -1 : 1));
}

function bps(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.floor((part * 10_000) / whole);
}

export interface ProviderCacheMetrics {
  routes: Array<UsageRow & { cacheHitRateBps: number | null }>;
  totals: Omit<UsageRow, "route"> & { cacheHitRateBps: number | null };
  /** B-018 alert floor: cumulative below 85% with any input tokens. */
  belowAlertFloor: boolean;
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
    if (!Number.isSafeInteger(totals.costUsdMicros) ||
        !Number.isSafeInteger(totals.inputTokens)) return null;
  }
  const rate = bps(totals.cachedTokens, totals.inputTokens);
  return {
    routes: rows.map((r) => ({
      ...r, cacheHitRateBps: bps(r.cachedTokens, r.inputTokens),
    })),
    totals: { ...totals, cacheHitRateBps: rate },
    belowAlertFloor: rate !== null && rate < 8_500,
  };
}

export interface UsagePoolTransparency {
  poolUsdMicros: number;
  spendUsdMicros: number;
  remainingUsdMicros: number;
  overspendUsdMicros: number;
  utilisationBps: number | null;
  spendByRouteUsdMicros: Record<string, number>;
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
    spendByRouteUsdMicros,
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
