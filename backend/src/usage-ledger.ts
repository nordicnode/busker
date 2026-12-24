// usage_ledger writer: the missing half of cache-metrics
// aggregation. Transparency (src/transparency.ts) aggregates
// usage_ledger by route into providerCacheMetrics, but nothing
// ever inserted a row, so cache_metrics was always the empty
// aggregate. Completions now record one row per provider run
// that settled (paid) or completed at $0 (promo) / on Plus.
//
// Aggregates only downstream: the row carries ids, route, model,
// token counts and settled cost — never prompts, code, session
// ids, or provider keys. A junk entry is refused before SQL
// (never clamped into the books), and a route that cannot pass
// the aggregator's route shape is refused rather than poisoning
// the whole day's metrics to null. Insert is idempotent on the
// primary key (paid rows key on the reservation id), so the one
// retry below can never double-count a request.
//
// PASS 363 selective hardening (nordicnode0012@gmail.com Space59
// vs main d36f8cc, corrections d3bdc4fb D1 bounded, open-books
// 50d44ab9 reads bounded; repo-native, not verbatim — Space has
// no read/download actions): this writer feeds the Open Books /
// transparency aggregates and the ledger corrections reconcile
// against it, but its D1 insert was unbounded standalone (only
// the routes caller raced it), so a hung binding wedged record()
// and the retry never even started. Now each attempt races
// USAGE_LEDGER_DB_TIMEOUT_MS (lower-only override, junk config
// records nothing and never touches D1); a timeout is not
// retried against a hung binding, a late landing is idempotent
// (INSERT OR IGNORE) with any late rejection swallowed.

import { boundedOp } from "./bounded-body.ts";

export const USAGE_LEDGER_DB_TIMEOUT_MS = 2_000;

/** Lower-only timeout resolution; null = junk config. */
export function resolveUsageLedgerDbTimeoutMs(
  value: unknown,
): number | null {
  if (value === undefined) return USAGE_LEDGER_DB_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || (value as number) < 1 ||
      (value as number) > USAGE_LEDGER_DB_TIMEOUT_MS) {
    return null;
  }
  return value as number;
}

export interface UsageLedgerEntry {
  id: string;
  userId: string;
  ts: string;
  route: string;
  model: string;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsdMicros: number;
}

export interface UsageLedgerPort {
  /** True when the row is durably recorded (or already was). */
  record(entry: UsageLedgerEntry): Promise<boolean>;
}

interface UsageLedgerDb {
  prepare(sql: string): {
    bind(...values: unknown[]): { run(): Promise<unknown> };
  };
}

// Same shape src/data-core.ts validateUsageRows accepts, so a
// recorded row can never null the aggregate it feeds.
const ROUTE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

function isCount(v: unknown): v is number {
  return Number.isSafeInteger(v) && (v as number) >= 0;
}

/** Strict single-read snapshot; null refuses the entry. */
export function validateUsageLedgerEntry(
  input: unknown,
): UsageLedgerEntry | null {
  try {
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      return null;
    }
    const r = input as Record<string, unknown>;
    const id = r.id;
    const userId = r.userId;
    const ts = r.ts;
    const route = r.route;
    const model = r.model;
    const inputTokens = r.inputTokens;
    const cachedTokens = r.cachedTokens;
    const outputTokens = r.outputTokens;
    const costUsdMicros = r.costUsdMicros;
    if (typeof id !== "string" || !ID.test(id) || id.includes("//")) {
      return null;
    }
    if (typeof userId !== "string" || !ID.test(userId)) return null;
    if (typeof ts !== "string" || !TS.test(ts)) return null;
    if (Number.isNaN(Date.parse(ts))) return null;
    if (typeof route !== "string" || !ROUTE.test(route)) return null;
    if (
      typeof model !== "string" || !MODEL.test(model) ||
      model.includes("//") || model.endsWith("/") || model.endsWith(":")
    ) {
      return null;
    }
    if (
      !isCount(inputTokens) || !isCount(cachedTokens) ||
      !isCount(outputTokens) || !isCount(costUsdMicros)
    ) {
      return null;
    }
    if (cachedTokens > inputTokens) return null;
    return {
      id, userId, ts, route, model,
      inputTokens, cachedTokens, outputTokens, costUsdMicros,
    };
  } catch {
    return null;
  }
}

export const USAGE_LEDGER_INSERT_SQL =
  "INSERT OR IGNORE INTO usage_ledger" +
  " (id, user_id, ts, route, model, input_tokens," +
  " cached_input_tokens, output_tokens, cost_usd_micros)" +
  " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";

/** D1 writer (migration 0001 usage_ledger). One retry: the
 * primary-key ignore makes a replayed insert a no-op, so a
 * transient D1 failure gets a second chance without ever
 * double-counting cache tokens or spend. */
export function createD1UsageLedger(
  db: UsageLedgerDb,
  options: { dbTimeoutMs?: number } = {},
): UsageLedgerPort {
  let timeoutInput: unknown;
  try {
    timeoutInput = (options as { dbTimeoutMs?: unknown } | null)
      ?.dbTimeoutMs;
  } catch {
    timeoutInput = null;
  }
  const bound = resolveUsageLedgerDbTimeoutMs(timeoutInput);
  return {
    async record(entry) {
      const valid = validateUsageLedgerEntry(entry);
      if (!valid || bound === null) return false;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await boundedOp(
            db.prepare(USAGE_LEDGER_INSERT_SQL).bind(
              valid.id,
              valid.userId,
              valid.ts,
              valid.route,
              valid.model,
              valid.inputTokens,
              valid.cachedTokens,
              valid.outputTokens,
              valid.costUsdMicros,
            ).run(),
            bound,
            "usage_ledger_db_timed_out",
          );
          return true;
        } catch (err) {
          // A hung binding is not retried: the late landing is
          // idempotent and the disagreement stays visible.
          if (err instanceof Error &&
              err.message === "usage_ledger_db_timed_out") {
            return false;
          }
          // Retry once, then report failure; the caller never
          // turns a metrics-write failure into a second spend.
        }
      }
      return false;
    },
  };
}
