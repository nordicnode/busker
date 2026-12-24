// Concurrency / cap-race regression harness (house-only launch).
//
// Adapted on landing (HAL, Space101 selective): Space file is
// 17,884 B sha256 531eccd3…; the receipt-redemption race is
// dropped because receipt.mjs is not on main (deferred, not
// duplicated), and the D1 migration path is main's renumbered
// 0005_house_ads.sql. Everything else is verbatim in substance
// against main impression/counters/next/house modules.
//
// The house cap is 6 viewable/day/user TOTAL. The race that matters:
// many viewable events for one bucket arrive "at once" (parallel CLI
// sessions, retries, double-taps) and more than 6 must never count,
// a replayed impression must count once, and a duplicate at cap is a
// 200 no-op, never a 409. Deterministic: a seeded PRNG picks each
// task's yield count, all tasks release from one barrier, no clock /
// network / Math.random. Failures reproduce from seed + schedule.
//
// Where atomicity comes from, per surface:
//   - in-memory impression endpoint: handle() is synchronous, so
//     check-and-count cannot interleave inside one process. The host
//     MUST inject one shared endpoint; two separate in-memory stores
//     each allow their own 6 (pinned below as the known wiring
//     hazard, not as desired behaviour).
//   - D1 counters: recordEvent issues ONE insert statement; dedupe
//     (PK + ON CONFLICT DO NOTHING) and the cap (BEFORE INSERT
//     trigger) are enforced inside that statement, so concurrent
//     writers serialise in SQLite/D1. There is no read-then-write.
//     The shim below delays before executing each statement to model
//     network scheduling; statement execution itself is atomic.
//   - GET /v1/ads/next is a read-only decision, NOT a reservation:
//     concurrent decisions at viewable=5 may all serve; the cap is
//     enforced when viewable events are recorded (exactly one of the
//     racing viewables counts, the rest 409). Pinned explicitly so
//     nobody mistakes a served decision for a cap slot.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  createAdsImpressionHandler,
  createImpressionEndpoint,
} from "../src/ads/impression.mjs";
import {
  createD1HouseCounters,
  HOUSE_COUNTER_SQL,
} from "../src/ads/counters.mjs";
import { adsNext } from "../src/ads/next.mjs";
import {
  DAILY_VIEWABLE_CAP,
  PLACEHOLDER_HOUSE_CREATIVES,
} from "../src/ads/house.mjs";

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch {
  DatabaseSync = null;
}
const skip = DatabaseSync ? false : "node:sqlite unavailable";

const DATE = "2026-12-23";
const HASH = "bucket-a";
const CREATIVE_IDS = PLACEHOLDER_HOUSE_CREATIVES.map((c) => c.id);

// Seeded PRNG (mulberry32, same seed family as fuzz.test.mjs).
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

// Run fn(i) for i in [0,n) concurrently: every task parks on one
// barrier, then yields a seeded number of microtask turns before
// running, so completion order is shuffled but reproducible.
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

const ev = (over = {}) => ({
  type: "served",
  impressionId: "imp-1",
  creativeId: "waitlist",
  localDate: DATE,
  installDayHash: HASH,
  ...over,
});
// Spread across creatives (Space165 per-ad cap 3): the total-cap
// races below must not trip the per-ad cap first. Explicit
// creativeId in `over` still wins.
const viewable = (id, over = {}) => {
  const n = Number.parseInt(String(id).match(/(\d+)$/)?.[1] ?? "0", 10);
  return ev({ type: "viewable", impressionId: id,
    creativeId: CREATIVE_IDS[n % CREATIVE_IDS.length],
    focusedContinuousMs: 1000, ...over });
};

const byStatus = (results) => {
  const counts = {};
  for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
  return counts;
};

// --- In-memory impression endpoint ---------------------------------

test("race: 50 concurrent viewables, exactly 6 count, 44 get 409", async () => {
  for (const seed of [1, 2, 3, 0xb051ce5]) {
    const ep = createImpressionEndpoint();
    const results = await race(50, (i) =>
      ep.handle(viewable(`imp-${i}`, { creativeId: CREATIVE_IDS[i % 4] })), seed);
    assert.deepEqual(byStatus(results), { 202: 6, 409: 44 }, `seed ${seed}`);
    for (const r of results) {
      assert.ok(r.counters.viewable <= DAILY_VIEWABLE_CAP);
      if (r.status === 409) {
        assert.equal(r.counted, false);
        assert.deepEqual(r.errors, ["daily_cap_reached"]);
        assert.equal(r.counters.viewable, 6);
      }
    }
    // Counted responses report viewable 1..6 exactly once each.
    assert.deepEqual(
      results.filter((r) => r.counted).map((r) => r.counters.viewable)
        .sort((a, b) => a - b),
      [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(ep.snapshot(),
      { [`${HASH}:${DATE}`]: { served: 0, viewable: 6, clicked: 0 } });
  }
});

test("race: cap boundary from 5 — exactly one of 20 racers takes slot 6", async () => {
  const ep = createImpressionEndpoint();
  for (let i = 0; i < 5; i++) ep.handle(viewable(`pre-${i}`));
  const results = await race(20, (i) => ep.handle(viewable(`race-${i}`)));
  assert.deepEqual(byStatus(results), { 202: 1, 409: 19 });
  assert.equal(ep.snapshot()[`${HASH}:${DATE}`].viewable, 6);
});

test("race: 30 concurrent replays of one impression count once", async () => {
  const ep = createImpressionEndpoint();
  const results = await race(30, () => ep.handle(viewable("same-imp")));
  assert.deepEqual(byStatus(results), { 202: 1, 200: 29 });
  for (const r of results.filter((x) => x.status === 200)) {
    assert.equal(r.duplicate, true);
    assert.equal(r.counted, false);
  }
  assert.deepEqual(ep.snapshot(),
    { [`${HASH}:${DATE}`]: { served: 0, viewable: 1, clicked: 0 } });
});

test("race: duplicates racing new viewables at cap stay 200, never 409", async () => {
  const ep = createImpressionEndpoint();
  for (let i = 0; i < 6; i++) ep.handle(viewable(`pre-${i}`));
  // 10 replays of counted impressions + 10 fresh viewables, shuffled.
  const results = await race(20, (i) =>
    ep.handle(viewable(i < 10 ? `pre-${i % 6}` : `fresh-${i}`)));
  assert.deepEqual(byStatus(results), { 200: 10, 409: 10 });
  assert.equal(ep.snapshot()[`${HASH}:${DATE}`].viewable, 6);
});

test("race: served/clicked never cap and dedupe under concurrency", async () => {
  const ep = createImpressionEndpoint();
  for (let i = 0; i < 6; i++) ep.handle(viewable(`pre-${i}`));
  const served = await race(20, (i) => ep.handle(ev({ impressionId: `s-${i}` })));
  assert.deepEqual(byStatus(served), { 202: 20 });
  const clicks = await race(20, () =>
    ep.handle(ev({ type: "clicked", impressionId: "pre-0" })));
  assert.deepEqual(byStatus(clicks), { 202: 1, 200: 19 }); // one click total
  assert.deepEqual(ep.snapshot()[`${HASH}:${DATE}`],
    { served: 20, viewable: 6, clicked: 1 });
});

test("race: buckets and days have independent caps under concurrency", async () => {
  const ep = createImpressionEndpoint();
  const keys = [
    { installDayHash: "bucket-a", localDate: DATE },
    { installDayHash: "bucket-b", localDate: DATE },
    { installDayHash: "bucket-a", localDate: "2026-12-24" },
  ];
  const results = await race(60, (i) =>
    ep.handle(viewable(`imp-${i}`, keys[i % 3])));
  assert.deepEqual(byStatus(results), { 202: 18, 409: 42 }); // 6 per key
  const snap = ep.snapshot();
  for (const k of keys)
    assert.equal(snap[`${k.installDayHash}:${k.localDate}`].viewable, 6);
});

test("race: sub-1000ms viewables racing real ones consume no cap", async () => {
  const ep = createImpressionEndpoint();
  const results = await race(24, (i) => ep.handle(viewable(`imp-${i}`, {
    focusedContinuousMs: i % 2 === 0 ? 999 : 1000,
  })));
  // 12 invalid (422, not recorded), 12 valid -> 6 count, 6 cap-409.
  assert.deepEqual(byStatus(results), { 202: 6, 409: 6, 422: 12 });
  assert.equal(ep.snapshot()[`${HASH}:${DATE}`].viewable, 6);
});

test("race: shared endpoint across handlers holds one cap", async () => {
  const endpoint = createImpressionEndpoint();
  const handlers = [0, 1, 2].map(() =>
    createAdsImpressionHandler({ enabled: true, endpoint }));
  const results = await race(30, (i) =>
    handlers[i % 3]({ body: viewable(`imp-${i}`) }).body);
  assert.deepEqual(byStatus(results), { 202: 6, 409: 24 });
});

test("hazard pinned: separate in-memory stores do NOT share a cap", async () => {
  // Two endpoints = two caps. Host wiring must inject ONE shared
  // endpoint (or D1 counters); per-request/per-instance stores would
  // multiply the cap. This pins the hazard so it cannot regress
  // silently into a claim that in-memory counting is distributed-safe.
  const a = createImpressionEndpoint();
  const b = createImpressionEndpoint();
  const results = await race(20, (i) =>
    (i % 2 === 0 ? a : b).handle(viewable(`imp-${i}`)));
  assert.deepEqual(byStatus(results), { 202: 12, 409: 8 });
});

// --- GET /v1/ads/next is not a reservation --------------------------

test("race: concurrent next decisions at viewable=5 all serve; recording enforces cap", async () => {
  // Test-only approved creative, never shipped (next.test.mjs shape).
  const creatives = [{
    id: "plus", type: "house",
    headline: "Join the Busker Plus waitlist for early access",
    displayDomain: "busker.example",
    destinationUrl: "https://busker.example/plus",
    advertiser: "Busker", status: "approved",
    approvedBy: "test-approver", approvedAt: "2026-12-23T00:00:00Z",
    impressionId: null,
  }, {
    id: "github", type: "house",
    headline: "Star Busker on GitHub",
    displayDomain: "busker.example",
    destinationUrl: "https://busker.example/github",
    advertiser: "Busker", status: "approved",
    approvedBy: "test-approver", approvedAt: "2026-12-23T00:00:00Z",
    impressionId: null,
  }];
  const decisions = await race(10, () => adsNext({
    enabled: true, plan: "guest", turnCount: 4,
    viewableTodayHouseTotal: 5, creatives,
  }));
  // Decision is read-only: no slot is reserved by serving.
  assert.ok(decisions.every((d) => d.ad !== null && d.reason === null));
  // The cap bites at viewable recording: from 5, one counts, rest 409.
  const ep = createImpressionEndpoint({ creatives });
  // Alternate creatives: per-ad cap 3 (Space165) must not bind
  // before the total cap this race pins.
  for (let i = 0; i < 5; i++)
    ep.handle(viewable(`pre-${i}`,
      { creativeId: i % 2 ? "github" : "plus" }));
  const recorded = await race(10, (i) =>
    ep.handle(viewable(`next-${i}`,
      { creativeId: i % 2 ? "github" : "plus" })));
  assert.deepEqual(byStatus(recorded), { 202: 1, 409: 9 });
  // Placeholder launch state under the same race: nothing serves.
  const placeholders = await race(10, () => adsNext({
    enabled: true, plan: "guest", turnCount: 4, viewableTodayHouseTotal: 0,
  }));
  assert.ok(placeholders.every(
    (d) => d.ad === null && d.reason === "no_approved_creative"));
});

// --- D1 counters: single-statement atomicity -------------------------

const MIGRATION = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "migrations",
    "0005_house_ads.sql"),
  "utf8",
);

// D1 shim with seeded scheduling delay BEFORE each statement executes.
// Execution is synchronous/atomic, modelling SQLite/D1 serialising
// writers; the adapter must rely on that, never on read-then-write.
function freshDb(seed = 0xb051ce5) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(MIGRATION);
  const rand = rng(seed);
  const delay = async () => {
    const turns = Math.floor(rand() * 6);
    for (let i = 0; i < turns; i++) await Promise.resolve();
  };
  const db = {
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...args) { params = args; return stmt; },
        async run() {
          await delay();
          const info = sqlite.prepare(sql).run(...params);
          return { success: true, meta: { changes: Number(info.changes) } };
        },
        async first() {
          await delay();
          return sqlite.prepare(sql).get(...params) ?? null;
        },
        async all() {
          await delay();
          return { results: sqlite.prepare(sql).all(...params) };
        },
      };
      return stmt;
    },
  };
  return { sqlite, db };
}

test("d1 race: 50 concurrent viewables, exactly 6 recorded, 44 cap-409", { skip }, async () => {
  for (const seed of [7, 0xb051ce5]) {
    const { sqlite, db } = freshDb(seed);
    const counters = createD1HouseCounters(db);
    const results = await race(50, (i) => counters.recordEvent(
      viewable(`imp-${i}`, { creativeId: CREATIVE_IDS[i % 4] })), seed);
    assert.deepEqual(byStatus(results), { 202: 6, 409: 44 }, `seed ${seed}`);
    for (const r of results) {
      assert.ok(r.counters.viewable <= DAILY_VIEWABLE_CAP);
      if (r.status === 409) assert.deepEqual(r.errors, ["daily_cap_reached"]);
    }
    assert.deepEqual(
      await counters.counters({ installDayHash: HASH, localDate: DATE }),
      { served: 0, viewable: 6, clicked: 0 });
    // Refused viewables are not recorded; exactly 6 event rows exist.
    assert.equal(sqlite.prepare(
      "SELECT COUNT(*) AS n FROM house_impression_events " +
      "WHERE event_type = 'viewable'").get().n, 6);
    assert.equal(sqlite.prepare(
      "SELECT viewable FROM house_daily_counters").get().viewable, 6);
  }
});

test("d1 race: 30 concurrent replays count once; at-cap replays stay 200", { skip }, async () => {
  const { sqlite, db } = freshDb();
  const counters = createD1HouseCounters(db);
  const dupes = await race(30, () => counters.recordEvent(viewable("same")));
  assert.deepEqual(byStatus(dupes), { 202: 1, 200: 29 });
  assert.ok(dupes.filter((r) => r.status === 200)
    .every((r) => r.duplicate === true && r.counted === false));
  // Fill to cap, then race replays against fresh viewables.
  for (let i = 0; i < 5; i++) await counters.recordEvent(viewable(`pre-${i}`));
  const mixed = await race(20, (i) => counters.recordEvent(
    viewable(i < 10 ? "same" : `fresh-${i}`)));
  assert.deepEqual(byStatus(mixed), { 200: 10, 409: 10 });
  assert.equal(sqlite.prepare(
    "SELECT COUNT(*) AS n FROM house_impression_events").get().n, 6);
  assert.equal(
    await counters.viewableTodayHouseTotal(
      { installDayHash: HASH, localDate: DATE }), 6);
});

test("d1 race: two counter adapters over one DB share the cap", { skip }, async () => {
  // Models two Worker isolates / routes hitting the same D1 database:
  // the trigger + PK, not process memory, hold the cap.
  const { db } = freshDb();
  const a = createD1HouseCounters(db);
  const b = createD1HouseCounters(db);
  const results = await race(40, (i) =>
    (i % 2 === 0 ? a : b).recordEvent(viewable(`imp-${i}`)));
  assert.deepEqual(byStatus(results), { 202: 6, 409: 34 });
  assert.deepEqual(
    await a.counters({ installDayHash: HASH, localDate: DATE }),
    { served: 0, viewable: 6, clicked: 0 });
});

test("d1 race: served/clicked and other buckets unaffected by cap race", { skip }, async () => {
  const { db } = freshDb();
  const counters = createD1HouseCounters(db);
  const jobs = [
    ...Array.from({ length: 20 }, (_, i) => () =>
      counters.recordEvent(viewable(`v-${i}`))),
    ...Array.from({ length: 20 }, (_, i) => () =>
      counters.recordEvent(ev({ impressionId: `s-${i}` }))),
    ...Array.from({ length: 20 }, (_, i) => () =>
      counters.recordEvent(viewable(`other-${i}`,
        { installDayHash: "bucket-b" }))),
  ];
  const results = await race(jobs.length, (i) => jobs[i]());
  assert.deepEqual(byStatus(results), { 202: 32, 409: 28 }); // 6+20+6, 14+14
  assert.deepEqual(
    await counters.counters({ installDayHash: HASH, localDate: DATE }),
    { served: 20, viewable: 6, clicked: 0 });
  assert.deepEqual(
    await counters.counters({ installDayHash: "bucket-b", localDate: DATE }),
    { served: 0, viewable: 6, clicked: 0 });
});

test("d1 contract: insert is one atomic statement, no read-then-write", () => {
  // The race safety above rests on this shape: dedupe via ON CONFLICT
  // DO NOTHING (not INSERT OR IGNORE, which would swallow CHECK/FK
  // violations) and the cap trigger inside the same statement.
  assert.match(HOUSE_COUNTER_SQL.insertEvent,
    /^INSERT INTO house_impression_events .* ON CONFLICT \(impression_id, event_type\) DO NOTHING$/);
  assert.ok(!HOUSE_COUNTER_SQL.insertEvent.includes("SELECT"));
  const src = readFileSync(
    new URL("../src/ads/counters.mjs", import.meta.url), "utf8");
  const record = src.slice(src.indexOf("async function recordEvent"));
  assert.ok(record.indexOf("insertEvent") <
    record.indexOf("counters(bucket)"),
  "recordEvent inserts before any counter read");
  for (const needle of ["fetch(", "node:http", "node:net", "WebSocket"])
    assert.ok(!src.includes(needle), needle);
});
