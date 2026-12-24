// Distributed ads rate limiter — D1-backed sliding window
// (house-only launch).
//
// The in-memory limiter (rate-limit.mjs) is single-isolate and
// refuses multi-instance deployment rather than multiplying its
// bound per isolate. This is the multi-isolate counterpart: the
// window lives in the one D1 database every isolate shares
// (migration 0013 on main; Space 0003), so next 60/min, impression 120/min, receipt
// 60/min, usage 30/min per bucket hold in total, not per isolate.
//
// Atomicity: admission is ONE conditional INSERT ... SELECT whose
// WHERE clause re-counts the live window, checks for a rewound
// clock (any future stamp for the bucket), and enforces the
// distinct-bucket capacity inside the same statement. SQLite/D1
// serialises writers, so isolates racing the last slot admit
// exactly one; there is no read-then-write window. The follow-up
// aggregate SELECT only shapes the verdict (remaining /
// retryAfterMs / denial reason) — it never decides admission.
// When the binding offers batch(), prune+insert+read run as one
// transaction; without it the insert is still atomic on its own.
// Reads go through withSession("first-primary") when offered so
// a lagging replica cannot shape a verdict from stale counts.
//
// Fail-closed contract (same taxonomy as rate-limit.mjs):
//   - junk bucket/surface/clock/cost: denied, nothing written,
//     database not touched;
//   - denied requests record nothing, so hammering cannot extend
//     its own window; retryAfterMs is exact from the oldest live
//     stamp;
//   - any database error or junk result shape: denied
//     rate_limit_unavailable, handler never called by the guard,
//     no memory fallback (a fallback would multiply the bound);
//   - capacity: a new bucket at maxKeys live buckets is denied
//     rather than evicting an active bucket and resetting it;
//   - raw bucket keys are SHA-256 digested before storage (same
//     digest as the memory limiter) and never echoed; snapshots
//     expose local counts by surface/reason only.
// Abuse bound only: grants no eligibility, lifts no cap (house
// cap 6 viewable/day stands), approves nothing — placeholder
// creatives serve nothing at any rate, revenue zero, pool 0.
//
// Host supplies db (D1 binding), nowMs, and the bucket key from
// authoritative server context — never query/body. Every isolate
// must bind the SAME database; separate databases multiply the
// bound undetectably (pinned in tests, as with shared-store).
// No network/clock/env access here beyond the injected binding.
// PASS 326 selective hardening (nordicnode0012@gmail.com Space59
// PASS 326 tar c85bf516 vs 29ccfb9, rate-limit dbea6c22 spec cd904e18;
// repo-native port, not verbatim): check/peek are bounded in
// time. A hung D1 binding previously hung the request path
// forever; now it denies rate_limit_unavailable at the bound,
// a late landing is ignored (its stamp, if the insert landed,
// still counts against the window — fail closed) and a late
// rejection is swallowed.

import {
  RATE_LIMIT_SURFACES,
  isRateLimitBucketKey,
  rateLimitBucketDigest,
  rateLimitResponse,
  resolveRateLimits,
} from "./rate-limit.mjs";

const SURFACE_SET = new Set(RATE_LIMIT_SURFACES);
const DEFAULT_MAX_KEYS = 10_000;
/** Hard ceiling for one check/peek; config may only lower it. */
export const RATE_LIMIT_CHECK_TIMEOUT_MS = 2_000;
const CHECK_TIMED_OUT = Symbol("rate_limit_check_timed_out");
const MAX_MAX_KEYS = 1_000_000;
const BRAND = new WeakSet();
const NAMED = new Map();
const isPosInt = (n) => Number.isInteger(n) && n > 0;
const hasControls = (t) =>
  [...t].some((ch) => ch.codePointAt(0) < 32 || ch.codePointAt(0) === 127);

// Admission statement. Bind order:
//   digest, surface, nowMs, cost,
//   digest, surface, nowMs            (rewound-clock guard)
//   digest, surface, cutoff, nowMs, cost, limit   (window count)
//   digest, surface, cutoff, nowMs    (bucket already live?)
//   surface, cutoff, nowMs, maxKeys   (distinct-bucket capacity)
export const DISTRIBUTED_LIMITER_SQL = Object.freeze({
  admit: `INSERT INTO ads_rate_limit_events
      (bucket_digest, surface, stamp_ms, cost)
    SELECT ?, ?, ?, ?
    WHERE NOT EXISTS (
      SELECT 1 FROM ads_rate_limit_events
      WHERE bucket_digest = ? AND surface = ? AND stamp_ms > ?)
    AND (SELECT COALESCE(SUM(cost), 0) FROM ads_rate_limit_events
      WHERE bucket_digest = ? AND surface = ?
        AND stamp_ms > ? AND stamp_ms <= ?) + ? <= ?
    AND (EXISTS (
        SELECT 1 FROM ads_rate_limit_events
        WHERE bucket_digest = ? AND surface = ?
          AND stamp_ms > ? AND stamp_ms <= ?)
      OR (SELECT COUNT(DISTINCT bucket_digest)
          FROM ads_rate_limit_events
          WHERE surface = ? AND stamp_ms > ? AND stamp_ms <= ?) < ?)`,
  // Verdict shaping only. Bind: digest, surface, cutoff, nowMs,
  // digest, surface, surface, cutoff, nowMs.
  window: `SELECT
      (SELECT COALESCE(SUM(cost), 0) FROM ads_rate_limit_events
        WHERE bucket_digest = ? AND surface = ?
          AND stamp_ms > ? AND stamp_ms <= ?) AS used,
      (SELECT MIN(stamp_ms) FROM ads_rate_limit_events
        WHERE bucket_digest = ? AND surface = ?
          AND stamp_ms > ? AND stamp_ms <= ?) AS oldest,
      (SELECT MAX(stamp_ms) FROM ads_rate_limit_events
        WHERE bucket_digest = ? AND surface = ?) AS newest,
      (SELECT COUNT(DISTINCT bucket_digest)
        FROM ads_rate_limit_events
        WHERE surface = ? AND stamp_ms > ? AND stamp_ms <= ?) AS buckets`,
  pruneBucket: `DELETE FROM ads_rate_limit_events
    WHERE bucket_digest = ? AND surface = ? AND stamp_ms <= ?`,
  pruneAll: `DELETE FROM ads_rate_limit_events WHERE stamp_ms <= ?`,
});

const deny = (surface, reason, extra = {}) => Object.freeze({
  allowed: false,
  distributed: true,
  surface: SURFACE_SET.has(surface) ? surface : null,
  reason,
  limit: extra.limit ?? null,
  windowMs: extra.windowMs ?? null,
  remaining: 0,
  retryAfterMs: extra.retryAfterMs ?? null,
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

// One limiter per isolate over the shared database; create at
// module scope. instances/deployment are accepted (this limiter
// IS the multi-isolate answer) but junk values throw at wiring.
export function createDistributedAdsRateLimiter({
  db, limits, maxKeys = DEFAULT_MAX_KEYS, instances, deployment,
  checkTimeoutMs = RATE_LIMIT_CHECK_TIMEOUT_MS,
} = {}) {
  if (!db || typeof db.prepare !== "function")
    throw new TypeError(
      "createDistributedAdsRateLimiter requires a D1 binding (db.prepare)");
  const resolved = resolveRateLimits(limits);
  if (!isPosInt(maxKeys) || maxKeys > MAX_MAX_KEYS)
    throw new TypeError("rate limit config invalid: maxKeys");
  if (deployment !== undefined && deployment !== "single" &&
      deployment !== "multi")
    throw new TypeError("rate limit config invalid: deployment");
  if (instances !== undefined && !isPosInt(instances))
    throw new TypeError("rate limit config invalid: instances");
  if (!isPosInt(checkTimeoutMs) ||
      checkTimeoutMs > RATE_LIMIT_CHECK_TIMEOUT_MS)
    throw new TypeError("rate limit config invalid: checkTimeoutMs");
  const maxWindowMs = Math.max(
    ...RATE_LIMIT_SURFACES.map((s) => resolved[s].windowMs));

  const counts = { allowed: 0, denied: 0 };
  const byReason = new Map();
  const bySurface = new Map();
  const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  const record = (surface, reason) => {
    if (reason === null) counts.allowed += 1;
    else { counts.denied += 1; bump(byReason, reason); }
    if (SURFACE_SET.has(surface)) bump(bySurface, surface);
  };
  const denied = (surface, reason, extra) => {
    record(surface, reason);
    return deny(surface, reason, extra);
  };

  // Validate before touching the database: junk never writes.
  function validate(input) {
    if (!input || typeof input !== "object" || Array.isArray(input))
      return { verdict: denied(null, "rate_limit_surface_invalid") };
    let surface, bucketKey, nowMs, cost;
    try {
      ({ surface, bucketKey, nowMs, cost = 1 } = input);
    } catch {
      return { verdict: denied(null, "rate_limit_unavailable") };
    }
    if (!SURFACE_SET.has(surface))
      return { verdict: denied(surface, "rate_limit_surface_invalid") };
    const { limit, windowMs } = resolved[surface];
    if (!isRateLimitBucketKey(bucketKey))
      return { verdict: denied(surface, "rate_limit_key_invalid",
        { limit, windowMs }) };
    if (typeof nowMs !== "number" || !Number.isFinite(nowMs) || nowMs < 0)
      return { verdict: denied(surface, "rate_limit_clock_invalid",
        { limit, windowMs }) };
    if (!isPosInt(cost) || cost > limit)
      return { verdict: denied(surface, "rate_limit_cost_invalid",
        { limit, windowMs }) };
    return { surface, bucketKey, nowMs: Math.floor(nowMs), cost,
      limit, windowMs };
  }

  const windowBinds = (digest, surface, cutoff, nowMs) => [
    digest, surface, cutoff, nowMs,
    digest, surface, cutoff, nowMs,
    digest, surface,
    surface, cutoff, nowMs,
  ];

  function shapeWindow(row) {
    if (!row || typeof row !== "object") return null;
    const { used, oldest, newest, buckets } = row;
    if (!Number.isInteger(used) || used < 0) return null;
    if (!(oldest === null || Number.isInteger(oldest))) return null;
    if (!(newest === null || Number.isInteger(newest))) return null;
    if (!Number.isInteger(buckets) || buckets < 0) return null;
    return { used, oldest, newest, buckets };
  }

  async function evaluate(input, commit, live = { active: true }) {
    // After a timeout the verdict is already denied; a late
    // landing must not record a second verdict in the snapshot.
    const deniedLive = (surface, reason, extra) =>
      live.active ? denied(surface, reason, extra)
        : deny(surface, reason, extra);
    const v = validate(input);
    if (v.verdict) return v.verdict;
    const { surface, nowMs, cost, limit, windowMs } = v;
    const digest = rateLimitBucketDigest(surface, v.bucketKey);
    const cutoff = nowMs - windowMs;
    try {
      const s = session(db);
      let admitted = null;
      let row;
      if (commit) {
        const pruneStmt = s.prepare(DISTRIBUTED_LIMITER_SQL.pruneBucket)
          .bind(digest, surface, cutoff);
        const admitStmt = s.prepare(DISTRIBUTED_LIMITER_SQL.admit).bind(
          digest, surface, nowMs, cost,
          digest, surface, nowMs,
          digest, surface, cutoff, nowMs, cost, limit,
          digest, surface, cutoff, nowMs,
          surface, cutoff, nowMs, maxKeys);
        const windowStmt = s.prepare(DISTRIBUTED_LIMITER_SQL.window)
          .bind(...windowBinds(digest, surface, cutoff, nowMs));
        if (typeof s.batch === "function") {
          const [, insert, read] = await s.batch(
            [pruneStmt, admitStmt, windowStmt]);
          admitted = changesOf(insert);
          row = read?.results?.[0] ?? null;
        } else {
          await pruneStmt.run();
          admitted = changesOf(await admitStmt.run());
          row = await windowStmt.first();
        }
        if (admitted === null || admitted > 1)
          return deniedLive(surface, "rate_limit_unavailable",
            { limit, windowMs });
      } else {
        row = await s.prepare(DISTRIBUTED_LIMITER_SQL.window)
          .bind(...windowBinds(digest, surface, cutoff, nowMs)).first();
      }
      const w = shapeWindow(row);
      if (!w)
        return deniedLive(surface, "rate_limit_unavailable",
          { limit, windowMs });

      if (commit && admitted === 1) {
        if (live.active) record(surface, null);
        return Object.freeze({
          allowed: true, distributed: true, surface, reason: null,
          limit, windowMs,
          remaining: Math.max(0, limit - w.used),
          retryAfterMs: 0,
        });
      }
      // Denied (or peek): name the exact reason from the same
      // state the admission statement saw.
      if (w.newest !== null && w.newest > nowMs)
        return deniedLive(surface, "rate_limit_clock_invalid",
          { limit, windowMs });
      if (w.used + cost > limit)
        return deniedLive(surface, "rate_limited", {
          limit, windowMs,
          retryAfterMs: w.oldest === null ? windowMs
            : Math.max(1, w.oldest + windowMs - nowMs),
        });
      if (w.used === 0 && w.buckets >= maxKeys)
        return deniedLive(surface, "rate_limit_capacity",
          { limit, windowMs, retryAfterMs: windowMs });
      if (!commit) {
        return Object.freeze({
          allowed: true, distributed: true, surface, reason: null,
          limit, windowMs, remaining: limit - w.used - cost,
          retryAfterMs: 0,
        });
      }
      // Admission refused but state says it should have passed:
      // a concurrent writer changed state between statements, or
      // the binding lied. Fail closed, never guess allowed.
      return deniedLive(surface, "rate_limit_unavailable",
        { limit, windowMs });
    } catch {
      return deniedLive(surface, "rate_limit_unavailable",
        { limit, windowMs });
    }
  }

  async function boundedEvaluate(input, commit) {
    const live = { active: true };
    const work = evaluate(input, commit, live);
    void Promise.resolve(work).catch(() => {});
    // AbortSignal.timeout: no clock/timer globals in module
    // (source-scan contract), host runtime owns the deadline.
    const signal = globalThis.AbortSignal.timeout(checkTimeoutMs);
    const raced = await Promise.race([
      work,
      new Promise((resolve) => {
        if (signal.aborted) resolve(CHECK_TIMED_OUT);
        else signal.addEventListener("abort",
          () => resolve(CHECK_TIMED_OUT), { once: true });
      }),
    ]);
    if (raced !== CHECK_TIMED_OUT) return raced;
    live.active = false;
    let surface = null;
    try { surface = input?.surface ?? null; } catch { /* junk */ }
    const known = SURFACE_SET.has(surface) ? resolved[surface] : null;
    return denied(surface, "rate_limit_unavailable", known
      ? { limit: known.limit, windowMs: known.windowMs } : {});
  }

  const limiter = Object.freeze({
    distributed: true,
    limits: resolved,
    // Records the request when admitted. Denials record nothing.
    check: (input) => boundedEvaluate(input, true),
    // Same verdict without recording.
    peek: (input) => boundedEvaluate(input, false),
    // Global expiry sweep for host cron; per-bucket pruning also
    // happens on every check. Returns rows deleted, or null on
    // database failure (never throws into serving).
    prune: async (nowMs) => {
      if (typeof nowMs !== "number" || !Number.isFinite(nowMs) ||
          nowMs < 0)
        return null;
      try {
        const result = await session(db)
          .prepare(DISTRIBUTED_LIMITER_SQL.pruneAll)
          .bind(Math.floor(nowMs) - maxWindowMs).run();
        return changesOf(result);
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
      denied: counts.denied,
      bySurface: Object.freeze(Object.fromEntries(
        [...bySurface.entries()].sort(([a], [b]) => a.localeCompare(b)))),
      byReason: Object.freeze(Object.fromEntries(
        [...byReason.entries()].sort(([a], [b]) => a.localeCompare(b)))),
      limits: resolved,
    }),
  });
  BRAND.add(limiter);
  return limiter;
}

export const isDistributedAdsRateLimiter = (v) =>
  !!v && typeof v === "object" && BRAND.has(v);

// Process-wide named limiter, mirroring adsRateLimiterFor: routes
// asking for the same name share one bound; reconfiguring throws.
export function distributedAdsRateLimiterFor(name, config) {
  if (typeof name !== "string" || !name || name.length > 64 ||
      hasControls(name))
    throw new TypeError("rate limit name invalid");
  const existing = NAMED.get(name);
  if (existing) {
    if (config !== undefined)
      throw new TypeError(
        `distributed rate limiter already configured: ${name}`);
    return existing;
  }
  const limiter = createDistributedAdsRateLimiter(config);
  NAMED.set(name, limiter);
  return limiter;
}

// Guard wrapper: same contract as withAdsRateLimit — missing or
// forged limiter is 503 with the handler uncalled, limited is
// 429 + retry-after, handler errors propagate with the stamp
// standing. Context comes only from authoritative host state.
export function withDistributedAdsRateLimit(limiter, handler) {
  if (typeof handler !== "function")
    throw new TypeError("rate limit handler invalid");
  return async (request = {}, context = {}) => {
    if (!isDistributedAdsRateLimiter(limiter))
      return rateLimitResponse({ reason: "rate_limit_unavailable" });
    const ctx = context && typeof context === "object" ? context : {};
    const verdict = await limiter.check({
      surface: ctx.surface,
      bucketKey: ctx.bucketKey,
      nowMs: ctx.nowMs,
      cost: ctx.cost,
    });
    if (!verdict.allowed) return rateLimitResponse(verdict);
    return handler(request, context);
  };
}
