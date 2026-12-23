// Shared (D1) ads abuse guard harness.
//
// Production shape: N isolates, each with its own binding object
// and guard instance, sharing only the database (migration
// 0014 on main; Space 0004). Scores/cooldowns must hold in total across isolates
// because per-bucket writes serialise through the optimistic
// claim, not read-then-write. Pinned wiring facts: separate
// databases split scores undetectably (same DB required); a
// broken binding fails closed with no memory fallback; cooldown
// events record nothing and cannot extend the cooldown.
// Placeholder servable 0, revenue zero, pool 0.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  createSharedAdsAbuseGuard,
  isSharedAdsAbuseGuard,
  sharedAdsAbuseGuardFor,
  withSharedAdsAbuseGuard,
} from "../src/ads/shared-abuse.mjs";
import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/ads/house.mjs";
import { createAdsNextHandler } from "../src/ads/next.mjs";

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch { /* older Node: suite skips */ }
const skip = DatabaseSync ? false : "node:sqlite unavailable (Node < 22.5)";

const MIGRATION = readFileSync(
  new URL("../migrations/0014_ads_abuse.sql", import.meta.url),
  "utf8");
const T0 = 1_800_000_000_000;

function freshSqlite() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(MIGRATION);
  return sqlite;
}

// One isolate: distinct binding shim with seeded delay. Options:
// fail (every statement throws), batch/withSession support.
function makeIsolate(sqlite, {
  seed = 0xb051ce5, fail = false, batch = true, config, maxKeys,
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
  const db = {
    prepare(sql) {
      let params = [];
      const stmt = {
        sql, get params() { return params; },
        bind(...args) { params = args; return stmt; },
        async run() {
          await delay();
          if (fail) throw new Error("d1 unavailable SECRET_MARKER");
          const info = sqlite.prepare(sql).run(...params);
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
  const guard = createSharedAdsAbuseGuard({
    db, config, maxKeys, instances: 8, deployment: "multi",
  });
  return { db, guard };
}

const count = (sqlite, table) =>
  sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const check = (iso, over = {}) => iso.guard.check({
  bucketKey: "bucket-a", nowMs: T0, type: "next", ...over,
});
const click = (iso, i, over = {}) => check(iso, {
  type: "clicked", impressionId: `imp-${i}`, ...over,
});

test("legit cadence across isolates is allowed, one shared window",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const [a, b, c] = [0, 1, 2].map((i) =>
      makeIsolate(sqlite, { seed: 0xb051ce5 + i }));
    assert.equal((await check(a, {
      type: "served", impressionId: "imp-1" })).allowed, true);
    assert.equal((await check(b, {
      type: "viewable", impressionId: "imp-1",
      focusedContinuousMs: 1500 })).allowed, true);
    const clicked = await check(c, {
      type: "clicked", impressionId: "imp-1", nowMs: T0 + 2000 });
    assert.equal(clicked.allowed, true);
    assert.equal(clicked.score, 0);
    assert.equal(count(sqlite, "ads_abuse_events"), 3);
    assert.equal(count(sqlite, "ads_abuse_signals"), 0);
    assert.equal(a.guard.distributed, true);
    assert.equal(a.guard.snapshot().keys, null);
  });

test("race: click-without-viewable storm cools down exactly once",
  { skip }, async () => {
    for (const batch of [true, false]) {
      const sqlite = freshSqlite();
      const isolates = Array.from({ length: 8 }, (_, i) =>
        makeIsolate(sqlite, { seed: 0xb051ce5 + i, batch }));
      const verdicts = await Promise.all(Array.from({ length: 40 },
        (_, i) => click(isolates[i % 8], i)));
      assert.equal(verdicts.filter((v) => v.allowed).length, 0,
        `batch=${batch}`);
      // Score 40 then 80: one event suppression, one cooldown
      // trigger, the rest cooldown refusals recording nothing.
      const eventOnly = verdicts.filter(
        (v) => v.action === "suppress_event");
      const bucket = verdicts.filter(
        (v) => v.action === "suppress_bucket");
      assert.equal(eventOnly.length, 1, `batch=${batch}`);
      assert.equal(eventOnly[0].score, 40);
      assert.deepEqual(eventOnly[0].signals,
        ["click_without_viewable"]);
      assert.equal(bucket.length, 39, `batch=${batch}`);
      for (const v of bucket) {
        assert.equal(v.reason, "abuse_suppressed");
        assert.equal(v.retryAfterMs, 900_000);
      }
      assert.equal(count(sqlite, "ads_abuse_events"), 2);
      assert.equal(count(sqlite, "ads_abuse_signals"), 2);
      const row = sqlite.prepare(
        "SELECT suppressed_until_ms FROM ads_abuse_buckets").get();
      assert.equal(row.suppressed_until_ms, T0 + 900_000);
    }
  });

test("cooldown: hammering records nothing, expiry restores",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const a = makeIsolate(sqlite);
    const b = makeIsolate(sqlite, { seed: 7 });
    await click(a, 1);
    await click(b, 2);
    const during = await check(a, {
      type: "served", impressionId: "imp-9", nowMs: T0 + 60_000 });
    assert.equal(during.allowed, false);
    assert.equal(during.retryAfterMs, 840_000);
    assert.equal(count(sqlite, "ads_abuse_events"), 2);
    const after = await check(b, {
      type: "served", impressionId: "imp-9", nowMs: T0 + 900_000 });
    assert.equal(after.allowed, true);
    assert.equal(after.score, 0);
  });

test("signals: duplicate storm, burst, cap probing, receipt replay",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const a = makeIsolate(sqlite);
    // Duplicate storm: 4th repeat of one impression+type.
    for (let i = 0; i < 3; i++)
      assert.equal((await check(a, {
        type: "served", impressionId: "imp-d",
        nowMs: T0 + i * 1000 })).allowed, true);
    const dup = await check(a, {
      type: "served", impressionId: "imp-d", nowMs: T0 + 3000 });
    assert.deepEqual(dup.signals, ["duplicate_storm"]);
    // Receipt replay on a fresh bucket.
    const r1 = await check(a, { bucketKey: "bucket-r",
      type: "receipt", impressionId: "imp-r" });
    assert.equal(r1.allowed, true);
    const r2 = await check(a, { bucketKey: "bucket-r",
      type: "receipt", impressionId: "imp-r", nowMs: T0 + 1000 });
    assert.deepEqual(r2.signals, ["receipt_replay"]);
    // Cap probing: 5th refusal signals.
    let probe;
    for (let i = 0; i < 5; i++)
      probe = await check(a, { bucketKey: "bucket-c",
        type: "cap_refused", nowMs: T0 + i * 1000 });
    assert.deepEqual(probe.signals, ["cap_probing"]);
    // Burst: 13th distinct served inside 60s signals.
    let burst;
    for (let i = 0; i < 13; i++)
      burst = await check(a, { bucketKey: "bucket-b",
        type: "served", impressionId: `imp-b${i}`,
        nowMs: T0 + i * 1000 });
    assert.deepEqual(burst.signals, ["impression_burst"]);
  });

test("junk before DB, rewound clock across isolates, no leak",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const broken = makeIsolate(sqlite, { fail: true });
    const junk = await broken.guard.check({
      bucketKey: "", nowMs: T0, type: "next" });
    assert.equal(junk.reason, "abuse_input_invalid");
    const junkClock = await broken.guard.check({
      bucketKey: "bucket-a", nowMs: Number.NaN, type: "next" });
    assert.equal(junkClock.reason, "abuse_clock_invalid");
    const hostile = { bucketKey: "bucket-a", nowMs: T0,
      type: "served", impressionId: "imp-h" };
    Object.defineProperty(hostile, "prompt", {
      get() { throw new Error("SECRET_MARKER"); } });
    const a = makeIsolate(sqlite);
    assert.equal((await a.guard.check(hostile)).allowed, true);
    const rewound = await makeIsolate(sqlite, { seed: 3 }).guard.check({
      bucketKey: "bucket-a", nowMs: T0 - 1, type: "next" });
    assert.equal(rewound.reason, "abuse_clock_invalid");
    assert.equal(count(sqlite, "ads_abuse_events"), 1);
    const dump = JSON.stringify(sqlite.prepare(
      "SELECT * FROM ads_abuse_buckets").all()) +
      JSON.stringify(sqlite.prepare(
        "SELECT * FROM ads_abuse_events").all());
    assert.ok(!dump.includes("bucket-a"));
    assert.ok(!dump.includes("imp-h"));
    assert.ok(!dump.includes("SECRET_MARKER"));
  });

test("broken binding fails closed, no memory fallback, retry once",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const broken = makeIsolate(sqlite, { fail: true });
    const v = await check(broken, {
      type: "served", impressionId: "imp-1" });
    assert.equal(v.allowed, false);
    assert.equal(v.reason, "abuse_unavailable");
    assert.ok(!JSON.stringify(v).includes("SECRET_MARKER"));
    assert.equal(count(sqlite, "ads_abuse_events"), 0);
    const healthy = makeIsolate(sqlite, { seed: 5 });
    assert.equal((await check(healthy, {
      type: "served", impressionId: "imp-1" })).allowed, true);
    assert.equal(count(sqlite, "ads_abuse_events"), 1);
  });

test("capacity: new bucket at maxKeys suppressed, winners kept",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const isolates = Array.from({ length: 4 }, (_, i) =>
      makeIsolate(sqlite, { seed: 0xb051ce5 + i, maxKeys: 2 }));
    const verdicts = await Promise.all(Array.from({ length: 20 },
      (_, i) => isolates[i % 4].guard.check({
        bucketKey: `bucket-${i}`, nowMs: T0, type: "next" })));
    assert.equal(verdicts.filter((v) => v.allowed).length, 2);
    const denied = verdicts.filter((v) => !v.allowed);
    assert.equal(denied.length, 18);
    for (const v of denied) assert.equal(v.reason, "abuse_capacity");
    assert.equal(count(sqlite, "ads_abuse_buckets"), 2);
    // After the window, capacity recovers via prune.
    assert.ok(await isolates[0].guard.prune(T0 + 600_001) >= 2);
    assert.equal((await isolates[0].guard.check({
      bucketKey: "bucket-new", nowMs: T0 + 600_001,
      type: "next" })).allowed, true);
  });

test("separate databases split scores (same DB required)",
  { skip }, async () => {
    const one = makeIsolate(freshSqlite());
    const two = makeIsolate(freshSqlite(), { seed: 9 });
    await click(one, 1);
    const v = await click(two, 2);
    // Each database saw one signal: no cooldown anywhere.
    assert.equal(v.action, "suppress_event");
    assert.equal(v.score, 40);
  });

test("guard wrapper 403/503, placeholder next serves nothing",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const a = makeIsolate(sqlite);
    let calls = 0;
    const handler = async () => { calls += 1; return { status: 200 }; };
    const wrapped = withSharedAdsAbuseGuard(a.guard, handler);
    const ok = await wrapped({}, { bucketKey: "bucket-a",
      nowMs: T0, type: "next" });
    assert.equal(ok.status, 200);
    await click(a, 1);
    await click(a, 2);
    const suppressed = await wrapped({}, { bucketKey: "bucket-a",
      nowMs: T0 + 1000, type: "next" });
    assert.equal(suppressed.status, 403);
    assert.equal(suppressed.body.reason, "abuse_suppressed");
    assert.equal(calls, 1);
    const forged = withSharedAdsAbuseGuard({ check: async () => ({
      allowed: true }) }, handler);
    assert.equal((await forged({}, {})).status, 503);
    assert.equal(calls, 1);
    assert.equal(isSharedAdsAbuseGuard(a.guard), true);
    assert.equal(isSharedAdsAbuseGuard({}), false);
    // Placeholder creatives behind the guard still serve nothing.
    const next = createAdsNextHandler({
      enabled: true, creatives: PLACEHOLDER_HOUSE_CREATIVES });
    const guarded = withSharedAdsAbuseGuard(a.guard,
      async (req) => next(req));
    const res = await guarded(
      { plan: "guest", turnCount: 4, installDayHash: "bucket-z",
        localDate: "2026-12-23", viewableTodayHouseTotal: 0 },
      { bucketKey: "bucket-z", nowMs: T0, type: "next" });
    assert.equal(res.body.ad, null);
    assert.equal(res.body.reason, "no_approved_creative");
  });

test("named sharing, config validation, migration shape, source scan",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const a = makeIsolate(sqlite);
    const named = sharedAdsAbuseGuardFor("shared-abuse-test",
      { db: a.db, deployment: "multi" });
    assert.equal(sharedAdsAbuseGuardFor("shared-abuse-test"), named);
    assert.throws(() => sharedAdsAbuseGuardFor(
      "shared-abuse-test", { db: a.db }), TypeError);
    assert.throws(() => createSharedAdsAbuseGuard({}),
      TypeError);
    assert.throws(() => createSharedAdsAbuseGuard({
      db: a.db, config: { scoreThreshold: 1 } }), TypeError);
    assert.throws(() => createSharedAdsAbuseGuard({
      db: a.db, deployment: "many" }), TypeError);
    // CHECK + immutable-evidence triggers.
    assert.throws(() => sqlite.prepare(
      `INSERT INTO ads_abuse_events
         (bucket_digest, stamp_ms, type) VALUES ('raw', 0, 'next')`)
      .run());
    await check(a, { type: "served", impressionId: "imp-1" });
    assert.throws(() => sqlite.prepare(
      "UPDATE ads_abuse_events SET stamp_ms = 1").run());
    const src = readFileSync(new URL(
      "../src/ads/shared-abuse.mjs", import.meta.url), "utf8");
    for (const banned of ["fetch(", "Date.now", "process.env",
      "Math.random"])
      assert.ok(!src.includes(banned), banned);
  });
