// PASS 355 selective hardening (nordicnode0012@gmail.com
// Space59 vs main 23ef369, crosscheck ce1c55ce body bounded,
// revenue-pool 5ab18039 body bounded; repo-native, not
// verbatim). Gaps reproduced on main before fixing:
// validateLedgerEvent JSON.stringify'd a 5MB extra field
// whole before refusing; a pool KV record with a 1MB extra
// blob still funded the pool; loadCostLedgerReconciliation
// hung forever standalone on a wedged D1 binding.
import assert from "node:assert/strict";
import test from "node:test";
import {
  loadCostLedgerReconciliation,
  RECONCILIATION_DB_TIMEOUT_MS,
} from "../src/cost-ledger-reconciliation.ts";
import {
  reconcileLedger,
  RECONCILE_MAX_EVENTS,
  validateLedgerEvent,
} from "../src/ledger.ts";
import { loadOpenBooksDaily } from "../src/open-books-daily.ts";
import {
  loadDailyPaidPool,
  parseDailyPaidPool,
  POOL_KV_MAX_BODY_BYTES,
} from "../src/pool.ts";

const DAY = "2026-12-22";
const TODAY = "2026-12-23";

const event = (over: Record<string, unknown> = {}) => ({
  event_id: "e1", request_id: "r1", scope: "global",
  kind: "reserve", funding: "paid", amount_usd_micros: 10_000,
  ceiling_usd_micros: 10_000, actual_usd_micros: null, day: DAY,
  provider_request_id: null, model: "m1", reason: null,
  ts: `${DAY}T01:00:00Z`, ...over,
});

test("crosscheck body: oversize/off-allowlist event refused without copy", () => {
  assert.ok(validateLedgerEvent(event()));
  // Huge extra field: refused by key allowlist, never copied.
  assert.equal(
    validateLedgerEvent(event({ blob: "x".repeat(5_000_000) })),
    null,
  );
  // Huge in-allowlist strings refused by length before regex.
  assert.equal(
    validateLedgerEvent(event({ event_id: "e".repeat(100_000) })),
    null,
  );
  assert.equal(
    validateLedgerEvent(event({ model: "m".repeat(100_000) })),
    null,
  );
  assert.equal(
    validateLedgerEvent(event({ ts: "2".repeat(100_000) })),
    null,
  );
  // Throwing getter refuses; flipping getter ships first read.
  const evil: Record<string, unknown> = { ...event() };
  let reads = 0;
  Object.defineProperty(evil, "amount_usd_micros", {
    enumerable: true,
    get() { reads += 1; return reads === 1 ? 10_000 : 1; },
  });
  assert.equal(validateLedgerEvent(evil)?.amount_usd_micros, 10_000);
  assert.equal(reads, 1);
  const boom: Record<string, unknown> = { ...event() };
  Object.defineProperty(boom, "model", {
    enumerable: true,
    get() { throw new Error("boom"); },
  });
  assert.equal(validateLedgerEvent(boom), null);
});

test("crosscheck body: reconcile array capped, junk day refused", () => {
  assert.equal(RECONCILE_MAX_EVENTS, 100_000);
  assert.throws(
    () => reconcileLedger(
      Array.from({ length: RECONCILE_MAX_EVENTS + 1 }, () => event()),
      DAY,
    ),
    /invalid_ledger_event/,
  );
  assert.throws(
    () => reconcileLedger([], "x".repeat(100_000)),
    /invalid_day/,
  );
  const ok = reconcileLedger([event()], DAY);
  assert.equal(ok.paidSettledMicros, 0);
});

test("crosscheck loader: hung D1 bounded, junk timeout reads nothing", async () => {
  assert.equal(RECONCILIATION_DB_TIMEOUT_MS, 2_000);
  let queried = 0;
  const hanging = {
    prepare: () => ({
      bind: () => ({
        all: () => {
          queried += 1;
          return new Promise(() => undefined);
        },
      }),
    }),
  } as never;
  const started = Date.now();
  assert.equal(
    await loadCostLedgerReconciliation(hanging, DAY, [], {
      dbTimeoutMs: 25,
    }),
    null,
  );
  assert.ok(Date.now() - started < 1_000);
  assert.equal(queried, 1);
  for (const bad of [0, -1, 2_001, 1.5, Number.NaN]) {
    assert.equal(
      await loadCostLedgerReconciliation(hanging, DAY, [], {
        dbTimeoutMs: bad,
      }),
      null,
    );
  }
  assert.equal(queried, 1, "junk timeout must not query");
  // Late rejection after timeout is swallowed, never unhandled.
  let fail: (e: unknown) => void = () => undefined;
  const rejecting = {
    prepare: () => ({
      bind: () => ({
        all: () => new Promise((_res, rej) => { fail = rej; }),
      }),
    }),
  } as never;
  assert.equal(
    await loadCostLedgerReconciliation(rejecting, DAY, [], {
      dbTimeoutMs: 25,
    }),
    null,
  );
  fail(new Error("late db failure"));
  await new Promise((r) => setTimeout(r, 10));
});

test("revenue-pool body: oversize KV record reads $0 unparsed", async () => {
  const funded = {
    day: TODAY, daily_paid_pool_usd_micros: 500_000,
    yesterday_revenue_usd_micros: 500_000,
    credits_allotted_usd_micros: 0, fixed_infra_usd_micros: 0,
    providers: ["mock"],
  };
  const envWith = (get: unknown) => ({ CONFIG: { get } }) as never;
  // In-cap text record funds.
  assert.equal(
    (await loadDailyPaidPool(
      envWith(async () => JSON.stringify(funded)), TODAY,
    )).poolUsdMicros,
    500_000,
  );
  // Oversize body (extra blob) never parsed, reads $0.
  const huge = JSON.stringify({
    ...funded, blob: "x".repeat(POOL_KV_MAX_BODY_BYTES),
  });
  assert.ok(huge.length > POOL_KV_MAX_BODY_BYTES);
  assert.equal(
    (await loadDailyPaidPool(envWith(async () => huge), TODAY))
      .poolUsdMicros,
    0,
  );
  // Non-text / garbled bodies read $0.
  for (const bad of [funded, "banana", 42, null]) {
    assert.equal(
      (await loadDailyPaidPool(envWith(async () => bad), TODAY))
        .poolUsdMicros,
      0,
    );
  }
  // Direct parse: huge extra string / nested body / key flood $0.
  assert.equal(
    parseDailyPaidPool(
      { ...funded, blob: "x".repeat(100_000) }, TODAY,
    ).poolUsdMicros,
    0,
  );
  assert.equal(
    parseDailyPaidPool({ ...funded, nested: { a: 1 } }, TODAY)
      .poolUsdMicros,
    0,
  );
  const flooded: Record<string, unknown> = { ...funded };
  for (let i = 0; i < 40; i += 1) flooded[`k${i}`] = i;
  assert.equal(parseDailyPaidPool(flooded, TODAY).poolUsdMicros, 0);
  // Getter-flipped amount still ships first read exactly once.
  let reads = 0;
  const evil: Record<string, unknown> = { day: TODAY };
  Object.defineProperty(evil, "daily_paid_pool_usd_micros", {
    enumerable: true,
    get() { reads += 1; return reads === 1 ? 500 : 999_999; },
  });
  assert.equal(parseDailyPaidPool(evil, TODAY).poolUsdMicros, 500);
  assert.equal(reads, 1);
});

test("revenue-pool body: oversize revenue/usage row strings refuse", async () => {
  const dbWith = (revenue: unknown[], usage: unknown[]) => ({
    prepare: (sql: string) => ({
      bind: () => ({
        all: async () => ({
          results: sql.includes("FROM revenue_ledger")
            ? revenue : usage,
        }),
        first: async () => ({ total: 0, accounts: 0, largest_cost: 0, viewable: 0 }),
        run: async () => ({}),
      }),
    }),
  }) as never;
  const revenueRow = {
    source: "sponsor", amount_usd_micros: 100,
    refunded_usd_micros: 0, received_at: `${DAY}T00:00:00Z`,
    period_start: null, period_end: null,
  };
  for (const bad of [
    { ...revenueRow, source: "s".repeat(100_000) },
    { ...revenueRow, received_at: "2".repeat(100_000) },
    { ...revenueRow, period_start: "2".repeat(100_000) },
  ]) {
    const preview = await loadOpenBooksDaily(
      dbWith([bad], []), DAY, `${TODAY}T00:00:00Z`,
    );
    assert.equal(preview.record, null);
    assert.deepEqual(preview.blockers, ["aggregate_invalid"]);
  }
  const usageRow = {
    model: "m".repeat(100_000), calls: 1, input_tokens: 1,
    cached_tokens: 0, output_tokens: 1, cost: 0,
  };
  const preview = await loadOpenBooksDaily(
    dbWith([], [usageRow]), DAY, `${TODAY}T00:00:00Z`,
  );
  assert.equal(preview.record, null);
  assert.deepEqual(preview.blockers, ["aggregate_invalid"]);
});
