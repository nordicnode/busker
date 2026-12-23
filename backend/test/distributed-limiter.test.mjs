// Distributed (D1) ads rate limiter harness.
//
// Production shape: N isolates, each with its own binding object
// and limiter instance, sharing only the database (migration
// 0013 on main; Space 0003). The bound must hold in total across isolates because
// admission is one conditional INSERT ... SELECT, not a
// read-then-write. Pinned wiring facts: separate databases
// multiply the bound undetectably (same DB required); a broken
// binding fails closed with no memory fallback; denied requests
// record nothing. Placeholder servable 0, revenue zero, pool 0.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  createDistributedAdsRateLimiter,
  distributedAdsRateLimiterFor,
  isDistributedAdsRateLimiter,
  withDistributedAdsRateLimit,
} from "../src/ads/distributed-limiter.mjs";
import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/ads/house.mjs";
import { createAdsNextHandler } from "../src/ads/next.mjs";

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch { /* older Node: suite skips */ }
const skip = DatabaseSync ? false : "node:sqlite unavailable (Node < 22.5)";

const MIGRATION = readFileSync(
  new URL("../migrations/0013_ads_rate_limit.sql", import.meta.url),
  "utf8");
const T0 = 1_800_000_000_000;
const LIMITS = { next: { limit: 3, windowMs: 60_000 } };

function freshSqlite() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(MIGRATION);
  return sqlite;
}

// One isolate: distinct binding shim with seeded delay. Options:
// fail (every statement throws), batch/withSession support.
function makeIsolate(sqlite, {
  seed = 0xb051ce5, fail = false, batch = true, limits = LIMITS,
  maxKeys,
} = {}) {
  let a = seed >>> 0;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const delay = async () => {
    const turns = Math.floor(rand() * 6);
    for (let i = 0; i < turns; i++) await Promise.resolve();
  };
  const exec = (sql, params) => {
    if (fail) throw new Error("d1 unavailable SECRET_MARKER");
    return sqlite.prepare(sql).run(...params);
  };
  const db = {
    prepare(sql) {
      let params = [];
      const stmt = {
        sql, get params() { return params; },
        bind(...args) { params = args; return stmt; },
        async run() {
          await delay();
          const info = exec(sql, params);
          return { success: true, meta: { changes: Number(info.changes) } };
        },
        async first() {
          await delay();
          if (fail) throw new Error("d1 unavailable SECRET_MARKER");
          return sqlite.prepare(sql).get(...params) ?? null;
        },
        async all() {
          await delay();
          if (fail) throw new Error("d1 unavailable SECRET_MARKER");
          return { results: sqlite.prepare(sql).all(...params) };
        },
      };
      return stmt;
    },
  };
  if (batch) {
    db.batch = async (stmts) => {
      await delay();
      if (fail) throw new Error("d1 unavailable SECRET_MARKER");
      // D1 batch is one transaction; model it exactly.
      sqlite.exec("BEGIN");
      try {
        const out = stmts.map((stmt) => {
          if (/^\s*SELECT/i.test(stmt.sql))
            return { results: sqlite.prepare(stmt.sql).all(...stmt.params) };
          const info = sqlite.prepare(stmt.sql).run(...stmt.params);
          return { success: true, meta: { changes: Number(info.changes) } };
        });
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    };
    db.withSession = () => db;
  }
  const limiter = createDistributedAdsRateLimiter({
    db, limits, maxKeys, instances: 8, deployment: "multi",
  });
  return { db, limiter };
}

const rows = (sqlite) =>
  sqlite.prepare("SELECT COUNT(*) AS n FROM ads_rate_limit_events")
    .get().n;
const check = (iso, over = {}) => iso.limiter.check({
  surface: "next", bucketKey: "bucket-a", nowMs: T0, ...over,
});

test("race: 8 isolates, 40 checks, exactly limit admitted total",
  { skip }, async () => {
    for (const batch of [true, false]) {
      const sqlite = freshSqlite();
      const isolates = Array.from({ length: 8 }, (_, i) =>
        makeIsolate(sqlite, { seed: 0xb051ce5 + i, batch }));
      const verdicts = await Promise.all(Array.from({ length: 40 },
        (_, i) => check(isolates[i % 8])));
      assert.equal(verdicts.filter((v) => v.allowed).length, 3,
        `batch=${batch}`);
      const denied = verdicts.filter((v) => !v.allowed);
      assert.equal(denied.length, 37);
      for (const v of denied) {
        assert.equal(v.reason, "rate_limited");
        assert.equal(v.retryAfterMs, 60_000);
        assert.equal(v.distributed, true);
      }
      assert.equal(rows(sqlite), 3); // denials recorded nothing
      // Every isolate agrees the bucket is exhausted.
      for (const iso of isolates)
        assert.equal((await iso.limiter.peek({
          surface: "next", bucketKey: "bucket-a", nowMs: T0,
        })).allowed, false);
    }
  });

test("window slides exactly; peek records nothing", { skip }, async () => {
  const sqlite = freshSqlite();
  const iso = makeIsolate(sqlite);
  assert.equal((await check(iso)).remaining, 2);
  await check(iso, { nowMs: T0 + 1000 });
  await check(iso, { nowMs: T0 + 2000 });
  const peek = await iso.limiter.peek({
    surface: "next", bucketKey: "bucket-a", nowMs: T0 + 3000 });
  assert.equal(peek.allowed, false);
  assert.equal(peek.retryAfterMs, 57_000);
  assert.equal(rows(sqlite), 3);
  // Oldest stamp expires at exactly T0+window: one slot back.
  const at = await check(iso, { nowMs: T0 + 60_000 });
  assert.equal(at.allowed, true);
  assert.equal(at.remaining, 0);
  // Hammering while limited does not extend the window.
  for (let i = 0; i < 5; i++)
    assert.equal((await check(iso, { nowMs: T0 + 60_500 })).allowed,
      false);
  assert.equal((await check(iso, { nowMs: T0 + 61_000 })).allowed, true);
});

test("buckets and surfaces independent; cost atomic", { skip }, async () => {
  const sqlite = freshSqlite();
  const iso = makeIsolate(sqlite);
  assert.equal((await check(iso, { cost: 3 })).allowed, true);
  assert.equal((await check(iso)).allowed, false);
  assert.equal((await check(iso, { bucketKey: "bucket-b" })).allowed, true);
  assert.equal((await check(iso, { surface: "usage" })).allowed, true);
  // Cost that would straddle the limit is denied whole.
  const iso2 = makeIsolate(sqlite, { seed: 7 });
  await check(iso2, { bucketKey: "bucket-c", cost: 2 });
  const straddle = await check(iso2, { bucketKey: "bucket-c", cost: 2 });
  assert.equal(straddle.allowed, false);
  assert.equal(straddle.reason, "rate_limited");
  assert.equal((await check(iso2,
    { bucketKey: "bucket-c", cost: 1 })).allowed, true);
});

test("junk input denied before touching the database", { skip },
  async () => {
    const sqlite = freshSqlite();
    const iso = makeIsolate(sqlite, { fail: true }); // DB would throw
    for (const [input, reason] of [
      [{ surface: "nope", bucketKey: "b", nowMs: T0 },
        "rate_limit_surface_invalid"],
      [{ surface: "next", bucketKey: "", nowMs: T0 },
        "rate_limit_key_invalid"],
      [{ surface: "next", bucketKey: "b\nSECRET", nowMs: T0 },
        "rate_limit_key_invalid"],
      [{ surface: "next", bucketKey: "b", nowMs: NaN },
        "rate_limit_clock_invalid"],
      [{ surface: "next", bucketKey: "b", nowMs: -1 },
        "rate_limit_clock_invalid"],
      [{ surface: "next", bucketKey: "b", nowMs: T0, cost: 0 },
        "rate_limit_cost_invalid"],
      [{ surface: "next", bucketKey: "b", nowMs: T0, cost: 4 },
        "rate_limit_cost_invalid"],
      [null, "rate_limit_surface_invalid"],
    ]) {
      const v = await iso.limiter.check(input);
      assert.equal(v.allowed, false);
      assert.equal(v.reason, reason);
      assert.ok(!JSON.stringify(v).includes("SECRET"));
    }
    assert.equal(rows(sqlite), 0);
  });

test("rewound clock denied across isolates, records nothing",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const a = makeIsolate(sqlite);
    const b = makeIsolate(sqlite, { seed: 9 });
    assert.equal((await check(a, { nowMs: T0 + 5000 })).allowed, true);
    const rewound = await check(b, { nowMs: T0 });
    assert.equal(rewound.allowed, false);
    assert.equal(rewound.reason, "rate_limit_clock_invalid");
    assert.equal(rows(sqlite), 1);
    assert.equal((await check(b, { nowMs: T0 + 5000 })).allowed, true);
  });

test("capacity: new bucket denied, active bucket never evicted",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const iso = makeIsolate(sqlite, { maxKeys: 2 });
    await check(iso, { bucketKey: "a" });
    await check(iso, { bucketKey: "b" });
    const third = await check(iso, { bucketKey: "c" });
    assert.equal(third.allowed, false);
    assert.equal(third.reason, "rate_limit_capacity");
    assert.equal((await check(iso, { bucketKey: "a" })).allowed, true);
    // Capacity recovers once live buckets expire.
    assert.equal((await check(iso,
      { bucketKey: "c", nowMs: T0 + 60_001 })).allowed, true);
  });

test("broken binding fails closed, no fallback, no leak", { skip },
  async () => {
    const sqlite = freshSqlite();
    const broken = makeIsolate(sqlite, { fail: true });
    const v = await check(broken);
    assert.equal(v.allowed, false);
    assert.equal(v.reason, "rate_limit_unavailable");
    assert.ok(!JSON.stringify(v).includes("SECRET_MARKER"));
    assert.equal(rows(sqlite), 0);
    // Same bucket on a healthy isolate still gets its full bound:
    // the failed attempt recorded nothing anywhere.
    const healthy = makeIsolate(sqlite, { seed: 3 });
    for (let i = 0; i < 3; i++)
      assert.equal((await check(healthy)).allowed, true);
    assert.equal((await check(healthy)).allowed, false);
  });

test("separate databases multiply the bound (same DB required)",
  { skip }, async () => {
    const one = makeIsolate(freshSqlite());
    const two = makeIsolate(freshSqlite(), { seed: 5 });
    for (let i = 0; i < 3; i++) {
      assert.equal((await check(one)).allowed, true);
      assert.equal((await check(two)).allowed, true);
    }
  });

test("raw bucket key never stored; digest only", { skip }, async () => {
  const sqlite = freshSqlite();
  const iso = makeIsolate(sqlite);
  await check(iso, { bucketKey: "install-hash-SECRET_MARKER" });
  const stored = sqlite.prepare(
    "SELECT bucket_digest, surface FROM ads_rate_limit_events").all();
  assert.equal(stored.length, 1);
  assert.match(stored[0].bucket_digest, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(stored).includes("SECRET_MARKER"));
  assert.ok(!JSON.stringify(iso.limiter.snapshot())
    .includes("SECRET_MARKER"));
});

test("prune sweeps expired globally; junk clock null", { skip },
  async () => {
    const sqlite = freshSqlite();
    const iso = makeIsolate(sqlite);
    await check(iso);
    await check(iso, { bucketKey: "b", surface: "usage" });
    assert.equal(await iso.limiter.prune(NaN), null);
    assert.equal(await iso.limiter.prune(T0 + 30_000), 0);
    assert.equal(await iso.limiter.prune(T0 + 60_001), 2);
    assert.equal(rows(sqlite), 0);
  });

test("guard: 429 limited, 503 forged/missing, handler gating",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const iso = makeIsolate(sqlite);
    let calls = 0;
    const handler = async () => { calls += 1; return { status: 200 }; };
    const guarded = withDistributedAdsRateLimit(iso.limiter, handler);
    const ctx = { surface: "next", bucketKey: "bucket-a", nowMs: T0 };
    for (let i = 0; i < 3; i++)
      assert.equal((await guarded({}, ctx)).status, 200);
    const limited = await guarded({}, ctx);
    assert.equal(limited.status, 429);
    assert.equal(limited.body.reason, "rate_limited");
    assert.equal(limited.headers["retry-after"], "60");
    assert.equal(calls, 3);
    for (const forged of [null, {}, { check: async () => ({ allowed: true }) }]) {
      const res = await withDistributedAdsRateLimit(forged, handler)({}, ctx);
      assert.equal(res.status, 503);
      assert.equal(res.body.reason, "rate_limit_unavailable");
    }
    assert.equal(calls, 3);
    assert.equal(isDistributedAdsRateLimiter(iso.limiter), true);
    assert.equal(isDistributedAdsRateLimiter({}), false);
  });

test("named limiter shared; reconfigure throws; config validated",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const { db } = makeIsolate(sqlite);
    const named = distributedAdsRateLimiterFor("ads-test", { db });
    assert.equal(distributedAdsRateLimiterFor("ads-test"), named);
    assert.throws(() => distributedAdsRateLimiterFor("ads-test", { db }),
      /already configured/);
    assert.throws(() => createDistributedAdsRateLimiter({}),
      /D1 binding/);
    assert.throws(() => createDistributedAdsRateLimiter(
      { db, limits: { next: { limit: 100_001 } } }), /config invalid/);
    assert.throws(() => createDistributedAdsRateLimiter(
      { db, deployment: "many" }), /config invalid/);
    assert.equal(named.distributed, true);
    assert.equal(named.snapshot().keys, null);
  });

test("placeholder next behind guard still serves nothing", { skip },
  async () => {
    const sqlite = freshSqlite();
    const iso = makeIsolate(sqlite);
    const next = createAdsNextHandler({
      enabled: true, creatives: PLACEHOLDER_HOUSE_CREATIVES,
    });
    const guarded = withDistributedAdsRateLimit(iso.limiter,
      async (req) => next(req));
    const res = await guarded(
      { plan: "guest", turnCount: 4, installDayHash: "bucket-a",
        localDate: "2026-12-23", viewableTodayHouseTotal: 0 },
      { surface: "next", bucketKey: "bucket-a", nowMs: T0 });
    assert.equal(res.body.ad, null);
    assert.equal(res.body.reason, "no_approved_creative");
  });

test("migration shape: surface/cost/digest checks, immutable stamps",
  { skip }, () => {
    const sqlite = freshSqlite();
    const insert = (digest, surface, stamp, cost) => sqlite.prepare(
      `INSERT INTO ads_rate_limit_events VALUES (?, ?, ?, ?)`)
      .run(digest, surface, stamp, cost);
    const good = "a".repeat(64);
    insert(good, "next", T0, 1);
    assert.throws(() => insert("raw-key", "next", T0, 1));
    assert.throws(() => insert(good, "admin", T0, 1));
    assert.throws(() => insert(good, "next", -1, 1));
    assert.throws(() => insert(good, "next", T0, 0));
    assert.throws(() => sqlite.prepare(
      "UPDATE ads_rate_limit_events SET stamp_ms = 0").run(),
      /immutable/);
  });

test("source scan: no network/clock/env in module", () => {
  const src = readFileSync(new URL(
    "../src/ads/distributed-limiter.mjs", import.meta.url), "utf8");
  for (const banned of ["fetch(", "Date.now", "process.env",
    "Math.random", "setTimeout"])
    assert.ok(!src.includes(banned), banned);
});
