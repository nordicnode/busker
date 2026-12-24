import assert from "node:assert/strict";
import { test } from "node:test";
import {
  loadCostLedgerReconciliation,
  RECONCILIATION_MAX_EVENTS,
} from "../src/cost-ledger-reconciliation.ts";
import { costSourceReason } from "../src/ledger.ts";
import type { NightlyDb } from "../src/nightly.ts";
import { EMPTY_POOL } from "../src/pool.ts";
import { handleTransparency } from "../src/transparency.ts";

const DAY = "2026-12-22";

const usageRows = [
  {
    route: "deepseek-direct", requests: 2, inputTokens: 1000,
    cachedTokens: 900, outputTokens: 50, costUsdMicros: 3000,
  },
  {
    route: "fireworks-flex", requests: 1, inputTokens: 500,
    cachedTokens: 500, outputTokens: 20, costUsdMicros: 1000,
  },
];

function event(over: Record<string, unknown>): Record<string, unknown> {
  return {
    event_id: "e1", request_id: "r1", scope: "global", kind: "reserve",
    funding: "paid", amount_usd_micros: 10_000,
    ceiling_usd_micros: 10_000, actual_usd_micros: null, day: DAY,
    provider_request_id: null, model: "m1", reason: null,
    ts: `${DAY}T01:00:00Z`, ...over,
  };
}

const reserve1 = event({});
const settle1 = event({
  event_id: "e2", kind: "settle", amount_usd_micros: -7000,
  actual_usd_micros: 3000, provider_request_id: "p1",
  reason: costSourceReason("provider_reported"),
});
// Worst-case settle: full ceiling, labelled estimated.
const reserve2 = event({
  event_id: "e3", request_id: "r2", amount_usd_micros: 1000,
  ceiling_usd_micros: 1000,
});
const settle2 = event({
  event_id: "e4", request_id: "r2", kind: "settle",
  amount_usd_micros: 0, ceiling_usd_micros: 1000,
  actual_usd_micros: 1000, provider_request_id: "p2",
  reason: costSourceReason("reserved_unknown"),
});
// Promo settle: zero-cost, excluded from paid sums.
const reserve3 = event({
  event_id: "e5", request_id: "r3", funding: "promo",
  amount_usd_micros: 5000, ceiling_usd_micros: 5000,
});
const settle3 = event({
  event_id: "e6", request_id: "r3", kind: "settle", funding: "promo",
  amount_usd_micros: -5000, ceiling_usd_micros: 5000,
  actual_usd_micros: 0, provider_request_id: "p3",
  reason: costSourceReason("provider_reported"),
});

interface FakeOpts {
  events?: unknown[];
  failOn?: string;
  revenue?: unknown[];
  spendByRoute?: unknown[];
  queries?: { sql: string; values: unknown[] }[];
}

function fakeDb(opts: FakeOpts): NightlyDb {
  const statement = (sql: string, values: unknown[] = []) => ({
    bind: (...bound: unknown[]) => statement(sql, bound),
    all: async <T>() => {
      opts.queries?.push({ sql, values });
      if (opts.failOn && sql.includes(opts.failOn)) {
        throw new Error("db down");
      }
      if (sql.includes("FROM ledger_events")) {
        return { results: (opts.events ?? []) as T[] };
      }
      if (sql.includes("FROM revenue_ledger")) {
        return { results: (opts.revenue ?? []) as T[] };
      }
      if (sql.includes("GROUP BY route")) {
        return { results: (opts.spendByRoute ?? []) as T[] };
      }
      return { results: [] as T[] };
    },
    first: async <T>() => null as T | null,
    run: async () => ({}),
  });
  return { prepare: (sql: string) => statement(sql) };
}

test("reconciliation matched e2e: paid settles, estimated split, promo excluded", async () => {
  const queries: { sql: string; values: unknown[] }[] = [];
  const report = await loadCostLedgerReconciliation(
    fakeDb({
      events: [settle2, reserve1, settle3, reserve3, settle1, reserve2],
      queries,
    }),
    DAY,
    usageRows,
  );
  assert.equal(report?.matched, true);
  assert.equal(report?.usageSpendUsdMicros, 4000);
  assert.equal(report?.ledgerPaidSettledUsdMicros, 4000);
  assert.equal(report?.ledgerEstimatedUsdMicros, 1000);
  assert.equal(report?.ledgerEstimatedSettles, 1);
  assert.equal(report?.deltaUsdMicros, 0);
  assert.equal(report?.discrepancyCount, 0);
  // Global scope only (user-scope mirrors would double-count),
  // bounded read, day bound as a parameter.
  assert.equal(queries.length, 1);
  assert.match(queries[0]?.sql ?? "", /scope = 'global'/);
  assert.deepEqual(queries[0]?.values, [
    DAY, RECONCILIATION_MAX_EVENTS + 1,
  ]);
});

test("reconciliation mismatch: delta + discrepancy kinds, no ids leaked", async () => {
  const orphanSettle = event({
    event_id: "e9", request_id: "secret-request-9", kind: "settle",
    amount_usd_micros: -6500, actual_usd_micros: 3500,
    provider_request_id: "secret-provider-9",
  });
  const report = await loadCostLedgerReconciliation(
    fakeDb({ events: [orphanSettle] }),
    DAY,
    usageRows,
  );
  assert.equal(report?.matched, false);
  assert.equal(report?.deltaUsdMicros, 500);
  assert.deepEqual(report?.discrepancyKinds, ["terminal_without_reserve"]);
  assert.equal(report?.discrepancyCount, 1);
  assert.ok(!JSON.stringify(report).includes("secret-"));
});

test("reconciliation fails closed: junk row, db down, over bound, junk usage", async () => {
  assert.equal(
    await loadCostLedgerReconciliation(
      fakeDb({ events: [reserve1, { junk: 1 }] }), DAY, usageRows,
    ),
    null,
  );
  assert.equal(
    await loadCostLedgerReconciliation(
      fakeDb({ failOn: "FROM ledger_events" }), DAY, usageRows,
    ),
    null,
  );
  assert.equal(
    await loadCostLedgerReconciliation(
      fakeDb({
        events: Array.from(
          { length: RECONCILIATION_MAX_EVENTS + 1 }, () => reserve1,
        ),
      }),
      DAY,
      usageRows,
    ),
    null,
  );
  // Negative/junk cost must null, never floor to $0 and "match".
  assert.equal(
    await loadCostLedgerReconciliation(
      fakeDb({ events: [] }),
      DAY,
      [{ ...usageRows[0], costUsdMicros: -4000 }],
    ),
    null,
  );
  assert.equal(
    await loadCostLedgerReconciliation(
      fakeDb({ events: [] }), "2026-02-30", usageRows,
    ),
    null,
  );
});

test("transparency e2e: reconciliation published; ledger down nulls only it", async () => {
  const spendByRoute = [
    {
      route: "deepseek-direct", requests: 2, input_tokens: 1000,
      cached_tokens: 900, output_tokens: 50, cost: 3000,
    },
    {
      route: "fireworks-flex", requests: 1, input_tokens: 500,
      cached_tokens: 500, output_tokens: 20, cost: 1000,
    },
  ];
  const revenue = [{
    source: "sponsor", amount_usd_micros: 10_000_000,
    refunded_usd_micros: 0, received_at: `${DAY}T12:00:00Z`,
    period_start: null, period_end: null,
  }];
  const deps = (db: NightlyDb) => ({
    loadPool: async () => ({
      ...EMPTY_POOL, day: "2026-12-23", fixedInfraUsdMicros: 333_334,
    }),
    db,
    today: () => "2026-12-23",
  });

  const ok = await handleTransparency(deps(fakeDb({
    revenue,
    spendByRoute,
    events: [reserve1, settle1, reserve2, settle2],
  })));
  const body = (await ok.json()) as Record<string, unknown>;
  assert.equal(body.inference_spend_usd_micros, 4000);
  assert.deepEqual(body.cost_ledger_reconciliation, {
    day: DAY,
    matched: true,
    usage_spend_usd_micros: 4000,
    ledger_paid_settled_usd_micros: 4000,
    ledger_estimated_usd_micros: 1000,
    ledger_estimated_settles: 1,
    delta_usd_micros: 0,
    discrepancy_count: 0,
    discrepancy_kinds: [],
  });

  const down = await handleTransparency(deps(fakeDb({
    revenue,
    spendByRoute,
    failOn: "FROM ledger_events",
  })));
  const downBody = (await down.json()) as Record<string, unknown>;
  assert.equal(downBody.cost_ledger_reconciliation, null);
  // Revenue/spend figures survive a ledger_events outage.
  assert.equal(downBody.yesterday_revenue_usd_micros, 10_000_000);
  assert.equal(downBody.inference_spend_usd_micros, 4000);
});
