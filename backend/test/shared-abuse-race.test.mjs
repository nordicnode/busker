// Shared ads abuse guard: cross-isolate race harness.
//
// Production shape: N Worker isolates, each with its OWN D1
// binding object and its own createSharedAdsAbuseGuard instance —
// the only thing they share is the database (migration 0014 on
// main; Space 0004). Scores, signal evidence, impression state and cooldown must
// therefore serialise through the optimistic claim in D1, never
// through isolate memory and never through a read-then-write
// sequence that loses signals or double-counts an event when
// isolates race. Distinct binding shims (seeded scheduling delay
// before every statement/batch) over one real SQLite database
// loaded with every migration verbatim model that: statement and
// batch execution are atomic, as D1 serialises writers.
//
// Contract pinned here (same verdict taxonomy as abuse.mjs):
//   - one score/cooldown per bucket across every isolate: exact
//     allowed / suppress_event / suppress_bucket / cooldown
//     totals under storms, however the writes interleave;
//   - signal evidence is recorded exactly once per recorded
//     event (no lost or duplicated rows), cooldown events record
//     nothing and never extend the cooldown;
//   - capacity (maxKeys) admits exactly that many buckets under
//     race and never evicts an active bucket's score;
//   - junk is suppressed before the database is touched, a
//     broken binding fails closed (abuse_unavailable, guard 503,
//     handler uncalled) and records nothing, so the same event
//     retried on a healthy isolate is scored exactly once;
//   - raw bucket keys / impression ids are digested before
//     storage and never echoed in verdicts, snapshots, guard
//     responses, or the database; no identity tracking;
//   - declaring multi-instance deployment is accepted (this is
//     the shared guard), unlike the in-memory guard which
//     refuses; separate databases still split scores — every
//     binding must point at the same D1 database;
//   - the guard grants no eligibility and approves nothing:
//     placeholder creatives serve nothing however clean or
//     abusive the traffic. Revenue zero, pool 0 throughout.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

import {
  createSharedAdsAbuseGuard,
  isSharedAdsAbuseGuard,
  sharedAdsAbuseGuardFor,
  withSharedAdsAbuseGuard,
  SHARED_ABUSE_SQL,
} from "../src/ads/shared-abuse.mjs";
import {
  ABUSE_REASONS,
  DEFAULT_ABUSE_CONFIG,
} from "../src/ads/abuse.mjs";
import { handleAdsNextRequest } from "../src/ads/next.mjs";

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
const CFG = DEFAULT_ABUSE_CONFIG;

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

const ev = (type, nowMs, extra = {}) =>
  ({ bucketKey: "bucket-a", nowMs, type, ...extra });
// Verdict tally by action, so storms assert exact totals however
// the individual writes happened to interleave.
const tally = (verdicts) => {
  const counts = {};
  for (const v of verdicts) {
    const key = v.allowed ? "allowed" : `${v.reason}:${v.action}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
};
const signalTally = (verdicts) => {
  const counts = {};
  for (const v of verdicts)
    for (const s of v.signals) counts[s] = (counts[s] ?? 0) + 1;
  return counts;
};

function freshSqlite() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const sql of MIGRATIONS) sqlite.exec(sql);
  return sqlite;
}
const rows = (sqlite, sql, ...params) =>
  sqlite.prepare(sql).all(...params);
const count = (sqlite, table) =>
  rows(sqlite, `SELECT COUNT(*) AS n FROM ${table}`)[0].n;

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
    if (keyword === "SELECT") {
      const results = sqlite.prepare(stmt.sql).all(...stmt.params);
      return { success: true, results, meta: { changes: 0 } };
    }
    const info = sqlite.prepare(stmt.sql).run(...stmt.params);
    return { success: true, results: [],
             meta: { changes: Number(info.changes) } };
  }
  function executeReturning(stmt) {
    note(stmt.sql);
    if (fail) boom();
    return sqlite.prepare(stmt.sql).all(...stmt.params);
  }

  class Stmt {
    constructor(sql, params = []) { this.sql = sql; this.params = params; }
    bind(...args) { return new Stmt(this.sql, args); }
    async run() { await delay(); return execute(this); }
    async first() {
      await delay();
      const found = executeReturning(this);
      return found[0] ?? null;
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

  return {
    prepare: (sql) => new Stmt(sql),
    async batch(stmts) {
      await delay();
      if (fail) { for (const s of stmts) note(s.sql); boom(); }
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const out = stmts.map((stmt) => execute(stmt));
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
    withSession(constraint) {
      if (sessions) sessions.push(constraint);
      return makeBinding(sqlite,
        { seed: seed + 7919, fail, log, sessions });
    },
    async exec(sql) {
      await delay();
      note(sql);
      if (fail) boom();
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
  };
}

// One isolate: distinct binding + guard over the shared DB.
// Multi-instance deployment is declared explicitly: the shared
// guard must accept it, not refuse like the memory guard.
function makeIsolate(sqlite, { seed = 1, config, maxKeys,
                               fail = false, log = null,
                               sessions = null,
                               stripBatch = false } = {}) {
  const db = makeBinding(sqlite, { seed, fail, log, sessions });
  if (stripBatch) { delete db.batch; delete db.withSession; }
  return createSharedAdsAbuseGuard({
    db,
    ...(config === undefined ? {} : { config }),
    ...(maxKeys === undefined ? {} : { maxKeys }),
    instances: 8,
    deployment: "multi",
  });
}
const isolates = (sqlite, n, opts = {}) =>
  Array.from({ length: n }, (_, i) =>
    makeIsolate(sqlite, { seed: 1000 + i * 131, ...opts }));

test("click storm: one shared score, cooldown exactly once", { skip },
  async () => {
    for (const seed of [0xb051ce5, 0x1234abcd]) {
      const sqlite = freshSqlite();
      const guards = isolates(sqlite, 8);
      // 40 clicks with no viewable, same bucket, same instant,
      // spread over 8 isolates. Serialised truth: first scores
      // 40 (suppress_event), second 80 (cooldown starts), the
      // other 38 hit the cooldown and record nothing.
      const verdicts = await race(40, (i) =>
        guards[i % guards.length].check(
          ev("clicked", 0, { impressionId: `imp-${i}` })), seed);
      assert.deepEqual(tally(verdicts), {
        "abuse_suppressed:suppress_event": 1,
        "abuse_suppressed:suppress_bucket": 39,
      }, `seed ${seed}`);
      assert.deepEqual(signalTally(verdicts),
        { click_without_viewable: 2 });
      const scores = verdicts.map((v) => v.score).sort((a, b) => a - b);
      assert.equal(scores[0], 40);
      assert.ok(scores.slice(1).every((s) => s === 80));
      // Evidence recorded exactly once per recorded event: the
      // 38 cooldown verdicts wrote no event/signal/impression.
      assert.equal(count(sqlite, "ads_abuse_events"), 2);
      assert.equal(count(sqlite, "ads_abuse_signals"), 2);
      assert.equal(count(sqlite, "ads_abuse_impressions"), 2);
      assert.equal(count(sqlite, "ads_abuse_buckets"), 1);
      const bucket = rows(sqlite,
        "SELECT suppressed_until_ms, claim_token FROM ads_abuse_buckets")[0];
      assert.equal(bucket.suppressed_until_ms, CFG.cooldownMs);
      assert.equal(bucket.claim_token, null);
      // A cold isolate joining after the storm sees the cooldown
      // immediately, with the exact remaining retry hint.
      const cold = makeIsolate(sqlite, { seed: 4242 });
      const during = await cold.check(ev("next", 60_000));
      assert.equal(during.allowed, false);
      assert.equal(during.score, 80);
      assert.equal(during.retryAfterMs, CFG.cooldownMs - 60_000);
      // Hammering through expiry never extends it; at expiry the
      // bucket is clean on every isolate.
      const hammer = await race(24, (i) =>
        guards[i % guards.length].check(
          ev("next", CFG.cooldownMs - 1)), seed ^ 0xffff);
      assert.ok(hammer.every((v) => !v.allowed &&
        v.retryAfterMs === 1));
      assert.equal(count(sqlite, "ads_abuse_events"), 2);
      assert.equal((await cold.check(
        ev("next", CFG.cooldownMs))).allowed, true);
    }
  });

test("duplicate storm race: exact allowance, then cooldown", { skip },
  async () => {
    const sqlite = freshSqlite();
    const guards = isolates(sqlite, 6);
    // Same impression+type from every isolate: duplicateLimit
    // repeats pass, the next two record duplicate_storm (30,
    // then 60 = cooldown), the rest hit the cooldown.
    const verdicts = await race(20, (i) =>
      guards[i % guards.length].check(
        ev("served", 0, { impressionId: "imp-1" })));
    assert.deepEqual(tally(verdicts), {
      allowed: CFG.duplicateLimit,
      "abuse_suppressed:suppress_event": 1,
      "abuse_suppressed:suppress_bucket":
        20 - CFG.duplicateLimit - 1,
    });
    assert.deepEqual(signalTally(verdicts), { duplicate_storm: 2 });
    // Recorded events = allowed + the two signal events; the
    // impression counter agrees exactly (no lost increments).
    assert.equal(count(sqlite, "ads_abuse_events"),
      CFG.duplicateLimit + 2);
    const imp = rows(sqlite,
      "SELECT cnt_served FROM ads_abuse_impressions")[0];
    assert.equal(imp.cnt_served, CFG.duplicateLimit + 2);
  });

test("burst race: rotation cadence bound holds across isolates",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const guards = isolates(sqlite, 8);
    // Distinct served impressions inside one burst window:
    // burstLimit pass, two impression_burst signals (30, 60)
    // start the cooldown, the remainder record nothing.
    const n = CFG.burstLimit + 8;
    const verdicts = await race(n, (i) =>
      guards[i % guards.length].check(
        ev("served", 0, { impressionId: `imp-${i}` })));
    assert.deepEqual(tally(verdicts), {
      allowed: CFG.burstLimit,
      "abuse_suppressed:suppress_event": 1,
      "abuse_suppressed:suppress_bucket": n - CFG.burstLimit - 1,
    });
    assert.deepEqual(signalTally(verdicts), { impression_burst: 2 });
    assert.equal(count(sqlite, "ads_abuse_events"),
      CFG.burstLimit + 2);
    // Another bucket on another isolate is unaffected.
    assert.equal((await guards[0].check(ev("served", 0,
      { bucketKey: "bucket-b", impressionId: "imp-0" }))).allowed,
      true);
  });

test("receipt replay race: one counted, replay scores once each",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const guards = isolates(sqlite, 5);
    // Legit served/viewable land on different isolates first.
    assert.equal((await guards[0].check(
      ev("served", 0, { impressionId: "imp-1" }))).allowed, true);
    assert.equal((await guards[1].check(ev("viewable", 1000,
      { impressionId: "imp-1", focusedContinuousMs: 1000 })))
      .allowed, true);
    // Ten receipt presentations race: first counts, next two are
    // replays (40, then 80 = cooldown), rest hit the cooldown.
    const verdicts = await race(10, (i) =>
      guards[i % guards.length].check(ev("receipt", 2000,
        { impressionId: "imp-1", outcome: "counted" })));
    assert.deepEqual(tally(verdicts), {
      allowed: 1,
      "abuse_suppressed:suppress_event": 1,
      "abuse_suppressed:suppress_bucket": 8,
    });
    assert.deepEqual(signalTally(verdicts), { receipt_replay: 2 });
    const imp = rows(sqlite,
      "SELECT cnt_receipt FROM ads_abuse_impressions")[0];
    assert.equal(imp.cnt_receipt, 3);
  });

test("legit concurrent buckets never interfere", { skip }, async () => {
    const sqlite = freshSqlite();
    const guards = isolates(sqlite, 8);
    // 24 buckets x served/viewable/clicked, each step possibly on
    // a different isolate: all allowed, no signals, exact rows.
    const verdicts = await race(24, async (i) => {
      const bucketKey = `bucket-${i}`;
      const imp = `imp-${i}`;
      return [
        await guards[i % 8].check(
          ev("served", 0, { bucketKey, impressionId: imp })),
        await guards[(i + 3) % 8].check(ev("viewable", 1000,
          { bucketKey, impressionId: imp,
            focusedContinuousMs: 1000 })),
        await guards[(i + 5) % 8].check(
          ev("clicked", 2000, { bucketKey, impressionId: imp })),
      ];
    });
    const flat = verdicts.flat();
    assert.equal(flat.length, 72);
    assert.ok(flat.every((v) => v.allowed && v.score === 0));
    assert.equal(count(sqlite, "ads_abuse_buckets"), 24);
    assert.equal(count(sqlite, "ads_abuse_events"), 72);
    assert.equal(count(sqlite, "ads_abuse_signals"), 0);
    // Cross-isolate state is real: a click for an impression no
    // isolate served is still click_without_viewable everywhere.
    const orphan = await guards[7].check(ev("clicked", 3000,
      { bucketKey: "bucket-0", impressionId: "never-served" }));
    assert.deepEqual([...orphan.signals], ["click_without_viewable"]);
    assert.equal(orphan.score, 40);
  });

test("capacity race: exactly maxKeys buckets, score never evicted",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const guards = isolates(sqlite, 6, { maxKeys: 2 });
    const verdicts = await race(30, (i) =>
      guards[i % guards.length].check(
        ev("next", 0, { bucketKey: `bucket-${i}` })));
    assert.deepEqual(tally(verdicts), {
      allowed: 2,
      "abuse_capacity:suppress_bucket": 28,
    });
    assert.equal(count(sqlite, "ads_abuse_buckets"), 2);
    // Winners keep working; a loser bucket is still refused, and
    // capacity recovers only after the window passes.
    const winner = verdicts.findIndex((v) => v.allowed);
    assert.equal((await guards[0].check(ev("next", 1000,
      { bucketKey: `bucket-${winner}` }))).allowed, true);
    const loser = verdicts.findIndex((v) => !v.allowed);
    assert.equal((await guards[0].check(ev("next", 1000,
      { bucketKey: `bucket-${loser}` }))).reason, "abuse_capacity");
    assert.equal((await guards[0].check(ev("next",
      CFG.windowMs + 2000,
      { bucketKey: `bucket-${loser}` }))).allowed, true);
  });

test("no-batch bindings still serialise via the claim token",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const guards = isolates(sqlite, 6, { stripBatch: true });
    const verdicts = await race(20, (i) =>
      guards[i % guards.length].check(
        ev("clicked", 0, { impressionId: `imp-${i}` })));
    assert.deepEqual(tally(verdicts), {
      "abuse_suppressed:suppress_event": 1,
      "abuse_suppressed:suppress_bucket": 19,
    });
    assert.equal(count(sqlite, "ads_abuse_events"), 2);
    assert.equal(count(sqlite, "ads_abuse_signals"), 2);
    const bucket = rows(sqlite,
      "SELECT claim_token FROM ads_abuse_buckets")[0];
    assert.equal(bucket.claim_token, null);
  });

test("junk before DB; broken binding fail-closed, retry once",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const log = [];
    const broken = makeIsolate(sqlite, { fail: true, log });
    // Junk never touches the database, even a broken one.
    for (const junk of [
      null, [], {}, ev("bogus", 0), ev("next", Number.NaN),
      ev("next", -1), ev("next", "0"),
      ev("served", 0, { bucketKey: "" }),
      ev("served", 0, { impressionId: "a;b" }),
      { get bucketKey() { throw new Error(MARKER); },
        nowMs: 0, type: "next" },
    ]) {
      const r = await broken.check(junk);
      assert.equal(r.allowed, false);
      assert.ok(ABUSE_REASONS.includes(r.reason), r.reason);
      assert.ok(!JSON.stringify(r).includes(MARKER));
    }
    assert.equal(log.length, 0);
    // A real event on the broken binding: unavailable, nothing
    // recorded, no marker leak, no memory fallback.
    const down = await broken.check(
      ev("clicked", 0, { impressionId: "imp-1" }));
    assert.equal(down.reason, "abuse_unavailable");
    assert.ok(!JSON.stringify(down).includes(MARKER));
    assert.equal(count(sqlite, "ads_abuse_events"), 0);
    assert.equal(count(sqlite, "ads_abuse_buckets"), 0);
    // Retried on a healthy isolate it is scored exactly once;
    // a second distinct click then trips the shared cooldown.
    const healthy = isolates(sqlite, 3);
    const first = await healthy[0].check(
      ev("clicked", 0, { impressionId: "imp-1" }));
    assert.equal(first.score, 40);
    const second = await healthy[1].check(
      ev("clicked", 1000, { impressionId: "imp-2" }));
    assert.equal(second.score, 80);
    assert.equal(second.action, "suppress_bucket");
    assert.equal(count(sqlite, "ads_abuse_signals"), 2);
  });

test("rewound clock across isolates; score decays with window",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const guards = isolates(sqlite, 4);
    const first = await guards[0].check(
      ev("clicked", 5000, { impressionId: "imp-1" }));
    assert.equal(first.score, 40);
    // Another isolate cannot rewind the bucket's clock.
    const rewound = await guards[1].check(ev("next", 4999));
    assert.equal(rewound.reason, "abuse_clock_invalid");
    assert.equal(count(sqlite, "ads_abuse_events"), 1);
    // After the window the old signal no longer scores, on any
    // isolate, and prune() sweeps the expired evidence.
    const later = await guards[2].check(ev("clicked",
      5000 + CFG.windowMs + 1, { impressionId: "imp-2" }));
    assert.equal(later.score, 40);
    assert.equal(later.action, "suppress_event");
    const pruned = await guards[3].prune(
      5000 + 2 * CFG.windowMs + 2);
    assert.ok(Number.isInteger(pruned) && pruned > 0);
    assert.equal(count(sqlite, "ads_abuse_events"), 0);
    assert.equal(count(sqlite, "ads_abuse_signals"), 0);
    assert.equal(await guards[3].prune(Number.NaN), null);
  });

test("guard wrapper race: handler runs only for allowed events",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const guards = isolates(sqlite, 6);
    let calls = 0;
    const guarded = guards.map((guard) =>
      withSharedAdsAbuseGuard(guard, (req, ctx) => {
        calls += 1;
        return handleAdsNextRequest({ ...req, ...ctx.host });
      }));
    // Placeholder next behind the guard: allowed events reach the
    // handler and still serve nothing; once the bucket cools
    // down the handler stops being called entirely.
    const host = { enabled: true, plan: "free", turnCount: 10,
                   viewableTodayHouseTotal: 0 };
    const ok = await race(6, (i) => guarded[i % 6](
      { method: "GET", query: { bucketKey: "spoofed" } },
      { bucketKey: "bucket-a", nowMs: 0, type: "next", host }));
    assert.ok(ok.every((r) => r.status === 200 &&
      r.body.ad === null && r.body.reason === "no_approved_creative"));
    assert.equal(calls, 6);
    await guards[0].check(ev("clicked", 1000,
      { impressionId: "imp-1" }));
    await guards[1].check(ev("clicked", 2000,
      { impressionId: "imp-2" })); // cooldown
    const refused = await race(12, (i) => guarded[i % 6](
      { method: "GET", query: {} },
      { bucketKey: "bucket-a", nowMs: 3000, type: "next", host }));
    assert.ok(refused.every((r) => r.status === 403 &&
      r.body.reason === "abuse_suppressed" &&
      r.body.counted === false));
    assert.equal(calls, 6);
    // Missing/forged guard: 503, handler uncalled.
    for (const missing of [null, undefined, { check: () => ({}) }]) {
      const res = await withSharedAdsAbuseGuard(missing, () => {
        calls += 1;
      })({}, { bucketKey: "b", nowMs: 0, type: "next" });
      assert.equal(res.status, 503);
      assert.equal(res.body.reason, "abuse_unavailable");
    }
    assert.equal(calls, 6);
    assert.throws(() => withSharedAdsAbuseGuard(guards[0], null),
      TypeError);
  });

test("no identity tracking: digests only, hostile getters safe",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const guard = makeIsolate(sqlite);
    const hostile = {
      bucketKey: MARKER, nowMs: 0, type: "clicked",
      impressionId: `${MARKER}-imp`, creativeId: "waitlist",
      get prompt() { throw new Error(MARKER); },
      get code() { throw new Error(MARKER); },
      get path() { throw new Error(MARKER); },
      get identity() { throw new Error(MARKER); },
      get installDayHash() { throw new Error(MARKER); },
      get destinationUrl() { throw new Error(MARKER); },
    };
    const verdicts = await race(4, () => guard.check(hostile));
    const blob = JSON.stringify([verdicts, guard.snapshot()]);
    assert.ok(!blob.includes(MARKER));
    assert.ok(!blob.includes("waitlist"));
    const dump = JSON.stringify([
      rows(sqlite, "SELECT * FROM ads_abuse_buckets"),
      rows(sqlite, "SELECT * FROM ads_abuse_events"),
      rows(sqlite, "SELECT * FROM ads_abuse_signals"),
      rows(sqlite, "SELECT * FROM ads_abuse_impressions"),
    ]);
    assert.ok(!dump.includes(MARKER));
    for (const row of rows(sqlite,
      "SELECT bucket_digest FROM ads_abuse_buckets"))
      assert.match(row.bucket_digest, /^[0-9a-f]{64}$/);
    const snap = guard.snapshot();
    assert.equal(snap.distributed, true);
    assert.equal(snap.keys, null);
  });

test("separate databases split scores (same DB required)", { skip },
  async () => {
    const a = freshSqlite();
    const b = freshSqlite();
    const guardA = makeIsolate(a);
    const guardB = makeIsolate(b);
    // The same two clicks that cool a shared bucket down score
    // only 40 each when the bindings point at different DBs:
    // the descriptor cannot detect it, wiring must not do it.
    assert.equal((await guardA.check(
      ev("clicked", 0, { impressionId: "imp-1" }))).score, 40);
    const split = await guardB.check(
      ev("clicked", 1000, { impressionId: "imp-2" }));
    assert.equal(split.score, 40);
    assert.equal(split.action, "suppress_event");
    assert.equal(guardA.snapshot().distributed, true);
    assert.equal(guardB.snapshot().distributed, true);
  });

test("wiring: config validation, named sharing, SQL contract",
  { skip }, async () => {
    const sqlite = freshSqlite();
    const db = makeBinding(sqlite);
    assert.throws(() => createSharedAdsAbuseGuard(), TypeError);
    assert.throws(() => createSharedAdsAbuseGuard({ db: {} }),
      TypeError);
    for (const config of [
      { scoreThreshold: 9 }, { cooldownMs: 0 }, { nope: 1 },
    ]) assert.throws(
      () => createSharedAdsAbuseGuard({ db, config }), TypeError);
    assert.throws(
      () => createSharedAdsAbuseGuard({ db, maxKeys: 0 }), TypeError);
    assert.throws(
      () => createSharedAdsAbuseGuard({ db, deployment: "x" }),
      TypeError);
    assert.throws(
      () => createSharedAdsAbuseGuard({ db, instances: 0 }),
      TypeError);
    // Multi deployment is the point of this guard: accepted.
    const multi = createSharedAdsAbuseGuard(
      { db, instances: 8, deployment: "multi" });
    assert.equal(isSharedAdsAbuseGuard(multi), true);
    assert.equal(isSharedAdsAbuseGuard({ check: () => ({}) }), false);
    assert.equal(isSharedAdsAbuseGuard(null), false);

    const named = sharedAdsAbuseGuardFor("shared-abuse-race-a",
      { db: makeBinding(sqlite), deployment: "multi" });
    assert.equal(sharedAdsAbuseGuardFor("shared-abuse-race-a"),
      named);
    assert.throws(() => sharedAdsAbuseGuardFor(
      "shared-abuse-race-a", { db }), TypeError);

    // Sessions are pinned first-primary; writes go through the
    // version-guarded claim and token-guarded inserts.
    const log = [];
    const sessions = [];
    const guard = makeIsolate(sqlite, { log, sessions });
    await guard.check(ev("next", 0, { bucketKey: "bucket-sql" }));
    assert.ok(sessions.length > 0);
    assert.ok(sessions.every((s) => s === "first-primary"));
    assert.ok(log.includes(SHARED_ABUSE_SQL.claim));
    assert.ok(log.includes(SHARED_ABUSE_SQL.insertEvent));
    assert.match(SHARED_ABUSE_SQL.claim,
      /version = version \+ 1[\s\S]*version = \?/);
    assert.match(SHARED_ABUSE_SQL.insertEvent, /claim_token = \?/);
    assert.ok(MIGRATION_FILES.includes("0014_ads_abuse.sql"));
  });

test("source scan: no network/clock/env/random in shared guard", () => {
  const src = readFileSync(
    new URL("../src/ads/shared-abuse.mjs", import.meta.url), "utf8");
  // setTimeout is allowed: bounded claim-retry backoff only, it
  // never shapes a verdict (host supplies nowMs).
  for (const banned of ["fetch(", "Date.now", "process.env",
                        "Math.random"])
    assert.ok(!src.includes(banned), banned);
});
