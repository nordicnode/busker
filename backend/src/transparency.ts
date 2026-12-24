import { addDays, type NightlyDb } from "./nightly.ts";
import {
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

export interface TransparencyDeps {
  loadPool(): Promise<DailyPaidPool>;
  db: NightlyDb;
  today(): string;
  /** Clock for the Open Books preview stamp; tests pin it. */
  nowIso?: () => string;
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
  const pool = await deps.loadPool();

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
    const revenue = await deps.db
      .prepare(
        "SELECT source, amount_usd_micros, refunded_usd_micros, received_at," +
          " period_start, period_end FROM revenue_ledger" +
          " WHERE substr(received_at, 1, 10) <= ?",
      )
      .bind(yesterday)
      .all<RevenueRow>();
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

    const spend = await deps.db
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
      }>();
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
    const todaySpend = await deps.db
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
      }>();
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
    costLedgerReconciliation = await loadCostLedgerReconciliation(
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
    );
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
  const openBooksDaily = await loadOpenBooksDaily(
    deps.db,
    yesterday,
    deps.nowIso?.() ?? new Date().toISOString(),
  );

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
