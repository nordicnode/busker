// D1 house schema migration + counters tests.
// Applies backend/migrations/0004_house_ads.sql to an in-memory
// SQLite database (node:sqlite, Node >=22.5) behind a minimal D1
// binding shim (prepare/bind/run/first/all), then exercises the SQL
// guarantees and createD1HouseCounters. Skips cleanly where
// node:sqlite is unavailable; the migration SQL is the deliverable.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { createD1HouseCounters } from "../src/ads/counters.mjs";
import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/ads/house.mjs";

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch {
  DatabaseSync = null;
}

const MIGRATION = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "migrations",
    "0004_house_ads.sql"),
  "utf8",
);

function freshDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(MIGRATION);
  // Minimal D1 binding shim over node:sqlite.
  const db = {
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...args) { params = args; return stmt; },
        async run() {
          const info = sqlite.prepare(sql).run(...params);
          return { success: true, meta: { changes: Number(info.changes) } };
        },
        async first() {
          return sqlite.prepare(sql).get(...params) ?? null;
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...params) };
        },
      };
      return stmt;
    },
  };
  return { sqlite, db };
}

const skip = DatabaseSync ? false : "node:sqlite unavailable";
const DATE = "2026-12-23";
const HASH = "install-day-hash-1";
const ev = (over = {}) => ({
  type: "served",
  impressionId: "imp-1",
  creativeId: "waitlist",
  localDate: DATE,
  installDayHash: HASH,
  ...over,
});
const viewable = (id, over = {}) =>
  ev({ type: "viewable", impressionId: id, focusedContinuousMs: 1000, ...over });

test("migration seeds 4 pending placeholders; servable view empty", { skip }, async () => {
  const { sqlite, db } = freshDb();
  const rows = sqlite.prepare(
    "SELECT id, status, destination_url, approved_by, approved_at " +
    "FROM house_creatives ORDER BY id").all();
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.id).sort(),
    PLACEHOLDER_HOUSE_CREATIVES.map((c) => c.id).sort());
  for (const row of rows) {
    assert.equal(row.status, "pending");
    assert.match(row.destination_url, /^https:\/\/busker\.example\//);
    assert.equal(row.approved_by, null);
    assert.equal(row.approved_at, null);
  }
  // Seeded headlines match the JS placeholders exactly.
  const headlines = Object.fromEntries(sqlite.prepare(
    "SELECT id, headline FROM house_creatives").all()
    .map((r) => [r.id, r.headline]));
  for (const c of PLACEHOLDER_HOUSE_CREATIVES)
    assert.equal(headlines[c.id], c.headline);

  const counters = createD1HouseCounters(db);
  assert.deepEqual(await counters.servableCreatives(), []); // nothing serves
  assert.deepEqual(
    await counters.counters({ installDayHash: HASH, localDate: DATE }),
    { served: 0, viewable: 0, clicked: 0 });
});

test("SQL forbids approving placeholders / unapproved shapes", { skip }, () => {
  const { sqlite } = freshDb();
  const insert = (vals) => () => sqlite.prepare(
    "INSERT INTO house_creatives (id, headline, display_domain, " +
    "destination_url, advertiser, status, approved_by, approved_at) " +
    "VALUES (?, ?, ?, ?, 'Busker', ?, ?, ?)").run(...vals);
  // .example cannot be approved even with approver+timestamp.
  assert.throws(insert(["x1", "Hi", "busker.example",
    "https://busker.example/x", "approved", "mikey", 1]), /CHECK/);
  // Approved without approver/timestamp.
  assert.throws(insert(["x2", "Hi", "busker.dev",
    "https://busker.dev/x", "approved", null, null]), /CHECK/);
  // http destination, domain mismatch, 81-char headline.
  assert.throws(insert(["x3", "Hi", "busker.dev",
    "http://busker.dev/x", "pending", null, null]), /CHECK/);
  assert.throws(insert(["x4", "Hi", "busker.dev",
    "https://evil.example.net/x", "pending", null, null]), /CHECK/);
  assert.throws(insert(["x5", "a".repeat(81), "busker.dev",
    "https://busker.dev/x", "pending", null, null]), /CHECK/);
  // A real approved creative is accepted and becomes servable.
  insert(["real", "Real house headline", "busker.dev",
    "https://busker.dev/waitlist", "approved", "mikey", 1766534400000])();
  const servable = sqlite.prepare(
    "SELECT id FROM house_servable_creatives").all();
  assert.deepEqual(servable.map((r) => r.id), ["real"]);
});

test("counters: separate counts, dedupe, click-once", { skip }, async () => {
  const { db } = freshDb();
  const counters = createD1HouseCounters(db);
  assert.deepEqual(await counters.recordEvent(ev()),
    { status: 202, counted: true, counters: { served: 1, viewable: 0, clicked: 0 } });
  assert.deepEqual(await counters.recordEvent(viewable("imp-1")),
    { status: 202, counted: true, counters: { served: 1, viewable: 1, clicked: 0 } });
  const click = ev({ type: "clicked" });
  assert.equal((await counters.recordEvent(click)).status, 202);
  // Replays are 200 no-ops; counters never double-count.
  for (const replay of [ev(), viewable("imp-1"), click]) {
    const res = await counters.recordEvent(replay);
    assert.equal(res.status, 200);
    assert.equal(res.duplicate, true);
    assert.deepEqual(res.counters, { served: 1, viewable: 1, clicked: 1 });
  }
  assert.deepEqual(await counters.creativeStats({ localDate: DATE }),
    [{ creativeId: "waitlist", served: 1, viewable: 1, clicked: 1 }]);
});

test("cap 6 viewable/day/user total across creatives; 7th 409", { skip }, async () => {
  const { sqlite, db } = freshDb();
  const counters = createD1HouseCounters(db);
  const ids = ["waitlist", "github", "plus", "sponsor"];
  for (let i = 1; i <= 6; i++) {
    const res = await counters.recordEvent(
      viewable(`imp-${i}`, { creativeId: ids[i % 4] }));
    assert.equal(res.status, 202, `viewable ${i}`);
    assert.equal(res.counters.viewable, i);
  }
  // 7th viewable (any creative) refused, not recorded.
  const seventh = await counters.recordEvent(viewable("imp-7"));
  assert.equal(seventh.status, 409);
  assert.deepEqual(seventh.errors, ["daily_cap_reached"]);
  assert.equal(seventh.counters.viewable, 6);
  assert.equal(sqlite.prepare(
    "SELECT COUNT(*) AS n FROM house_impression_events " +
    "WHERE impression_id = 'imp-7'").get().n, 0);
  // Duplicate at cap is a no-op, not an error (adapter + raw SQL).
  assert.equal((await counters.recordEvent(viewable("imp-1"))).status, 200);
  sqlite.prepare(
    "INSERT OR IGNORE INTO house_impression_events VALUES " +
    "('imp-1', 'viewable', 'waitlist', ?, ?, 1000, 0, 0)").run(HASH, DATE);
  // Served/clicked never cap; new day / new bucket reset.
  assert.equal((await counters.recordEvent(ev({ impressionId: "imp-8" }))).status, 202);
  assert.equal((await counters.recordEvent(
    viewable("imp-9", { localDate: "2026-12-24" }))).status, 202);
  assert.equal((await counters.recordEvent(
    viewable("imp-10", { installDayHash: "other-hash" }))).status, 202);
  assert.equal(await counters.viewableTodayHouseTotal(
    { installDayHash: HASH, localDate: DATE }), 6);
});

test("viewable gate: 999ms rejected, 1000ms / user action counts", { skip }, async () => {
  const { sqlite, db } = freshDb();
  const counters = createD1HouseCounters(db);
  const below = await counters.recordEvent(
    viewable("imp-1", { focusedContinuousMs: 999 }));
  assert.equal(below.status, 422);
  assert.deepEqual(below.errors, ["viewable_below_1000ms"]);
  // SQL CHECK is the backstop even bypassing the adapter.
  assert.throws(() => sqlite.prepare(
    "INSERT INTO house_impression_events VALUES " +
    "('imp-x', 'viewable', 'waitlist', ?, ?, 999, 0, 0)").run(HASH, DATE),
  /CHECK/);
  assert.equal((await counters.recordEvent(
    viewable("imp-1", { focusedContinuousMs: 0, userAction: true }))).status, 202);
});

test("invalid events 422, allowlist drops prompt/path/identity", { skip }, async () => {
  const { sqlite, db } = freshDb();
  const counters = createD1HouseCounters(db);
  for (const bad of [
    ev({ type: "hover" }),
    ev({ impressionId: "a;b" }),
    ev({ creativeId: "nope" }),
    ev({ localDate: "2026-02-30" }),
    ev({ installDayHash: "" }),
    null,
    "served",
  ]) {
    assert.equal((await counters.recordEvent(bad)).status, 422);
  }
  const res = await counters.recordEvent(ev({
    prompt: "secret prompt", path: "/home/mikey/repo", repo: "x/y",
    email: "a@b.c", enabled: true,
  }));
  assert.equal(res.status, 202);
  const cols = sqlite.prepare(
    "SELECT * FROM house_impression_events").all();
  assert.equal(cols.length, 1);
  assert.deepEqual(Object.keys(cols[0]).sort(), [
    "created_at", "creative_id", "event_type", "focused_continuous_ms",
    "impression_id", "install_day_hash", "local_date", "user_action",
  ]);
  assert.ok(!JSON.stringify(cols).includes("secret"));
});

test("counter read failure fails closed at cap", { skip }, async () => {
  const broken = { prepare() { throw new Error("d1 unavailable"); } };
  const counters = createD1HouseCounters(broken);
  assert.equal(await counters.viewableTodayHouseTotal(
    { installDayHash: HASH, localDate: DATE }), 6);
  assert.throws(() => createD1HouseCounters(null), /D1 binding/);
});
