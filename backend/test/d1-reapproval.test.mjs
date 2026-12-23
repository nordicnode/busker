// Regression for migration 0013: content changed while a creative
// is paused must not be resumed under its old approval stamp.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch { /* older Node: suite skips */ }
const skip = DatabaseSync ? false : "node:sqlite unavailable (Node < 22.5)";

const migration = (name) => readFileSync(
  new URL(`../migrations/${name}`, import.meta.url), "utf8");

function db({ with0013 = true } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migration("0005_house_ads.sql"));
  sqlite.exec(migration("0012_house_ads_multi_isolate.sql"));
  if (with0013) sqlite.exec(migration("0013_house_creative_reapproval.sql"));
  sqlite.exec(
    "INSERT INTO house_creatives (id, headline, display_domain, " +
    "destination_url, advertiser, status, approved_by, approved_at) " +
    "VALUES ('promo', 'Join the Busker Plus waitlist', 'busker.dev', " +
    "'https://busker.dev/plus', 'Busker', 'approved', 'reviewer', 100)");
  return sqlite;
}

const servable = (sqlite) => sqlite
  .prepare("SELECT destination_url FROM house_servable_creatives")
  .all().map((r) => r.destination_url);

const EVIL = "https://evil.busker.dev/phish";

test("0012 alone: pause-edit-resume serves unreviewed content (the bug)",
  { skip }, () => {
    const sqlite = db({ with0013: false });
    sqlite.exec(`UPDATE house_creatives SET status = 'paused', ` +
      `destination_url = '${EVIL}' WHERE id = 'promo'`);
    sqlite.exec(`UPDATE house_creatives SET status = 'approved' WHERE id = 'promo'`);
    assert.deepEqual(servable(sqlite), [EVIL]);
  });

test("0013: content edit under the old approval stamp aborts in any status",
  { skip }, () => {
    const sqlite = db();
    for (const status of ["paused", "pending", "rejected"]) {
      assert.throws(() => sqlite.exec(
        `UPDATE house_creatives SET status = '${status}', ` +
        `destination_url = '${EVIL}' WHERE id = 'promo'`),
      /creative_invalid/);
    }
    assert.deepEqual(servable(sqlite), ["https://busker.dev/plus"]);
  });

test("0013: pause/resume without a content change still works",
  { skip }, () => {
    const sqlite = db();
    sqlite.exec(`UPDATE house_creatives SET status = 'paused' WHERE id = 'promo'`);
    assert.deepEqual(servable(sqlite), []);
    sqlite.exec(`UPDATE house_creatives SET status = 'approved' WHERE id = 'promo'`);
    assert.deepEqual(servable(sqlite), ["https://busker.dev/plus"]);
  });

test("0013: edit while paused needs void or newer approval to serve again",
  { skip }, () => {
    const sqlite = db();
    // Voiding the approval allows the edit...
    sqlite.exec(`UPDATE house_creatives SET status = 'paused', ` +
      `approved_at = NULL, destination_url = 'https://busker.dev/new' ` +
      `WHERE id = 'promo'`);
    // ...but resuming needs a real approval stamp again.
    assert.throws(() => sqlite.exec(
      `UPDATE house_creatives SET status = 'approved' WHERE id = 'promo'`));
    sqlite.exec(`UPDATE house_creatives SET status = 'approved', ` +
      `approved_by = 'reviewer', approved_at = 200 WHERE id = 'promo'`);
    assert.deepEqual(servable(sqlite), ["https://busker.dev/new"]);
    // Re-approval with a strictly newer stamp in one step is allowed.
    sqlite.exec(`UPDATE house_creatives SET status = 'paused', ` +
      `headline = 'Busker Plus early access', approved_at = 300 ` +
      `WHERE id = 'promo'`);
  });
