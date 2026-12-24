import { addDays, type NightlyDb } from "./nightly.ts";
import {
  EMPTY_POOL,
  recognisedRevenueUsdMicros,
  type DailyPaidPool,
  type RevenueEntry,
} from "./pool.ts";
import {
  providerCacheMetrics,
  usagePoolTransparency,
  validateUsageRows,
} from "./data-core.ts";
import { loadOpenBooksDaily } from "./open-books-daily.ts";
import {
  loadCostLedgerReconciliation,
  type CostLedgerReconciliationReport,
} from "./cost-ledger-reconciliation.ts";

// Public transparency surface (ADR-0007, docs/TRANSPARENCY.md):
// aggregates only — yesterday's recognised revenue by source,
// inference spend by route, infra, net, today's pool and providers.
// Never prompts, code, per-user data, or payment references. Any
// unreadable ledger figure is null, never invented; the pool figure
// itself comes from the fail-closed KV record.
//
// PASS 333 selective hardening (nordicnode0012@gmail.com Space59
// PASS 333 vs 547065e, funding abd9f1ea / cache-stats fdf33629;
// Space publishes no read/download actions, so repo-native port,
// not verbatim): every funding/cache-stats op here is bounded in
// time. A hung revenue_ledger (funding) or usage_ledger
// (cache-stats/spend) D1 query previously hung this public
// endpoint forever; now each op races TRANSPARENCY_OP_TIMEOUT_MS
// (lower-only override, junk bound = no D1 read at all, figures
// null), a timeout nulls the aggregates fail-closed, a late
// landing is ignored and a late rejection swallowed. Funding
// rows are LIMIT-capped like the nightly job: past the cap the
// ledger is never partially counted. The pool read, cost-ledger
// reconciliation and Open Books preview are bounded the same
// way; their timeouts null only their own figure (pool $0).

export interface TransparencyDeps {
  loadPool(): Promise<DailyPaidPool>;
  db: NightlyDb;
  today(): string;
  /** Clock for the Open Books preview stamp; tests pin it. */
  nowIso?: () => string;
  /** Lower-only: safe integer 1..TRANSPARENCY_OP_TIMEOUT_MS.
   * Junk = garbled config: no D1 read, every figure null. */
  opTimeoutMs?: number;
}

/** Hard ceiling for one transparency funding/cache-stats op. */
export const TRANSPARENCY_OP_TIMEOUT_MS = 2_000;
/** Funding rows counted at most; one more row nulls the figures. */
export const TRANSPARENCY_MAX_FUNDING_ROWS = 100_000;

const TRANSPARENCY_OP_TIMED_OUT =
  Symbol("busker.transparency.op_timed_out");

export function resolveTransparencyOpTimeoutMs(
  value: unknown,
): number {
  if (value === undefined) return TRANSPARENCY_OP_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1 ||
    (value as number) > TRANSPARENCY_OP_TIMEOUT_MS
  ) {
    throw new Error("transparency_bad_op_timeout");
  }
  return value as number;
}

/** Race one op against its bound. Timeout throws
 * transparency_op_timed_out into the caller's fail-closed path;
 * a late landing is ignored, a late rejection swallowed. */
async function boundedTransparencyOp<T>(
  op: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const tracked = Promise.resolve(op);
  tracked.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raced = await Promise.race([
      tracked,
      new Promise<typeof TRANSPARENCY_OP_TIMED_OUT>((resolve) => {
        timer = setTimeout(
          () => resolve(TRANSPARENCY_OP_TIMED_OUT),
          timeoutMs,
        );
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    if (raced === TRANSPARENCY_OP_TIMED_OUT) {
      throw new Error("transparency_op_timed_out");
    }
    return raced;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface RevenueRow {
  source: string;
  amount_usd_micros: number;
  refunded_usd_micros: number | null;
  received_at: string;
  period_start: string | null;
  period_end: string | null;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export async function handleTransparency(
  deps: TransparencyDeps,
): Promise<Response> {
  const today = deps.today();
  const yesterday = addDays(today, -1);
  let opTimeoutMs: number | null;
  try {
    opTimeoutMs = resolveTransparencyOpTimeoutMs(
      (deps as TransparencyDeps | null)?.opTimeoutMs,
    );
  } catch {
    // Junk bound is garbled config: read nothing, publish nulls
    // and a $0 pool rather than unbounded figures.
    opTimeoutMs = null;
  }
  let pool: DailyPaidPool = EMPTY_POOL;
  if (opTimeoutMs !== null) {
    try {
      pool = await boundedTransparencyOp(
        Promise.resolve(deps.loadPool()),
        opTimeoutMs,
      );
    } catch {
      pool = EMPTY_POOL;
    }
  }

  let revenueBySource: Record<string, number> | null = null;
  let recognisedTotal: number | null = null;
  let spendByRoute: Record<string, number> | null = null;
  let spendTotal: number | null = null;
  let cacheMetrics: ReturnType<typeof providerCacheMetrics> = null;
  let poolTransparency: ReturnType<typeof usagePoolTransparency> = null;
  let todaySpendTotal: number | null = null;
  let todaySpendByRoute: Record<string, number> | null = null;
  let costLedgerReconciliation: CostLedgerReconciliationReport | null =
    null;
  try {
    if (opTimeoutMs === null) {
      throw new Error("transparency_bad_op_timeout");
    }
    const revenue = await boundedTransparencyOp(deps.db
      .prepare(
        "SELECT source, amount_usd_micros, refunded_usd_micros, received_at," +
          " period_start, period_end FROM revenue_ledger" +
          " WHERE substr(received_at, 1, 10) <= ? LIMIT ?",
      )
      .bind(yesterday, TRANSPARENCY_MAX_FUNDING_ROWS + 1)
      .all<RevenueRow>(), opTimeoutMs);
    if (
      !Array.isArray(revenue.results) ||
      revenue.results.length > TRANSPARENCY_MAX_FUNDING_ROWS
    ) {
      throw new Error("transparency_funding_rows_unbounded");
    }
    revenueBySource = {};
    recognisedTotal = 0;
    const sources = new Set(revenue.results.map((r) => r.source));
    for (const source of sources) {
      const entries: RevenueEntry[] = revenue.results
        .filter((r) => r.source === source)
        .map((r) => ({
          amountUsdMicros: r.amount_usd_micros,
          refundedUsdMicros: r.refunded_usd_micros ?? 0,
          receivedDay: String(r.received_at).slice(0, 10),
          periodStartDay: r.period_start,
          periodEndDay: r.period_end,
        }));
      const recognised = recognisedRevenueUsdMicros(entries, yesterday);
      revenueBySource[source] = recognised;
      recognisedTotal += recognised;
    }

    const spend = await boundedTransparencyOp(deps.db
      .prepare(
        "SELECT route, COUNT(*) AS requests," +
          " COALESCE(SUM(input_tokens), 0) AS input_tokens," +
          " COALESCE(SUM(cached_input_tokens), 0) AS cached_tokens," +
          " COALESCE(SUM(output_tokens), 0) AS output_tokens," +
          " COALESCE(SUM(cost_usd_micros), 0) AS cost" +
          " FROM usage_ledger WHERE substr(ts, 1, 10) = ? GROUP BY route",
      )
      .bind(yesterday)
      .all<{
        route: string; cost: number; requests?: number;
        input_tokens?: number; cached_tokens?: number;
        output_tokens?: number;
      }>(), opTimeoutMs);
    spendByRoute = {};
    spendTotal = 0;
    for (const row of spend.results) {
      const cost = Math.max(0, Math.floor(row.cost) || 0);
      spendByRoute[row.route] = cost;
      spendTotal += cost;
    }
    // DATA core: cache/provider metrics over yesterday's rows.
    // Junk/missing token sums null the metrics only; spend figures
    // above keep their existing behaviour.
    const usageRows = spend.results.map((row) => ({
      route: row.route,
      requests: row.requests,
      inputTokens: row.input_tokens,
      cachedTokens: row.cached_tokens,
      outputTokens: row.output_tokens,
      costUsdMicros: Math.max(0, Math.floor(row.cost) || 0),
    }));
    cacheMetrics = providerCacheMetrics(usageRows);

    // Pool remaining/utilisation must be today's spend against
    // today's pool. (Previously yesterday's spend was subtracted
    // from today's pool, so "remaining" mixed two days and could
    // report a fresh pool as already spent.) Strictly validated:
    // junk aggregate rows null today's figures, never floored into
    // invented money.
    const todaySpend = await boundedTransparencyOp(deps.db
      .prepare(
        "SELECT route, COUNT(*) AS requests," +
          " COALESCE(SUM(input_tokens), 0) AS input_tokens," +
          " COALESCE(SUM(cached_input_tokens), 0) AS cached_tokens," +
          " COALESCE(SUM(output_tokens), 0) AS output_tokens," +
          " COALESCE(SUM(cost_usd_micros), 0) AS cost" +
          " FROM usage_ledger WHERE substr(ts, 1, 10) = ? GROUP BY route",
      )
      .bind(today)
      .all<{
        route: string; cost: number; requests?: number;
        input_tokens?: number; cached_tokens?: number;
        output_tokens?: number;
      }>(), opTimeoutMs);
    const todayRows = validateUsageRows(todaySpend.results.map((row) => ({
      route: row.route,
      requests: row.requests,
      inputTokens: row.input_tokens,
      cachedTokens: row.cached_tokens,
      outputTokens: row.output_tokens,
      costUsdMicros: row.cost,
    })));
    if (todayRows) {
      poolTransparency = usagePoolTransparency(
        todayRows, pool.poolUsdMicros,
      );
      if (poolTransparency) {
        todaySpendTotal = poolTransparency.spendUsdMicros;
        todaySpendByRoute = poolTransparency.spendByRouteUsdMicros;
      }
    }
    // Cost ledger reconciliation: yesterday's usage_ledger spend
    // checked against ledger_events paid settles (global scope).
    // Raw cost values, not the sanitised spend figures above: a
    // junk/negative cost sum must null the reconciliation, never
    // be floored to $0 and "match". Loader never throws; an
    // unreadable ledger nulls only this figure.
    costLedgerReconciliation = await boundedTransparencyOp(
      loadCostLedgerReconciliation(
        deps.db,
        yesterday,
        spend.results.map((row) => ({
          route: row.route,
          requests: row.requests,
          inputTokens: row.input_tokens,
          cachedTokens: row.cached_tokens,
          outputTokens: row.output_tokens,
          costUsdMicros: row.cost,
        })),
      ),
      opTimeoutMs,
    ).catch(() => null);
  } catch {
    revenueBySource = null;
    recognisedTotal = null;
    spendByRoute = null;
    spendTotal = null;
    cacheMetrics = null;
    poolTransparency = null;
    todaySpendTotal = null;
    todaySpendByRoute = null;
    costLedgerReconciliation = null;
  }

  // Open Books daily aggregate (src/open-books-daily.ts):
  // yesterday's D1 aggregates as a validated record preview.
  // Inert — published/hosting_enabled hard false, record null
  // with named blockers when a figure cannot be stated
  // honestly. Isolated: its failure never nulls the
  // aggregates above.
  const openBooksDaily = opTimeoutMs === null
    ? null
    : await boundedTransparencyOp(
        loadOpenBooksDaily(
          deps.db,
          yesterday,
          deps.nowIso?.() ?? new Date().toISOString(),
        ),
        opTimeoutMs,
      ).catch(() => null);

  const infra = pool.fixedInfraUsdMicros;
  const net =
    recognisedTotal === null || spendTotal === null || infra === null
      ? null
      : recognisedTotal - spendTotal - infra;

  return json({
    day: today,
    yesterday,
    daily_paid_pool_usd_micros: pool.poolUsdMicros,
    yesterday_revenue_usd_micros: recognisedTotal,
    revenue_by_source_usd_micros: revenueBySource,
    credits_allotted_usd_micros: pool.creditsAllottedUsdMicros,
    inference_spend_usd_micros: spendTotal,
    spend_by_route_usd_micros: spendByRoute,
    fixed_infra_usd_micros: infra,
    net_usd_micros: net,
    cache_metrics: cacheMetrics,
    today_inference_spend_usd_micros: todaySpendTotal,
    today_spend_by_route_usd_micros: todaySpendByRoute,
    pool_spent_today_usd_micros:
      poolTransparency?.spendUsdMicros ?? null,
    pool_remaining_usd_micros:
      poolTransparency?.remainingUsdMicros ?? null,
    pool_overspend_usd_micros:
      poolTransparency?.overspendUsdMicros ?? null,
    pool_utilisation_bps: poolTransparency?.utilisationBps ?? null,
    // Null = yesterday could not be verified against the cost
    // ledger (unreadable/junk/over bound); never reads as matched.
    cost_ledger_reconciliation: costLedgerReconciliation === null
      ? null
      : {
          day: costLedgerReconciliation.day,
          matched: costLedgerReconciliation.matched,
          usage_spend_usd_micros:
            costLedgerReconciliation.usageSpendUsdMicros,
          ledger_paid_settled_usd_micros:
            costLedgerReconciliation.ledgerPaidSettledUsdMicros,
          ledger_estimated_usd_micros:
            costLedgerReconciliation.ledgerEstimatedUsdMicros,
          ledger_estimated_settles:
            costLedgerReconciliation.ledgerEstimatedSettles,
          delta_usd_micros: costLedgerReconciliation.deltaUsdMicros,
          discrepancy_count: costLedgerReconciliation.discrepancyCount,
          discrepancy_kinds: costLedgerReconciliation.discrepancyKinds,
        },
    paid_providers: pool.providers,
    out_of_pocket_cap_usd_micros_per_month: 10_000_000,
    open_books_daily: openBooksDaily,
  });
}
