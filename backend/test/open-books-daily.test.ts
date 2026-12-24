import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_POOL } from "../src/pool.ts";
import { handleTransparency } from "../src/transparency.ts";
import { loadOpenBooksDaily } from "../src/open-books-daily.ts";
import { validateDailyRecord } from "../src/open-books.ts";

const TODAY = "2026-12-24";
const YESTERDAY = "2026-12-23";
const NOW = "2026-12-24T00:05:00.000Z";

// In-memory D1 stand-in keyed by query shape; each test sets
// only the tables it cares about, everything else reads empty.
function fakeDb(cfg: {
  revenue?: unknown[];
  creditsTotal?: number;
  usageByModel?: unknown[];
  usageByRoute?: unknown[];
  accounts?: { accounts: number; largest_cost: number };
  monthTotal?: number;
  poolDay?: { pool_usd_micros: number; fixed_infra_usd_micros: number | null } | null;
  houseViewable?: number;
  ledgerEvents?: unknown[];
  throwOn?: string;
} = {}) {
  const maybeThrow = (sql: string) => {
    if (cfg.throwOn && sql.includes(cfg.throwOn)) {
      throw new Error("d1 down");
    }
  };
  return {
    prepare(sql: string) {
      return {
        bind() {
          return {
            async all<T>() {
              maybeThrow(sql);
              if (sql.includes("FROM revenue_ledger")) {
                return { results: (cfg.revenue ?? []) as T[] };
              }
              if (sql.includes("GROUP BY model")) {
                return { results: (cfg.usageByModel ?? []) as T[] };
              }
              if (sql.includes("GROUP BY route")) {
                return { results: (cfg.usageByRoute ?? []) as T[] };
              }
              if (sql.includes("FROM ledger_events")) {
                return { results: (cfg.ledgerEvents ?? []) as T[] };
              }
              return { results: [] as T[] };
            },
            async first<T>() {
              maybeThrow(sql);
              if (sql.includes("FROM credits")) {
                return { total: cfg.creditsTotal ?? 0 } as T;
              }
              if (sql.includes("GROUP BY user_id")) {
                return (cfg.accounts
                  ?? { accounts: 0, largest_cost: 0 }) as T;
              }
              if (sql.includes("substr(ts, 1, 7)")) {
                return { total: cfg.monthTotal ?? 0 } as T;
              }
              if (sql.includes("FROM pool_days")) {
                return (cfg.poolDay === undefined
                  ? { pool_usd_micros: 0, fixed_infra_usd_micros: 1_234 }
                  : cfg.poolDay) as T | null;
              }
              if (sql.includes("house_daily_counters")) {
                return { viewable: cfg.houseViewable ?? 0 } as T;
              }
              return null as T | null;
            },
            async run() { return {}; },
          };
        },
        async all<T>() { return { results: [] as T[] }; },
        async first<T>() { return null as T | null; },
        async run() { return {}; },
      };
    },
  };
}

const revenueRow = (over: Record<string, unknown> = {}) => ({
  source: "sponsor",
  amount_usd_micros: 5_000_000,
  refunded_usd_micros: 0,
  received_at: `${YESTERDAY}T10:00:00Z`,
  period_start: null,
  period_end: null,
  ...over,
});

test("zero day: suppressed banded record preview, inert flags", async () => {
  const preview = await loadOpenBooksDaily(fakeDb(), YESTERDAY, NOW);
  assert.equal(preview.published, false);
  assert.equal(preview.hosting_enabled, false);
  assert.deepEqual(preview.blockers, []);
  assert.ok(preview.record);
  assert.equal(validateDailyRecord(preview.record), true);
  assert.equal(preview.record.suppressed_small_day, true);
  assert.equal(preview.record.received_band, "0");
  assert.equal(preview.record.daily_paid_pool_band, "0");
  assert.equal(preview.record.reconciliation_status, "provisional");
  const caps = preview.record.caps_state as Record<string, unknown>;
  assert.equal(caps.kill_switch_state_at_close, "unknown");
  assert.equal(caps.pool_frozen, true);
  // Suppression inputs never publish.
  const text = JSON.stringify(preview);
  assert.ok(!text.includes("distinctAccounts"));
  assert.ok(!text.includes("largestPartyShareBps"));
});

test("sponsor + credits received: banded, amounts do not leak", async () => {
  const preview = await loadOpenBooksDaily(fakeDb({
    revenue: [revenueRow({ refunded_usd_micros: 250_000 })],
    creditsTotal: 1_000_000,
    usageByModel: [{
      model: "acme/model:free", calls: 4, input_tokens: 900,
      cached_tokens: 800, output_tokens: 100, cost: 0,
    }],
    houseViewable: 3,
  }), YESTERDAY, NOW);
  assert.deepEqual(preview.blockers, []);
  assert.ok(preview.record);
  assert.equal(preview.record.suppressed_small_day, true);
  assert.equal(preview.record.received_band, "1_to_10_usd");
  const text = JSON.stringify(preview.record);
  assert.ok(!text.includes("5000000"), "gross sponsor amount leaked");
  assert.ok(!text.includes("250000"), "refund amount leaked");
});

test("paid spend: split + estimated unprovable, record null", async () => {
  const preview = await loadOpenBooksDaily(fakeDb({
    usageByModel: [{
      model: "acme/model-1", calls: 2, input_tokens: 2_000,
      cached_tokens: 1_000, output_tokens: 200, cost: 580,
    }],
    accounts: { accounts: 1, largest_cost: 580 },
    monthTotal: 580,
    poolDay: { pool_usd_micros: 50_000, fixed_infra_usd_micros: 1_234 },
  }), YESTERDAY, NOW);
  assert.equal(preview.record, null);
  assert.ok(preview.blockers.includes("paid_split_unknown"));
  assert.ok(preview.blockers.includes("estimated_unknown"));
});

test("unmapped revenue source blocks the record", async () => {
  const preview = await loadOpenBooksDaily(fakeDb({
    revenue: [revenueRow({ source: "plus" })],
  }), YESTERDAY, NOW);
  assert.equal(preview.record, null);
  assert.deepEqual(preview.blockers, ["unmapped_revenue_source"]);
});

test("missing pool_days row: infra unknown, never invented $0", async () => {
  const preview = await loadOpenBooksDaily(
    fakeDb({ poolDay: null }), YESTERDAY, NOW,
  );
  assert.equal(preview.record, null);
  assert.deepEqual(preview.blockers, ["infra_unknown"]);
});

test("junk usage aggregate is invalid, not clamped", async () => {
  const preview = await loadOpenBooksDaily(fakeDb({
    usageByModel: [{
      model: "acme/model-1", calls: 1, input_tokens: 10,
      cached_tokens: 11, output_tokens: 1, cost: 0,
    }],
  }), YESTERDAY, NOW);
  assert.equal(preview.record, null);
  assert.deepEqual(preview.blockers, ["aggregate_invalid"]);
});

test("unsuppressed day: volume detail unrecorded, blocked", async () => {
  const preview = await loadOpenBooksDaily(fakeDb({
    usageByModel: [{
      model: "acme/model-1", calls: 30, input_tokens: 30_000,
      cached_tokens: 20_000, output_tokens: 3_000, cost: 8_700,
    }],
    accounts: { accounts: 30, largest_cost: 290 },
    monthTotal: 8_700,
    poolDay: { pool_usd_micros: 50_000, fixed_infra_usd_micros: 1_234 },
  }), YESTERDAY, NOW);
  assert.equal(preview.record, null);
  assert.ok(preview.blockers.includes("volume_detail_unknown"));
});

test("e2e: transparency carries the inert preview, isolated failure", async () => {
  const ok = await handleTransparency({
    loadPool: async () => ({ ...EMPTY_POOL, day: TODAY }),
    db: fakeDb(),
    today: () => TODAY,
    nowIso: () => NOW,
  });
  const body = await ok.json() as Record<string, unknown>;
  const daily = body.open_books_daily as Record<string, unknown>;
  assert.equal(daily.day_utc, YESTERDAY);
  assert.equal(daily.published, false);
  assert.equal(daily.hosting_enabled, false);
  assert.ok(daily.record);

  // A credits-table failure nulls only the preview, never the
  // transparency aggregates above it.
  const degraded = await handleTransparency({
    loadPool: async () => ({ ...EMPTY_POOL, day: TODAY }),
    db: fakeDb({ throwOn: "FROM credits" }),
    today: () => TODAY,
    nowIso: () => NOW,
  });
  const degradedBody = await degraded.json() as Record<string, unknown>;
  assert.equal(degradedBody.yesterday_revenue_usd_micros, 0);
  const degradedDaily =
    degradedBody.open_books_daily as Record<string, unknown>;
  assert.equal(degradedDaily.record, null);
  assert.deepEqual(degradedDaily.blockers, ["aggregate_unreadable"]);
});
