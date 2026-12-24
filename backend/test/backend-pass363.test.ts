// PASS 363 selective (nordicnode0012@gmail.com corrections
// d3bdc4fb D1 bounded, open-books 50d44ab9 reads bounded;
// repo-native, not verbatim): hung usage_ledger D1 must fail
// closed without retry, junk timeout config must refuse before
// any D1 call, and open-books reads must snapshot rows/options
// fail-closed.
import assert from "node:assert/strict";
import test from "node:test";
import {
  USAGE_LEDGER_DB_TIMEOUT_MS,
  createD1UsageLedger,
  resolveUsageLedgerDbTimeoutMs,
} from "../src/usage-ledger.ts";
import { loadOpenBooksDaily } from "../src/open-books-daily.ts";

const entry = {
  id: "res-1",
  userId: "user-1",
  ts: "2026-12-23T00:00:00.000Z",
  route: "paid",
  model: "vendor/model-1",
  inputTokens: 10,
  cachedTokens: 5,
  outputTokens: 2,
  costUsdMicros: 100,
};

function usageDb(run: () => Promise<unknown>, calls: string[]) {
  return {
    prepare: () => ({
      bind: () => ({
        run: () => { calls.push("run"); return run(); },
      }),
    }),
  } as never;
}

test("pass363 usage-ledger timeout resolver is lower-only", () => {
  assert.equal(resolveUsageLedgerDbTimeoutMs(undefined),
    USAGE_LEDGER_DB_TIMEOUT_MS);
  assert.equal(resolveUsageLedgerDbTimeoutMs(50), 50);
  assert.equal(resolveUsageLedgerDbTimeoutMs(0), null);
  assert.equal(resolveUsageLedgerDbTimeoutMs(
    USAGE_LEDGER_DB_TIMEOUT_MS + 1), null);
  assert.equal(resolveUsageLedgerDbTimeoutMs(1.5), null);
  assert.equal(resolveUsageLedgerDbTimeoutMs("50"), null);
});

test("pass363 hung usage-ledger insert fails closed, no retry", async () => {
  const calls: string[] = [];
  const ledger = createD1UsageLedger(
    usageDb(() => new Promise<never>(() => undefined), calls),
    { dbTimeoutMs: 20 },
  );
  assert.equal(await ledger.record(entry), false);
  assert.deepEqual(calls, ["run"]);
});

test("pass363 junk usage-ledger config never touches D1", async () => {
  const calls: string[] = [];
  const ledger = createD1UsageLedger(
    usageDb(async () => ({}), calls),
    { dbTimeoutMs: USAGE_LEDGER_DB_TIMEOUT_MS + 1 },
  );
  assert.equal(await ledger.record(entry), false);
  assert.deepEqual(calls, []);
});

test("pass363 transient usage-ledger failure still retries once", async () => {
  const calls: string[] = [];
  let attempt = 0;
  const ledger = createD1UsageLedger(
    usageDb(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("d1 blip");
      return {};
    }, calls),
    { dbTimeoutMs: 50 },
  );
  assert.equal(await ledger.record(entry), true);
  assert.deepEqual(calls, ["run", "run"]);
});

test("pass363 open-books throwing options getter fails closed", async () => {
  const options = {};
  Object.defineProperty(options, "dbTimeoutMs", {
    get() { throw new Error("boom"); },
  });
  const preview = await loadOpenBooksDaily(
    { prepare: () => { throw new Error("must not read"); } } as never,
    "2026-12-23",
    "2026-12-24T00:05:00.000Z",
    options,
  );
  assert.equal(preview.record, null);
  assert.deepEqual(preview.blockers, ["aggregate_unreadable"]);
});

test("pass363 open-books revenue row is snapshotted once", async () => {
  let sourceReads = 0;
  const row: Record<string, unknown> = {
    amount_usd_micros: 0,
    refunded_usd_micros: 0,
    received_at: "2026-12-23T00:00:00.000Z",
    period_start: null,
    period_end: null,
  };
  Object.defineProperty(row, "source", {
    get() {
      sourceReads += 1;
      // A second read would swap in an oversize string past
      // the length bound; the snapshot must prevent that.
      return sourceReads === 1 ? "sponsor" : "x".repeat(10_000);
    },
  });
  const db = {
    prepare(sql: string) {
      return {
        bind() {
          return {
            async all() {
              if (sql.includes("FROM revenue_ledger")) {
                return { results: [row] };
              }
              return { results: [] };
            },
            async first() {
              if (sql.includes("FROM pool_days")) return null;
              if (sql.includes("COUNT(*) AS accounts")) {
                return { accounts: 0, largest_cost: 0 };
              }
              return { total: 0, viewable: 0 };
            },
          };
        },
      };
    },
  };
  const preview = await loadOpenBooksDaily(
    db as never,
    "2026-12-23",
    "2026-12-24T00:05:00.000Z",
  );
  assert.equal(sourceReads, 1);
  assert.ok(!preview.blockers.includes("aggregate_invalid"),
    `blockers: ${preview.blockers.join(",")}`);
});
