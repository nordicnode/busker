// Open Books daily aggregate wiring (core, inert): yesterday's
// D1 aggregates -> DailyInput -> buildDailyRecord, served as a
// preview inside /v1/transparency and /v1/open-books. This is
// the missing half of src/open-books.ts: the record builder and
// static generator were pure/plan-only, so no real day ever
// produced a record. Nothing here publishes or hosts anything:
// `published`/`hosting_enabled` are hard false, the record is
// provisional, and publication stays Mikey's decision.
//
// Fail closed, never invent: any unreadable/junk aggregate, or
// a split the stored data cannot prove, yields record:null
// with named blockers instead of a fabricated figure. Known
// unprovable splits today:
// - usage_ledger has no tier/funding column, so paid spend
//   cannot be split pool-vs-Plus or cash-vs-credit;
// - ledger_events (estimated settles) must reconcile exactly
//   with usage_ledger paid spend before the estimated line
//   can be stated;
// - revenue sources outside ad/sponsor (plus/affiliate/other)
//   have no line in the closed Open Books schema;
// - refusals by reason are not recorded anywhere yet, so an
//   unsuppressed day's volume block cannot be stated.
// Suppression inputs (distinct accounts, largest share) are
// computed in SQL aggregates and never leave this module;
// buildDailyRecord bands small days. pool_frozen is derived
// as "no spendable pool that day" (pool_days pool = $0);
// kill-switch state at close is not recorded, so it reports
// the schema's honest "unknown".
//
// PASS 363 selective hardening (nordicnode0012@gmail.com
// Space59 vs main d36f8cc, corrections d3bdc4fb D1 bounded,
// open-books 50d44ab9 reads bounded; repo-native, not
// verbatim): the dbTimeoutMs option was read outside the
// fail-closed try, so a throwing getter escaped
// loadOpenBooksDaily instead of yielding aggregate_unreadable;
// and revenue/usage row fields were re-read after their length
// checks, so a flipping getter could swap in an oversize
// string past the bound. Options are now read fail-closed and
// each row is snapshotted once by name before validation.
//
// PASS 355 selective hardening (nordicnode0012@gmail.com
// Space59 vs main 23ef369, revenue-pool 5ab18039 body
// bounded; repo-native, not verbatim): row counts/time were
// bounded in PASS 347, but row bodies were not — a revenue
// or usage row with a multi-megabyte source/model/date
// string was sliced, compared, and carried into entries
// whole. Oversize string fields now refuse the aggregate
// as aggregate_invalid before any of that work.
//
// PASS 347 selective hardening (nordicnode0012@gmail.com Space59
// vs ed852f5, revenue-pool b677ac07, guest-quota 013fa650;
// repo-native, not verbatim): revenue/pool D1 ops are bounded
// in time and rows. Transparency already raced the whole
// load, but each query here was unbounded for any other
// caller and the revenue/ledger row reads had no LIMIT, so a
// hung binding wedged the load and an oversized ledger was
// counted partially; now each op races
// OPEN_BOOKS_DAILY_DB_TIMEOUT_MS (lower-only override, junk
// reads nothing), row reads are LIMIT-capped with a +1 probe
// past the cap refusing aggregate_invalid, a late landing is
// ignored and a late rejection swallowed.

import {
  buildDailyRecord,
  validateDailyRecord,
  SMALL_CELL_K,
  DOMINANCE_BPS,
  type DailyInput,
} from "./open-books.ts";
import { reconcileLedger } from "./ledger.ts";
import {
  recognisedRevenueUsdMicros,
  DEFAULT_REVENUE_HOLDBACK_BPS,
  type RevenueEntry,
} from "./pool.ts";
import { isPromoShapedModel } from "./provider.ts";
import type { NightlyDb } from "./nightly.ts";

/** Warm-cache denominator floor (test convention in
 * open-books-generator.test.ts): below this many paid input
 * tokens the hit rate is suppressed, not published noisy. */
export const WARM_DENOMINATOR_FLOOR_TOKENS = 1_000;
export const OPEN_BOOKS_DAILY_DB_TIMEOUT_MS = 2_000;
export const OPEN_BOOKS_DAILY_MAX_ROWS = 100_000;

const DB_TIMED_OUT = Symbol("open_books_daily_db_timed_out");

async function boundedDb<T>(
  op: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const tracked = Promise.resolve(op);
  tracked.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raced = await Promise.race([
      tracked,
      new Promise<typeof DB_TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(DB_TIMED_OUT), timeoutMs);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    if (raced === DB_TIMED_OUT) {
      throw new Error("open_books_daily_db_timed_out");
    }
    return raced;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface OpenBooksDailyPreview {
  day_utc: string;
  /** Hard false: preview only, no publication/hosting exists. */
  published: false;
  hosting_enabled: false;
  /** Validated DailyRecord, or null when blockers is non-empty. */
  record: Record<string, unknown> | null;
  /** Why no record could be stated honestly; [] with a record. */
  blockers: string[];
}

interface RevenueRow {
  source: string;
  amount_usd_micros: number;
  refunded_usd_micros: number | null;
  received_at: string;
  period_start: string | null;
  period_end: string | null;
}

const isCount = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

function preview(
  dayUtc: string,
  record: Record<string, unknown> | null,
  blockers: string[],
): OpenBooksDailyPreview {
  return {
    day_utc: dayUtc,
    published: false,
    hosting_enabled: false,
    record,
    blockers,
  };
}

/**
 * Aggregate one closed UTC day from D1 and build its Open
 * Books record preview. Never throws; unreadable data is a
 * blocker, not an exception and never a $0 invention.
 */
export async function loadOpenBooksDaily(
  db: NightlyDb,
  dayUtc: string,
  nowIso: string,
  options: { dbTimeoutMs?: number } = {},
): Promise<OpenBooksDailyPreview> {
  let timeoutMs: unknown;
  try {
    timeoutMs = (options as { dbTimeoutMs?: unknown } | null)
      ?.dbTimeoutMs;
  } catch {
    return preview(dayUtc, null, ["aggregate_unreadable"]);
  }
  if (timeoutMs !== undefined &&
      (!Number.isSafeInteger(timeoutMs) || (timeoutMs as number) < 1 ||
        (timeoutMs as number) > OPEN_BOOKS_DAILY_DB_TIMEOUT_MS)) {
    return preview(dayUtc, null, ["aggregate_unreadable"]);
  }
  const bound = timeoutMs === undefined
    ? OPEN_BOOKS_DAILY_DB_TIMEOUT_MS
    : (timeoutMs as number);
  const q = <T>(op: Promise<T>): Promise<T> => boundedDb(op, bound);
  try {
    const blockers: string[] = [];

    // Revenue received up to the day (recognition spreads
    // prepaid periods); received lines count only that day.
    const revenue = await q(db
      .prepare(
        "SELECT source, amount_usd_micros, refunded_usd_micros," +
          " received_at, period_start, period_end FROM revenue_ledger" +
          " WHERE substr(received_at, 1, 10) <= ?" +
          ` LIMIT ${OPEN_BOOKS_DAILY_MAX_ROWS + 1}`,
      )
      .bind(dayUtc)
      .all<RevenueRow>());
    if (!Array.isArray(revenue.results) ||
        revenue.results.length > OPEN_BOOKS_DAILY_MAX_ROWS) {
      return preview(dayUtc, null, ["aggregate_invalid"]);
    }
    let adCash = 0;
    let sponsorCash = 0;
    let refunds = 0;
    const entries: RevenueEntry[] = [];
    for (const rawRow of revenue.results) {
      // Snapshot once by name: validated fields are the used
      // fields, a flipping getter cannot swap past the bound.
      const row = {
        source: rawRow.source,
        amount_usd_micros: rawRow.amount_usd_micros,
        refunded_usd_micros: rawRow.refunded_usd_micros,
        received_at: rawRow.received_at,
        period_start: rawRow.period_start,
        period_end: rawRow.period_end,
      };
      const refunded = row.refunded_usd_micros ?? 0;
      if (!isCount(row.amount_usd_micros) || !isCount(refunded)
        || refunded > row.amount_usd_micros
        || typeof row.source !== "string" || row.source.length > 64
        || typeof row.received_at !== "string" ||
        row.received_at.length > 64
        || (row.period_start !== null &&
          (typeof row.period_start !== "string" ||
            row.period_start.length > 64))
        || (row.period_end !== null &&
          (typeof row.period_end !== "string" ||
            row.period_end.length > 64))) {
        return preview(dayUtc, null, ["aggregate_invalid"]);
      }
      entries.push({
        amountUsdMicros: row.amount_usd_micros,
        refundedUsdMicros: refunded,
        receivedDay: row.received_at.slice(0, 10),
        periodStartDay: row.period_start,
        periodEndDay: row.period_end,
      });
      if (row.received_at.slice(0, 10) !== dayUtc) continue;
      if (row.source === "ads") adCash += row.amount_usd_micros;
      else if (row.source === "sponsor") sponsorCash += row.amount_usd_micros;
      else if (!blockers.includes("unmapped_revenue_source")) {
        blockers.push("unmapped_revenue_source");
      }
      refunds += refunded;
    }
    const recognised = recognisedRevenueUsdMicros(entries, dayUtc);
    if (!isCount(recognised)) {
      return preview(dayUtc, null, ["aggregate_invalid"]);
    }
    // Clawback reserve is the pool holdback policy (20%),
    // stated as a reserve, not measured after the fact.
    const clawbackReserve = recognised
      - Math.floor(
        (recognised * (10_000 - DEFAULT_REVENUE_HOLDBACK_BPS)) / 10_000,
      );

    const creditsRow = await q(db
      .prepare(
        "SELECT COALESCE(SUM(amount_usd_micros), 0) AS total" +
          " FROM credits WHERE substr(received_at, 1, 10) = ?",
      )
      .bind(dayUtc)
      .first<{ total: number }>());
    const creditsReceived = creditsRow?.total;
    if (!isCount(creditsReceived)) {
      return preview(dayUtc, null, ["aggregate_invalid"]);
    }

    // Usage by model: paid (cost > 0), promo ($0 promo-shaped
    // model), and other $0 rows (Plus comp etc.) are told
    // apart only where the model id proves it.
    const usage = await q(db
      .prepare(
        "SELECT model, COUNT(*) AS calls," +
          " COALESCE(SUM(input_tokens), 0) AS input_tokens," +
          " COALESCE(SUM(cached_input_tokens), 0) AS cached_tokens," +
          " COALESCE(SUM(output_tokens), 0) AS output_tokens," +
          " COALESCE(SUM(cost_usd_micros), 0) AS cost" +
          " FROM usage_ledger WHERE substr(ts, 1, 10) = ?" +
          " GROUP BY model" +
          ` LIMIT ${OPEN_BOOKS_DAILY_MAX_ROWS + 1}`,
      )
      .bind(dayUtc)
      .all<{
        model: string; calls: number; input_tokens: number;
        cached_tokens: number; output_tokens: number; cost: number;
      }>());
    if (!Array.isArray(usage.results) ||
        usage.results.length > OPEN_BOOKS_DAILY_MAX_ROWS) {
      return preview(dayUtc, null, ["aggregate_invalid"]);
    }
    let paidCalls = 0;
    let promoCalls = 0;
    let zeroOtherCalls = 0;
    let paidCost = 0;
    let paidTokensIn = 0;
    let paidTokensOut = 0;
    let cachedTokens = 0;
    for (const rawRow of usage.results) {
      const row = {
        model: rawRow.model,
        calls: rawRow.calls,
        input_tokens: rawRow.input_tokens,
        cached_tokens: rawRow.cached_tokens,
        output_tokens: rawRow.output_tokens,
        cost: rawRow.cost,
      };
      if (typeof row.model !== "string" || row.model.length > 256
        || !isCount(row.calls)
        || !isCount(row.input_tokens) || !isCount(row.cached_tokens)
        || !isCount(row.output_tokens) || !isCount(row.cost)
        || row.cached_tokens > row.input_tokens) {
        return preview(dayUtc, null, ["aggregate_invalid"]);
      }
      if (row.cost > 0) {
        paidCalls += row.calls;
        paidCost += row.cost;
        paidTokensIn += row.input_tokens;
        paidTokensOut += row.output_tokens;
        cachedTokens += row.cached_tokens;
      } else if (isPromoShapedModel(row.model)) {
        promoCalls += row.calls;
      } else {
        zeroOtherCalls += row.calls;
      }
    }
    if (![paidCalls, promoCalls, zeroOtherCalls, paidCost,
      paidTokensIn, paidTokensOut, cachedTokens].every(isCount)) {
      return preview(dayUtc, null, ["aggregate_invalid"]);
    }

    // Suppression inputs, aggregate-only in SQL: account ids
    // never leave the database.
    const accounts = await q(db
      .prepare(
        "SELECT COUNT(*) AS accounts," +
          " COALESCE(MAX(user_cost), 0) AS largest_cost FROM (" +
          " SELECT SUM(cost_usd_micros) AS user_cost FROM usage_ledger" +
          " WHERE substr(ts, 1, 10) = ? AND cost_usd_micros > 0" +
          " GROUP BY user_id)",
      )
      .bind(dayUtc)
      .first<{ accounts: number; largest_cost: number }>());
    if (!accounts || !isCount(accounts.accounts)
      || !isCount(accounts.largest_cost)) {
      return preview(dayUtc, null, ["aggregate_invalid"]);
    }
    const distinctAccounts = accounts.accounts;
    const largestPartyShareBps = paidCost === 0 ? 0
      : Math.min(
        10_000,
        Math.ceil((accounts.largest_cost * 10_000) / paidCost),
      );
    const suppressed = distinctAccounts < SMALL_CELL_K
      || largestPartyShareBps > DOMINANCE_BPS;

    const monthRow = await q(db
      .prepare(
        "SELECT COALESCE(SUM(cost_usd_micros), 0) AS total" +
          " FROM usage_ledger WHERE substr(ts, 1, 7) = ?" +
          " AND substr(ts, 1, 10) <= ?",
      )
      .bind(dayUtc.slice(0, 7), dayUtc)
      .first<{ total: number }>());
    if (!monthRow || !isCount(monthRow.total)) {
      return preview(dayUtc, null, ["aggregate_invalid"]);
    }

    // Pool + infra for the day come from the nightly audit
    // row; absent means unknown, never $0 by assumption.
    const poolDay = await q(db
      .prepare(
        "SELECT pool_usd_micros, fixed_infra_usd_micros" +
          " FROM pool_days WHERE day = ?",
      )
      .bind(dayUtc)
      .first<{
        pool_usd_micros: number;
        fixed_infra_usd_micros: number | null;
      }>());
    if (!poolDay || !isCount(poolDay.pool_usd_micros)
      || poolDay.fixed_infra_usd_micros === null
      || !isCount(poolDay.fixed_infra_usd_micros)) {
      blockers.push("infra_unknown");
    }

    const house = await q(db
      .prepare(
        "SELECT COALESCE(SUM(viewable), 0) AS viewable" +
          " FROM house_daily_counters WHERE local_date = ?",
      )
      .bind(dayUtc)
      .first<{ viewable: number }>());
    if (!house || !isCount(house.viewable)) {
      return preview(dayUtc, null, ["aggregate_invalid"]);
    }

    // Estimated settles: only statable when the audit ledger
    // reconciles exactly with usage paid spend.
    let paidEstimated = 0;
    if (paidCost > 0) {
      blockers.push("paid_split_unknown");
      const events = await q(db
        .prepare(
          "SELECT event_id, request_id, scope, kind, funding," +
            " amount_usd_micros, ceiling_usd_micros," +
            " actual_usd_micros, day, provider_request_id, model," +
            " reason, ts FROM ledger_events WHERE day = ?" +
            ` LIMIT ${OPEN_BOOKS_DAILY_MAX_ROWS + 1}`,
        )
        .bind(dayUtc)
        .all<Record<string, unknown>>());
      try {
        if (!Array.isArray(events.results) ||
            events.results.length > OPEN_BOOKS_DAILY_MAX_ROWS) {
          throw new Error("open_books_daily_rows_unbounded");
        }
        const reconciled = reconcileLedger(events.results, dayUtc);
        if (reconciled.paidSettledMicros !== paidCost
          || reconciled.discrepancies.length > 0) {
          blockers.push("estimated_unknown");
        } else {
          paidEstimated = reconciled.paidEstimatedMicros;
        }
      } catch {
        blockers.push("estimated_unknown");
      }
    }

    // An unsuppressed day would publish its volume block;
    // refusals are unrecorded and other-$0 rows are
    // unattributed, so that block cannot be stated yet.
    if (!suppressed) blockers.push("volume_detail_unknown");
    if (blockers.length > 0) return preview(dayUtc, null, blockers);

    const poolMicros = poolDay!.pool_usd_micros;
    const input: DailyInput = {
      dayUtc,
      generation: 1,
      publishedAt: nowIso,
      reconciliationStatus: "provisional",
      received: {
        adCashMicros: adCash,
        sponsorCashMicros: sponsorCash,
        creditsReceivedMicros: creditsReceived,
      },
      obligations: {
        // Reachable only at $0 paid spend (paid_split_unknown
        // blocks otherwise), so the cash/credit split is exact.
        paidInferenceCashMicros: paidCost,
        paidInferenceCreditMicros: 0,
        paidInferenceEstimatedMicros: paidEstimated,
        infraAccruedMicros: poolDay!.fixed_infra_usd_micros as number,
        clawbackReserveMicros: clawbackReserve,
        refundsChargebacksMicros: refunds,
        // Policy reserve, currently none held for fees/taxes.
        feesTaxesReserveMicros: 0,
      },
      pool: {
        spendableStartMicros: poolMicros,
        dailyPaidPoolMicros: poolMicros,
        spendableEndMicros: Math.max(0, poolMicros - paidCost),
        monthlySpentMicros: monthRow.total,
      },
      volume: {
        paidCallsDispatched: paidCalls,
        // BYOK is direct CLI-to-provider; Busker attests none.
        byokCallsAttestedBand: null,
        promoZeroCallsDispatched: promoCalls,
        paidTokensIn,
        paidTokensOut,
        cachedTokens,
        warmDenominatorTokens: paidTokensIn,
        warmDenominatorFloorTokens: WARM_DENOMINATOR_FLOOR_TOKENS,
        // No paid ad serving exists; house viewable only.
        adImpressionsPaid: 0,
        adImpressionsHouse: house.viewable,
        refusalsByReasonCode: {},
      },
      distinctAccounts,
      largestPartyShareBps,
      killSwitchStateAtClose: "unknown",
      poolFrozen: poolMicros === 0,
    };
    const record = buildDailyRecord(input);
    if (!record || !validateDailyRecord(record)) {
      return preview(dayUtc, null, ["record_invalid"]);
    }
    return preview(dayUtc, record, []);
  } catch {
    return preview(dayUtc, null, ["aggregate_unreadable"]);
  }
}
