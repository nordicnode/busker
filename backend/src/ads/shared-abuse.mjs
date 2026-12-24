// Shared ads abuse/fraud guard — D1-backed scoring window
// (house-only launch).
//
// The in-memory guard (abuse.mjs) is single-isolate and refuses
// multi-instance deployment rather than splitting scores per
// isolate. This is the multi-isolate counterpart: the window
// lives in the one D1 database every isolate shares (migration
// 0004), with identical signals, weights, thresholds, cooldown,
// and verdict taxonomy, so a bucket's score is the same no
// matter which isolate sees the event. Thresholds/weights stay
// provisional defaults for HAL to confirm, exactly as in
// abuse.mjs.
//
// Serialisation: a check reads the bucket window, computes the
// verdict, then writes under an optimistic claim — one UPDATE
// that bumps ads_abuse_buckets.version only if it still equals
// the version read, stamping a per-check claim token. Every
// following write in the batch is guarded by that token, and
// the final bucket update clears it. If any other isolate wrote
// in between, the claim (or the final update) changes 0 rows,
// nothing is recorded, and the check re-reads and recomputes
// (bounded retries, then abuse_unavailable — fail closed, never
// a guessed allow). With batch() the whole write is one
// transaction; without it the token guards still keep a losing
// writer from recording. Reads go through
// withSession("first-primary") when offered so a lagging
// replica cannot shape a verdict from stale scores.
//
// Fail-closed contract (same taxonomy as abuse.mjs):
//   - junk bucket/type/clock: suppressed, nothing written,
//     database not touched; rewound clock likewise;
//   - cooldown events are suppressed and NOT recorded, so
//     hammering cannot extend the cooldown (retryAfterMs exact);
//   - any database error or junk result shape: suppressed
//     abuse_unavailable, handler never called by the guard, no
//     memory fallback (a fallback would split the score);
//   - capacity: a new bucket at maxKeys live buckets, a bucket
//     at the event cap, or an impression beyond the per-bucket
//     cap is suppressed rather than evicting active state;
//   - raw bucket keys and impression ids are SHA-256 digested
//     (same digests as the memory guard) before storage and
//     never echoed; snapshots expose local counts by
//     signal/reason only — no digests, no per-bucket rows.
// Grants no eligibility, lifts no cap (house cap 6 viewable/day
// stands), approves nothing — placeholder creatives serve
// nothing however clean the traffic, revenue zero, pool 0.
//
// Host supplies db (D1 binding), nowMs, and the bucket key from
// authoritative server context — never query/body. Every
// isolate must bind the SAME database; separate databases split
// scores undetectably (pinned in tests, as with shared-store).
// No network/clock/env access here beyond the injected binding.

import { createHash } from "node:crypto";
import {
  ABUSE_EVENT_TYPES,
  ABUSE_SIGNAL_WEIGHTS,
  MAX_ABUSE_EVENTS_PER_BUCKET,
  MAX_ABUSE_IMPRESSIONS_PER_BUCKET,
  MAX_ABUSE_SIGNAL_CONTRIBUTIONS,
  abuseDigest,
  abuseResponse,
  isAbuseBucketKey,
  isAbuseImpressionId,
  resolveAbuseConfig,
} from "./abuse.mjs";

const TYPE_SET = new Set(ABUSE_EVENT_TYPES);

/** Hard ceiling for one shared-abuse D1 op; config may only
 * lower it. PASS 368 selective (nordicnode0012@gmail.com Space
 * delta 67 tar 4e32b42e, crosscheck 78cf07fa ads/telemetry
 * bounded, repo-native, not verbatim): a hung D1 previously
 * hung check()/prune() forever; now each op races the bound,
 * a timeout suppresses abuse_unavailable / prune null (the
 * existing fail-closed contracts), a late landing is left to
 * the optimistic-claim guards, and a late rejection is
 * swallowed, never unhandled. */
export const SHARED_ABUSE_DB_TIMEOUT_MS = 2_000;
const SHARED_ABUSE_TIMED_OUT = Symbol("shared_abuse_db_timed_out");

async function boundedAbuseOp(work, dbTimeoutMs) {
  const op = Promise.resolve(work);
  void op.catch(() => {});
  const signal = globalThis.AbortSignal.timeout(dbTimeoutMs);
  const raced = await Promise.race([
    op,
    new Promise((resolve) => {
      if (signal.aborted) resolve(SHARED_ABUSE_TIMED_OUT);
      else signal.addEventListener("abort",
        () => resolve(SHARED_ABUSE_TIMED_OUT), { once: true });
    }),
  ]);
  if (raced === SHARED_ABUSE_TIMED_OUT)
    throw new Error("shared_abuse_db_timed_out");
  return raced;
}
const MAX_KEYS_DEFAULT = 10_000;
const MAX_KEYS_CEILING = 1_000_000;
const MAX_CLAIM_ATTEMPTS = 8;
const BRAND = new WeakSet();
const NAMED = new Map();
let instanceSeq = 0;
const isPosInt = (n) => Number.isInteger(n) && n > 0;
const hasControls = (t) =>
  [...t].some((ch) => ch.codePointAt(0) < 32 || ch.codePointAt(0) === 127);
const COUNT_COLUMN = Object.freeze({
  next: "cnt_next",
  served: "cnt_served",
  viewable: "cnt_viewable",
  clicked: "cnt_clicked",
  receipt: "cnt_receipt",
  cap_refused: "cnt_cap_refused",
  duplicate: "cnt_duplicate",
});

export const SHARED_ABUSE_SQL = Object.freeze({
  // Create the bucket row only if it exists already or live
  // buckets are below capacity. Bind: digest, nowMs, nowMs,
  // cutoff, maxKeys. Changes 1 = created, 0 = existed or full;
  // the following read distinguishes.
  ensureBucket: `INSERT INTO ads_abuse_buckets
      (bucket_digest, last_seen_ms)
    SELECT ?, ?
    WHERE EXISTS (
        SELECT 1 FROM ads_abuse_buckets WHERE bucket_digest = ?)
      OR (SELECT COUNT(*) FROM ads_abuse_buckets
          WHERE suppressed_until_ms > ? OR last_seen_ms > ?) < ?
    ON CONFLICT (bucket_digest) DO NOTHING`,
  bucket: `SELECT last_seen_ms, suppressed_until_ms, version
    FROM ads_abuse_buckets WHERE bucket_digest = ?`,
  events: `SELECT stamp_ms, type, impression_digest
    FROM ads_abuse_events
    WHERE bucket_digest = ? AND stamp_ms > ? ORDER BY stamp_ms`,
  signals: `SELECT stamp_ms, signal FROM ads_abuse_signals
    WHERE bucket_digest = ? ORDER BY stamp_ms`,
  impressions: `SELECT impression_digest, served_at_ms,
      viewable_at_ms, clicked_at_ms, receipt_at_ms, last_at_ms,
      cnt_next, cnt_served, cnt_viewable, cnt_clicked, cnt_receipt,
      cnt_cap_refused, cnt_duplicate
    FROM ads_abuse_impressions
    WHERE bucket_digest = ? AND last_at_ms > ?`,
  // Optimistic claim. Bind: token, digest, readVersion. The
  // claim_token IS NULL condition refuses to claim while another
  // writer is mid-write (non-batch bindings), so a reader can
  // never compute from a half-recorded window; it retries and
  // re-reads the finished state instead.
  claim: `UPDATE ads_abuse_buckets
    SET version = version + 1, claim_token = ?
    WHERE bucket_digest = ? AND version = ?
      AND claim_token IS NULL`,
  // Token-guarded writes. Bind order per statement below.
  insertEvent: `INSERT INTO ads_abuse_events
      (bucket_digest, stamp_ms, type, impression_digest)
    SELECT ?, ?, ?, ?
    WHERE EXISTS (SELECT 1 FROM ads_abuse_buckets
      WHERE bucket_digest = ? AND claim_token = ?)`,
  insertSignal: `INSERT INTO ads_abuse_signals
      (bucket_digest, stamp_ms, signal)
    SELECT ?, ?, ?
    WHERE EXISTS (SELECT 1 FROM ads_abuse_buckets
      WHERE bucket_digest = ? AND claim_token = ?)`,
  upsertImpression: `INSERT INTO ads_abuse_impressions
      (bucket_digest, impression_digest, served_at_ms,
       viewable_at_ms, clicked_at_ms, receipt_at_ms, last_at_ms,
       cnt_next, cnt_served, cnt_viewable, cnt_clicked,
       cnt_receipt, cnt_cap_refused, cnt_duplicate)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE EXISTS (SELECT 1 FROM ads_abuse_buckets
      WHERE bucket_digest = ? AND claim_token = ?)
    ON CONFLICT (bucket_digest, impression_digest) DO UPDATE SET
      served_at_ms = excluded.served_at_ms,
      viewable_at_ms = excluded.viewable_at_ms,
      clicked_at_ms = excluded.clicked_at_ms,
      receipt_at_ms = excluded.receipt_at_ms,
      last_at_ms = excluded.last_at_ms,
      cnt_next = excluded.cnt_next,
      cnt_served = excluded.cnt_served,
      cnt_viewable = excluded.cnt_viewable,
      cnt_clicked = excluded.cnt_clicked,
      cnt_receipt = excluded.cnt_receipt,
      cnt_cap_refused = excluded.cnt_cap_refused,
      cnt_duplicate = excluded.cnt_duplicate`,
  pruneBucketEvents: `DELETE FROM ads_abuse_events
    WHERE bucket_digest = ? AND stamp_ms <= ?`,
  pruneBucketSignals: `DELETE FROM ads_abuse_signals
    WHERE bucket_digest = ? AND stamp_ms <= ?`,
  pruneBucketImpressions: `DELETE FROM ads_abuse_impressions
    WHERE bucket_digest = ? AND last_at_ms <= ?`,
  // Final bucket update, token-guarded; 0 changes = lost race.
  // Bind: lastSeenMs, suppressedUntilMs, digest, token.
  finishBucket: `UPDATE ads_abuse_buckets
    SET last_seen_ms = ?, suppressed_until_ms = ?,
        claim_token = NULL
    WHERE bucket_digest = ? AND claim_token = ?`,
  // Global prune for host cron. Signals of a suppressed bucket
  // are kept (the memory guard does not prune during cooldown,
  // so its score still counts them); everything else expires
  // with the window.
  pruneEvents: `DELETE FROM ads_abuse_events WHERE stamp_ms <= ?`,
  pruneSignals: `DELETE FROM ads_abuse_signals
    WHERE stamp_ms <= ?
      AND bucket_digest NOT IN (
        SELECT bucket_digest FROM ads_abuse_buckets
        WHERE suppressed_until_ms > ?)`,
  pruneImpressions:
    `DELETE FROM ads_abuse_impressions WHERE last_at_ms <= ?`,
  pruneBuckets: `DELETE FROM ads_abuse_buckets
    WHERE suppressed_until_ms <= ? AND last_seen_ms <= ?`,
});

function session(db) {
  if (typeof db.withSession !== "function") return db;
  const s = db.withSession("first-primary");
  if (!s || typeof s.prepare !== "function")
    throw new Error("db.withSession returned an invalid session");
  return s;
}

const changesOf = (result) => {
  const n = result?.meta?.changes;
  return Number.isInteger(n) && n >= 0 ? n : null;
};

const verdict = ({ allowed, action, reason, signals, score,
                   retryAfterMs }) => Object.freeze({
  allowed,
  action,
  reason,
  signals: Object.freeze([...signals]),
  score,
  retryAfterMs,
});

// One guard per isolate over the shared database; create at
// module scope. instances/deployment are accepted (this guard
// IS the multi-isolate answer) but junk values throw at wiring.
export function createSharedAdsAbuseGuard({
  db, config, maxKeys = MAX_KEYS_DEFAULT, instances, deployment,
  dbTimeoutMs,
} = {}) {
  if (dbTimeoutMs !== undefined &&
      (!Number.isSafeInteger(dbTimeoutMs) || dbTimeoutMs < 1 ||
       dbTimeoutMs > SHARED_ABUSE_DB_TIMEOUT_MS))
    throw new TypeError("abuse guard config invalid: dbTimeoutMs");
  const opTimeoutMs = dbTimeoutMs ?? SHARED_ABUSE_DB_TIMEOUT_MS;
  if (!db || typeof db.prepare !== "function")
    throw new TypeError(
      "createSharedAdsAbuseGuard requires a D1 binding (db.prepare)");
  const cfg = resolveAbuseConfig(config);
  if (!isPosInt(maxKeys) || maxKeys > MAX_KEYS_CEILING)
    throw new TypeError("abuse guard config invalid: maxKeys");
  if (deployment !== undefined && deployment !== "single" &&
      deployment !== "multi")
    throw new TypeError("abuse guard config invalid: deployment");
  if (instances !== undefined && !isPosInt(instances))
    throw new TypeError("abuse guard config invalid: instances");
  const instanceId = ++instanceSeq;
  let claimSeq = 0;

  const counts = { allowed: 0, suppressed: 0, cooldowns: 0 };
  const bySignal = new Map();
  const byReason = new Map();
  const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  const suppress = (reason, signals, score, retryAfterMs = null) => {
    counts.suppressed += 1;
    bump(byReason, reason);
    for (const s of signals) bump(bySignal, s);
    return verdict({
      allowed: false,
      action: retryAfterMs !== null && retryAfterMs > 0
        ? "suppress_bucket" : "suppress_event",
      reason, signals, score, retryAfterMs,
    });
  };

  const windowScore = (signalRows) => {
    const perSignal = new Map();
    let score = 0;
    for (const { signal } of signalRows) {
      const n = (perSignal.get(signal) ?? 0) + 1;
      perSignal.set(signal, n);
      if (n <= MAX_ABUSE_SIGNAL_CONTRIBUTIONS)
        score += ABUSE_SIGNAL_WEIGHTS[signal] ?? 0;
    }
    return score;
  };

  // Validate before touching the database: junk never writes.
  function validate(input) {
    if (!input || typeof input !== "object" || Array.isArray(input))
      return { verdict: suppress("abuse_input_invalid", [], null) };
    let bucketKey, nowMs, type, impressionId, creativeId,
      focusedContinuousMs, userAction, outcome;
    try {
      ({ bucketKey, nowMs, type, impressionId, creativeId,
         focusedContinuousMs, userAction, outcome } = input);
    } catch {
      return { verdict: suppress("abuse_unavailable", [], null) };
    }
    if (!isAbuseBucketKey(bucketKey) || !TYPE_SET.has(type) ||
        (impressionId !== undefined &&
         !isAbuseImpressionId(impressionId)))
      return { verdict: suppress("abuse_input_invalid", [], null) };
    if (typeof nowMs !== "number" || !Number.isFinite(nowMs) ||
        nowMs < 0)
      return { verdict: suppress("abuse_clock_invalid", [], null) };
    // creativeId is never required and never echoed.
    void creativeId;
    return { bucketKey, nowMs: Math.floor(nowMs), type,
      impressionId, focusedContinuousMs, userAction, outcome };
  }

  const intOrNull = (n) =>
    n === null || Number.isInteger(n) ? n : undefined;

  function shapeBucket(row) {
    if (!row || typeof row !== "object") return null;
    const lastSeen = intOrNull(row.last_seen_ms);
    const suppressedUntil = intOrNull(row.suppressed_until_ms);
    const version = intOrNull(row.version);
    if (!Number.isInteger(lastSeen) || lastSeen < 0 ||
        !Number.isInteger(suppressedUntil) || suppressedUntil < 0 ||
        !Number.isInteger(version) || version < 0)
      return null;
    return { lastSeen, suppressedUntil, version };
  }

  async function readState(s, digest, cutoff) {
    const bucketRow = await boundedAbuseOp(
      s.prepare(SHARED_ABUSE_SQL.bucket).bind(digest).first(),
      opTimeoutMs);
    if (bucketRow === null || bucketRow === undefined)
      return { bucket: null };
    const bucket = shapeBucket(bucketRow);
    if (!bucket) return null;
    const [events, signals, impressions] = await Promise.all([
      boundedAbuseOp(s.prepare(SHARED_ABUSE_SQL.events)
        .bind(digest, cutoff).all(), opTimeoutMs),
      boundedAbuseOp(s.prepare(SHARED_ABUSE_SQL.signals)
        .bind(digest).all(), opTimeoutMs),
      boundedAbuseOp(s.prepare(SHARED_ABUSE_SQL.impressions)
        .bind(digest, cutoff).all(), opTimeoutMs),
    ]);
    const rows = (r) => (Array.isArray(r?.results) ? r.results : null);
    const eventRows = rows(events);
    const signalRows = rows(signals);
    const impressionRows = rows(impressions);
    if (!eventRows || !signalRows || !impressionRows) return null;
    for (const e of eventRows)
      if (!Number.isInteger(e?.stamp_ms) || !TYPE_SET.has(e?.type) ||
          !(e.impression_digest === null ||
            typeof e.impression_digest === "string"))
        return null;
    for (const sig of signalRows)
      if (!Number.isInteger(sig?.stamp_ms) ||
          !(sig?.signal in ABUSE_SIGNAL_WEIGHTS))
        return null;
    for (const r of impressionRows)
      if (typeof r?.impression_digest !== "string" ||
          !Number.isInteger(r?.last_at_ms))
        return null;
    return { bucket, eventRows, signalRows, impressionRows };
  }

  async function attempt(v) {
    const { nowMs, type } = v;
    const cutoff = nowMs - cfg.windowMs;
    const digest = abuseDigest("bucket", v.bucketKey);
    const imp = v.impressionId === undefined
      ? null : abuseDigest("impression", v.impressionId);
    const s = session(db);
    await boundedAbuseOp(s.prepare(SHARED_ABUSE_SQL.ensureBucket)
      .bind(digest, nowMs, digest, nowMs, cutoff, maxKeys).run(),
      opTimeoutMs);
    const state = await readState(s, digest, cutoff);
    if (!state) return { verdict: suppress("abuse_unavailable", [], null) };
    if (!state.bucket)
      // Not created and not existing: live buckets at capacity.
      return { verdict: suppress("abuse_capacity", [], null,
        cfg.windowMs) };
    const { bucket, eventRows, signalRows, impressionRows } = state;
    if (nowMs < bucket.lastSeen)
      return { verdict: suppress("abuse_clock_invalid", [], null) };
    // Signals inside the window score; during cooldown the
    // memory guard does not prune, so all stored signals count.
    const liveSignals = bucket.suppressedUntil > nowMs
      ? signalRows
      : signalRows.filter((r) => r.stamp_ms > cutoff);
    if (bucket.suppressedUntil > nowMs)
      return { verdict: suppress("abuse_suppressed", [],
        windowScore(liveSignals), bucket.suppressedUntil - nowMs) };
    if (eventRows.length >= MAX_ABUSE_EVENTS_PER_BUCKET)
      return { verdict: suppress("abuse_capacity", [],
        windowScore(liveSignals), cfg.windowMs) };
    let row = imp
      ? impressionRows.find((r) => r.impression_digest === imp)
      : undefined;
    if (imp && !row &&
        impressionRows.length >= MAX_ABUSE_IMPRESSIONS_PER_BUCKET)
      return { verdict: suppress("abuse_capacity", [],
        windowScore(liveSignals), cfg.windowMs) };

    const signals = [];
    const priorCount = row ? (row[COUNT_COLUMN[type]] ?? 0) : 0;
    if (!Number.isInteger(priorCount) || priorCount < 0)
      return { verdict: suppress("abuse_unavailable", [], null) };
    if (row && priorCount >= cfg.duplicateLimit)
      signals.push("duplicate_storm");
    if (type === "viewable") {
      if (!row || row.served_at_ms === null)
        signals.push("viewable_without_served");
      if (v.userAction !== true &&
          !(typeof v.focusedContinuousMs === "number" &&
            Number.isFinite(v.focusedContinuousMs) &&
            v.focusedContinuousMs >= 1000))
        signals.push("subsecond_viewable_claim");
    }
    if (type === "clicked") {
      if (!row || row.viewable_at_ms === null)
        signals.push("click_without_viewable");
      if (row && row.served_at_ms !== null &&
          nowMs - row.served_at_ms < cfg.impossibleClickMs)
        signals.push("impossible_click_speed");
    }
    if (type === "receipt" &&
        (v.outcome === "duplicate" || v.outcome === "replay" ||
         (row && row.receipt_at_ms !== null)))
      signals.push("receipt_replay");
    if (type === "duplicate" &&
        eventRows.filter((e) => e.type === "duplicate").length >=
          cfg.duplicateLimit)
      signals.push("duplicate_storm");

    // Window-shape signals over the window including this event.
    const events = [...eventRows,
      { stamp_ms: nowMs, type, impression_digest: imp }];
    if (type === "served") {
      const burstCutoff = nowMs - cfg.burstWindowMs;
      const distinct = new Set(events
        .filter((e) => e.type === "served" &&
                       e.stamp_ms > burstCutoff &&
                       e.impression_digest !== null)
        .map((e) => e.impression_digest));
      if (distinct.size > cfg.burstLimit)
        signals.push("impression_burst");
    }
    if (type === "cap_refused" &&
        events.filter((e) => e.type === "cap_refused").length >=
          cfg.capProbeLimit)
      signals.push("cap_probing");
    if (type === "clicked") {
      const clicked = events.filter((e) => e.type === "clicked").length;
      const viewable =
        events.filter((e) => e.type === "viewable").length;
      if (clicked >= cfg.clickRatioMinClicks && viewable > 0 &&
          clicked / viewable > cfg.clickRatioMax &&
          !signals.includes("click_without_viewable"))
        signals.push("click_ratio_anomaly");
    }

    const uniqueSignals = [...new Set(signals)];
    const score = windowScore([...liveSignals,
      ...uniqueSignals.map((signal) => ({ signal }))]);
    const suppressedUntil = uniqueSignals.length &&
        score >= cfg.scoreThreshold
      ? nowMs + cfg.cooldownMs : bucket.suppressedUntil;

    // Write under the optimistic claim. Token is internal
    // bookkeeping (instance + sequence + bucket digest), never
    // identity, never echoed.
    const token = createHash("sha256")
      .update(`claim\0${instanceId}\0${++claimSeq}\0${digest}`)
      .digest("hex");
    const stmts = [
      s.prepare(SHARED_ABUSE_SQL.claim)
        .bind(token, digest, bucket.version),
      s.prepare(SHARED_ABUSE_SQL.pruneBucketEvents)
        .bind(digest, cutoff),
      s.prepare(SHARED_ABUSE_SQL.pruneBucketSignals)
        .bind(digest, cutoff),
      s.prepare(SHARED_ABUSE_SQL.pruneBucketImpressions)
        .bind(digest, cutoff),
      s.prepare(SHARED_ABUSE_SQL.insertEvent)
        .bind(digest, nowMs, type, imp, digest, token),
      ...uniqueSignals.map((signal) =>
        s.prepare(SHARED_ABUSE_SQL.insertSignal)
          .bind(digest, nowMs, signal, digest, token)),
    ];
    if (imp) {
      const next = {
        served_at_ms: row?.served_at_ms ?? null,
        viewable_at_ms: row?.viewable_at_ms ?? null,
        clicked_at_ms: row?.clicked_at_ms ?? null,
        receipt_at_ms: row?.receipt_at_ms ?? null,
      };
      if (type === "served" && next.served_at_ms === null)
        next.served_at_ms = nowMs;
      if (type === "viewable" && next.viewable_at_ms === null)
        next.viewable_at_ms = nowMs;
      if (type === "clicked" && next.clicked_at_ms === null)
        next.clicked_at_ms = nowMs;
      if (type === "receipt" && next.receipt_at_ms === null)
        next.receipt_at_ms = nowMs;
      const countsRow = {};
      for (const t of ABUSE_EVENT_TYPES)
        countsRow[COUNT_COLUMN[t]] =
          (row?.[COUNT_COLUMN[t]] ?? 0) + (t === type ? 1 : 0);
      stmts.push(s.prepare(SHARED_ABUSE_SQL.upsertImpression).bind(
        digest, imp, next.served_at_ms, next.viewable_at_ms,
        next.clicked_at_ms, next.receipt_at_ms, nowMs,
        countsRow.cnt_next, countsRow.cnt_served,
        countsRow.cnt_viewable, countsRow.cnt_clicked,
        countsRow.cnt_receipt, countsRow.cnt_cap_refused,
        countsRow.cnt_duplicate, digest, token));
    }
    stmts.push(s.prepare(SHARED_ABUSE_SQL.finishBucket)
      .bind(nowMs, suppressedUntil, digest, token));

    let results;
    if (typeof s.batch === "function") {
      results = await boundedAbuseOp(s.batch(stmts), opTimeoutMs);
      if (!Array.isArray(results) || results.length !== stmts.length)
        return { verdict: suppress("abuse_unavailable", [], null) };
    } else {
      results = [];
      for (const stmt of stmts)
        results.push(await boundedAbuseOp(stmt.run(), opTimeoutMs));
    }
    const claimChanges = changesOf(results[0]);
    const finishChanges = changesOf(results[results.length - 1]);
    if (claimChanges === null || finishChanges === null)
      return { verdict: suppress("abuse_unavailable", [], null) };
    if (claimChanges !== 1 || finishChanges !== 1)
      return { retry: true }; // another isolate wrote; recompute

    if (!uniqueSignals.length) {
      counts.allowed += 1;
      return { verdict: verdict({
        allowed: true, action: "allow", reason: null,
        signals: [], score, retryAfterMs: 0,
      }) };
    }
    if (score >= cfg.scoreThreshold) {
      counts.cooldowns += 1;
      return { verdict: suppress("abuse_suppressed", uniqueSignals,
        score, cfg.cooldownMs) };
    }
    return { verdict: suppress("abuse_suppressed", uniqueSignals,
      score) };
  }

  async function check(input) {
    const v = validate(input);
    if (v.verdict) return v.verdict;
    try {
      for (let i = 0; i < MAX_CLAIM_ATTEMPTS; i++) {
        const out = await attempt(v);
        if (!out.retry) return out.verdict;
        // Contention backoff so the in-flight writer can finish;
        // verdicts stay exact regardless of timing.
        await new Promise((resolve) =>
          globalThis.setTimeout(resolve, Math.min(2 ** i, 16)));
      }
      // Contention never settled: fail closed, record nothing
      // beyond what winning writers already recorded.
      return suppress("abuse_unavailable", [], null);
    } catch {
      return suppress("abuse_unavailable", [], null);
    }
  }

  const guard = Object.freeze({
    distributed: true,
    config: cfg,
    check,
    // Global expiry sweep for host cron; per-bucket pruning also
    // happens on every recorded check. Returns rows deleted, or
    // null on database failure (never throws into serving).
    prune: async (nowMs) => {
      if (typeof nowMs !== "number" || !Number.isFinite(nowMs) ||
          nowMs < 0)
        return null;
      const cutoff = Math.floor(nowMs) - cfg.windowMs;
      try {
        const s = session(db);
        const stmts = [
          s.prepare(SHARED_ABUSE_SQL.pruneEvents).bind(cutoff),
          s.prepare(SHARED_ABUSE_SQL.pruneSignals)
            .bind(cutoff, Math.floor(nowMs)),
          s.prepare(SHARED_ABUSE_SQL.pruneImpressions).bind(cutoff),
          s.prepare(SHARED_ABUSE_SQL.pruneBuckets)
            .bind(Math.floor(nowMs), cutoff),
        ];
        const results = typeof s.batch === "function"
          ? await boundedAbuseOp(s.batch(stmts), opTimeoutMs)
          : await Promise.all(stmts.map((stmt) =>
              boundedAbuseOp(stmt.run(), opTimeoutMs)));
        let total = 0;
        for (const r of results) {
          const n = changesOf(r);
          if (n === null) return null;
          total += n;
        }
        return total;
      } catch {
        return null;
      }
    },
    // Local (per-isolate) verdict counts only; live bucket count
    // lives in D1 and is not enumerated here.
    snapshot: () => Object.freeze({
      distributed: true,
      keys: null,
      maxKeys,
      allowed: counts.allowed,
      suppressed: counts.suppressed,
      cooldowns: counts.cooldowns,
      bySignal: Object.freeze(Object.fromEntries(
        [...bySignal.entries()].sort(([a], [b]) => a.localeCompare(b)))),
      byReason: Object.freeze(Object.fromEntries(
        [...byReason.entries()].sort(([a], [b]) => a.localeCompare(b)))),
      config: cfg,
    }),
  });
  BRAND.add(guard);
  return guard;
}

export const isSharedAdsAbuseGuard = (v) =>
  !!v && typeof v === "object" && BRAND.has(v);

// Process-wide named guard, mirroring adsAbuseGuardFor: routes
// asking for the same name share one window; reconfiguring
// throws.
export function sharedAdsAbuseGuardFor(name, config) {
  if (typeof name !== "string" || !name || name.length > 64 ||
      hasControls(name))
    throw new TypeError("abuse guard name invalid");
  const existing = NAMED.get(name);
  if (existing) {
    if (config !== undefined)
      throw new TypeError(
        `shared abuse guard already configured: ${name}`);
    return existing;
  }
  const guard = createSharedAdsAbuseGuard(config);
  NAMED.set(name, guard);
  return guard;
}

// Guard wrapper: same contract as withAdsAbuseGuard — missing
// or forged guard is 503 with the handler uncalled, suppressed
// is 403, handler errors propagate with the recorded event
// standing. Context comes only from authoritative host state.
export function withSharedAdsAbuseGuard(guard, handler) {
  if (typeof handler !== "function")
    throw new TypeError("abuse guard handler invalid");
  return async (request = {}, context = {}) => {
    if (!isSharedAdsAbuseGuard(guard))
      return abuseResponse({ reason: "abuse_unavailable" });
    const ctx = context && typeof context === "object" ? context : {};
    const result = await guard.check({
      bucketKey: ctx.bucketKey,
      nowMs: ctx.nowMs,
      type: ctx.type,
      impressionId: ctx.impressionId,
      creativeId: ctx.creativeId,
      focusedContinuousMs: ctx.focusedContinuousMs,
      userAction: ctx.userAction,
      outcome: ctx.outcome,
    });
    if (!result.allowed) return abuseResponse(result);
    return handler(request, context);
  };
}
