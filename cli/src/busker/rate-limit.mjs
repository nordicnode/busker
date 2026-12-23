// Ads rate limiting for Busker CLI house ads (section 8).
//
// Client-side courtesy/abuse brake for the ads surfaces the CLI
// can call: the /v1/ads/next decision, impression events, /ad
// opens and /usage ads. Legit cadence is slow (60s rotation, cap
// 6 viewable/day, one click per impression), so the defaults sit
// far above it and only bite on loops, retry storms or forks
// hammering the backend. This is NOT the security boundary — a
// modified client can drop it — the backend must enforce its own
// limits; a backend 429 is honoured here via noteServerRateLimited
// so a well-behaved CLI backs off instead of retrying into it.
//
// Fail closed: unknown surface, junk/missing/backwards clock and
// junk config never widen the allowance. Host config can only
// TIGHTEN a default (lower limit, longer window), never lift it,
// mirroring the cap-6 clamp in impression.mjs. Denied attempts
// are not recorded, so hammering cannot extend its own lockout
// and recovery happens exactly one window after the oldest
// counted call. A server cooldown can only extend, never shrink.
//
// Privacy: buckets are per-surface only. No identity, install
// hash, prompt, code, path or creative data is accepted or
// stored; snapshot() exposes counts and cooldowns only.
// Pure/host-injected: no network, storage, env or clock; the
// host supplies nowMs on every call. Placeholder creatives still
// serve nothing and revenue stays 0 — limiting grants nothing.

export const RATE_LIMIT_REASON = "rate_limited";
export const RATE_LIMIT_INVALID_REASON = "invalid_input";

export const RATE_LIMIT_SURFACES = Object.freeze([
  "next", "impression", "ad_open", "usage",
]);

// Defaults vs legit cadence: next ~1/min rotation (+session
// starts), impression <=3 events per showing, /ad 1 per
// impression, /usage human-typed. All far below these ceilings.
export const DEFAULT_RATE_LIMITS = Object.freeze({
  next: Object.freeze({ limit: 30, windowMs: 60_000 }),
  impression: Object.freeze({ limit: 60, windowMs: 60_000 }),
  ad_open: Object.freeze({ limit: 10, windowMs: 60_000 }),
  usage: Object.freeze({ limit: 30, windowMs: 60_000 }),
});

export const MAX_WINDOW_MS = 3_600_000; // 1h tightening ceiling
export const DEFAULT_COOLDOWN_MS = 60_000;
export const MAX_COOLDOWN_MS = 3_600_000;

const SURFACES = new Set(RATE_LIMIT_SURFACES);
const isNow = (v) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;

// Sanitize host config: per surface, junk falls back to the
// default and valid values can only tighten it (limit 0 blocks
// the surface outright; a longer window is stricter). Unknown
// surfaces/fields are ignored, never echoed.
export function normalizeRateLimitConfig(input) {
  const src = input && typeof input === "object" ? input : {};
  const out = {};
  for (const surface of RATE_LIMIT_SURFACES) {
    const d = DEFAULT_RATE_LIMITS[surface];
    const raw = src[surface];
    const cfg = raw && typeof raw === "object" ? raw : {};
    out[surface] = Object.freeze({
      limit: Number.isInteger(cfg.limit) && cfg.limit >= 0
        ? Math.min(cfg.limit, d.limit) : d.limit,
      windowMs: Number.isInteger(cfg.windowMs) && cfg.windowMs > 0
        ? Math.min(Math.max(cfg.windowMs, d.windowMs), MAX_WINDOW_MS)
        : d.windowMs,
    });
  }
  return Object.freeze(out);
}

// Parse a backend Retry-After value into a cooldown. Accepts
// delta-seconds (number or numeric string) only; an HTTP-date
// or any junk fails closed to the default cooldown rather than
// retrying immediately. Clamped to [0, MAX_COOLDOWN_MS]; an
// explicit 0 from the server is honoured (no cooldown added).
export function parseRetryAfterMs(value) {
  const secs = typeof value === "number" ? value
    : typeof value === "string" && /^\d+$/.test(value.trim())
      ? Number(value.trim()) : NaN;
  if (!Number.isFinite(secs) || secs < 0) return DEFAULT_COOLDOWN_MS;
  return Math.min(Math.floor(secs) * 1000, MAX_COOLDOWN_MS);
}

export function createAdsRateLimiter({ limits } = {}) {
  const config = normalizeRateLimitConfig(limits);
  // surface -> { stamps: number[] (allowed calls, ascending,
  // length <= limit), cooldownUntil: number }
  const buckets = new Map(RATE_LIMIT_SURFACES.map((s) =>
    [s, { stamps: [], cooldownUntil: 0 }]));

  // Drop stamps at/before the window edge. A backwards clock
  // expires nothing early: future stamps stay counted.
  function prune(bucket, surface, nowMs) {
    const cutoff = nowMs - config[surface].windowMs;
    let i = 0;
    while (i < bucket.stamps.length && bucket.stamps[i] <= cutoff) i++;
    if (i) bucket.stamps.splice(0, i);
  }

  function verdict(surface, nowMs, consume) {
    if (!SURFACES.has(surface) || !isNow(nowMs))
      return Object.freeze({
        allowed: false, surface: SURFACES.has(surface) ? surface : null,
        reason: RATE_LIMIT_INVALID_REASON, limit: null,
        remaining: 0, retryAfterMs: null, windowMs: null,
      });
    const { limit, windowMs } = config[surface];
    const bucket = buckets.get(surface);
    prune(bucket, surface, nowMs);
    const used = bucket.stamps.length;
    const cooldownMs = bucket.cooldownUntil - nowMs;
    if (cooldownMs > 0 || used >= limit) {
      const windowRetry = used >= limit && used > 0
        ? bucket.stamps[0] + windowMs - nowMs : 0;
      return Object.freeze({
        allowed: false, surface, reason: RATE_LIMIT_REASON,
        limit, remaining: 0,
        retryAfterMs: Math.max(cooldownMs, windowRetry, 1),
        windowMs,
      });
    }
    if (consume) bucket.stamps.push(nowMs);
    return Object.freeze({
      allowed: true, surface, reason: "none", limit,
      remaining: limit - used - (consume ? 1 : 0),
      retryAfterMs: 0, windowMs,
    });
  }

  const api = {
    config,
    // Consume one allowance if available.
    tryAcquire: (surface, nowMs) => verdict(surface, nowMs, true),
    // Peek without consuming (e.g. hide the slot pre-render).
    check: (surface, nowMs) => verdict(surface, nowMs, false),
    // Run fn only if allowed; the allowance is consumed first,
    // so a throwing/rejecting fn cannot refund itself into a
    // retry loop. Denied: fn is never called.
    guard(surface, nowMs, fn) {
      const v = verdict(surface, nowMs, true);
      if (!v.allowed) return Object.freeze({ ...v, result: null });
      if (typeof fn !== "function")
        return Object.freeze({
          ...v, allowed: false, reason: RATE_LIMIT_INVALID_REASON,
          result: null,
        });
      return Object.freeze({ ...v, result: fn() });
    },
    // Backend said 429: cool this surface down. retryAfterMs is
    // already-parsed milliseconds (see parseRetryAfterMs for the
    // header); junk fails closed to the default, the clamp caps
    // it, and a later shorter note never shrinks the cooldown.
    noteServerRateLimited(surface, retryAfterMs, nowMs) {
      if (!SURFACES.has(surface) || !isNow(nowMs)) return null;
      const ms = typeof retryAfterMs === "number" &&
          Number.isFinite(retryAfterMs) && retryAfterMs >= 0
        ? Math.min(Math.floor(retryAfterMs), MAX_COOLDOWN_MS)
        : DEFAULT_COOLDOWN_MS;
      const bucket = buckets.get(surface);
      bucket.cooldownUntil = Math.max(bucket.cooldownUntil, nowMs + ms);
      return Object.freeze({
        surface, cooldownUntil: bucket.cooldownUntil,
        cooldownMs: bucket.cooldownUntil - nowMs,
      });
    },
    // Counts/cooldowns only — no keys, no identity, no stamps.
    // Junk nowMs reports every surface at its last known state
    // with remaining 0 rather than inventing a fresh allowance.
    snapshot(nowMs) {
      const out = {};
      for (const surface of RATE_LIMIT_SURFACES) {
        const { limit, windowMs } = config[surface];
        const bucket = buckets.get(surface);
        if (isNow(nowMs)) prune(bucket, surface, nowMs);
        out[surface] = Object.freeze({
          limit, windowMs, used: bucket.stamps.length,
          remaining: isNow(nowMs) &&
              bucket.cooldownUntil <= nowMs
            ? Math.max(0, limit - bucket.stamps.length) : 0,
          cooldownMs: isNow(nowMs)
            ? Math.max(0, bucket.cooldownUntil - nowMs) : null,
        });
      }
      return Object.freeze(out);
    },
  };
  return Object.freeze(api);
}
