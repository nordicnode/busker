// Ads abuse/fraud guard — behavioural signals, no identity
// tracking (house-only launch).
//
// Rate limiting (rate-limit.mjs) bounds volume; this guard looks
// at event SHAPE: clicks with no viewable, viewables with no
// served, sub-second viewable claims, duplicate/replay storms,
// impression bursts far above the 60s rotation cadence, repeated
// cap refusals (cap probing), receipt replays, and click ratios
// no human audience produces. Each signal carries a weight; a
// bucket whose windowed score reaches the threshold is suppressed
// for a cooldown. A signal-bearing event itself is never allowed
// through to counting/serving, so fraud cannot farm the house cap
// of 6 viewable/day, and suppression grants nothing: placeholder
// creatives still serve nothing, revenue stays zero, pool stays 0.
//
// No identity tracking:
//   - the host supplies an opaque bucket key (e.g. installDayHash
//     or a host-derived network bucket) from authoritative server
//     context, never query/body; only its SHA-256 digest keys the
//     in-memory window, the raw key is never stored or echoed;
//   - impression ids are likewise digested before storage;
//   - only allowlisted fields are read (type, impressionId,
//     creativeId safe-shape, focusedContinuousMs, userAction,
//     outcome); prompt/code/path/repo/remote/identity/destination
//     fields are never accessed, so hostile objects with throwing
//     getters for them are safe to pass in;
//   - state is a short sliding window (default 10 minutes) plus a
//     cooldown, pruned continuously; nothing is persisted, there
//     is no cross-day profile, and snapshots expose aggregate
//     counts by signal/reason only — no digests, no per-bucket rows.
//
// Fail-closed contract:
//   - junk bucket/type/clock, rewound clock: suppressed, nothing
//     recorded;
//   - bounded memory (maxKeys, per-bucket event/impression caps):
//     a new bucket at capacity is suppressed rather than evicting
//     an active bucket and resetting its score;
//   - events during cooldown are suppressed and NOT recorded, so
//     hammering cannot extend the cooldown (retryAfterMs exact);
//   - invalid configuration throws at wiring time; thresholds are
//     bounded so config cannot disable the guard;
//   - in-memory state is single-isolate (distributed:false).
//     Declaring multi-instance deployment refuses every check
//     rather than splitting scores per isolate — multi-isolate
//     hosts use shared-abuse.mjs (D1, migration 0004), the same
//     contract over the one database every isolate shares;
//   - the guard wrapper never passes a request through when the
//     guard is missing/forged: 503, handler not called.
//
// Thresholds/weights are provisional defaults for HAL to confirm:
// they sit far above legitimate cadence (60s rotation, cap 6
// viewable/day, one click per impression) so only scripted or
// fork-hammering traffic should trip them.
//
// Pure and sync: no network, clock, storage, or env access. The
// host supplies nowMs and the bucket key per event.

import { createHash } from "node:crypto";

export const ABUSE_EVENT_TYPES = Object.freeze([
  "next",
  "served",
  "viewable",
  "clicked",
  "receipt",
  "cap_refused",
  "duplicate",
]);

// Signal weights. A single severe signal suppresses its own event;
// bucket cooldown needs the windowed score to reach the threshold
// (default 50), so one lost served event cannot lock a bucket out.
export const ABUSE_SIGNAL_WEIGHTS = Object.freeze({
  click_without_viewable: 40,
  viewable_without_served: 25,
  subsecond_viewable_claim: 25,
  duplicate_storm: 30,
  click_ratio_anomaly: 30,
  impression_burst: 30,
  cap_probing: 25,
  receipt_replay: 40,
  impossible_click_speed: 30,
});
export const ABUSE_SIGNALS = Object.freeze(
  Object.keys(ABUSE_SIGNAL_WEIGHTS));

export const ABUSE_REASONS = Object.freeze([
  "abuse_suppressed",
  "abuse_input_invalid",
  "abuse_clock_invalid",
  "abuse_capacity",
  "abuse_not_distributed",
  "abuse_unavailable",
]);

export const DEFAULT_ABUSE_CONFIG = Object.freeze({
  windowMs: 600_000, // 10 minute scoring window
  scoreThreshold: 50,
  cooldownMs: 900_000, // 15 minutes
  burstWindowMs: 60_000,
  burstLimit: 12, // distinct served impressions per burst window
  duplicateLimit: 3, // repeats of one impression+type before storm
  capProbeLimit: 5, // cap refusals per window
  clickRatioMinClicks: 5,
  clickRatioMax: 0.8,
  impossibleClickMs: 250,
});

const TYPE_SET = new Set(ABUSE_EVENT_TYPES);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_KEYS_DEFAULT = 10_000;
const MAX_KEYS_CEILING = 1_000_000;
const MAX_EVENTS_PER_BUCKET = 2_000;
const MAX_IMPRESSIONS_PER_BUCKET = 512;
// One signal type can contribute at most this many times per
// window, so score reflects breadth/repetition, not one loop
// inflating without bound.
const MAX_SIGNAL_CONTRIBUTIONS = 2;
const BRAND = new WeakSet();
const NAMED = new Map();

const isPosInt = (n) => Number.isInteger(n) && n > 0;
const hasControls = (t) =>
  [...t].some((ch) => ch.codePointAt(0) < 32 || ch.codePointAt(0) === 127);
const isBucketKey = (k) =>
  typeof k === "string" && k.length >= 1 && k.length <= 256 &&
  !hasControls(k);
const isImpressionId = (k) =>
  typeof k === "string" && k.length >= 1 && k.length <= 128 &&
  !hasControls(k) && !k.includes(";");
const digest = (kind, value) =>
  createHash("sha256").update(`${kind}\0${value}`).digest("hex");

function resolveConfig(overrides) {
  if (overrides === undefined) return DEFAULT_ABUSE_CONFIG;
  if (!overrides || typeof overrides !== "object" ||
      Array.isArray(overrides))
    throw new TypeError("abuse guard config invalid");
  const bounds = {
    windowMs: [60_000, 3_600_000],
    scoreThreshold: [10, 100],
    cooldownMs: [60_000, 86_400_000],
    burstWindowMs: [10_000, 600_000],
    burstLimit: [2, 100],
    duplicateLimit: [1, 20],
    capProbeLimit: [2, 50],
    clickRatioMinClicks: [3, 50],
    impossibleClickMs: [0, 1_000],
  };
  const out = { ...DEFAULT_ABUSE_CONFIG };
  for (const [key, value] of Object.entries(overrides)) {
    if (key === "clickRatioMax") {
      if (typeof value !== "number" || !(value > 0) || value > 1)
        throw new TypeError("abuse guard config invalid: clickRatioMax");
      out.clickRatioMax = value;
      continue;
    }
    const bound = bounds[key];
    if (!bound || !isPosInt(value) ||
        value < bound[0] || value > bound[1])
      throw new TypeError(`abuse guard config invalid: ${key}`);
    out[key] = value;
  }
  return Object.freeze(out);
}

// Stateless aggregate check for host counters (usage/ledger audit):
// impossible counter shapes are fraud signals even without a
// per-bucket window. Junk counters fail closed (suppress).
export function assessAbuseCounters(counters = {}) {
  if (!counters || typeof counters !== "object" ||
      Array.isArray(counters))
    return Object.freeze({
      suppress: true, score: null,
      signals: Object.freeze([]), reason: "abuse_input_invalid",
    });
  let served, viewable, clicked, duplicates, capRefused;
  try {
    ({ served = 0, viewable = 0, clicked = 0,
       duplicates = 0, capRefused = 0 } = counters);
  } catch {
    return Object.freeze({
      suppress: true, score: null,
      signals: Object.freeze([]), reason: "abuse_unavailable",
    });
  }
  const counts = [served, viewable, clicked, duplicates, capRefused];
  if (counts.some((n) => !Number.isInteger(n) || n < 0))
    return Object.freeze({
      suppress: true, score: null,
      signals: Object.freeze([]), reason: "abuse_input_invalid",
    });
  const signals = [];
  if (viewable > served) signals.push("viewable_without_served");
  if (clicked > viewable) signals.push("click_without_viewable");
  else if (clicked >= DEFAULT_ABUSE_CONFIG.clickRatioMinClicks &&
           viewable > 0 &&
           clicked / viewable > DEFAULT_ABUSE_CONFIG.clickRatioMax)
    signals.push("click_ratio_anomaly");
  if (duplicates > DEFAULT_ABUSE_CONFIG.duplicateLimit)
    signals.push("duplicate_storm");
  if (capRefused >= DEFAULT_ABUSE_CONFIG.capProbeLimit)
    signals.push("cap_probing");
  const score = signals.reduce(
    (sum, s) => sum + ABUSE_SIGNAL_WEIGHTS[s], 0);
  return Object.freeze({
    suppress: signals.length > 0,
    score,
    signals: Object.freeze(signals),
    reason: signals.length ? "abuse_suppressed" : null,
  });
}

const verdict = ({ allowed, action, reason, signals, score,
                   retryAfterMs }) => Object.freeze({
  allowed,
  action,
  reason,
  signals: Object.freeze([...signals]),
  score,
  retryAfterMs,
});

// One guard per process (or per name, below). `instances` /
// `deployment:"multi"` declare multi-isolate hosting: the memory
// guard then refuses everything instead of splitting scores.
export function createAdsAbuseGuard({
  config,
  maxKeys = MAX_KEYS_DEFAULT,
  instances,
  deployment,
} = {}) {
  const cfg = resolveConfig(config);
  if (!isPosInt(maxKeys) || maxKeys > MAX_KEYS_CEILING)
    throw new TypeError("abuse guard config invalid: maxKeys");
  if (deployment !== undefined && deployment !== "single" &&
      deployment !== "multi")
    throw new TypeError("abuse guard config invalid: deployment");
  if (instances !== undefined && !isPosInt(instances))
    throw new TypeError("abuse guard config invalid: instances");
  const multi = deployment === "multi" ||
    (Number.isInteger(instances) && instances > 1);

  // digest -> bucket state (see freshBucket). Digests only.
  const buckets = new Map();
  const counts = { allowed: 0, suppressed: 0, cooldowns: 0 };
  const bySignal = new Map();
  const byReason = new Map();
  const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);

  const freshBucket = (nowMs) => ({
    events: [], // {t, type, imp} ascending
    signals: [], // {t, signal}
    impressions: new Map(), // impDigest -> {servedAt, viewableAt,
                            // clickedAt, receiptAt, typeCounts}
    lastSeen: nowMs,
    suppressedUntil: 0,
  });

  const prune = (bucket, nowMs) => {
    const cutoff = nowMs - cfg.windowMs;
    bucket.events = bucket.events.filter((e) => e.t > cutoff);
    bucket.signals = bucket.signals.filter((s) => s.t > cutoff);
    for (const [imp, row] of bucket.impressions)
      if (row.lastAt <= cutoff) bucket.impressions.delete(imp);
  };
  const sweep = (nowMs) => {
    for (const [id, bucket] of buckets) {
      if (bucket.suppressedUntil > nowMs) continue;
      prune(bucket, nowMs);
      if (!bucket.events.length && !bucket.signals.length)
        buckets.delete(id);
    }
  };
  const windowScore = (bucket) => {
    const perSignal = new Map();
    let score = 0;
    for (const { signal } of bucket.signals) {
      const n = (perSignal.get(signal) ?? 0) + 1;
      perSignal.set(signal, n);
      if (n <= MAX_SIGNAL_CONTRIBUTIONS)
        score += ABUSE_SIGNAL_WEIGHTS[signal];
    }
    return score;
  };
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

  function check(input) {
    if (!input || typeof input !== "object" || Array.isArray(input))
      return suppress("abuse_input_invalid", [], null);
    let bucketKey, nowMs, type, impressionId, creativeId,
      focusedContinuousMs, userAction, outcome;
    try {
      ({ bucketKey, nowMs, type, impressionId, creativeId,
         focusedContinuousMs, userAction, outcome } = input);
    } catch {
      return suppress("abuse_unavailable", [], null);
    }
    if (multi) return suppress("abuse_not_distributed", [], null);
    if (!isBucketKey(bucketKey) || !TYPE_SET.has(type) ||
        (impressionId !== undefined && !isImpressionId(impressionId)))
      return suppress("abuse_input_invalid", [], null);
    if (typeof nowMs !== "number" || !Number.isFinite(nowMs) ||
        nowMs < 0)
      return suppress("abuse_clock_invalid", [], null);
    // creativeId is never required and never echoed; unsafe shapes
    // are dropped, not treated as identity.
    void (typeof creativeId === "string" && SAFE_ID.test(creativeId)
      ? creativeId : null);

    const id = digest("bucket", bucketKey);
    let bucket = buckets.get(id);
    if (bucket && nowMs < bucket.lastSeen)
      return suppress("abuse_clock_invalid", [], null);
    if (bucket && bucket.suppressedUntil > nowMs) {
      // Cooldown: suppressed, not recorded, never extended.
      return suppress("abuse_suppressed", [], windowScore(bucket),
        bucket.suppressedUntil - nowMs);
    }
    if (!bucket) {
      if (buckets.size >= maxKeys) sweep(nowMs);
      if (buckets.size >= maxKeys)
        return suppress("abuse_capacity", [], null, cfg.windowMs);
      bucket = freshBucket(nowMs);
      buckets.set(id, bucket);
    }
    prune(bucket, nowMs);
    if (bucket.events.length >= MAX_EVENTS_PER_BUCKET)
      return suppress("abuse_capacity", [], windowScore(bucket),
        cfg.windowMs);

    const imp = impressionId === undefined
      ? null : digest("impression", impressionId);
    let row = imp ? bucket.impressions.get(imp) : undefined;
    if (imp && !row) {
      if (bucket.impressions.size >= MAX_IMPRESSIONS_PER_BUCKET)
        return suppress("abuse_capacity", [], windowScore(bucket),
          cfg.windowMs);
      row = { servedAt: null, viewableAt: null, clickedAt: null,
              receiptAt: null, lastAt: nowMs, typeCounts: {} };
      bucket.impressions.set(imp, row);
    }

    const signals = [];
    const priorCount = row ? (row.typeCounts[type] ?? 0) : 0;
    if (row && priorCount >= cfg.duplicateLimit)
      signals.push("duplicate_storm");
    if (type === "viewable") {
      if (!row || row.servedAt === null)
        signals.push("viewable_without_served");
      if (userAction !== true &&
          !(typeof focusedContinuousMs === "number" &&
            Number.isFinite(focusedContinuousMs) &&
            focusedContinuousMs >= 1000))
        signals.push("subsecond_viewable_claim");
    }
    if (type === "clicked") {
      if (!row || row.viewableAt === null)
        signals.push("click_without_viewable");
      if (row && row.servedAt !== null &&
          nowMs - row.servedAt < cfg.impossibleClickMs)
        signals.push("impossible_click_speed");
    }
    if (type === "receipt" &&
        (outcome === "duplicate" || outcome === "replay" ||
         (row && row.receiptAt !== null)))
      signals.push("receipt_replay");
    if (type === "duplicate" &&
        bucket.events.filter((e) => e.type === "duplicate").length >=
          cfg.duplicateLimit)
      signals.push("duplicate_storm");

    // Record the event, then window-shape signals over the window
    // including it. Signal events are recorded (they are evidence)
    // but never allowed through to counting/serving.
    bucket.events.push({ t: nowMs, type, imp });
    bucket.lastSeen = nowMs;
    if (row) {
      row.lastAt = nowMs;
      row.typeCounts[type] = priorCount + 1;
      if (type === "served" && row.servedAt === null)
        row.servedAt = nowMs;
      if (type === "viewable" && row.viewableAt === null)
        row.viewableAt = nowMs;
      if (type === "clicked" && row.clickedAt === null)
        row.clickedAt = nowMs;
      if (type === "receipt" && row.receiptAt === null)
        row.receiptAt = nowMs;
    }
    if (type === "served") {
      const burstCutoff = nowMs - cfg.burstWindowMs;
      const distinct = new Set(bucket.events
        .filter((e) => e.type === "served" && e.t > burstCutoff &&
                       e.imp !== null)
        .map((e) => e.imp));
      if (distinct.size > cfg.burstLimit)
        signals.push("impression_burst");
    }
    if (type === "cap_refused" &&
        bucket.events.filter((e) => e.type === "cap_refused").length >=
          cfg.capProbeLimit)
      signals.push("cap_probing");
    if (type === "clicked") {
      const clicked = bucket.events
        .filter((e) => e.type === "clicked").length;
      const viewable = bucket.events
        .filter((e) => e.type === "viewable").length;
      if (clicked >= cfg.clickRatioMinClicks && viewable > 0 &&
          clicked / viewable > cfg.clickRatioMax &&
          !signals.includes("click_without_viewable"))
        signals.push("click_ratio_anomaly");
    }

    const uniqueSignals = [...new Set(signals)];
    for (const signal of uniqueSignals)
      bucket.signals.push({ t: nowMs, signal });
    const score = windowScore(bucket);

    if (!uniqueSignals.length) {
      counts.allowed += 1;
      return verdict({
        allowed: true, action: "allow", reason: null,
        signals: [], score, retryAfterMs: 0,
      });
    }
    if (score >= cfg.scoreThreshold) {
      bucket.suppressedUntil = nowMs + cfg.cooldownMs;
      counts.cooldowns += 1;
      return suppress("abuse_suppressed", uniqueSignals, score,
        cfg.cooldownMs);
    }
    return suppress("abuse_suppressed", uniqueSignals, score);
  }

  const guard = Object.freeze({
    distributed: false,
    config: cfg,
    check,
    snapshot: () => Object.freeze({
      distributed: false,
      keys: buckets.size,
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

export const isAdsAbuseGuard = (v) =>
  !!v && typeof v === "object" && BRAND.has(v);

// Process-wide named guard: independently wired routes asking for
// the same name share one score window instead of each minting
// their own. Reconfiguring an existing name throws.
export function adsAbuseGuardFor(name, config) {
  if (typeof name !== "string" || !name || name.length > 64 ||
      hasControls(name))
    throw new TypeError("abuse guard name invalid");
  const existing = NAMED.get(name);
  if (existing) {
    if (config !== undefined)
      throw new TypeError(`abuse guard already configured: ${name}`);
    return existing;
  }
  const guard = createAdsAbuseGuard(config);
  NAMED.set(name, guard);
  return guard;
}

// HTTP-shaped refusal. Signals/reason/retry hint only: no bucket,
// no impression, no creative, no destination.
export function abuseResponse(result) {
  const reason = typeof result?.reason === "string" &&
      ABUSE_REASONS.includes(result.reason)
    ? result.reason : "abuse_unavailable";
  const signals = Array.isArray(result?.signals)
    ? result.signals.filter((s) => ABUSE_SIGNALS.includes(s))
    : [];
  const retryAfterMs = Number.isInteger(result?.retryAfterMs)
    ? result.retryAfterMs : null;
  const headers = {
    "content-type": "application/json",
    "cache-control": "no-store",
  };
  if (retryAfterMs !== null && retryAfterMs > 0)
    headers["retry-after"] =
      String(Math.max(1, Math.ceil(retryAfterMs / 1000)));
  return {
    status: reason === "abuse_suppressed" ? 403 : 503,
    headers,
    body: { ad: null, counted: false, reason, signals, retryAfterMs },
  };
}

// Guard wrapper: host context supplies {bucketKey, nowMs, type,
// impressionId, ...} from authoritative server state; the wrapped
// handler only runs when allowed. Missing/forged guard fails
// closed (503, handler not called) — no pass-through mode.
// Handler errors propagate; the recorded event stands.
// Shared with shared-abuse.mjs so the D1 guard resolves config,
// validates keys, digests, and bounds identically to this one.
export const resolveAbuseConfig = resolveConfig;
export const isAbuseBucketKey = isBucketKey;
export const isAbuseImpressionId = isImpressionId;
export const abuseDigest = digest;
export const MAX_ABUSE_EVENTS_PER_BUCKET = MAX_EVENTS_PER_BUCKET;
export const MAX_ABUSE_IMPRESSIONS_PER_BUCKET =
  MAX_IMPRESSIONS_PER_BUCKET;
export const MAX_ABUSE_SIGNAL_CONTRIBUTIONS =
  MAX_SIGNAL_CONTRIBUTIONS;

export function withAdsAbuseGuard(guard, handler) {
  if (typeof handler !== "function")
    throw new TypeError("abuse guard handler invalid");
  return async (request = {}, context = {}) => {
    if (!isAdsAbuseGuard(guard))
      return abuseResponse({ reason: "abuse_unavailable" });
    const ctx = context && typeof context === "object" ? context : {};
    const result = guard.check({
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
