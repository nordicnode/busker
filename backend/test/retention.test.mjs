// Ads retention/purge plan: dry-run only, no deletions ever.
// Adapted from nordicnode009@gmail.com Space130
// backend/test/retention.test.mjs (7,621 B, sha256 8d00d1ec…):
// inventory assertion scoped to the ads tables main's
// migrations create (house_* + ads_rate_limit_events +
// ads_abuse_*), and the real-schema dry-run applies main's
// full migration set.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  RETENTION_TABLES, DEFAULT_RETENTION_POLICY, planRetentionPurge,
  dryRunRetentionCounts, executeRetentionPurge,
} from "../src/ads/retention.mjs";

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0); // 2026-12-23
const DAY = 86_400_000;

describe("plan shape", () => {
  test("dry-run, never executable, nothing eligible, revenue zero", () => {
    const p = planRetentionPurge({ nowMs: NOW });
    assert.equal(p.ok, true);
    assert.equal(p.dryRun, true);
    assert.equal(p.executable, false);
    assert.equal(p.reason, "retention_dry_run_only");
    assert.equal(p.servable, 0);
    assert.equal(p.revenue.amount, 0);
    assert.equal(p.policy.provisional, true);
    for (const t of p.tables) assert.equal(t.eligible, false, t.table);
    assert.ok(p.preconditions.includes("mikey_deletion_decision_recorded"));
    assert.ok(p.preconditions.includes("daily_counters_reconciled_for_every_purged_day"));
  });

  test("cutoffs keep a full horizon; aggregates outlive events", () => {
    const p = planRetentionPurge({ nowMs: NOW });
    const by = Object.fromEntries(p.tables.map((t) => [t.table, t]));
    // 90 days before 2026-12-23 = 2026-09-24; rows before that only.
    assert.equal(by.house_impression_events.cutoff, "2026-09-24");
    assert.equal(by.house_receipt_redemptions.cutoff, "2026-09-24");
    assert.ok(by.house_daily_counters.cutoff < by.house_impression_events.cutoff);
    assert.equal(by.ads_rate_limit_events.cutoff, NOW - DAY);
    assert.equal(by.house_creatives.cutoff, null);
    assert.equal(by.house_schema_meta.note, "never_purged");
    assert.equal(by.house_impression_events.note,
      "requires_future_migration_and_mikey_decision");
    assert.equal(by.ads_rate_limit_events.note, "pruned_by_owning_module");
    assert.equal(by.ads_abuse_impressions.dateColumn, "last_at_ms");
    assert.equal(by.ads_abuse_events.note, "pruned_by_owning_module");
  });

  test("inventory covers every ads table the migrations create", () => {
    const dir = new URL("../migrations/", import.meta.url);
    const created = new Set();
    for (const f of readdirSync(dir)) {
      const sql = readFileSync(new URL(f, dir), "utf8");
      for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(house_\w+|ads_\w+)/g))
        created.add(m[1]);
    }
    const inventoried = new Set(RETENTION_TABLES.map((t) => t.table));
    assert.deepEqual([...created].sort(), [...inventoried].sort());
  });

  test("legal hold blocks the verdict, still dry-run", () => {
    const p = planRetentionPurge({ nowMs: NOW, legalHold: true });
    assert.equal(p.ok, true);
    assert.equal(p.reason, "retention_legal_hold");
    assert.equal(p.executable, false);
  });

  test("junk input fails closed with no tables/cutoffs", () => {
    for (const bad of [
      {}, { nowMs: NaN }, { nowMs: "2026-12-23" }, { nowMs: -1 },
      { nowMs: NOW, legalHold: "yes" },
      { nowMs: NOW, policy: { impressionEventDays: 1 } }, // shorten
      { nowMs: NOW, policy: { impressionEventDays: 90.5 } },
      { nowMs: NOW, policy: { unknownDays: 999 } },
      { nowMs: NOW, policy: { dailyCounterDays: 400, impressionEventDays: 500 } },
      { nowMs: NOW, policy: [] },
    ]) {
      const p = planRetentionPurge(bad);
      assert.equal(p.ok, false, JSON.stringify(bad));
      assert.equal(p.reason, "retention_invalid_input");
      assert.equal(p.tables.length, 0);
      assert.equal(p.executable, false);
    }
  });

  test("lengthening a horizon is accepted, still provisional", () => {
    const p = planRetentionPurge({
      nowMs: NOW, policy: { impressionEventDays: 180 },
    });
    assert.equal(p.ok, true);
    const t = p.tables.find((x) => x.table === "house_impression_events");
    assert.equal(t.retentionDays, 180);
    assert.equal(t.eligible, false);
    assert.equal(DEFAULT_RETENTION_POLICY.impressionEventDays, 90);
  });

  test("execute always refuses and deletes zero", () => {
    for (const args of [[], [{ nowMs: NOW }], [{ confirmed: true }]]) {
      const r = executeRetentionPurge(...args);
      assert.equal(r.ok, false);
      assert.equal(r.deleted, 0);
      assert.equal(r.reason, "retention_execution_not_authorized");
    }
  });
});

describe("dry-run counts (SELECT only)", () => {
  function fakeDb(rows = {}) {
    const seen = [];
    return {
      seen,
      prepare(sql) {
        seen.push(sql);
        return {
          bind(cutoff) {
            return { first: async () => ({ n: rows[sql] ?? 3, cutoff }) };
          },
        };
      },
    };
  }

  test("counts via COUNT with bound cutoffs, never writes", async () => {
    const db = fakeDb();
    const r = await dryRunRetentionCounts({ db, nowMs: NOW });
    assert.equal(r.ok, true);
    assert.equal(r.executable, false);
    assert.equal(r.counts.house_impression_events, 3);
    assert.equal(r.counts.house_creatives, null);
    assert.ok(db.seen.length > 0);
    for (const sql of db.seen) {
      assert.match(sql, /^SELECT COUNT\(\*\) AS n FROM \w+ WHERE \w+ < \?$/);
      assert.doesNotMatch(sql, /DELETE|UPDATE|INSERT|DROP|ALTER/i);
    }
  });

  test("broken/junk db fails closed, no partial counts", async () => {
    for (const db of [null, {}, { prepare() { throw new Error("x"); } },
      { prepare: () => ({ bind: () => ({ first: async () => ({ n: "3" }) }) }) }]) {
      const r = await dryRunRetentionCounts({ db, nowMs: NOW });
      assert.equal(r.ok, false);
      assert.equal(r.reason, "retention_unavailable");
      assert.equal(r.counts, null);
    }
  });

  test("source contains no write SQL and no network/clock/env", () => {
    const src = readFileSync(
      new URL("../src/ads/retention.mjs", import.meta.url), "utf8");
    assert.doesNotMatch(src, /DELETE\s+FROM|UPDATE\s+\w+\s+SET|INSERT\s+INTO|DROP\s+TABLE/i);
    assert.doesNotMatch(src, /fetch\(|Date\.now|process\.env|Math\.random/);
  });
});

let DatabaseSync = null;
try { ({ DatabaseSync } = await import("node:sqlite")); } catch { /* older Node */ }
const skip = DatabaseSync ? false : "node:sqlite unavailable";

describe("real schema dry-run", { skip }, () => {
  test("counts old rows, deletes nothing, triggers still abort DELETE", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const dir = new URL("../migrations/", import.meta.url);
    for (const f of readdirSync(dir).sort())
      sqlite.exec(readFileSync(new URL(f, dir), "utf8"));
    // Migrations seed the placeholder creatives (waitlist etc.).
    // Old + recent impression events (counter trigger maintains counters).
    for (const [id, date] of [["old1", "2026-01-01"], ["new1", "2026-12-23"]])
      sqlite.prepare(`INSERT INTO house_impression_events
        (impression_id, event_type, creative_id, install_day_hash, local_date)
        VALUES (?, 'served', 'waitlist', 'h1', ?)`).run(id, date);
    const db = {
      prepare(sql) {
        return { bind: (v) => ({ first: async () => sqlite.prepare(sql).get(v) }) };
      },
    };
    const r = await dryRunRetentionCounts({ db, nowMs: NOW });
    assert.equal(r.ok, true);
    assert.equal(r.counts.house_impression_events, 1); // only old1
    assert.equal(r.counts.house_daily_counters, 0); // 400d horizon
    // Nothing was deleted and append-only still aborts a DELETE.
    assert.equal(sqlite.prepare(
      "SELECT COUNT(*) AS n FROM house_impression_events").get().n, 2);
    assert.throws(() => sqlite.exec(
      "DELETE FROM house_impression_events WHERE local_date < '2026-09-24'"));
    sqlite.close();
  });
});
