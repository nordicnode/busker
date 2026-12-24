// PASS 326 selective core hardening (nordicnode0012@gmail.com
// Space59 PASS 326 tar c85bf516 vs 29ccfb9, revenue-pool
// 8b9ec504 + rate-limit dbea6c22 spec cd904e18; Space publishes no
// read/download actions, so repo-native landing, not
// verbatim). D1 funding reads and the distributed rate-limit
// check were unbounded awaits: a hung binding hung the
// nightly job / request path forever instead of failing
// closed. Both are now time-bounded (lower-only), funding
// rows are LIMIT-capped, and the abuse lease scan is capped.
import assert from "node:assert/strict";
import test from "node:test";
import {
  POOL_DB_READ_TIMEOUT_MS,
  NIGHTLY_MAX_FUNDING_ROWS,
  runNightlyPool,
  type NightlyDb,
} from "../src/nightly.ts";
import {
  createRateLimiter,
  InMemoryRateLimitStore,
  MAX_LEASES_SCANNED,
  type AdmissionInput,
  type Lease,
  type RateLimitConfig,
} from "../src/abuse/rate-limit.ts";
// @ts-expect-error plain .mjs module, no types
import { createDistributedAdsRateLimiter, RATE_LIMIT_CHECK_TIMEOUT_MS, withDistributedAdsRateLimit } from "../src/ads/distributed-limiter.mjs";

const TODAY = "2026-12-24";
const YESTERDAY = "2026-12-23";
const sponsorRow = {
  source: "sponsor",
  amount_usd_micros: 10_000_000,
  refunded_usd_micros: 0,
  received_at: `${YESTERDAY}T12:00:00Z`,
  period_start: null,
  period_end: null,
};
const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

function fakeKv() {
  const store = new Map<string, string>();
  return {
    store,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
  };
}

type AllFn = (sql: string) => Promise<{ results: unknown[] }>;
function fakeDb(all: AllFn, seen?: { sql: string; values: unknown[] }[]) {
  const statement = (sql: string, values: unknown[] = []) => ({
    bind: (...bound: unknown[]) => statement(sql, bound),
    all: async <T>() => {
      seen?.push({ sql, values });
      return all(sql) as Promise<{ results: T[] }>;
    },
    first: async <T>() => null as T | null,
    run: async () => ({}),
  });
  return { prepare: (sql: string) => statement(sql) } as NightlyDb;
}
const env = (db: NightlyDb, kv = fakeKv()) => ({
  DB: db,
  CONFIG: kv,
  FIXED_INFRA_USD_MICROS_PER_DAY: "0",
});

test("nightly: hung D1 funding read times out to a fresh $0 record", async () => {
  const kv = fakeKv();
  const started = Date.now();
  const result = await runNightlyPool(
    env(fakeDb(async (sql) => {
      if (sql.includes("FROM revenue_ledger")) {
        await sleep(60);
        throw new Error("late d1 failure");
      }
      return { results: [] };
    }), kv),
    TODAY,
    { dbReadTimeoutMs: 25 },
  );
  assert.ok(Date.now() - started < 1_000);
  assert.equal(result.poolUsdMicros, 0);
  assert.equal(result.error, "pool_db_unavailable");
  assert.equal(result.sponsorGateOpen, false);
  const record = JSON.parse(kv.store.get("daily-paid-pool") ?? "{}");
  assert.deepEqual([record.day, record.daily_paid_pool_usd_micros],
    [TODAY, 0]);
  // Late rejection is swallowed, never unhandled.
  await sleep(80);
});

test("nightly: hung credits read also fails closed; slow funding ok", async () => {
  const hung = await runNightlyPool(
    env(fakeDb(async (sql) => {
      if (sql.includes("FROM credits")) await sleep(60);
      return { results: sql.includes("revenue") ? [sponsorRow] : [] };
    })),
    TODAY,
    { dbReadTimeoutMs: 25 },
  );
  assert.equal(hung.poolUsdMicros, 0);
  assert.equal(hung.error, "pool_db_unavailable");
  await sleep(60);

  const slow = await runNightlyPool(
    env(fakeDb(async (sql) => {
      await sleep(5);
      return { results: sql.includes("revenue") ? [sponsorRow] : [] };
    })),
    TODAY,
    { dbReadTimeoutMs: 1_000 },
  );
  assert.equal(slow.error, null);
  // $8 computed, capped at the $1/day hard cap readers enforce.
  assert.equal(slow.uncappedPoolUsdMicros, 8_000_000);
  assert.equal(slow.poolUsdMicros, 1_000_000);
});

test("nightly: d1 timeout is lower-only, bad values never touch D1", async () => {
  assert.equal(POOL_DB_READ_TIMEOUT_MS, 2_000);
  for (const dbReadTimeoutMs of [0, -1, 2_001, 1.5, Number.NaN]) {
    let prepares = 0;
    const db = {
      prepare: () => {
        prepares++;
        throw new Error("must not be called");
      },
    } as unknown as NightlyDb;
    const result = await runNightlyPool(env(db), TODAY, { dbReadTimeoutMs });
    assert.equal(result.poolUsdMicros, 0);
    assert.equal(result.error, "pool_bad_db_timeout");
    assert.equal(prepares, 0);
  }
});

test("nightly: funding rows LIMIT-capped, over-cap never partially counted", async () => {
  const seen: { sql: string; values: unknown[] }[] = [];
  const over = Array.from(
    { length: NIGHTLY_MAX_FUNDING_ROWS + 1 }, () => sponsorRow);
  const result = await runNightlyPool(
    env(fakeDb(async (sql) => ({
      results: sql.includes("revenue") ? over : [],
    }), seen)),
    TODAY,
  );
  assert.equal(result.poolUsdMicros, 0);
  assert.equal(result.error, "nightly_funding_rows_unbounded");
  assert.ok(seen.every((q) => q.sql.includes("LIMIT ?")));
  assert.ok(seen.every(
    (q) => q.values[1] === NIGHTLY_MAX_FUNDING_ROWS + 1));

  const junk = await runNightlyPool(
    env(fakeDb(async () =>
      ({ results: null }) as unknown as { results: unknown[] })),
    TODAY,
  );
  assert.equal(junk.poolUsdMicros, 0);
  assert.equal(junk.error, "nightly_funding_rows_unbounded");
});

const T0 = 1_800_000_000_000;
const checkInput = {
  surface: "next", bucketKey: "bucket-1", nowMs: T0, cost: 1,
};

function hungDb(late: "reject" | "land") {
  const stmt = {
    bind: () => stmt,
    run: async () => {
      await sleep(60);
      if (late === "reject") throw new Error("late d1 failure");
      return { success: true, meta: { changes: 1 } };
    },
    first: async () => {
      await sleep(60);
      if (late === "reject") throw new Error("late d1 failure");
      return { used: 1, oldest: T0, newest: T0, buckets: 1 };
    },
  };
  return { prepare: () => stmt };
}

test("rate-limit check: hung D1 denies unavailable at the bound", async () => {
  assert.equal(RATE_LIMIT_CHECK_TIMEOUT_MS, 2_000);
  for (const late of ["reject", "land"] as const) {
    const limiter = createDistributedAdsRateLimiter({
      db: hungDb(late), checkTimeoutMs: 25,
    });
    const started = Date.now();
    const verdict = await limiter.check(checkInput);
    assert.ok(Date.now() - started < 1_000);
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.reason, "rate_limit_unavailable");
    assert.equal(verdict.surface, "next");
    assert.equal(verdict.limit, 60);
    assert.equal(verdict.windowMs, 60_000);
    const peeked = await limiter.peek(checkInput);
    assert.equal(peeked.allowed, false);
    assert.equal(peeked.reason, "rate_limit_unavailable");
    // Late landings/rejections record no second verdict.
    await sleep(100);
    const snap = limiter.snapshot();
    assert.equal(snap.allowed, 0);
    assert.equal(snap.denied, 2);
  }
});

test("rate-limit guard: hung check is 503, handler never called", async () => {
  const limiter = createDistributedAdsRateLimiter({
    db: hungDb("reject"), checkTimeoutMs: 25,
  });
  let handled = 0;
  const guarded = withDistributedAdsRateLimit(limiter, async () => {
    handled++;
    return { status: 200 };
  });
  const started = Date.now();
  const response = await guarded({}, checkInput);
  assert.ok(Date.now() - started < 1_000);
  assert.equal(response.status, 503);
  assert.equal(response.body.reason, "rate_limit_unavailable");
  assert.equal(handled, 0);
  await sleep(80);
});

test("rate-limit check: slow D1 within bound still admits", async () => {
  const stmt = {
    bind: () => stmt,
    run: async () => ({ success: true, meta: { changes: 1 } }),
    first: async () => ({ used: 1, oldest: T0, newest: T0, buckets: 1 }),
  };
  const db = {
    prepare: () => stmt,
    batch: async () => {
      await sleep(5);
      return [
        { meta: { changes: 0 } },
        { meta: { changes: 1 } },
        { results: [{ used: 1, oldest: T0, newest: T0, buckets: 1 }] },
      ];
    },
  };
  const limiter = createDistributedAdsRateLimiter({
    db, checkTimeoutMs: 1_000,
  });
  const verdict = await limiter.check(checkInput);
  assert.equal(verdict.allowed, true);
  assert.equal(verdict.remaining, 59);
});

test("rate-limit check: timeout config is lower-only at wiring", () => {
  const db = hungDb("land");
  for (const checkTimeoutMs of [0, -1, 2_001, 1.5, Number.NaN, "25"]) {
    assert.throws(
      () => createDistributedAdsRateLimiter({ db, checkTimeoutMs }),
      /checkTimeoutMs/);
  }
});

const config: RateLimitConfig = {
  deviceRequestsPerMinute: 1000, accountRequestsPerMinute: 1000,
  networkLayerEnabled: false, networkRequestsPerMinute: null,
  deviceConcurrency: 100, accountConcurrency: 100,
  accountDailyCostMicros: 100_000_000,
  cohortDailyCostMicros: {
    probationary: 3_000_000, established: 3_000_000,
    restricted: 3_000_000,
  },
  tightenBpsThrottled: 5_000, tightenBpsDegraded: 2_500,
  watchBps: 8_000, leaseTtlMs: 60_000,
};
const input: AdmissionInput = {
  accountId: "acct_12345", deviceId: "dev_123456",
  cohort: "established", estimatedCostMicros: 1_000,
  spendState: "normal", accountSuspended: false,
};

test("abuse check: unbounded lease list denies, prune recovers", () => {
  const now = Date.UTC(2026, 11, 23, 12, 0, 0);
  const store = new InMemoryRateLimitStore();
  const leases: Lease[] = Array.from(
    { length: MAX_LEASES_SCANNED + 1 }, (_, i) => ({
      leaseId: `lease_${i}`, accountId: "acct_12345",
      deviceId: "dev_123456", cohort: "established" as const,
      day: "2026-12-23", reservedMicros: 1,
      expiresAtMs: now - 1, settled: true,
    }));
  store.setLeases(leases);
  const limiter = createRateLimiter(config, store, () => "lease_new");
  assert.equal(limiter.admit(input, now).reasonCode,
    "store_unavailable");
  assert.equal(limiter.settle("lease_0", 1, now).reasonCode,
    "store_unavailable");
  store.prune(now);
  assert.equal(store.getLeases().length, 0);
  assert.equal(limiter.admit(input, now).allowed, true);
});
