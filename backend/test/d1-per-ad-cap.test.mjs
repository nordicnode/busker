// D1 per-ad counter read + cap 3 e2e: migrations 0005 + 0012 +
// 0015 verbatim into real SQLite (node:sqlite) behind a D1 shim,
// exercised through createD1HouseCounters and the shared store /
// handlers — the production D1 path, not the memory endpoint.
//
// Contract: viewableByCreative reads per-creative viewable counts
// for one bucket/day from the event log; rotation skips a
// creative at 3; a direct 4th viewable for one creative is
// refused 409 per_ad_cap_reached in SQL and never recorded,
// while total headroom remains; replay at the per-ad cap is a
// 200 duplicate no-op; served/clicked never cap; a failed/junk
// per-ad read fails closed at the cap for every creative.
// Serving stays disabled in production code (handlers here are
// enabled only inside the test with test-approved creatives).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { createD1HouseCounters } from "../src/ads/counters.mjs";
import {
  createSharedAdsHandlers,
  createSharedHouseStore,
} from "../src/ads/shared-store.mjs";
import { PER_AD_VIEWABLE_CAP } from "../src/ads/house.mjs";

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch { /* older Node: suite skips */ }
const skip = DatabaseSync ? false : "node:sqlite unavailable (Node < 22.5)";

const migration = (name) => readFileSync(
  new URL(`../migrations/${name}`, import.meta.url), "utf8");

const DATE = "2026-12-23";
const BUCKET = { installDayHash: "bucket-a", localDate: DATE };
// Test-only approved creatives whose ids exist in the seeded
// house_creatives table (FK/guard trigger), so events record.
const APPROVED = ["waitlist", "github"].map((id) => ({
  id, type: "house",
  headline: `House ${id}`,
  displayDomain: "busker.dev",
  destinationUrl: `https://busker.dev/${id}`,
  advertiser: "Busker", status: "approved",
  approvedBy: "test-approver", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
}));

function freshCounters() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec(migration("0005_house_ads.sql"));
  sqlite.exec(migration("0012_house_ads_multi_isolate.sql"));
  sqlite.exec(migration("0015_house_per_ad_cap.sql"));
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
  return {
    sqlite,
    counters: createD1HouseCounters(db, { creatives: APPROVED }),
  };
}

const viewable = (id, creativeId = "waitlist", over = {}) => ({
  type: "viewable", impressionId: id, creativeId,
  localDate: DATE, installDayHash: BUCKET.installDayHash,
  focusedContinuousMs: 1000, ...over,
});

test("per-ad read: counts by creative for the bucket/day only", { skip },
  async () => {
    const { counters } = freshCounters();
    assert.deepEqual(await counters.viewableByCreative(BUCKET), {});
    for (let i = 0; i < 3; i++)
      assert.equal(
        (await counters.recordEvent(viewable(`w${i}`))).status, 202);
    assert.equal(
      (await counters.recordEvent(viewable("g0", "github"))).status, 202);
    // Served/clicked never enter the per-ad viewable count.
    await counters.recordEvent(
      { ...viewable("w0"), type: "served", focusedContinuousMs: 0 });
    await counters.recordEvent(
      { ...viewable("w0"), type: "clicked", focusedContinuousMs: 0 });
    assert.deepEqual(await counters.viewableByCreative(BUCKET),
      { github: 1, waitlist: 3 });
    // Other bucket / other day read empty.
    assert.deepEqual(await counters.viewableByCreative(
      { installDayHash: "bucket-b", localDate: DATE }), {});
    assert.deepEqual(await counters.viewableByCreative(
      { installDayHash: BUCKET.installDayHash, localDate: "2026-12-24" }),
      {});
    await assert.rejects(
      counters.viewableByCreative({ installDayHash: "x;y", localDate: DATE }),
      /bucket invalid/);
    await assert.rejects(counters.viewableByCreative(null),
      /bucket invalid/);
  });

test("4th viewable for one creative: 409 per_ad, never recorded", { skip },
  async () => {
    const { sqlite, counters } = freshCounters();
    for (let i = 0; i < PER_AD_VIEWABLE_CAP; i++)
      await counters.recordEvent(viewable(`w${i}`));
    const fourth = await counters.recordEvent(viewable("w3"));
    assert.equal(fourth.status, 409);
    assert.equal(fourth.counted, false);
    assert.deepEqual(fourth.errors, ["per_ad_cap_reached"]);
    assert.equal(fourth.counters.viewable, 3);
    assert.equal(sqlite.prepare(
      "SELECT COUNT(*) AS n FROM house_impression_events " +
      "WHERE impression_id = 'w3'").get().n, 0);
    // Replay at the per-ad cap is a duplicate no-op, not an error.
    const replay = await counters.recordEvent(viewable("w0"));
    assert.equal(replay.status, 200);
    assert.equal(replay.duplicate, true);
    // Total headroom remains for another creative: 3 more reach
    // the total cap of 6, then the total gate binds.
    for (let i = 0; i < 3; i++)
      assert.equal(
        (await counters.recordEvent(viewable(`g${i}`, "github"))).status,
        202);
    assert.deepEqual(await counters.viewableByCreative(BUCKET),
      { github: 3, waitlist: 3 });
    const seventh = await counters.recordEvent(viewable("g3", "github"));
    assert.equal(seventh.status, 409);
    assert.ok(
      ["per_ad_cap_reached", "daily_cap_reached"]
        .includes(seventh.errors[0]));
    // Served/clicked still record at both caps.
    assert.equal((await counters.recordEvent(
      { ...viewable("s1"), type: "served", focusedContinuousMs: 0 }))
      .status, 202);
  });

test("shared handlers e2e: rotation skips D1-capped creative", { skip },
  async () => {
    const { counters } = freshCounters();
    const store = createSharedHouseStore(
      { counters, creatives: APPROVED });
    assert.equal(store.backend, "d1");
    const handlers = createSharedAdsHandlers(
      { store, enabled: true, instances: 4 });
    const req = { plan: "guest", turnCount: 4, ...BUCKET };
    for (let i = 0; i < 3; i++) {
      const res = await handlers.impression(
        { body: viewable(`w${i}`) });
      assert.equal(res.status, 202);
    }
    assert.deepEqual(await store.viewableByCreative(BUCKET),
      { waitlist: 3 });
    // A stale supplied map claiming 0 cannot reopen waitlist.
    const next = await handlers.next(
      { ...req, viewableByCreative: { waitlist: 0 } });
    assert.equal(next.body.ad.id, "github");
    // Direct impression for the capped creative refuses too.
    const direct = await handlers.impression({ body: viewable("w3") });
    assert.equal(direct.status, 409);
    assert.deepEqual(direct.body.errors, ["per_ad_cap_reached"]);
    for (let i = 0; i < 3; i++)
      await handlers.impression({ body: viewable(`g${i}`, "github") });
    const capped = await handlers.next(req);
    assert.equal(capped.body.ad, null);
    assert.ok(["per_ad_cap_reached", "daily_cap_reached"]
      .includes(capped.body.reason));
  });

test("junk/failed per-ad read fails closed at cap for all", { skip },
  async () => {
    const base = {
      async recordEvent() {
        return { status: 202, counted: true,
                 counters: { served: 0, viewable: 0, clicked: 0 } };
      },
      async counters() { return { served: 0, viewable: 0, clicked: 0 }; },
      async viewableTodayHouseTotal() { return 0; },
    };
    for (const viewableByCreative of [
      async () => { throw new Error("d1 down"); },
      async () => null,
      async () => ({ waitlist: 1.5 }),
      async () => ({ waitlist: -1 }),
      async () => ["waitlist"],
    ]) {
      const store = createSharedHouseStore({
        creatives: APPROVED,
        counters: { ...base, viewableByCreative },
      });
      assert.deepEqual(await store.viewableByCreative(BUCKET),
        { waitlist: 3, github: 3 });
      const handlers = createSharedAdsHandlers(
        { store, enabled: true, instances: 2 });
      const next = await handlers.next(
        { plan: "guest", turnCount: 4, ...BUCKET });
      assert.equal(next.body.ad, null);
      assert.equal(next.body.reason, "per_ad_cap_reached");
    }
    // A backend without the per-ad read is a wiring bug, loud.
    assert.throws(
      () => createSharedHouseStore({ counters: base }),
      /counters backend invalid/);
  });
