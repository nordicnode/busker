// Distributed ads rate limiter: cross-isolate race harness.
//
// Production shape: N Worker isolates, each with its OWN D1 binding
// object and its own limiter instance — the only thing they share
// is the database. The bound must therefore live in one atomic SQL
// statement/batch (conditional insert/update), never in isolate
// memory and never in a read-then-write sequence: a SELECT that
// decides "under the limit" followed by a separate INSERT races
// across isolates and over-admits. This harness models that with
// distinct binding shims (seeded scheduling delay before every
// statement/batch) over one real SQLite database loaded with every
// migration verbatim; statement/batch execution is atomic, as D1
// serialises writers.
//
// Contract pinned here (same verdict shape as rate-limit.mjs):
//   - one bound per bucket+surface across every isolate: exactly
//     `limit` admissions under race, exact remaining/retryAfterMs;
//   - cost is atomic (all slots or none), peek never consumes,
//     denied/junk/rewound-clock requests record nothing and never
//     extend their own window;
//   - raw bucket keys are digested before storage and never echoed
//     in verdicts, snapshots, guard responses, or the database;
//   - a broken binding fails closed (rate_limit_unavailable /
//     guard 503, handler uncalled) and records nothing, so the
//     same request retried on a healthy isolate is admitted once;
//   - declaring multi-instance deployment is accepted (this is the
//     distributed limiter), unlike the in-memory limiter which
//     refuses; separate databases still do NOT share a bound —
//     every binding must point at the same D1 database;
//   - rate limiting grants no eligibility and approves nothing:
//     placeholder creatives serve nothing at any rate.
// Revenue zero, pool 0, placeholder servable 0 throughout.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

import { handleAdsNextRequest } from "../src/ads/next.mjs";

// The distributed factory may live in rate-limit.mjs, a dedicated
// distributed-limiter.mjs, or be re-exported via index.mjs; accept
// any of those landings, but require one to exist.
async function loadExports() {
  const merged = {};
  for (const spec of ["../src/ads/rate-limit.mjs",
                      "../src/ads/distributed-limiter.mjs",
                      "../src/ads/index.mjs"]) {
    try {
      Object.assign(merged, await import(spec));
    } catch (err) {
      if (err?.code !== "ERR_MODULE_NOT_FOUND") throw err;
    }
  }
  return merged;
}
const ads = await loadExports();
const factoryName = [
  "createD1AdsRateLimiter",
  "createDistributedAdsRateLimiter",
  "createD1RateLimiter",
  "createDistributedRateLimiter",
].find((name) => typeof ads[name] === "function");
const createLimiter = factoryName ? ads[factoryName] : null;
// createDistributedAdsRateLimiter({db, ...config}); D1-prefixed
// variants conventionally take (db, config). Support both landings.
const newLimiter = (db, config) =>
  factoryName === "createDistributedAdsRateLimiter"
    ? createLimiter({ db, ...config })
    : createLimiter(db, config);
const guardName = [
  "withDistributedAdsRateLimit",
  "withD1AdsRateLimit",
  "withAdsRateLimit",
].find((name) => typeof ads[name] === "function");
const withGuard = guardName ? ads[guardName] : null;
const brandName = [
  "isD1AdsRateLimiter",
  "isDistributedAdsRateLimiter",
  "isAdsRateLimiter",
].find((name) => typeof ads[name] === "function");
const isLimiter = brandName ? ads[brandName] : null;

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch { /* older Node: DB tests skip, see below */ }
const skip = DatabaseSync ? false : "node:sqlite unavailable (Node < 22.5)";

const MIGRATION_DIR = new URL("../migrations/", import.meta.url);
const MIGRATION_FILES = readdirSync(MIGRATION_DIR)
  .filter((f) => f.endsWith(".sql")).sort();
const MIGRATIONS = MIGRATION_FILES.map((f) =>
  readFileSync(new URL(f, MIGRATION_DIR), "utf8"));
const MARKER = "SECRET_MARKER";

// Seeded PRNG (mulberry32, same seed family as fuzz/concurrency).
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function race(n, fn, seed = 0xb051ce5) {
  const rand = rng(seed);
  const yields = Array.from({ length: n }, () => Math.floor(rand() * 8));
  let release;
  const barrier = new Promise((resolve) => { release = resolve; });
  const tasks = Array.from({ length: n }, (_, i) => (async () => {
    await barrier;
    for (let y = 0; y < yields[i]; y++) await Promise.resolve();
    return fn(i);
  })());
  release();
  return Promise.all(tasks);
}

const at = (nowMs, bucketKey = "bucket-a", surface = "next", cost) =>
  ({ surface, bucketKey, nowMs,
     ...(cost === undefined ? {} : { cost }) });
const allowedCount = (verdicts) =>
  verdicts.filter((v) => v.allowed).length;
const reasons = (verdicts) => {
  const counts = {};
  for (const v of verdicts) {
    const key = v.allowed ? "allowed" : v.reason;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
};

function freshSqlite() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const sql of MIGRATIONS) sqlite.exec(sql);
  return sqlite;
}

// D1 binding shim: prepare/bind/run/first/all/raw, batch (atomic
// transaction), withSession (constraint recorded), exec. Seeded
// delay before every statement/batch models cross-isolate
// scheduling; execution itself is synchronous/atomic, as in D1.
function makeBinding(sqlite, { seed = 1, fail = false, log = null,
                               sessions = null } = {}) {
  const rand = rng(seed);
  const delay = async () => {
    const turns = Math.floor(rand() * 6);
    for (let i = 0; i < turns; i++) await Promise.resolve();
  };
  const note = (sql) => { if (log) log.push(sql); };
  const boom = () => { throw new Error(`d1 unavailable ${MARKER}`); };

  function execute(stmt) {
    note(stmt.sql);
    if (fail) boom();
    const keyword = stmt.sql.trimStart().split(/\s+/, 1)[0].toUpperCase();
    if (keyword === "SELECT" || keyword === "WITH" && /\bSELECT\b/i.test(stmt.sql)
        && !/\b(INSERT|UPDATE|DELETE)\b/i.test(stmt.sql)) {
      const results = sqlite.prepare(stmt.sql).all(...stmt.params);
      return { success: true, results, meta: { changes: 0 } };
    }
    const info = sqlite.prepare(stmt.sql).run(...stmt.params);
    // INSERT/UPDATE/DELETE ... RETURNING yields rows via run() in
    // node:sqlite only through all(); re-read shape is the caller's
    // batch/first concern, changes is what the contract needs.
    return { success: true, results: [],
             meta: { changes: Number(info.changes) } };
  }
  function executeReturning(stmt) {
    note(stmt.sql);
    if (fail) boom();
    const rows = sqlite.prepare(stmt.sql).all(...stmt.params);
    return rows;
  }

  class Stmt {
    constructor(sql, params = []) { this.sql = sql; this.params = params; }
    bind(...args) { return new Stmt(this.sql, args); }
    async run() { await delay(); return execute(this); }
    async first() {
      await delay();
      const rows = executeReturning(this);
      return rows[0] ?? null;
    }
    async all() {
      await delay();
      return { success: true, results: executeReturning(this) };
    }
    async raw() {
      await delay();
      return executeReturning(this).map((row) => Object.values(row));
    }
  }

  const db = {
    prepare: (sql) => new Stmt(sql),
    async batch(stmts) {
      await delay();
      if (fail) { for (const s of stmts) note(s.sql); boom(); }
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const out = stmts.map((stmt) => {
          const keyword =
            stmt.sql.trimStart().split(/\s+/, 1)[0].toUpperCase();
          if (keyword === "SELECT") {
            note(stmt.sql);
            const results = sqlite.prepare(stmt.sql).all(...stmt.params);
            return { success: true, results, meta: { changes: 0 } };
          }
          if (/\bRETURNING\b/i.test(stmt.sql)) {
            note(stmt.sql);
            const results = sqlite.prepare(stmt.sql).all(...stmt.params);
            return { success: true, results,
                     meta: { changes: results.length } };
          }
          return execute(stmt);
        });
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
    withSession(constraint) {
      if (sessions) sessions.push(constraint);
      return makeBinding(sqlite, { seed: seed + 7919, fail, log, sessions });
    },
    async exec(sql) {
      await delay();
      note(sql);
      if (fail) boom();
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
  };
  return db;
}

const SMALL = { next: { limit: 10, windowMs: 60_000 },
                usage: { limit: 2, windowMs: 60_000 } };

// One isolate: distinct binding + limiter over the shared DB.
// Multi-instance deployment is declared explicitly: the
// distributed limiter must accept it, not refuse like memory.
async function makeIsolate(sqlite, { seed = 1, limits = SMALL,
                                     fail = false, log = null,
                                     sessions = null, maxKeys,
                                     stripBatch = false } = {}) {
  assert.equal(typeof createLimiter, "function",
    "distributed limiter factory missing: expected " +
    "createD1AdsRateLimiter (or equivalent) exported from " +
    "backend/src/ads/rate-limit.mjs, distributed-limiter.mjs, or index.mjs");
  const db = makeBinding(sqlite, { seed, fail, log, sessions });
  if (stripBatch) { delete db.batch; delete db.withSession; }
  const limiter = await newLimiter(db, {
    ...(limits === null ? {} : { limits }),
    ...(maxKeys === undefined ? {} : { maxKeys }),
    instances: 8, deployment: "multi",
  });
  return { db, limiter };
}
const makeIsolates = (sqlite, n, over = {}) =>
  Promise.all(Array.from({ length: n }, (_, i) =>
    makeIsolate(sqlite, { seed: 0xb051ce5 + i, ...over })));

function rateTables(sqlite) {
  return sqlite.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table'
       AND name LIKE '%rate%' ORDER BY name`).all()
    .map((row) => row.name);
}
function dumpDatabase(sqlite) {
  const tables = sqlite.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table'
       AND name NOT LIKE 'sqlite_%' ORDER BY name`).all()
    .map((row) => row.name);
  const dump = {};
  for (const table of tables)
    dump[table] = sqlite.prepare(`SELECT * FROM "${table}"`).all();
  return dump;
}

test("api: distributed factory, migration, multi deployment accepted",
  { skip }, async () => {
    assert.ok(MIGRATION_FILES.some((f) => f > "0002"),
      "a post-0002 migration must create the distributed limiter schema");
    const rateMigration = MIGRATION_FILES
      .filter((f) => f > "0002")
      .map((f) => readFileSync(new URL(f, MIGRATION_DIR), "utf8"))
      .join("\n");
    assert.match(rateMigration, /rate/i,
      "post-0002 migration must define rate-limit storage");
    const sqlite = freshSqlite();
    assert.ok(rateTables(sqlite).length >= 1,
      "migrations must create a rate-limit table");
    const isolates = await makeIsolates(sqlite, 4);
    for (const iso of isolates) {
      assert.equal(iso.limiter.distributed, true);
      assert.equal(typeof iso.limiter.check, "function");
      assert.equal(typeof iso.limiter.peek, "function");
      if (isLimiter) assert.equal(isLimiter(iso.limiter), true);
      const snap = await iso.limiter.snapshot();
      assert.equal(snap.distributed, true);
      assert.ok(!JSON.stringify(snap).includes(MARKER));
    }
    if (isLimiter)
      assert.equal(isLimiter({ check: async () => ({ allowed: true }) }),
        false);
    // Distinct objects all the way down; only the database is shared.
    assert.equal(new Set(isolates.map((i) => i.db)).size, 4);
    assert.equal(new Set(isolates.map((i) => i.limiter)).size, 4);
    // Defaults match the in-memory abuse bounds (provisional,
    // HAL-confirmed values live in DEFAULT_RATE_LIMITS).
    if (ads.DEFAULT_RATE_LIMITS) {
      const fresh = await makeIsolate(freshSqlite(),
        { seed: 5, limits: null });
      for (const [surface, { limit }] of
           Object.entries(ads.DEFAULT_RATE_LIMITS)) {
        const v = await fresh.limiter.peek(at(0, "bucket-a", surface));
        assert.equal(v.allowed, true, surface);
        assert.equal(v.limit, limit, surface);
        assert.equal(v.remaining, limit - 1, surface);
      }
    }
  });

test("race: 8 isolates x 80 checks, exactly limit admitted total",
  { skip }, async () => {
    for (const seed of [3, 0xb051ce5]) {
      const sqlite = freshSqlite();
      const isolates = await makeIsolates(sqlite, 8);
      const verdicts = await race(80, (i) =>
        isolates[i % 8].limiter.check(at(1_000)), seed);
      assert.deepEqual(reasons(verdicts),
        { allowed: 10, rate_limited: 70 }, `seed ${seed}`);
      // Exact remaining reporting: admissions report 9..0 once
      // each (atomic insert + read-back, not a racy recount).
      assert.deepEqual(
        verdicts.filter((v) => v.allowed)
          .map((v) => v.remaining).sort((a, b) => a - b),
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], `seed ${seed}`);
      for (const v of verdicts.filter((x) => !x.allowed)) {
        assert.equal(v.remaining, 0);
        assert.equal(v.retryAfterMs, 60_000); // oldest 1000 + window - now
        assert.equal(v.limit, 10);
        assert.equal(v.windowMs, 60_000);
      }
      // Every isolate, including a cold one, now agrees: capped.
      const cold = await makeIsolate(sqlite, { seed: 99 });
      for (const iso of [...isolates, cold]) {
        const v = await iso.limiter.check(at(2_000));
        assert.equal(v.allowed, false);
        assert.equal(v.reason, "rate_limited");
        assert.equal(v.retryAfterMs, 59_000);
      }
    }
  });

test("race: cost is atomic across isolates; peek never consumes",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const isolates = await makeIsolates(sqlite, 6);
    // Peek storm first: all see the full allowance, none spends it.
    const peeks = await race(30, (i) =>
      isolates[i % 6].limiter.peek(at(0, "bucket-a", "next", 10)));
    assert.ok(peeks.every((v) => v.allowed && v.remaining === 0));
    // Cost-3 race against limit 10: exactly 3 admissions (9 slots),
    // never a partial 1-2 slot admission past the bound.
    const verdicts = await race(20, (i) =>
      isolates[i % 6].limiter.check(at(0, "bucket-a", "next", 3)));
    assert.deepEqual(reasons(verdicts),
      { allowed: 3, rate_limited: 17 });
    assert.deepEqual(
      verdicts.filter((v) => v.allowed)
        .map((v) => v.remaining).sort((a, b) => a - b),
      [1, 4, 7]);
    // One slot remains on every isolate; cost 2 denied whole,
    // cost 1 admitted once under race, then capped everywhere.
    assert.equal((await isolates[0].limiter.check(
      at(0, "bucket-a", "next", 2))).reason, "rate_limited");
    const last = await race(12, (i) =>
      isolates[i % 6].limiter.check(at(0)));
    assert.deepEqual(reasons(last), { allowed: 1, rate_limited: 11 });
    const cappedPeeks = await race(12, (i) =>
      isolates[i % 6].limiter.peek(at(1_000)));
    assert.ok(cappedPeeks.every((v) =>
      !v.allowed && v.reason === "rate_limited" &&
      v.retryAfterMs === 59_000));
  });

test("race: distinct-bucket capacity shared, never evicts active",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const isolates = await makeIsolates(sqlite, 6, { maxKeys: 2 });
    // 30 distinct buckets race for 2 live-bucket slots.
    const verdicts = await race(30, (i) =>
      isolates[i % 6].limiter.check(at(0, `bucket-${i}`)));
    assert.equal(allowedCount(verdicts), 2);
    assert.equal(reasons(verdicts).rate_limit_capacity, 28);
    const winners = verdicts
      .map((v, i) => (v.allowed ? `bucket-${i}` : null))
      .filter(Boolean);
    assert.equal(winners.length, 2);
    // Winners keep their bound (no eviction/reset); a new bucket
    // is still capacity-denied on every isolate.
    for (const winner of winners) {
      const again = await isolates[0].limiter.check(at(1, winner));
      assert.equal(again.allowed, true,
        `${winner}: ${JSON.stringify(again)}`);
    }
    assert.equal((await isolates[1].limiter.check(at(1, "bucket-new")))
      .reason, "rate_limit_capacity");
    // After the window expires, capacity recovers for new buckets.
    assert.equal((await isolates[2].limiter.check(
      at(60_001, "bucket-new"))).allowed, true);
  });

test("race: no batch/session fallback still admits exactly limit",
  { skip }, async () => {
    // Bindings without batch()/withSession(): the conditional
    // INSERT alone is atomic, so admissions stay exact even
    // though verdict read-back is a separate statement.
    const sqlite = freshSqlite();
    const isolates = await makeIsolates(sqlite, 6, { stripBatch: true });
    const verdicts = await race(60, (i) =>
      isolates[i % 6].limiter.check(at(1_000)));
    assert.deepEqual(reasons(verdicts),
      { allowed: 10, rate_limited: 50 });
    for (const v of verdicts.filter((x) => !x.allowed))
      assert.equal(v.retryAfterMs, 60_000);
    assert.equal((await isolates[0].limiter.check(at(61_000)))
      .allowed, true);
  });

test("buckets and surfaces independent across isolates", { skip },
  async () => {
    const sqlite = freshSqlite();
    const isolates = await makeIsolates(sqlite, 4);
    const keys = [
      at(0, "bucket-a", "next"),   // limit 10
      at(0, "bucket-b", "next"),   // limit 10
      at(0, "bucket-a", "usage"),  // limit 2
    ];
    const verdicts = await race(66, (i) =>
      isolates[i % 4].limiter.check(keys[i % 3]));
    assert.equal(allowedCount(verdicts), 22); // 10 + 10 + 2
    for (const key of keys)
      assert.equal((await isolates[0].limiter.check(
        { ...key, nowMs: 1 })).reason, "rate_limited");
  });

test("sliding window: exact expiry, denied never extends", { skip },
  async () => {
    const sqlite = freshSqlite();
    const limits = { next: { limit: 3, windowMs: 10_000 } };
    const isolates = await makeIsolates(sqlite, 3, { limits });
    const check = (i, nowMs) => isolates[i % 3].limiter.check(at(nowMs));
    assert.equal((await check(0, 0)).remaining, 2);
    assert.equal((await check(1, 0)).remaining, 1);
    assert.equal((await check(2, 1_000)).remaining, 0);
    // Denied on every isolate; retry shrinks toward oldest expiry
    // and hammering does not push it out.
    for (const [i, nowMs, retry] of
         [[0, 2_000, 8_000], [1, 9_000, 1_000], [2, 9_999, 1]]) {
      const v = await check(i, nowMs);
      assert.equal(v.reason, "rate_limited");
      assert.equal(v.retryAfterMs, retry);
    }
    // At exactly oldest+window, two slots free (both t=0 stamps);
    // a race for them admits exactly two across isolates.
    const freed = await race(9, (i) => check(i, 10_000));
    assert.deepEqual(reasons(freed), { allowed: 2, rate_limited: 7 });
    // The t=1000 stamp frees one more at t=11000.
    assert.equal((await check(0, 10_999)).retryAfterMs, 1);
    assert.equal((await check(1, 11_000)).allowed, true);
    assert.equal((await check(2, 11_000)).allowed, false);
  });

test("junk and rewound clock fail closed, consume nothing", { skip },
  async () => {
    const sqlite = freshSqlite();
    const isolates = await makeIsolates(sqlite, 3);
    const cases = [
      [at(0, ""), "rate_limit_key_invalid"],
      [at(0, null), "rate_limit_key_invalid"],
      [at(0, 42), "rate_limit_key_invalid"],
      [at(0, "x".repeat(257)), "rate_limit_key_invalid"],
      [at(0, "a\nb"), "rate_limit_key_invalid"],
      [at(0, "bucket-a", "admin"), "rate_limit_surface_invalid"],
      [at(0, "bucket-a", null), "rate_limit_surface_invalid"],
      [at(NaN), "rate_limit_clock_invalid"],
      [at(-1), "rate_limit_clock_invalid"],
      [at("0"), "rate_limit_clock_invalid"],
      [at(Infinity), "rate_limit_clock_invalid"],
      [at(0, "bucket-a", "next", 0), "rate_limit_cost_invalid"],
      [at(0, "bucket-a", "next", 1.5), "rate_limit_cost_invalid"],
      [at(0, "bucket-a", "next", 11), "rate_limit_cost_invalid"],
      [null, "rate_limit_surface_invalid"],
      ["junk", "rate_limit_surface_invalid"],
    ];
    const verdicts = await race(cases.length, (i) =>
      isolates[i % 3].limiter.check(cases[i][0]));
    verdicts.forEach((v, i) => {
      assert.equal(v.allowed, false, JSON.stringify(cases[i][0]));
      assert.equal(v.reason, cases[i][1], JSON.stringify(cases[i][0]));
    });
    // Throwing getters deny unavailable, never throw, never leak.
    const hostile = {};
    Object.defineProperty(hostile, "surface", {
      get() { throw new Error(MARKER); },
    });
    const hv = await isolates[0].limiter.check(hostile);
    assert.equal(hv.allowed, false);
    assert.equal(hv.reason, "rate_limit_unavailable");
    assert.ok(!JSON.stringify(hv).includes(MARKER));
    // Junk spent none of the real bucket's allowance.
    const first = await isolates[1].limiter.check(at(5_000));
    assert.equal(first.allowed, true);
    assert.equal(first.remaining, 9);
    // Rewound clock on another isolate denied; window unmoved.
    const rewound = await isolates[2].limiter.check(at(4_999));
    assert.equal(rewound.allowed, false);
    assert.equal(rewound.reason, "rate_limit_clock_invalid");
    assert.equal((await isolates[0].limiter.check(at(5_000)))
      .remaining, 8);
  });

test("broken isolate fails closed; retry elsewhere admitted once",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const limits = { next: { limit: 1, windowMs: 10_000 } };
    const healthy = await makeIsolate(sqlite, { seed: 1, limits });
    const broken = await makeIsolate(sqlite,
      { seed: 2, limits, fail: true });
    const v = await broken.limiter.check(at(0, MARKER));
    assert.equal(v.allowed, false);
    assert.equal(v.reason, "rate_limit_unavailable");
    assert.ok(!JSON.stringify(v).includes(MARKER));
    const pv = await broken.limiter.peek(at(0, MARKER));
    assert.equal(pv.allowed, false);
    assert.equal(pv.reason, "rate_limit_unavailable");
    // Nothing recorded by the failed attempts: the same bucket on
    // a healthy isolate gets its one admission, then is capped.
    assert.equal((await healthy.limiter.check(at(0, MARKER)))
      .allowed, true);
    assert.equal((await healthy.limiter.check(at(1, MARKER)))
      .reason, "rate_limited");
  });

test("guard: 429/503 across isolates, no pass-through, placeholder",
  { skip }, async () => {
    assert.equal(typeof withGuard, "function",
      "distributed guard missing: expected withDistributedAdsRateLimit " +
      "or withAdsRateLimit supporting the distributed limiter");
    const sqlite = freshSqlite();
    const limits = { next: { limit: 2, windowMs: 10_000 } };
    const isolates = await makeIsolates(sqlite, 4, { limits });
    let calls = 0;
    const handler = (req, ctx) => {
      calls += 1;
      return handleAdsNextRequest({ ...req, ...ctx.host });
    };
    const ctx = {
      surface: "next", bucketKey: "bucket-a", nowMs: 0,
      host: { enabled: true, plan: "free", turnCount: 10,
              viewableTodayHouseTotal: 0 },
    };
    // Client fields cannot rotate bucket/clock: every isolate's
    // guard reads host context only, one shared bound of 2.
    const results = await race(12, (i) =>
      withGuard(isolates[i % 4].limiter, handler)(
        { method: "GET",
          query: { bucketKey: `rotated-${i}`, nowMs: 999_999 } },
        ctx));
    const ok = results.filter((r) => r.status === 200);
    const limited = results.filter((r) => r.status === 429);
    assert.equal(ok.length, 2);
    assert.equal(limited.length, 10);
    assert.equal(calls, 2);
    for (const res of ok) {
      assert.equal(res.body.ad, null); // placeholder serves nothing
      assert.equal(res.body.reason, "no_approved_creative");
    }
    for (const res of limited) {
      assert.equal(res.body.ad, null);
      assert.equal(res.body.reason, "rate_limited");
      assert.equal(res.headers["retry-after"], "10");
      assert.equal(res.headers["x-ratelimit-remaining"], "0");
    }
    // Missing/forged limiter: 503, handler uncalled.
    for (const fake of [null, undefined, {},
                        { check: async () => ({ allowed: true }) }]) {
      const res = await withGuard(fake, handler)({}, ctx);
      assert.equal(res.status, 503);
      assert.equal(res.body.reason, "rate_limit_unavailable");
    }
    assert.equal(calls, 2);
    // Broken binding behind the guard: 503, handler uncalled,
    // no raw error leak.
    const broken = await makeIsolate(sqlite,
      { seed: 7, limits, fail: true });
    const res = await withGuard(broken.limiter, handler)({}, ctx);
    assert.equal(res.status, 503);
    assert.equal(res.body.reason, "rate_limit_unavailable");
    assert.ok(!JSON.stringify(res).includes(MARKER));
    assert.equal(calls, 2);
    // Handler errors propagate; the recorded stamp stands.
    const fresh = await makeIsolate(freshSqlite(),
      { seed: 8, limits: { next: { limit: 1, windowMs: 10_000 } } });
    const throwing = withGuard(fresh.limiter,
      () => { throw new Error("boom"); });
    await assert.rejects(throwing({}, ctx), /boom/);
    assert.equal((await fresh.limiter.check(at(1)))
      .reason, "rate_limited");
  });

test("hazard pinned: separate databases do NOT share a bound",
  { skip }, async () => {
    // Two databases = two bounds, exactly like two memory limiters.
    // Both report distributed:true and cannot detect the miswiring;
    // every isolate's binding must point at the SAME D1 database.
    const limits = { next: { limit: 3, windowMs: 10_000 } };
    const a = await makeIsolate(freshSqlite(), { seed: 1, limits });
    const b = await makeIsolate(freshSqlite(), { seed: 2, limits });
    assert.equal(a.limiter.distributed, true);
    assert.equal(b.limiter.distributed, true);
    const verdicts = await race(20, (i) =>
      (i % 2 === 0 ? a : b).limiter.check(at(0)));
    assert.deepEqual(reasons(verdicts),
      { allowed: 6, rate_limited: 14 });
  });

test("config: invalid throws at wiring; ceilings cannot disable",
  { skip }, async () => {
    const sqlite = freshSqlite();
    for (const cfg of [
      { limits: { next: { limit: 0 } } },
      { limits: { next: { limit: 10_001 } } },
      { limits: { next: { limit: 1.5 } } },
      { limits: { next: { windowMs: 999 } } },
      { limits: { next: { windowMs: 86_400_001 } } },
      { limits: { next: { limit: 3, enabled: false } } },
      { limits: { admin: { limit: 3 } } },
      { limits: "off" },
      { deployment: "sometimes" },
      { instances: 0 },
    ]) {
      let threw = false;
      try {
        await newLimiter(makeBinding(sqlite, { seed: 3 }),
          { instances: 8, deployment: "multi", ...cfg });
      } catch (err) {
        threw = err instanceof TypeError;
      }
      assert.equal(threw, true, JSON.stringify(cfg));
    }
    // No binding / junk binding is a wiring error, never a
    // silently-unlimited limiter.
    for (const db of [null, undefined, {}, { prepare: "nope" }]) {
      let threw = false;
      try {
        await newLimiter(db, { limits: SMALL });
      }
      catch { threw = true; }
      assert.equal(threw, true, String(db));
    }
  });

test("contract: atomic write first, primary session, key digested",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const log = [];
    const sessions = [];
    const iso = await makeIsolate(sqlite, { seed: 1, log, sessions });
    log.length = 0;
    const v = await iso.limiter.check(at(0, MARKER));
    assert.equal(v.allowed, true);
    assert.ok(log.length >= 1, "check must touch D1");
    // No read-then-write: the first statement is the atomic
    // conditional write (or an expiry sweep immediately before
    // it inside the same batch), never a deciding SELECT.
    const first = log[0].trimStart().split(/\s+/, 1)[0].toUpperCase();
    assert.ok(["INSERT", "UPDATE", "DELETE", "WITH"].includes(first),
      `first statement must write atomically, got: ${log[0]}`);
    if (first === "DELETE")
      assert.match(log[1] ?? "", /^\s*(INSERT|UPDATE|WITH)\b/i,
        "sweep must be followed by the conditional write");
    // Any session used is pinned to the primary: a lagging replica
    // must never reopen the bound.
    for (const constraint of sessions)
      assert.equal(constraint, "first-primary");
    // Raw bucket key nowhere: not in the database, verdict, or
    // snapshot (digest only, as with the in-memory limiter).
    const dump = JSON.stringify(dumpDatabase(sqlite));
    assert.ok(!dump.includes(MARKER), "raw bucket key stored in D1");
    assert.ok(!JSON.stringify(v).includes(MARKER));
    assert.ok(!JSON.stringify(await iso.limiter.snapshot())
      .includes(MARKER));
  });

test("retention: expired stamps do not accumulate per bucket",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const limits = { next: { limit: 3, windowMs: 10_000 } };
    const isolates = await makeIsolates(sqlite, 2, { limits });
    // 20 full windows of admissions for one bucket.
    for (let cycle = 0; cycle < 20; cycle++) {
      const base = cycle * 10_000;
      for (let i = 0; i < 3; i++)
        assert.equal((await isolates[i % 2].limiter.check(
          at(base + i))).allowed, true, `cycle ${cycle}`);
    }
    // Stored rate rows for the bucket stay bounded by the limit
    // (event log swept on write) or a single counter row — never
    // 60 retained stamps.
    const tables = rateTables(sqlite);
    assert.ok(tables.length >= 1);
    let rows = 0;
    for (const table of tables)
      rows += sqlite.prepare(
        `SELECT COUNT(*) AS n FROM "${table}"`).get().n;
    assert.ok(rows <= 3, `rate rows accumulated: ${rows}`);
  });

test("source scan: no network/clock/env/random in limiter source",
  () => {
    const srcDir = new URL("../src/ads/", import.meta.url);
    const files = readdirSync(srcDir).filter((f) => f.endsWith(".mjs"));
    const defining = files.filter((f) =>
      readFileSync(new URL(f, srcDir), "utf8")
        .includes(`function ${factoryName}`) ||
      readFileSync(new URL(f, srcDir), "utf8")
        .includes(`${factoryName} =`));
    assert.ok(defining.length >= 1,
      `factory ${factoryName} must be defined in backend/src/ads/`);
    for (const file of defining) {
      const src = readFileSync(new URL(file, srcDir), "utf8");
      for (const needle of ["fetch(", "node:http", "node:net",
          "WebSocket", "Date.now", "new Date", "Math.random",
          "process.env", "setTimeout", "setInterval"])
        assert.ok(!src.includes(needle), `${file} ${needle}`);
    }
  });
