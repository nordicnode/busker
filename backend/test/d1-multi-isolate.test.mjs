// D1 multi-isolate harness (B-021, house-only launch).
//
// Adapted selective from nordicnode009@gmail.com Space107
// backend/test/d1-multi.test.mjs (21,404 B, sha256 6b9182cd…) and
// backend/test/d1-multi-isolate.test.mjs (19,323 B, sha256
// 5fea660b…): migration paths renumbered to main (0005 + 0012),
// receipt-stub describes dropped (receipt.mjs is not on main; the
// D1 redemption store is exercised directly instead). Applies
// migrations 0005 + 0012 verbatim to real SQLite (node:sqlite)
// behind per-isolate D1 binding shims over ONE database, modelling
// several Worker isolates sharing D1:
//   - one cap 6 viewable/day/user TOTAL across isolates and handler
//     sets; dedupe is global, not per-isolate;
//   - 0012 guards hold in SQL even for direct writes bypassing app
//     code: wildcard/reserved/userinfo/mimicry creatives cannot be
//     approved or serve, pre-0012 bad approvals are paused by the
//     migration, events/redemptions are append-only, counters are
//     monotonic and reconciled with the event log;
//   - counters run in one first-primary D1 session per operation,
//     so read-back is sequentially consistent and cap/servable
//     reads never come from a lagging replica;
//   - placeholder creatives serve nothing, revenue/credit zero.
// Serving stays disabled in code; the approved fixture is test-only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  createD1HouseCounters,
  createD1ReceiptRedemptions,
  isD1HouseCounters,
  isD1ReceiptRedemptions,
} from "../src/ads/counters.mjs";
import {
  createSharedAdsHandlers,
  createSharedHouseStore,
} from "../src/ads/shared-store.mjs";
import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/ads/house.mjs";

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch { /* older Node: suite skips */ }
const skip = DatabaseSync ? false : "node:sqlite unavailable (Node < 22.5)";

const MIGRATION_1 = readFileSync(
  new URL("../migrations/0005_house_ads.sql", import.meta.url), "utf8");
const MIGRATION_2 = readFileSync(
  new URL("../migrations/0012_house_ads_multi_isolate.sql",
    import.meta.url), "utf8");

const DATE = "2026-12-23";
const BUCKET = { installDayHash: "bucket-a", localDate: DATE };

// Test-only approved house creative (shared-store shape).
const APPROVED = [{
  id: "plus", type: "house",
  headline: "Join the Busker Plus waitlist for early access",
  displayDomain: "busker.dev",
  destinationUrl: "https://busker.dev/plus",
  advertiser: "Busker", status: "approved",
  approvedBy: "test-approver", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
}];

// One isolate's D1 binding over the shared SQLite database.
// Records session constraints; optional seeded delay before each
// statement models cross-isolate scheduling (execution itself is
// atomic, as in SQLite/D1 writer serialisation).
function binding(sqlite, { delay = null, sessions = null, fail = false } = {}) {
  const prepare = (sql) => {
    let params = [];
    const stmt = {
      sql, get params() { return params; },
      bind(...args) { params = args; return stmt; },
      async run() {
        if (delay) await delay();
        if (fail) throw new Error("d1 unavailable SECRET_MARKER");
        const info = sqlite.prepare(sql).run(...params);
        return { success: true, meta: { changes: Number(info.changes) } };
      },
      async first() {
        if (delay) await delay();
        if (fail) throw new Error("d1 unavailable SECRET_MARKER");
        return sqlite.prepare(sql).get(...params) ?? null;
      },
      async all() {
        if (delay) await delay();
        if (fail) throw new Error("d1 unavailable SECRET_MARKER");
        return { results: sqlite.prepare(sql).all(...params) };
      },
    };
    return stmt;
  };
  // D1 batch(): statements execute as one transaction -- delay
  // before the batch, never between its statements.
  const batch = async (stmts) => {
    if (delay) await delay();
    if (fail) throw new Error("d1 unavailable SECRET_MARKER");
    return stmts.map((stmt) => {
      if (/^\s*SELECT/i.test(stmt.sql))
        return { success: true, results: sqlite.prepare(stmt.sql).all(...stmt.params) };
      const info = sqlite.prepare(stmt.sql).run(...stmt.params);
      return { success: true, meta: { changes: Number(info.changes) }, results: [] };
    });
  };
  return {
    prepare,
    batch,
    withSession(constraint) {
      sessions?.push(constraint);
      return { prepare, batch, getBookmark: () => "bookmark-1" };
    },
  };
}

function freshDb({ migrate2 = true } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec(MIGRATION_1);
  if (migrate2) sqlite.exec(MIGRATION_2);
  return sqlite;
}

const viewable = (id, over = {}) => ({
  type: "viewable", impressionId: id, creativeId: "plus",
  localDate: DATE, installDayHash: "bucket-a",
  focusedContinuousMs: 1000, ...over,
});
const byStatus = (results) => {
  const counts = {};
  for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
  return counts;
};
// Deterministic interleaving delay (mulberry32, fixed seed).
function seededDelay(seed = 0xB051CE5) {
  let a = seed >>> 0;
  return () => new Promise((resolve) => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    globalThis.setTimeout(resolve, ((t ^ (t >>> 14)) >>> 0) % 3);
  });
}

function handlersFor(sqlite, { delay = null, creatives = APPROVED, fail = false } = {}) {
  const counters = createD1HouseCounters(
    binding(sqlite, { delay, fail }), { creatives });
  const store = createSharedHouseStore({ counters, creatives });
  return {
    counters, store,
    handlers: createSharedAdsHandlers({
      store, enabled: true, instances: 8, deployment: "multi",
    }),
  };
}

test("migration 0012 pauses pre-existing wildcard/reserved approvals", { skip }, () => {
  const sqlite = freshDb({ migrate2: false });
  const ins = sqlite.prepare(
    `INSERT INTO house_creatives
       (id, headline, display_domain, destination_url, status,
        approved_by, approved_at)
     VALUES (?, ?, ?, ?, 'approved', 'someone', 1)`);
  // All three were approvable + servable under 0005 alone.
  ins.run("wild", "Hi", "%", "https://evil.test/x");
  ins.run("reserved", "Hi", "busker.test", "https://busker.test/x");
  ins.run("mimic", "Error: do the thing", "busker.dev",
    "https://busker.dev/x");
  ins.run("real", "Real house headline", "busker.dev",
    "https://busker.dev/waitlist");
  assert.equal(sqlite.prepare(
    "SELECT COUNT(*) AS n FROM house_servable_creatives").get().n, 4);

  sqlite.exec(MIGRATION_2);
  const status = Object.fromEntries(sqlite.prepare(
    "SELECT id, status FROM house_creatives").all()
    .map((r) => [r.id, r.status]));
  assert.equal(status.wild, "paused");
  assert.equal(status.reserved, "paused");
  assert.equal(status.mimic, "paused");
  assert.equal(status.real, "approved");
  assert.deepEqual(sqlite.prepare(
    "SELECT id FROM house_servable_creatives").all().map((r) => r.id),
    ["real"]);
  // Placeholders untouched: still pending, still serve nothing.
  assert.equal(sqlite.prepare(
    `SELECT COUNT(*) AS n FROM house_creatives
     WHERE status = 'pending' AND display_domain = 'busker.example'`)
    .get().n, 4);
});

test("creative guards: wildcard/reserved/userinfo/mimicry abort in SQL", { skip }, () => {
  const sqlite = freshDb();
  const ins = sqlite.prepare(
    `INSERT INTO house_creatives
       (id, headline, display_domain, destination_url, status,
        approved_by, approved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const bad = [
    ["w1", "Hi", "%", "https://evil.test/x", "approved", "mikey", 1],
    ["w2", "Hi", "busker_dev", "https://buskerXdev/x", "approved", "mikey", 1],
    ["w3", "Hi", "BUSKER.DEV", "https://BUSKER.DEV/x", "approved", "mikey", 1],
    ["w4", "Hi", "busker.test", "https://busker.test/x", "approved", "mikey", 1],
    ["w5", "Hi", "busker.internal", "https://busker.internal/x", "approved", "mikey", 1],
    ["w6", "Hi", "example.com", "https://example.com/x", "approved", "mikey", 1],
    ["w7", "Hi", "busker.dev", "https://evil@busker.dev/x", "approved", "mikey", 1],
    ["w8", "Error: nope", "busker.dev", "https://busker.dev/x", "approved", "mikey", 1],
    ["w9", "Hi", "busker.dev", "https://busker.dev/x", "approved", "  ", 1],
    ["w10", "Hi", "busker.dev", "https://busker.dev/x", "approved", "mikey", 0],
    ["w11", "Hi", "busker.dev", "https://busker.dev/x", "approved", "mikey", -5],
  ];
  for (const row of bad)
    assert.throws(() => ins.run(...row), /creative_invalid/, row[0]);
  // Placeholder flip still refused; servable view stays empty.
  assert.throws(() => sqlite.prepare(
    `UPDATE house_creatives SET status = 'approved',
       approved_by = 'someone', approved_at = 1 WHERE id = 'waitlist'`)
    .run(), /creative_invalid/);
  assert.equal(sqlite.prepare(
    "SELECT COUNT(*) AS n FROM house_servable_creatives").get().n, 0);
  // A real approved creative passes and serves; a silent content
  // swap under the old approval aborts, re-approval succeeds.
  ins.run("real", "Real house headline", "busker.dev",
    "https://busker.dev/waitlist", "approved", "mikey", 100);
  assert.throws(() => sqlite.prepare(
    `UPDATE house_creatives
     SET destination_url = 'https://busker.dev/other' WHERE id = 'real'`)
    .run(), /creative_invalid/);
  sqlite.prepare(
    `UPDATE house_creatives SET destination_url = 'https://busker.dev/other',
       approved_by = 'mikey', approved_at = 101 WHERE id = 'real'`).run();
  assert.deepEqual(sqlite.prepare(
    "SELECT destination_url FROM house_servable_creatives").all()
    .map((r) => r.destination_url), ["https://busker.dev/other"]);
});

test("append-only + reconciled counters: cap cannot be reset in SQL", { skip }, async () => {
  const sqlite = freshDb();
  const counters = createD1HouseCounters(binding(sqlite));
  for (let i = 1; i <= 6; i++)
    assert.equal((await counters.recordEvent(
      viewable(`imp-${i}`, { creativeId: "waitlist" }))).status, 202);
  assert.equal((await counters.recordEvent(
    viewable("imp-7", { creativeId: "waitlist" }))).status, 409);

  // Direct writes from a buggy/old isolate cannot move anything.
  for (const sql of [
    "UPDATE house_daily_counters SET viewable = 0",
    "UPDATE house_daily_counters SET viewable = 7",
    "UPDATE house_daily_counters SET served = 99",
    "DELETE FROM house_daily_counters",
    "DELETE FROM house_impression_events",
    "UPDATE house_impression_events SET event_type = 'served'",
    "UPDATE house_daily_creative_stats SET viewable = 0",
    "DELETE FROM house_daily_creative_stats",
    "UPDATE house_schema_meta SET house_daily_viewable_cap = 99",
    "DELETE FROM house_schema_meta",
    "DELETE FROM house_creatives WHERE id = 'waitlist'",
  ]) assert.throws(() => sqlite.exec(sql), /append_only|unreconciled|immutable|referenced|CHECK/, sql);
  assert.throws(() => sqlite.prepare(
    `INSERT INTO house_daily_counters
       (install_day_hash, local_date, served, viewable, clicked)
     VALUES ('other', ?, 0, 6, 0)`).run(DATE), /unreconciled/);
  assert.throws(() => sqlite.prepare(
    `INSERT INTO house_schema_meta VALUES (1, 2, 6)`).run(),
    /UNIQUE|CHECK/);
  assert.deepEqual(await counters.counters(BUCKET),
    { served: 0, viewable: 6, clicked: 0 });

  // Unknown creative aborts even with foreign_keys off.
  sqlite.exec("PRAGMA foreign_keys = OFF");
  assert.throws(() => sqlite.prepare(
    `INSERT INTO house_impression_events VALUES
     ('x1', 'served', 'nope', 'bucket-a', ?, 0, 0, 0)`).run(DATE),
    /event_invalid/);
});

test("schemaInfo: ready only after 0012; brands distinguish adapters", { skip }, async () => {
  const before = createD1HouseCounters(binding(freshDb({ migrate2: false })));
  assert.deepEqual(await before.schemaInfo(), {
    schemaVersion: null, houseDailyViewableCap: null,
    multiIsolateReady: false,
  });
  const sqlite = freshDb();
  const counters = createD1HouseCounters(binding(sqlite));
  assert.deepEqual(await counters.schemaInfo(), {
    schemaVersion: 2, houseDailyViewableCap: 6, multiIsolateReady: true,
  });
  assert.equal(isD1HouseCounters(counters), true);
  assert.equal(isD1HouseCounters({ recordEvent() {}, counters() {} }), false);
  const receipts = createD1ReceiptRedemptions(binding(sqlite));
  assert.equal(isD1ReceiptRedemptions(receipts), true);
  assert.equal(isD1ReceiptRedemptions(counters), false);
  assert.deepEqual(await counters.servableCreatives(), []); // placeholders
});

test("multi-isolate: one cap across handler sets over one D1", { skip }, async () => {
  const sqlite = freshDb();
  const delay = seededDelay();
  const isolates = [0, 1, 2].map(() => handlersFor(sqlite, { delay }));
  for (const iso of isolates) {
    assert.equal(iso.store.backend, "d1");
    assert.equal(iso.store.distributed, true);
    assert.equal(iso.handlers.ok, true);
  }
  const results = await Promise.all(Array.from({ length: 40 }, (_, i) =>
    isolates[i % 3].handlers.impression({ body: viewable(`v-${i}`) })));
  assert.deepEqual(byStatus(results.map((r) => r.body)),
    { 202: 6, 409: 34 });
  // Counted responses report viewable 1..6 exactly once each
  // (insert + read-back in one atomic batch, no double-report).
  assert.deepEqual(results.filter((r) => r.body.counted)
    .map((r) => r.body.counters.viewable).sort(), [1, 2, 3, 4, 5, 6]);
  for (const iso of isolates) {
    const next = await iso.handlers.next({
      plan: "guest", turnCount: 4, ...BUCKET,
    });
    assert.equal(next.body.ad, null);
    assert.equal(next.body.reason, "daily_cap_reached");
    const usage = await iso.handlers.usage({
      plan: "guest", turnCount: 4, ...BUCKET,
    });
    assert.deepEqual(usage.body.today,
      { served: 0, viewable: 6, clicked: 0 });
    assert.equal(usage.body.revenue.amount, 0);
  }
  // Replay of a counted impression on another isolate: duplicate.
  const countedId = results.findIndex((r) => r.body.counted);
  const replay = await isolates[1].handlers.impression({
    body: viewable(`v-${countedId}`),
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.duplicate, true);
  // Fresh isolate joining after cap is capped immediately.
  const cold = handlersFor(sqlite);
  assert.equal((await cold.handlers.next({
    plan: "guest", turnCount: 4, ...BUCKET,
  })).body.reason, "daily_cap_reached");
  assert.equal((await cold.handlers.impression(
    { body: viewable("cold-7th") })).status, 409);
});

test("placeholder launch: servable 0 on every isolate", { skip }, async () => {
  const sqlite = freshDb();
  const isolates = [0, 1].map(() =>
    handlersFor(sqlite, { creatives: PLACEHOLDER_HOUSE_CREATIVES }));
  for (const iso of isolates) {
    assert.deepEqual(await iso.counters.servableCreatives(), []);
    const decision = await iso.handlers.next({
      plan: "guest", turnCount: 4, ...BUCKET,
    });
    assert.equal(decision.body.ad, null);
    assert.equal(decision.body.reason, "no_approved_creative");
    const usage = await iso.handlers.usage({
      plan: "guest", turnCount: 4, ...BUCKET,
    });
    assert.equal(usage.body.creatives.servable, 0);
    assert.equal(usage.body.revenue.amount, 0);
  }
});

test("one broken isolate fails closed; retry elsewhere counts once", { skip }, async () => {
  const sqlite = freshDb();
  const healthy = handlersFor(sqlite);
  const broken = handlersFor(sqlite, { fail: true });
  const counted = await broken.handlers.impression(
    { body: viewable("retry-1") });
  assert.equal(counted.status, 503);
  assert.equal(counted.body.counted, false);
  assert.deepEqual(counted.body.errors, ["shared_store_unavailable"]);
  assert.ok(!JSON.stringify(counted).includes("SECRET_MARKER"));
  assert.equal((await broken.handlers.next({
    plan: "guest", turnCount: 4, ...BUCKET,
  })).body.reason, "daily_cap_reached");
  assert.deepEqual(await healthy.store.counters(BUCKET),
    { served: 0, viewable: 0, clicked: 0 });
  assert.equal((await healthy.handlers.impression(
    { body: viewable("retry-1") })).status, 202);
  assert.equal((await healthy.handlers.impression(
    { body: viewable("retry-1") })).status, 200);
  assert.deepEqual(await healthy.store.counters(BUCKET),
    { served: 0, viewable: 1, clicked: 0 });
});

test("hazard pinned: separate databases do NOT share a cap", { skip }, async () => {
  // Two databases = two caps. The descriptor reports
  // distributed:true for both and cannot detect the miswiring;
  // every isolate's binding must point at the SAME D1 database.
  const a = handlersFor(freshDb());
  const b = handlersFor(freshDb());
  assert.equal(a.store.distributed, true);
  assert.equal(b.store.distributed, true);
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    (i % 2 === 0 ? a : b).handlers.impression(
      { body: viewable(`v-${i}`) })));
  assert.deepEqual(byStatus(results), { 202: 12, 409: 8 });
});

test("lower cap config with D1 backend throws at wiring", { skip }, () => {
  const sqlite = freshDb();
  const { counters } = handlersFor(sqlite);
  for (const cap of [0, 3, 5])
    assert.throws(
      () => createSharedHouseStore({ counters, creatives: APPROVED, cap }),
      /cap with D1 backend must be 6/, `cap ${cap}`);
  for (const cap of [6, 100, "6", NaN, undefined])
    assert.equal(createSharedHouseStore(
      { counters, creatives: APPROVED, cap }).cap, 6, `cap ${cap}`);
  // A lower cap remains available on the memory backend.
  assert.equal(createSharedHouseStore({ cap: 3 }).cap, 3);
});

test("sessions: first-primary per operation, stale replica never read", { skip }, async () => {
  const sqlite = freshDb();
  const sessions = [];
  const counters = createD1HouseCounters(
    binding(sqlite, { sessions }), { creatives: APPROVED });
  await counters.recordEvent(viewable("v-1"));
  await counters.counters(BUCKET);
  await counters.viewableTodayHouseTotal(BUCKET);
  await counters.servableCreatives();
  await counters.schemaInfo();
  assert.ok(sessions.length >= 5);
  assert.ok(sessions.every((c) => c === "first-primary"));

  // Binding whose bare prepare() reads a stale empty replica;
  // withSession reaches the primary. Cap reads must use the session.
  const stale = freshDb();
  const lagging = {
    prepare: binding(stale).prepare,
    withSession: () => binding(sqlite),
  };
  const lagCounters = createD1HouseCounters(lagging, { creatives: APPROVED });
  assert.equal(await lagCounters.viewableTodayHouseTotal(BUCKET), 1);
  // Junk session is a loud wiring error, not a silent downgrade.
  const junk = createD1HouseCounters(
    { prepare: binding(sqlite).prepare, withSession: () => ({}) });
  await assert.rejects(() => junk.counters(BUCKET), /invalid session/);
});

test("receipt redemptions: dedupe + cap global across isolates, value 0", { skip }, async () => {
  const sqlite = freshDb();
  const delay = seededDelay(7);
  const stores = [0, 1, 2].map(() => createD1ReceiptRedemptions(
    binding(sqlite, { delay }), { creatives: APPROVED }));
  const redemption = (id, over = {}) => ({
    impressionId: id, event: "viewable", creativeId: "plus",
    bucketHash: "bucket-hash", localDate: DATE,
    issuedAt: 1000, expiresAt: 1150, redeemedAt: 1002, ...over,
  });
  // Same impression redeemed on every isolate counts once.
  const replays = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    stores[i % 3].recordRedemption(redemption("imp-shared"))));
  assert.deepEqual(byStatus(replays), { 202: 1, 200: 19 });
  assert.ok(replays.every((r) => r.value === 0 && r.credit === 0));
  // Distinct impressions race for the remaining 5 slots.
  const raced = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    stores[i % 3].recordRedemption(redemption(`imp-${i}`))));
  assert.deepEqual(byStatus(raced), { 202: 5, 409: 15 });
  assert.ok(raced.filter((r) => r.status === 409)
    .every((r) => r.errors.includes("daily_cap_reached")));
  // Clicked dedupes globally and never caps; value/credit pinned 0.
  const click = await stores[1].recordRedemption(
    redemption("imp-shared", { event: "clicked", redeemedAt: 1004 }));
  assert.equal(click.status, 202);
  assert.deepEqual(click.counters, { viewable: 6, clicked: 1 });
  assert.equal((await stores[2].recordRedemption(
    redemption("imp-shared", { event: "clicked", redeemedAt: 1005 })))
    .duplicate, true);
  assert.throws(() => sqlite.exec(
    "UPDATE house_receipt_redemptions SET value_minor = 100"),
    /append_only/);
  assert.throws(() => sqlite.exec(
    "DELETE FROM house_receipt_redemptions"), /append_only/);
  assert.throws(() => sqlite.exec(
    "UPDATE house_receipt_daily_counters SET viewable = 0"),
    /unreconciled/);
  assert.equal(sqlite.prepare(
    `SELECT SUM(value_minor) + SUM(credit_minor) AS n
     FROM house_receipt_redemptions`).get().n, 0);
  // Invalid redemption input fails closed, records nothing.
  const bad = await stores[0].recordRedemption(
    redemption("imp-bad", { expiresAt: 9999 }));
  assert.equal(bad.status, 422);
  assert.equal(bad.counted, false);
  const unknown = await stores[0].recordRedemption(
    redemption("imp-bad2", { creativeId: "nope" }));
  assert.equal(unknown.status, 422);
});

test("source scan: no network/clock/env in counters/shared-store", () => {
  for (const file of ["counters.mjs", "shared-store.mjs"]) {
    const src = readFileSync(
      new URL(`../src/ads/${file}`, import.meta.url), "utf8");
    for (const needle of ["fetch(", "node:http", "node:net", "WebSocket",
        "Date.now", "Math.random", "process.env"])
      assert.ok(!src.includes(needle), `${file} ${needle}`);
  }
});
