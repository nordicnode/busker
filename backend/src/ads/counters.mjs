// D1 house counters for Busker (B-021, house-only launch).
//
// Host injects the D1 binding (env.DB); this module makes no network
// calls of its own, owns no clock, and stores nothing beyond the
// allowlisted event fields. Schema: backend/migrations/
// 0005_house_ads.sql — cap 6 viewable/day/user TOTAL house, dedupe by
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
// Multi-isolate (migration 0012, Space107 selective): dedupe/cap/
// append-only guards live in D1, and every operation here runs in
// ONE D1 session (db.withSession("first-primary") when the binding
// offers it) so cap/servable reads never come from a lagging
// replica. Insert + counter read-back go in ONE db.batch()
// transaction when offered, so a counted response reports the exact
// total its own insert produced (1..6 once each under race), not a
// later isolate's. Bindings without withSession/batch (tests, older
// hosts) fall back to insert-then-read; dedupe/cap SQL guarantees
// are unchanged, only reported counters may include a concurrent
// isolate's increment. Signed-receipt redemption is D1-backed too
// (createD1ReceiptRedemptions) so a token redeemed on one isolate
// is a duplicate on every other. Serving stays disabled in code;
// placeholders serve nothing, revenue zero, pool 0.
//
// Direct/paid counters are absent by design: house-only at launch,
// aggregate direct cap is Mikey decision #6, not invented here.
//
// Per-ad cap (cap 3/ad/day): viewableByCreative reads per-creative
// viewable counts for a bucket from the event log, and migration
// 0015's trigger refuses a 4th viewable for one creative in SQL
// (409 per_ad_cap_reached here), matching the memory endpoint.
// Serving stays disabled; placeholders serve nothing.
//
// PASS 341 selective hardening (nordicnode0012@gmail.com Space59
// delta 59 tar f195b0bc vs 3c04164, ads 2cb89d6c ops bounded;
// repo-native, not verbatim — Space has no read/download actions):
// every D1 op here (house counters + receipt redemptions) races
// HOUSE_COUNTERS_OP_TIMEOUT_MS (lower-only override, junk throws at
// wiring). A hung D1 previously hung the impression/next paths
// forever; now it throws house_counters_op_timed_out at the bound —
// shared-store maps that to its 503 unavailable contract,
// viewableTodayHouseTotal/schemaInfo keep failing closed at the
// cap / not-ready, a late insert landing still counts exactly once
// (dedupe/cap SQL), and a late rejection is swallowed.

import {
  DAILY_VIEWABLE_CAP,
  PER_AD_CAP_REASON,
  PLACEHOLDER_HOUSE_CREATIVES,
} from "./house.mjs";
import {
  sanitizeImpressionEvent,
  validateImpressionEvent,
} from "./impression.mjs";

export const HOUSE_DAILY_VIEWABLE_CAP = DAILY_VIEWABLE_CAP;

/** Hard ceiling for one house-counters D1 op; config may only
 * lower it. */
export const HOUSE_COUNTERS_OP_TIMEOUT_MS = 2_000;
const HOUSE_COUNTERS_TIMED_OUT = Symbol("house_counters_op_timed_out");

function resolveHouseCountersOpTimeoutMs(value) {
  if (value === undefined) return HOUSE_COUNTERS_OP_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || value < 1 ||
      value > HOUSE_COUNTERS_OP_TIMEOUT_MS)
    throw new TypeError("house counters config invalid: opTimeoutMs");
  return value;
}

// Race one D1 op against the bound. AbortSignal.timeout keeps
// timer globals out of the module (same shape as
// distributed-limiter.mjs); a late rejection is swallowed, never
// unhandled, and a late landing is left to the dedupe/cap SQL.
async function boundedHouseOp(work, opTimeoutMs) {
  const op = Promise.resolve(work);
  void op.catch(() => {});
  const signal = globalThis.AbortSignal.timeout(opTimeoutMs);
  const raced = await Promise.race([
    op,
    new Promise((resolve) => {
      if (signal.aborted) resolve(HOUSE_COUNTERS_TIMED_OUT);
      else signal.addEventListener("abort",
        () => resolve(HOUSE_COUNTERS_TIMED_OUT), { once: true });
    }),
  ]);
  if (raced === HOUSE_COUNTERS_TIMED_OUT)
    throw new Error("house_counters_op_timed_out");
  return raced;
}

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
  // Per-ad viewable counts for one bucket/day (cap 3/ad/day),
  // derived from the append-only event log itself: no second
  // counter table to drift from the events that were counted.
  viewableByCreative:
    "SELECT creative_id, COUNT(*) AS viewable " +
    "FROM house_impression_events " +
    "WHERE install_day_hash = ? AND local_date = ? " +
    "AND event_type = 'viewable' " +
    "GROUP BY creative_id ORDER BY creative_id",
  creativeStats:
    "SELECT creative_id, served, viewable, clicked " +
    "FROM house_daily_creative_stats WHERE local_date = ? " +
    "ORDER BY creative_id",
  servableCreatives:
    "SELECT id, headline, display_domain, destination_url, advertiser, " +
    "status, approved_by, approved_at FROM house_servable_creatives " +
    "ORDER BY id",
});

export const HOUSE_RECEIPT_SQL = Object.freeze({
  insertRedemption:
    "INSERT INTO house_receipt_redemptions " +
    "(impression_id, event_type, creative_id, bucket_hash, " +
    "local_date, issued_at, expires_at, redeemed_at, " +
    "value_minor, credit_minor) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0) " +
    "ON CONFLICT (impression_id, event_type) DO NOTHING",
  counters:
    "SELECT viewable, clicked FROM house_receipt_daily_counters " +
    "WHERE bucket_hash = ? AND local_date = ?",
  schemaMeta:
    "SELECT schema_version, house_daily_viewable_cap " +
    "FROM house_schema_meta WHERE id = 1",
});

// One D1 session per operation: insert + counter read-back are
// sequentially consistent, and cap/servable reads are primary
// reads, never a stale replica that could reopen the cap or keep
// serving a paused creative. A withSession that returns junk is a
// host wiring bug and throws, rather than silently degrading.
export function d1Session(db, constraint = "first-primary") {
  if (!db || typeof db.prepare !== "function")
    throw new Error("d1Session requires a D1 binding (db.prepare)");
  if (typeof db.withSession !== "function") return db;
  const session = db.withSession(constraint);
  if (!session || typeof session.prepare !== "function")
    throw new Error("db.withSession returned an invalid session");
  return session;
}

// Insert + counter read-back as one atomic batch when the
// session/binding offers batch(); otherwise insert then read.
async function insertAndReadCounters(
  session, insertStmt, countersStmt, opTimeoutMs,
) {
  if (typeof session.batch === "function") {
    const [inserted, read] = await boundedHouseOp(
      session.batch([insertStmt, countersStmt]), opTimeoutMs);
    return {
      changes: inserted?.meta?.changes,
      row: read?.results?.[0] ?? null,
    };
  }
  const inserted = await boundedHouseOp(insertStmt.run(), opTimeoutMs);
  return {
    changes: inserted?.meta?.changes,
    row: await boundedHouseOp(countersStmt.first(), opTimeoutMs),
  };
}

const countersBrand = new WeakSet();
const receiptBrand = new WeakSet();
export const isD1HouseCounters = (v) =>
  v !== null && typeof v === "object" && countersBrand.has(v);
export const isD1ReceiptRedemptions = (v) =>
  v !== null && typeof v === "object" && receiptBrand.has(v);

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
const isPerAdCapError = (err) =>
  /per_ad_cap_reached/.test(String(err?.message ?? err));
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
  { creatives = PLACEHOLDER_HOUSE_CREATIVES, opTimeoutMs } = {},
) {
  if (!db || typeof db.prepare !== "function")
    throw new Error("createD1HouseCounters requires a D1 binding (db.prepare)");
  const opMs = resolveHouseCountersOpTimeoutMs(opTimeoutMs);

  async function readCounters(session, { installDayHash, localDate }) {
    const row = await boundedHouseOp(
      session
        .prepare(HOUSE_COUNTER_SQL.counters)
        .bind(installDayHash, localDate)
        .first(),
      opMs,
    );
    return toCounters(row);
  }

  async function counters(bucket) {
    return readCounters(d1Session(db), bucket);
  }

  // Migration state of the wired database. multiIsolateReady is
  // true only when 0012's immutable meta row says version 2 / cap
  // 6; a 0005-only or unreachable database reports not ready
  // (fail-closed signal for host wiring checks, never a guess).
  async function schemaInfo() {
    try {
      const row = await boundedHouseOp(
        d1Session(db).prepare(HOUSE_RECEIPT_SQL.schemaMeta).first(),
        opMs,
      );
      const schemaVersion = Number.isInteger(row?.schema_version)
        ? row.schema_version : null;
      const cap = Number.isInteger(row?.house_daily_viewable_cap)
        ? row.house_daily_viewable_cap : null;
      return {
        schemaVersion,
        houseDailyViewableCap: cap,
        multiIsolateReady:
          schemaVersion === 2 && cap === DAILY_VIEWABLE_CAP,
      };
    } catch {
      return {
        schemaVersion: null,
        houseDailyViewableCap: null,
        multiIsolateReady: false,
      };
    }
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

  // Per-ad viewable counts for the bucket (cap 3/ad/day): the
  // read GET /v1/ads/next rotation needs to skip a capped
  // creative instead of serving it a 4th time. Rows are strictly
  // validated — junk, duplicates, or an unbounded result throw
  // rather than reporting a guessed map; the shared store maps
  // that to cap-all (fail closed). Legacy counts above the cap
  // are reported as recorded, never clamped down.
  async function viewableByCreative(bucket) {
    const { installDayHash, localDate } = bucket ?? {};
    if (typeof installDayHash !== "string" ||
        installDayHash.length < 1 || installDayHash.length > 128 ||
        installDayHash.includes(";") ||
        typeof localDate !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(localDate))
      throw new TypeError("viewableByCreative bucket invalid");
    const { results } = await boundedHouseOp(
      d1Session(db)
        .prepare(HOUSE_COUNTER_SQL.viewableByCreative)
        .bind(installDayHash, localDate)
        .all(),
      opMs,
    );
    if (!Array.isArray(results) || results.length > 64)
      throw new Error("house_per_ad_read_invalid");
    const counts = {};
    for (const row of results) {
      const id = row?.creative_id;
      const viewable = row?.viewable;
      if (typeof id !== "string" || id.length < 1 || id.length > 128 ||
          id.includes(";") || !Number.isSafeInteger(viewable) ||
          viewable < 0 || Object.hasOwn(counts, id))
        throw new Error("house_per_ad_read_invalid");
      counts[id] = viewable;
    }
    return counts;
  }

  async function recordEvent(rawEvent = {}, { now = 0, nowMs = null } = {}) {
    if (rawEvent === null || typeof rawEvent !== "object" ||
        Array.isArray(rawEvent))
      return { status: 422, counted: false, errors: ["event_invalid"] };
    const event = sanitizeImpressionEvent(rawEvent);
    const errors = validateImpressionEvent(event, creatives, nowMs);
    if (errors.length) return { status: 422, counted: false, errors };
    const bucket = {
      installDayHash: event.installDayHash,
      localDate: event.localDate,
    };

    // Dedupe before cap: the cap trigger excludes existing events,
    // so a replay at cap inserts nothing instead of aborting.
    // Insert + read-back in one batch (atomic, exact counters).
    const session = d1Session(db);
    try {
      const { changes, row } = await insertAndReadCounters(
        session,
        session.prepare(HOUSE_COUNTER_SQL.insertEvent).bind(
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
        ),
        session.prepare(HOUSE_COUNTER_SQL.counters)
          .bind(bucket.installDayHash, bucket.localDate),
        opMs,
      );
      if (changes === 0)
        return {
          status: 200, counted: false, duplicate: true,
          counters: toCounters(row),
        };
      return { status: 202, counted: true, counters: toCounters(row) };
    } catch (err) {
      if (isPerAdCapError(err))
        return {
          status: 409, counted: false, errors: [PER_AD_CAP_REASON],
          counters: await readCounters(session, bucket),
        };
      if (isCapError(err))
        return {
          status: 409, counted: false, errors: ["daily_cap_reached"],
          counters: await readCounters(session, bucket),
        };
      if (isDuplicateError(err)) // lost a concurrent replay race
        return {
          status: 200, counted: false, duplicate: true,
          counters: await readCounters(session, bucket),
        };
      throw err;
    }
  }

  async function creativeStats({ localDate }) {
    const { results } = await boundedHouseOp(
      d1Session(db)
        .prepare(HOUSE_COUNTER_SQL.creativeStats)
        .bind(localDate)
        .all(),
      opMs,
    );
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
    const { results } = await boundedHouseOp(
      d1Session(db).prepare(HOUSE_COUNTER_SQL.servableCreatives).all(),
      opMs,
    );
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

  const api = Object.freeze({
    recordEvent,
    counters,
    viewableTodayHouseTotal,
    viewableByCreative,
    creativeStats,
    servableCreatives,
    schemaInfo,
  });
  countersBrand.add(api);
  return api;
}

const hasControls = (t) =>
  [...String(t)].some((ch) => ch.codePointAt(0) < 32 || ch.codePointAt(0) === 127);
const isToken = (t) =>
  typeof t === "string" && t.length >= 1 && t.length <= 128 &&
  !hasControls(t) && !t.includes(";");
const isLocalDate = (t) => {
  if (typeof t !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(t)) return false;
  const d = new Date(`${t}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t;
};

// D1 signed-receipt redemption store (migration 0012 tables).
// Sampled only (the caller verifies the token and sampling), value
// and credit always 0, dedupe by (impression_id, event_type) across
// every isolate sharing the database, cap 6 viewable/day/bucket
// enforced by trigger, duplicate at cap is a 200 no-op. The receipt
// stub module itself is not on main; this store is the D1 half.
export function createD1ReceiptRedemptions(
  db,
  { creatives = PLACEHOLDER_HOUSE_CREATIVES, opTimeoutMs } = {},
) {
  if (!db || typeof db.prepare !== "function")
    throw new Error(
      "createD1ReceiptRedemptions requires a D1 binding (db.prepare)");
  const opMs = resolveHouseCountersOpTimeoutMs(opTimeoutMs);
  const knownIds = new Set(
    (Array.isArray(creatives) ? creatives : [])
      .map((c) => c?.id).filter((id) => typeof id === "string" && id));

  async function readCounters(session, { bucketHash, localDate }) {
    const row = await boundedHouseOp(
      session
        .prepare(HOUSE_RECEIPT_SQL.counters)
        .bind(bucketHash, localDate)
        .first(),
      opMs,
    );
    return {
      viewable: row?.viewable ?? 0,
      clicked: row?.clicked ?? 0,
    };
  }

  async function counters(bucket) {
    return readCounters(d1Session(db), bucket);
  }

  async function recordRedemption(input = {}) {
    const fail = (status, errors, extra = {}) => ({
      status, counted: false, value: 0, credit: 0, errors, ...extra,
    });
    if (input === null || typeof input !== "object" ||
        Array.isArray(input))
      return fail(422, ["receipt_invalid"]);
    const {
      impressionId, event, creativeId, bucketHash, localDate,
      issuedAt, expiresAt, redeemedAt,
    } = input;
    const errors = [];
    if (!isToken(impressionId)) errors.push("impression_id_invalid");
    if (!["viewable", "clicked"].includes(event))
      errors.push("event_invalid");
    if (!knownIds.has(creativeId)) errors.push("creative_unknown");
    if (!isToken(bucketHash)) errors.push("binding_invalid");
    if (!isLocalDate(localDate)) errors.push("local_date_invalid");
    if (!Number.isInteger(issuedAt) || issuedAt < 0 ||
        expiresAt !== issuedAt + 150 ||
        !Number.isInteger(redeemedAt) ||
        redeemedAt < issuedAt + 1 || redeemedAt > expiresAt)
      errors.push("expiry_invalid");
    if (errors.length) return fail(422, errors);
    const bucket = { bucketHash, localDate };
    const session = d1Session(db);
    const toReceiptCounters = (row) => ({
      viewable: row?.viewable ?? 0,
      clicked: row?.clicked ?? 0,
    });
    try {
      const { changes, row } = await insertAndReadCounters(
        session,
        session.prepare(HOUSE_RECEIPT_SQL.insertRedemption)
          .bind(impressionId, event, creativeId, bucketHash, localDate,
            issuedAt, expiresAt, redeemedAt),
        session.prepare(HOUSE_RECEIPT_SQL.counters)
          .bind(bucketHash, localDate),
        opMs,
      );
      if (changes === 0)
        return {
          status: 200, counted: false, duplicate: true,
          value: 0, credit: 0, counters: toReceiptCounters(row),
        };
      return {
        status: 202, counted: true, value: 0, credit: 0,
        counters: toReceiptCounters(row),
      };
    } catch (err) {
      if (isCapError(err))
        return fail(409, ["daily_cap_reached"], {
          counters: await readCounters(session, bucket),
        });
      if (/receipt_invalid|FOREIGN KEY constraint/.test(
          String(err?.message ?? err)))
        return fail(422, ["receipt_invalid"]);
      throw err;
    }
  }

  const api = Object.freeze({ recordRedemption, counters });
  receiptBrand.add(api);
  return api;
}
