// Ads rate limit — fail-closed abuse bound for ads surfaces
// (house-only launch).
//
// Bounds request volume per host-supplied bucket (e.g. the opaque
// installDayHash, or a host-derived network bucket) per surface, so
// a buggy or hostile client cannot hammer /v1/ads/next, impression,
// receipt, or usage — and cannot use volume to probe the cap,
// dedupe, or approval gates. This is an abuse bound only: it never
// grants eligibility, never lifts the house cap of 6 viewable/day,
// never approves a creative, and placeholder creatives still serve
// nothing at any rate.
//
// Fail-closed contract:
//   - missing/junk bucket key, unknown surface, junk or rewound
//     clock, junk/over-limit cost: denied, nothing recorded;
//   - denied requests are NOT recorded, so retrying cannot extend
//     its own window (retryAfterMs is exact and shrinks);
//   - memory is bounded (maxKeys, per-key log <= limit); a new key
//     at capacity is denied rather than evicting an active key,
//     which would silently reset that key's limit;
//   - raw bucket keys are never stored or echoed: only their
//     SHA-256 digest keys the window, and snapshots expose counts
//     by surface/reason only (no prompt/code/path/identity);
//   - invalid configuration throws at wiring time; overrides are
//     clamped to hard ceilings so config cannot disable the bound;
//   - the in-memory limiter is single-isolate (distributed:false).
//     Declaring multi-instance deployment refuses every check
//     rather than multiplying the limit per isolate — multi-isolate
//     hosts must put a platform/D1/KV limiter in front, exactly as
//     the shared store requires D1 counters;
//   - the guard wrapper never passes a request through when the
//     limiter is missing/forged: 503, handler not called.
//
// Pure and sync: no network, clock, storage, or env access. The
// host supplies nowMs and the bucket key from authoritative server
// context — never from query/body, so a client cannot rotate keys
// to reset its own limit or spend another bucket's allowance.

import { createHash } from "node:crypto";

export const RATE_LIMIT_SURFACES = Object.freeze([
  "next",
  "impression",
  "receipt",
  "usage",
]);

export const RATE_LIMIT_REASONS = Object.freeze([
  "rate_limited",
  "rate_limit_key_invalid",
  "rate_limit_surface_invalid",
  "rate_limit_clock_invalid",
  "rate_limit_cost_invalid",
  "rate_limit_capacity",
  "rate_limit_not_distributed",
  "rate_limit_unavailable",
]);

// Default abuse bounds per bucket per minute. Legitimate cadence is
// far below these (rotation 60s, cap 6 viewable/day); they exist to
// stop hammering/probing, not to shape normal use. Hosts may lower
// them, or raise them only to the hard ceilings below.
export const DEFAULT_RATE_LIMITS = Object.freeze({
  next: Object.freeze({ limit: 60, windowMs: 60_000 }),
  impression: Object.freeze({ limit: 120, windowMs: 60_000 }),
  receipt: Object.freeze({ limit: 60, windowMs: 60_000 }),
  usage: Object.freeze({ limit: 30, windowMs: 60_000 }),
});

const MAX_LIMIT = 10_000;
const MAX_WINDOW_MS = 86_400_000;
const MIN_WINDOW_MS = 1_000;
const DEFAULT_MAX_KEYS = 10_000;
const MAX_MAX_KEYS = 1_000_000;
const SURFACE_SET = new Set(RATE_LIMIT_SURFACES);
const BRAND = new WeakSet();
const NAMED = new Map();

const isPosInt = (n) => Number.isInteger(n) && n > 0;
const hasControls = (t) =>
  [...t].some((ch) => ch.codePointAt(0) < 32 || ch.codePointAt(0) === 127);
const isBucketKey = (k) =>
  typeof k === "string" && k.length >= 1 && k.length <= 256 &&
  !hasControls(k);
const digest = (surface, key) =>
  createHash("sha256").update(`${surface}\0${key}`).digest("hex");

function resolveLimits(overrides) {
  if (overrides === undefined) return DEFAULT_RATE_LIMITS;
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides))
    throw new TypeError("rate limit config invalid");
  const out = {};
  for (const surface of RATE_LIMIT_SURFACES) {
    const base = DEFAULT_RATE_LIMITS[surface];
    const o = overrides[surface];
    if (o === undefined) { out[surface] = base; continue; }
    if (!o || typeof o !== "object" || Array.isArray(o))
      throw new TypeError(`rate limit config invalid: ${surface}`);
    for (const k of Object.keys(o))
      if (k !== "limit" && k !== "windowMs")
        throw new TypeError(`rate limit config invalid: ${surface}.${k}`);
    const limit = o.limit === undefined ? base.limit : o.limit;
    const windowMs = o.windowMs === undefined ? base.windowMs : o.windowMs;
    if (!isPosInt(limit) || limit > MAX_LIMIT)
      throw new TypeError(`rate limit config invalid: ${surface}.limit`);
    if (!isPosInt(windowMs) || windowMs < MIN_WINDOW_MS ||
        windowMs > MAX_WINDOW_MS)
      throw new TypeError(`rate limit config invalid: ${surface}.windowMs`);
    out[surface] = Object.freeze({ limit, windowMs });
  }
  for (const k of Object.keys(overrides))
    if (!SURFACE_SET.has(k))
      throw new TypeError(`rate limit config invalid: ${k}`);
  return Object.freeze(out);
}

const deny = (surface, reason, extra = {}) => Object.freeze({
  allowed: false,
  surface: SURFACE_SET.has(surface) ? surface : null,
  reason,
  limit: extra.limit ?? null,
  windowMs: extra.windowMs ?? null,
  remaining: 0,
  retryAfterMs: extra.retryAfterMs ?? null,
});

// One limiter per process (or per name, below). `instances` /
// `deployment:"multi"` declare multi-isolate hosting: the memory
// limiter then refuses everything instead of multiplying limits.
export function createAdsRateLimiter({
  limits,
  maxKeys = DEFAULT_MAX_KEYS,
  instances,
  deployment,
} = {}) {
  const resolved = resolveLimits(limits);
  if (!isPosInt(maxKeys) || maxKeys > MAX_MAX_KEYS)
    throw new TypeError("rate limit config invalid: maxKeys");
  const multi = deployment === "multi" ||
    (Number.isInteger(instances) && instances > 1);
  if (deployment !== undefined && deployment !== "single" &&
      deployment !== "multi")
    throw new TypeError("rate limit config invalid: deployment");
  if (instances !== undefined && !isPosInt(instances))
    throw new TypeError("rate limit config invalid: instances");

  // digest -> { stamps: number[] (ascending), lastSeen }
  const windows = new Map();
  const counts = { allowed: 0, denied: 0 };
  const byReason = new Map();
  const bySurface = new Map();
  const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  const record = (surface, reason) => {
    if (reason === null) counts.allowed += 1;
    else { counts.denied += 1; bump(byReason, reason); }
    if (SURFACE_SET.has(surface)) bump(bySurface, surface);
  };

  const prune = (entry, nowMs, windowMs) => {
    const cutoff = nowMs - windowMs;
    let i = 0;
    while (i < entry.stamps.length && entry.stamps[i] <= cutoff) i += 1;
    if (i) entry.stamps.splice(0, i);
  };
  // Drop fully-expired keys so capacity recovers without ever
  // evicting a key that still has live stamps.
  const sweep = (nowMs) => {
    for (const [id, entry] of windows) {
      const surface = id.slice(0, id.indexOf(":"));
      prune(entry, nowMs, resolved[surface].windowMs);
      if (!entry.stamps.length) windows.delete(id);
    }
  };

  function evaluate(input, commit) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      record(null, "rate_limit_surface_invalid");
      return deny(null, "rate_limit_surface_invalid");
    }
    let surface, bucketKey, nowMs, cost;
    try {
      ({ surface, bucketKey, nowMs, cost = 1 } = input);
    } catch {
      record(null, "rate_limit_unavailable");
      return deny(null, "rate_limit_unavailable");
    }
    if (multi) {
      record(surface, "rate_limit_not_distributed");
      return deny(surface, "rate_limit_not_distributed");
    }
    if (!SURFACE_SET.has(surface)) {
      record(surface, "rate_limit_surface_invalid");
      return deny(surface, "rate_limit_surface_invalid");
    }
    const { limit, windowMs } = resolved[surface];
    if (!isBucketKey(bucketKey)) {
      record(surface, "rate_limit_key_invalid");
      return deny(surface, "rate_limit_key_invalid", { limit, windowMs });
    }
    if (typeof nowMs !== "number" || !Number.isFinite(nowMs) || nowMs < 0) {
      record(surface, "rate_limit_clock_invalid");
      return deny(surface, "rate_limit_clock_invalid", { limit, windowMs });
    }
    if (!isPosInt(cost) || cost > limit) {
      record(surface, "rate_limit_cost_invalid");
      return deny(surface, "rate_limit_cost_invalid", { limit, windowMs });
    }
    const id = `${surface}:${digest(surface, bucketKey)}`;
    let entry = windows.get(id);
    if (entry && nowMs < entry.lastSeen) {
      // Rewound clock must not reset or extend a window.
      record(surface, "rate_limit_clock_invalid");
      return deny(surface, "rate_limit_clock_invalid", { limit, windowMs });
    }
    if (!entry) {
      if (windows.size >= maxKeys) sweep(nowMs);
      if (windows.size >= maxKeys) {
        record(surface, "rate_limit_capacity");
        return deny(surface, "rate_limit_capacity",
          { limit, windowMs, retryAfterMs: windowMs });
      }
      entry = { stamps: [], lastSeen: nowMs };
      if (commit) windows.set(id, entry);
    }
    prune(entry, nowMs, windowMs);
    if (entry.stamps.length + cost > limit) {
      const oldest = entry.stamps[0];
      record(surface, "rate_limited");
      return deny(surface, "rate_limited", {
        limit, windowMs,
        retryAfterMs: Math.max(1, oldest + windowMs - nowMs),
      });
    }
    if (commit) {
      for (let i = 0; i < cost; i += 1) entry.stamps.push(nowMs);
      entry.lastSeen = nowMs;
      record(surface, null);
    }
    return Object.freeze({
      allowed: true,
      surface,
      reason: null,
      limit,
      windowMs,
      remaining: limit - entry.stamps.length - (commit ? 0 : cost),
      retryAfterMs: 0,
    });
  }

  const limiter = Object.freeze({
    distributed: false,
    limits: resolved,
    // Records the request when allowed. Denials record nothing.
    check: (input) => evaluate(input, true),
    // Same verdict without recording (and without counting in
    // snapshot allowed totals when it would pass).
    peek: (input) => evaluate(input, false),
    snapshot: () => Object.freeze({
      distributed: false,
      keys: windows.size,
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

export const isAdsRateLimiter = (v) =>
  !!v && typeof v === "object" && BRAND.has(v);

// Shared with distributed-limiter.mjs so the D1 bound resolves the
// exact same limits, bucket-key shape, and digest as memory.
export const resolveRateLimits = resolveLimits;
export const isRateLimitBucketKey = isBucketKey;
export const rateLimitBucketDigest = digest;

// Process-wide named limiter: independently wired routes asking for
// the same name share one bound instead of each minting their own.
// Reconfiguring an existing name throws (wiring bug, fail loud).
export function adsRateLimiterFor(name, config) {
  if (typeof name !== "string" || !name || name.length > 64 ||
      hasControls(name))
    throw new TypeError("rate limit name invalid");
  const existing = NAMED.get(name);
  if (existing) {
    if (config !== undefined)
      throw new TypeError(`rate limiter already configured: ${name}`);
    return existing;
  }
  const limiter = createAdsRateLimiter(config);
  NAMED.set(name, limiter);
  return limiter;
}

// HTTP-shaped refusal. No bucket key, no creative, no destination:
// reason + retry hint only. Placeholder state is untouched.
export function rateLimitResponse(verdict) {
  const limited = verdict?.reason === "rate_limited";
  const retryAfterMs = Number.isInteger(verdict?.retryAfterMs)
    ? verdict.retryAfterMs : null;
  const headers = {
    "content-type": "application/json",
    "cache-control": "no-store",
  };
  if (retryAfterMs !== null)
    headers["retry-after"] = String(Math.max(1, Math.ceil(retryAfterMs / 1000)));
  if (Number.isInteger(verdict?.limit))
    headers["x-ratelimit-limit"] = String(verdict.limit);
  headers["x-ratelimit-remaining"] = "0";
  return {
    status: limited ? 429 : 503,
    headers,
    body: {
      ad: null,
      reason: typeof verdict?.reason === "string" &&
          RATE_LIMIT_REASONS.includes(verdict.reason)
        ? verdict.reason : "rate_limit_unavailable",
      retryAfterMs,
    },
  };
}

// Guard wrapper: host context supplies {surface, bucketKey, nowMs,
// cost} from authoritative server state; the wrapped handler only
// runs when allowed. Missing/forged limiter fails closed (503,
// handler not called) — there is no pass-through mode. Handler
// errors propagate; the recorded stamp stands (a crashing handler
// must not become a free retry loop).
export function withAdsRateLimit(limiter, handler) {
  if (typeof handler !== "function")
    throw new TypeError("rate limit handler invalid");
  return async (request = {}, context = {}) => {
    if (!isAdsRateLimiter(limiter))
      return rateLimitResponse({ reason: "rate_limit_unavailable" });
    const ctx = context && typeof context === "object" ? context : {};
    const verdict = limiter.check({
      surface: ctx.surface,
      bucketKey: ctx.bucketKey,
      nowMs: ctx.nowMs,
      cost: ctx.cost,
    });
    if (!verdict.allowed) return rateLimitResponse(verdict);
    return handler(request, context);
  };
}
