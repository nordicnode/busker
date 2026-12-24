import assert from "node:assert/strict";
import { test } from "node:test";
import {
  handleTransparency,
  resolveTransparencyOpTimeoutMs,
  TRANSPARENCY_MAX_FUNDING_ROWS,
  TRANSPARENCY_OP_TIMEOUT_MS,
} from "../src/transparency.ts";
import {
  createD1PrepaidStore,
  PREPAID_MAX_ROWS,
  PREPAID_OP_TIMEOUT_MS,
  resolvePrepaidOpTimeoutMs,
} from "../src/prepaid.ts";
import { EMPTY_POOL } from "../src/pool.ts";
import type { NightlyDb } from "../src/nightly.ts";

// PASS 333 selective hardening (nordicnode0012@gmail.com Space59
// PASS 333 vs 547065e, funding abd9f1ea / cache-stats fdf33629;
// repo-native, not verbatim): funding/cache-stats ops bounded.
// A hung revenue_ledger or usage_ledger query hung the public
// transparency endpoint forever; a hung prepaid funding read
// hung its caller. Now both race a lower-only 2s bound and fail
// closed (figures null / throw), never partially counted.

const TODAY = "2026-12-24";
const YESTERDAY = "2026-12-23";
const hang = <T>() => new Promise<T>(() => {});
const pool = {
  ...EMPTY_POOL,
  day: TODAY,
  poolUsdMicros: 1_000_000,
  fixedInfraUsdMicros: 333_334,
  providers: ["deepseek-direct"],
};
const spendRow = {
  route: "deepseek-direct",
  requests: 10,
  input_tokens: 100_000,
  cached_tokens: 95_000,
  output_tokens: 5_000,
  cost: 100_000,
};
const revenueRow = {
  source: "sponsor",
  amount_usd_micros: 10_000_000,
  refunded_usd_micros: 0,
  received_at: `${YESTERDAY}T12:00:00Z`,
  period_start: null,
  period_end: null,
};

function fakeDb(opts: {
  hangOn?: string;
  revenue?: unknown[];
  delayMs?: number;
  lateRejectOn?: string;
  queries?: string[];
}): NightlyDb {
  const statement = (sql: string, values: unknown[] = []) => ({
    bind: (...bound: unknown[]) => statement(sql, bound),
    all: async <T>(): Promise<{ results: T[] }> => {
      opts.queries?.push(sql);
      if (opts.hangOn && sql.includes(opts.hangOn)) return hang<{ results: T[] }>();
      if (opts.lateRejectOn && sql.includes(opts.lateRejectOn)) {
        return new Promise<{ results: T[] }>((_, reject) =>
          setTimeout(() => reject(new Error("late boom")), 30));
      }
      if (opts.delayMs) {
        await new Promise((r) => setTimeout(r, opts.delayMs));
      }
      if (sql.includes("FROM revenue_ledger")) {
        return { results: (opts.revenue ?? [revenueRow]) as T[] };
      }
      if (sql.includes("GROUP BY route")) {
        return { results: [spendRow] as T[] };
      }
      void values;
      return { results: [] as T[] };
    },
    first: async <T>() => null as T | null,
    run: async () => ({}),
  });
  return { prepare: (sql: string) => statement(sql) };
}

const body = async (res: Response) =>
  (await res.json()) as Record<string, unknown>;

test("bounds are 2000ms, lower-only, junk refused", () => {
  assert.equal(TRANSPARENCY_OP_TIMEOUT_MS, 2_000);
  assert.equal(PREPAID_OP_TIMEOUT_MS, 2_000);
  assert.equal(resolveTransparencyOpTimeoutMs(undefined), 2_000);
  assert.equal(resolveTransparencyOpTimeoutMs(5), 5);
  assert.equal(resolvePrepaidOpTimeoutMs(5), 5);
  for (const junk of [0, -1, 2_001, 1.5, Number.NaN, "5", null]) {
    assert.throws(
      () => resolveTransparencyOpTimeoutMs(junk),
      /transparency_bad_op_timeout/);
    assert.throws(
      () => resolvePrepaidOpTimeoutMs(junk),
      /prepaid_bad_op_timeout/);
  }
});

test("hung funding query nulls figures, pool still reports", async () => {
  const res = await handleTransparency({
    loadPool: async () => pool,
    db: fakeDb({ hangOn: "FROM revenue_ledger" }),
    today: () => TODAY,
    opTimeoutMs: 20,
  });
  const b = await body(res);
  assert.equal(b.yesterday_revenue_usd_micros, null);
  assert.equal(b.revenue_by_source_usd_micros, null);
  assert.equal(b.cache_metrics, null);
  assert.equal(b.net_usd_micros, null);
  assert.equal(b.daily_paid_pool_usd_micros, 1_000_000);
});

test("hung cache-stats query nulls spend/cache, never hangs", async () => {
  const res = await handleTransparency({
    loadPool: async () => pool,
    db: fakeDb({ hangOn: "GROUP BY route" }),
    today: () => TODAY,
    opTimeoutMs: 20,
  });
  const b = await body(res);
  assert.equal(b.inference_spend_usd_micros, null);
  assert.equal(b.cache_metrics, null);
  assert.equal(b.today_inference_spend_usd_micros, null);
  assert.equal(b.daily_paid_pool_usd_micros, 1_000_000);
});

test("hung pool read fails closed to $0", async () => {
  const res = await handleTransparency({
    loadPool: () => hang(),
    db: fakeDb({}),
    today: () => TODAY,
    opTimeoutMs: 20,
  });
  const b = await body(res);
  assert.equal(b.daily_paid_pool_usd_micros, 0);
  assert.deepEqual(b.paid_providers, []);
});

test("junk bound reads nothing: no D1 query, all null, pool $0", async () => {
  const queries: string[] = [];
  const res = await handleTransparency({
    loadPool: async () => pool,
    db: fakeDb({ queries }),
    today: () => TODAY,
    opTimeoutMs: 99_999,
  });
  const b = await body(res);
  assert.deepEqual(queries, []);
  assert.equal(b.daily_paid_pool_usd_micros, 0);
  assert.equal(b.yesterday_revenue_usd_micros, null);
  assert.equal(b.open_books_daily, null);
});

test("funding rows LIMIT-capped, over-cap never partially counted", async () => {
  const queries: string[] = [];
  const many = Array.from(
    { length: TRANSPARENCY_MAX_FUNDING_ROWS + 1 },
    () => revenueRow);
  const res = await handleTransparency({
    loadPool: async () => pool,
    db: fakeDb({ revenue: many, queries }),
    today: () => TODAY,
  });
  const b = await body(res);
  assert.equal(b.yesterday_revenue_usd_micros, null);
  assert.ok(queries.some(
    (q) => q.includes("FROM revenue_ledger") && q.includes("LIMIT ?")));
});

test("slow-in-time funding/cache queries still publish", async () => {
  const res = await handleTransparency({
    loadPool: async () => pool,
    db: fakeDb({ delayMs: 5 }),
    today: () => TODAY,
    opTimeoutMs: 500,
  });
  const b = await body(res);
  assert.equal(b.inference_spend_usd_micros, 100_000);
  assert.notEqual(b.cache_metrics, null);
  assert.equal(b.daily_paid_pool_usd_micros, 1_000_000);
});

test("late rejection after timeout is swallowed", async () => {
  const res = await handleTransparency({
    loadPool: async () => pool,
    db: fakeDb({ lateRejectOn: "FROM revenue_ledger" }),
    today: () => TODAY,
    opTimeoutMs: 10,
  });
  const b = await body(res);
  assert.equal(b.yesterday_revenue_usd_micros, null);
  // Let the late rejection land; an unhandled rejection would
  // fail this test process.
  await new Promise((r) => setTimeout(r, 60));
});

function prepaidDb(all: () => Promise<unknown>, seen?: unknown[]) {
  return {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => {
        seen?.push(sql, values);
        return { all };
      },
      all,
    }),
  } as unknown as D1Database;
}

test("prepaid funding read: hung query throws, caller fails closed", async () => {
  const store = createD1PrepaidStore(
    prepaidDb(() => hang()), { opTimeoutMs: 20 });
  await assert.rejects(store.listRows(), /prepaid_op_timed_out/);
});

test("prepaid funding read: rows mapped, LIMIT bound, junk bound throws", async () => {
  const seen: unknown[] = [];
  const store = createD1PrepaidStore(prepaidDb(async () => ({
    results: [{
      kind: "topup",
      amount_usd_micros: 500_000,
      auto_recharge: 0,
      evidence_ref: "ev-1",
      writer_id: "op-1",
      confirmer_id: null,
    }],
  }), seen));
  const rows = await store.listRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.autoRecharge, false);
  assert.ok(String(seen[0]).includes("LIMIT ?"));
  assert.deepEqual(seen[1], [PREPAID_MAX_ROWS + 1]);
  assert.throws(
    () => createD1PrepaidStore(prepaidDb(async () => ({ results: [] })),
      { opTimeoutMs: 99_999 }),
    /prepaid_bad_op_timeout/);
});

test("prepaid funding read: over-cap rows throw, never partial", async () => {
  const many = Array.from({ length: PREPAID_MAX_ROWS + 1 }, () => ({
    kind: "topup",
    amount_usd_micros: 1,
    auto_recharge: 0,
    evidence_ref: "ev",
    writer_id: "op",
    confirmer_id: null,
  }));
  const store = createD1PrepaidStore(
    prepaidDb(async () => ({ results: many })));
  await assert.rejects(store.listRows(), /prepaid_rows_unbounded/);
  const junk = createD1PrepaidStore(
    prepaidDb(async () => ({ results: null })));
  await assert.rejects(junk.listRows(), /prepaid_rows_unbounded/);
});
