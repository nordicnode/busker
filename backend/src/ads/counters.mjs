// D1 house counters for Busker (B-021, house-only launch).
//
// Host injects the D1 binding (env.DB); this module makes no network
// calls of its own, owns no clock, and stores nothing beyond the
// allowlisted event fields. Schema: backend/migrations/
// 0004_house_ads.sql — cap 6 viewable/day/user TOTAL house, dedupe by
// (impression_id, event_type), served/viewable/clicked separate are
// all enforced in SQL (triggers/CHECKs); this adapter keeps the exact
// request/response contract of the in-memory impression stub
// (impression.mjs) so the route swaps stores without changing shape:
//
//   202 {counted:true,  counters}  event recorded
//   200 {counted:false, duplicate:true, counters}  replay, no-op
//        (checked before the cap: a duplicate at cap is not an error)
//   409 {counted:false, errors:["daily_cap_reached"], counters}
//        7th viewable; not recorded, counters unmoved
//   422 {counted:false, errors:[...]}  invalid event, nothing stored
//
// Placeholder creatives (pending, .example, not_approved) serve
// nothing: servableCreatives() reads house_servable_creatives, which
// is empty until a creative is approved with a real https
// destination + approver + timestamp (SQL CHECK forbids approving a
// .example destination). Events for placeholder ids are accepted for
// counting-shape only and grant no eligibility and zero revenue.
//
// Direct/paid counters are absent by design: house-only at launch,
// aggregate direct cap is Mikey decision #6, not invented here.

import { DAILY_VIEWABLE_CAP, PLACEHOLDER_HOUSE_CREATIVES } from "./house.mjs";
import {
  sanitizeImpressionEvent,
  validateImpressionEvent,
} from "./impression.mjs";

export const HOUSE_DAILY_VIEWABLE_CAP = DAILY_VIEWABLE_CAP;

export const HOUSE_COUNTER_SQL = Object.freeze({
  // ON CONFLICT DO NOTHING (not INSERT OR IGNORE, which would also
  // swallow CHECK/FK violations): replay changes 0 rows = duplicate.
  insertEvent:
    "INSERT INTO house_impression_events " +
    "(impression_id, event_type, creative_id, install_day_hash, " +
    "local_date, focused_continuous_ms, user_action, created_at) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT (impression_id, event_type) DO NOTHING",
  counters:
    "SELECT served, viewable, clicked FROM house_daily_counters " +
    "WHERE install_day_hash = ? AND local_date = ?",
  creativeStats:
    "SELECT creative_id, served, viewable, clicked " +
    "FROM house_daily_creative_stats WHERE local_date = ? " +
    "ORDER BY creative_id",
  servableCreatives:
    "SELECT id, headline, display_domain, destination_url, advertiser, " +
    "status, approved_by, approved_at FROM house_servable_creatives " +
    "ORDER BY id",
});

const zeroCounters = () => ({ served: 0, viewable: 0, clicked: 0 });
const toCounters = (row) =>
  row
    ? {
        served: row.served ?? 0,
        viewable: row.viewable ?? 0,
        clicked: row.clicked ?? 0,
      }
    : zeroCounters();

// D1 errors surface the SQLite message; match the cap trigger and
// constraint backstops without leaking raw errors to clients.
const isCapError = (err) =>
  /daily_cap_reached/.test(String(err?.message ?? err));
const isDuplicateError = (err) =>
  /UNIQUE constraint failed.*house_impression_events/.test(
    String(err?.message ?? err),
  );

// db: D1 binding shape — prepare(sql).bind(...).run() / .first() /
// .all() returning {results}. creatives: known creative list for
// event validation (defaults to placeholders; host passes the D1
// creative rows once real creatives exist).
export function createD1HouseCounters(
  db,
  { creatives = PLACEHOLDER_HOUSE_CREATIVES } = {},
) {
  if (!db || typeof db.prepare !== "function")
    throw new Error("createD1HouseCounters requires a D1 binding (db.prepare)");

  async function counters({ installDayHash, localDate }) {
    const row = await db
      .prepare(HOUSE_COUNTER_SQL.counters)
      .bind(installDayHash, localDate)
      .first();
    return toCounters(row);
  }

  // For GET /v1/ads/next server context: cap input, fail-closed at
  // the cap if the counter read fails (corrupt/unavailable = blocked,
  // never unlimited).
  async function viewableTodayHouseTotal({ installDayHash, localDate }) {
    try {
      return (await counters({ installDayHash, localDate })).viewable;
    } catch {
      return DAILY_VIEWABLE_CAP;
    }
  }

  async function recordEvent(rawEvent = {}, { now = 0 } = {}) {
    if (rawEvent === null || typeof rawEvent !== "object" ||
        Array.isArray(rawEvent))
      return { status: 422, counted: false, errors: ["event_invalid"] };
    const event = sanitizeImpressionEvent(rawEvent);
    const errors = validateImpressionEvent(event, creatives);
    if (errors.length) return { status: 422, counted: false, errors };
    const bucket = {
      installDayHash: event.installDayHash,
      localDate: event.localDate,
    };

    // Dedupe before cap: the cap trigger excludes existing events,
    // so a replay at cap inserts nothing instead of aborting.
    try {
      const result = await db
        .prepare(HOUSE_COUNTER_SQL.insertEvent)
        .bind(
          event.impressionId,
          event.type,
          event.creativeId,
          event.installDayHash,
          event.localDate,
          Number.isInteger(event.focusedContinuousMs)
            ? event.focusedContinuousMs
            : 0,
          event.userAction ? 1 : 0,
          Number.isInteger(now) ? now : 0,
        )
        .run();
      if (result?.meta?.changes === 0)
        return {
          status: 200, counted: false, duplicate: true,
          counters: await counters(bucket),
        };
    } catch (err) {
      if (isCapError(err))
        return {
          status: 409, counted: false, errors: ["daily_cap_reached"],
          counters: await counters(bucket),
        };
      if (isDuplicateError(err)) // lost a concurrent replay race
        return {
          status: 200, counted: false, duplicate: true,
          counters: await counters(bucket),
        };
      throw err;
    }
    return { status: 202, counted: true, counters: await counters(bucket) };
  }

  async function creativeStats({ localDate }) {
    const { results } = await db
      .prepare(HOUSE_COUNTER_SQL.creativeStats)
      .bind(localDate)
      .all();
    return (results ?? []).map((row) => ({
      creativeId: row.creative_id,
      served: row.served ?? 0,
      viewable: row.viewable ?? 0,
      clicked: row.clicked ?? 0,
    }));
  }

  // Approved house creatives in next.mjs creative shape. Empty while
  // placeholders are pending/.example: nothing serves.
  async function servableCreatives() {
    const { results } = await db
      .prepare(HOUSE_COUNTER_SQL.servableCreatives)
      .all();
    return (results ?? []).map((row) => ({
      id: row.id,
      headline: row.headline,
      displayDomain: row.display_domain,
      destinationUrl: row.destination_url,
      advertiser: row.advertiser,
      status: row.status,
      approvedBy: row.approved_by,
      approvedAt: row.approved_at,
      impressionId: null,
    }));
  }

  return Object.freeze({
    recordEvent,
    counters,
    viewableTodayHouseTotal,
    creativeStats,
    servableCreatives,
  });
}
