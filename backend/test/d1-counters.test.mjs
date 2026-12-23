// D1 house counters tests (B-021): placeholder-only, serves nothing.
//
// Loads migrations/0005_house_ads.sql verbatim into real SQLite
// (node:sqlite, same engine family as D1) and exercises the counter
// contract the migration enforces in-database:
//   - seeded placeholders pending/.example/not_approved:
//     house_servable_creatives is empty, nothing can serve, and a
//     placeholder cannot be approved by status flip alone;
//   - served/viewable/clicked counted separately by trigger, per
//     (install_day_hash, local_date) bucket and per creative/day;
//   - dedupe by PRIMARY KEY (impression_id, event_type): replay
//     inserts nothing, fires no counter, one click per impression;
//   - viewable requires >=1000ms focus or user action, in SQL;
//   - only viewable consumes the house cap of 6/day/user TOTAL
//     across creatives; the 7th viewable aborts
//     'daily_cap_reached' and is not recorded; duplicate replay at
//     cap is a no-op, not an error; served/clicked never cap;
//   - allowlist columns only: no prompt/code/path/repo/identity
//     column exists to store such data in.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PLACEHOLDER_HOUSE_CREATIVES, DAILY_VIEWABLE_CAP }
  from "../src/ads/house.mjs";

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch { /* older Node: suite skips, see below */ }
const skip = DatabaseSync ? false : "node:sqlite unavailable (Node < 22.5)";

const MIGRATION = readFileSync(
  new URL("../migrations/0005_house_ads.sql", import.meta.url), "utf8");

// Host write path: ON CONFLICT DO NOTHING, not INSERT OR IGNORE —
// OR IGNORE also swallows CHECK/FK violations, masking bad events.
// Counters are the migration's triggers, not app code.
const INSERT_EVENT = `
INSERT INTO house_impression_events
  (impression_id, event_type, creative_id, install_day_hash,
   local_date, focused_continuous_ms, user_action, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (impression_id, event_type) DO NOTHING`;

function freshDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(MIGRATION);
  return db;
}

// Returns "counted" | "duplicate" | "cap_reached", mirroring the
// endpoint's 202 / 200-duplicate / 409 outcomes.
function record(db, { type, impressionId, creativeId = "waitlist",
                      localDate = "2026-12-23", bucket = "bucket-a",
                      focusedMs = 1000, userAction = 0, now = 1 }) {
  try {
    const { changes } = db.prepare(INSERT_EVENT).run(
      impressionId, type, creativeId, bucket, localDate,
      focusedMs, userAction, now);
    return changes === 1 ? "counted" : "duplicate";
  } catch (e) {
    if (/daily_cap_reached/.test(e.message)) return "cap_reached";
    throw e;
  }
}

const counters = (db, bucket = "bucket-a", localDate = "2026-12-23") =>
  db.prepare(`SELECT served, viewable, clicked FROM house_daily_counters
              WHERE install_day_hash = ? AND local_date = ?`)
    .get(bucket, localDate) ?? { served: 0, viewable: 0, clicked: 0 };
const plain = (row) => ({ ...row });

test("migration seeds placeholders only; servable view is empty", { skip }, () => {
  const db = freshDb();
  const rows = db.prepare(
    `SELECT id, headline, status, destination_url, approved_by, approved_at
     FROM house_creatives ORDER BY id`).all();
  assert.equal(rows.length, 4);
  const byId = Object.fromEntries(
    PLACEHOLDER_HOUSE_CREATIVES.map((c) => [c.id, c]));
  for (const r of rows) {
    assert.equal(r.status, "pending");
    assert.equal(r.approved_by, null);
    assert.equal(r.approved_at, null);
    assert.match(r.destination_url, /^https:\/\/busker\.example\//);
    assert.equal(r.headline, byId[r.id].headline); // seed == JS deck
  }
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM house_servable_creatives").get().n, 0);
});

test("placeholder cannot be approved by status flip alone", { skip }, () => {
  const db = freshDb();
  assert.throws(() => db.prepare(
    `UPDATE house_creatives SET status = 'approved',
       approved_by = 'someone', approved_at = 1 WHERE id = 'waitlist'`)
    .run(), /CHECK constraint/);
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM house_servable_creatives").get().n, 0);
});

test("served/viewable/clicked counted separately, bucket + creative", { skip }, () => {
  const db = freshDb();
  for (const type of ["served", "viewable", "clicked"])
    assert.equal(record(db, { type, impressionId: "i1" }), "counted");
  assert.deepEqual(plain(counters(db)), { served: 1, viewable: 1, clicked: 1 });
  assert.deepEqual(plain(db.prepare(
    `SELECT served, viewable, clicked FROM house_daily_creative_stats
     WHERE local_date = '2026-12-23' AND creative_id = 'waitlist'`).get()),
    { served: 1, viewable: 1, clicked: 1 });
});

test("dedupe replay is a no-op, incl. one click per impression", { skip }, () => {
  const db = freshDb();
  record(db, { type: "viewable", impressionId: "i1" });
  record(db, { type: "clicked", impressionId: "i1" });
  assert.equal(record(db, { type: "viewable", impressionId: "i1" }), "duplicate");
  assert.equal(record(db, { type: "clicked", impressionId: "i1" }), "duplicate");
  assert.deepEqual(plain(counters(db)), { served: 0, viewable: 1, clicked: 1 });
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM house_impression_events").get().n, 2);
});

test("viewable requires >=1000ms focus or user action, in SQL", { skip }, () => {
  const db = freshDb();
  assert.throws(() => record(db, {
    type: "viewable", impressionId: "low", focusedMs: 999,
  }), /CHECK constraint/);
  assert.equal(record(db, {
    type: "viewable", impressionId: "edge", focusedMs: 1000,
  }), "counted");
  assert.equal(record(db, {
    type: "viewable", impressionId: "act", focusedMs: 0, userAction: 1,
  }), "counted");
  assert.equal(counters(db).viewable, 2);
});

test("cap 6 viewable/day total across creatives; 7th not recorded", { skip }, () => {
  const db = freshDb();
  const ids = PLACEHOLDER_HOUSE_CREATIVES.map((c) => c.id);
  for (let i = 0; i < DAILY_VIEWABLE_CAP; i++)
    assert.equal(record(db, {
      type: "viewable", impressionId: `i${i}`,
      creativeId: ids[i % ids.length],
    }), "counted", `viewable ${i + 1} of 6`);
  assert.equal(counters(db).viewable, 6);
  assert.equal(record(db, { type: "viewable", impressionId: "i7" }), "cap_reached");
  assert.equal(db.prepare(
    `SELECT COUNT(*) AS n FROM house_impression_events
     WHERE impression_id = 'i7'`).get().n, 0);
  assert.equal(counters(db).viewable, 6);
  // Duplicate replay at cap is a duplicate, not a cap error.
  assert.equal(record(db, { type: "viewable", impressionId: "i0" }), "duplicate");
  // Served/clicked never cap.
  assert.equal(record(db, { type: "served", impressionId: "i7" }), "counted");
  assert.equal(record(db, { type: "clicked", impressionId: "i7" }), "counted");
  assert.deepEqual(plain(counters(db)), { served: 1, viewable: 6, clicked: 1 });
});

test("new day and new bucket each get a fresh cap", { skip }, () => {
  const db = freshDb();
  for (let i = 0; i < 6; i++)
    record(db, { type: "viewable", impressionId: `a${i}` });
  assert.equal(record(db, { type: "viewable", impressionId: "a7" }), "cap_reached");
  assert.equal(record(db, {
    type: "viewable", impressionId: "b1", localDate: "2026-12-24",
  }), "counted");
  assert.equal(record(db, {
    type: "viewable", impressionId: "c1", bucket: "bucket-b",
  }), "counted");
  assert.equal(counters(db).viewable, 6);
  assert.equal(counters(db, "bucket-a", "2026-12-24").viewable, 1);
  assert.equal(counters(db, "bucket-b").viewable, 1);
});

test("constraints fail closed: type, creative, date, headline, domain", { skip }, () => {
  const db = freshDb();
  assert.throws(() => record(db, { type: "hovered", impressionId: "x1" }),
    /CHECK constraint/);
  assert.throws(() => record(db, {
    type: "served", impressionId: "x2", creativeId: "nope",
  }), /FOREIGN KEY constraint/);
  for (const localDate of ["23/12/2026", "2026-02-30"])
    assert.throws(() => record(db, {
      type: "served", impressionId: `x-${localDate}`, localDate,
    }), /CHECK constraint/, localDate);
  const insert = db.prepare(
    `INSERT INTO house_creatives
       (id, headline, display_domain, destination_url, status, approved_by, approved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`);
  assert.throws(() => insert.run(
    "long", "x".repeat(81), "busker.example",
    "https://busker.example/long", "pending", null, null), /CHECK constraint/);
  assert.throws(() => insert.run(
    "http", "ok", "busker.example",
    "http://busker.example/http", "pending", null, null), /CHECK constraint/);
  // Destination must match display domain (exact or subdomain).
  assert.throws(() => insert.run(
    "look", "ok", "busker.example",
    "https://busker.example.evil.test/look", "pending", null, null),
    /CHECK constraint/);
  assert.throws(() => db.prepare(
    `INSERT INTO house_daily_counters (install_day_hash, local_date, viewable)
     VALUES ('b', '2026-12-23', 7)`).run(), /CHECK constraint/);
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM house_impression_events").get().n, 0);
});

test("counters always reconcile with the event log", { skip }, () => {
  const db = freshDb();
  const ids = PLACEHOLDER_HOUSE_CREATIVES.map((c) => c.id);
  for (let i = 0; i < 10; i++) {
    const creativeId = ids[i % ids.length];
    record(db, { type: "served", impressionId: `i${i}`, creativeId });
    record(db, { type: "viewable", impressionId: `i${i}`, creativeId });
    if (i % 3 === 0)
      record(db, { type: "clicked", impressionId: `i${i}`, creativeId });
    record(db, { type: "viewable", impressionId: `i${i}`, creativeId }); // replay
  }
  const c = counters(db);
  for (const { event_type, n } of db.prepare(
    `SELECT event_type, COUNT(*) AS n FROM house_impression_events
     GROUP BY event_type`).all())
    assert.equal(c[event_type], n, event_type);
  assert.equal(c.viewable, 6); // cap held through the whole sequence
  assert.deepEqual(plain(db.prepare(
    `SELECT SUM(served) AS served, SUM(viewable) AS viewable,
            SUM(clicked) AS clicked
     FROM house_daily_creative_stats WHERE local_date = '2026-12-23'`).get()),
    plain(c));
});

test("allowlist columns only: nowhere to store prompt/path/repo data", { skip }, () => {
  const db = freshDb();
  const banned = /prompt|code|path|repo|remote|email|user_id|device/i;
  for (const table of ["house_creatives", "house_impression_events",
                       "house_daily_counters", "house_daily_creative_stats"]) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all()
      .map((r) => r.name);
    assert.ok(cols.length > 0, table);
    for (const col of cols) assert.doesNotMatch(col, banned, `${table}.${col}`);
  }
});

test("bucket counter lookup uses an index, not a scan", { skip }, () => {
  const db = freshDb();
  const plan = db.prepare(
    `EXPLAIN QUERY PLAN SELECT viewable FROM house_daily_counters
     WHERE install_day_hash = ? AND local_date = ?`)
    .all("bucket-a", "2026-12-23").map((r) => r.detail).join(" ");
  assert.match(plan, /SEARCH/);
  assert.doesNotMatch(plan, /SCAN house_daily_counters(?! USING)/);
});
