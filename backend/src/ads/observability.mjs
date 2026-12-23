// Ads observability — structured events + bounded metrics
// (house-only launch).
//
// One allowlist gate in front of every ads log/metric emission, so
// no surface can accidentally log what must never leave the host:
// prompt text, code, file paths, repo names/remotes, identity,
// install_day_hash, destinations, headlines, or commercial terms.
// Events are BUILT from an allowlist: only the named fields below
// are ever read from the input object, so a hostile object with
// throwing getters for prompt/code/path is safe to pass in, and a
// new field added upstream cannot silently start being logged.
//
//   - event / surface / outcome / reason are closed enums; unknown
//     events drop (null), unknown reasons bucket to "other_reason"
//     rather than echoing free text into logs (log injection and
//     cardinality both stay bounded);
//   - creative ids pass only the safe-id shape; anything else is
//     dropped, never echoed;
//   - plan buckets to free/guest/plus/byok/other; coarse tags go
//     through extractContextTags (lang/engine/task/country only);
//   - latency is bucketed against the 300ms decision budget, raw
//     timings are not stored;
//   - counters stay separate (served/viewable/clicked), cap
//     remaining is clamped to the house cap, revenue is the frozen
//     zero from usage.mjs — observability can never invent money;
//   - placeholder state is explicit (servable count), so dashboards
//     read "servable 0" instead of implying an ad ran.
//
// Pure and sync: no network, clock, storage, or env access. The
// host supplies the sink (its logger) and timestamps; a throwing
// sink is swallowed and counted, never propagated into serving.

import { DAILY_VIEWABLE_CAP, ELIGIBILITY_REASONS } from "./house.mjs";
import { SUPPRESSION_REASONS } from "./suppression.mjs";
import { ABUSE_REASONS } from "./abuse.mjs";
import { extractContextTags } from "./context-tags.mjs";
import { HOUSE_REVENUE } from "./usage.mjs";
import { ABUSE_REASONS } from "./abuse.mjs";

export const ADS_LOG_SCHEMA = "busker.ads.v1";

export const ADS_LOG_EVENTS = Object.freeze([
  "ads_next_decision",
  "ads_impression",
  "ads_receipt",
  "ads_usage",
  "ads_waterfall",
  "ads_kill_switch",
  "ads_approval",
  "ads_suppression",
  "ads_store",
]);

export const ADS_LOG_SURFACES = Object.freeze([
  "next",
  "impression",
  "receipt",
  "usage",
  "waterfall",
  "render",
  "ad_command",
  "approval",
  "store",
]);

export const ADS_LOG_OUTCOMES = Object.freeze([
  "served",
  "suppressed",
  "counted",
  "duplicate",
  "refused",
  "paused",
  "disabled",
  "placeholder",
  "error",
  "ok",
]);

// Canonical reason taxonomy: eligibility + gate + suppression +
// store/receipt spellings exactly as the emitting surfaces use
// them, so log queries match API responses.
export const ADS_LOG_REASONS = Object.freeze([
  ...Object.values(ELIGIBILITY_REASONS),
  ...Object.values(SUPPRESSION_REASONS),
  ...ABUSE_REASONS,
  "kill_switch",
  "ads_disabled",
  "no_approved_creative",
  "not_approved",
  "placeholder_never_approvable",
  "invalid_creatives",
  "invalid_turn_count",
  "invalid_viewable_counter",
  "invalid_width",
  "invalid_index",
  "impression_id_invalid",
  "method_not_allowed",
  "aggregate_cap_undecided",
  "aggregate_cap_reached",
  "campaign_cap_reached",
  "viewable_below_1000ms",
  "creative_unknown",
  "kind_not_house",
  "event_invalid",
  "type_invalid",
  "local_date_invalid",
  "shared_store_missing",
  "shared_store_invalid",
  "shared_store_config_invalid",
  "shared_store_not_distributed",
  "shared_store_unavailable",
  "receipt_invalid",
  "receipt_expired",
  "receipt_too_early",
  "receipt_store_missing",
  "receipt_store_unavailable",
  "public_fields_mikey_decision_pending",
  "allowance_formula_undecided",
  "no_settled_funds",
  "other_reason",
]);

// Fields that must never be logged, named so hosts/reviewers can
// audit the boundary. buildAdsLogEvent never reads these keys.
export const NEVER_LOG_FIELDS = Object.freeze([
  "prompt",
  "code",
  "path",
  "filePath",
  "repo",
  "remote",
  "identity",
  "email",
  "installDayHash",
  "install_day_hash",
  "destinationUrl",
  "displayDomain",
  "headline",
  "token",
  "secret",
]);

export const LATENCY_BUCKETS = Object.freeze([
  "lt_1ms",
  "1_10ms",
  "10_50ms",
  "50_100ms",
  "100_300ms",
  "300ms_plus",
  "unknown",
]);

const EVENT_SET = new Set(ADS_LOG_EVENTS);
const SURFACE_SET = new Set(ADS_LOG_SURFACES);
const OUTCOME_SET = new Set(ADS_LOG_OUTCOMES);
const REASON_SET = new Set(ADS_LOG_REASONS);
const PLAN_SET = new Set(["free", "guest", "plus", "byok"]);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_COUNTER = 1_000_000;
const MAX_CREATIVE_KEYS = 64;

const isCount = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_COUNTER;

// Bucket a decision latency against the <300ms budget. Junk input
// buckets "unknown" — never echoed, never treated as fast.
export function latencyBucket(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0)
    return "unknown";
  if (ms < 1) return "lt_1ms";
  if (ms < 10) return "1_10ms";
  if (ms < 50) return "10_50ms";
  if (ms < 100) return "50_100ms";
  if (ms < 300) return "100_300ms";
  return "300ms_plus";
}

const bucketPlan = (plan) =>
  typeof plan === "string" && PLAN_SET.has(plan.toLowerCase())
    ? plan.toLowerCase()
    : "other";

const safeCreativeId = (id) =>
  typeof id === "string" && SAFE_ID.test(id) ? id : null;

const safeReason = (reason) =>
  typeof reason === "string" && REASON_SET.has(reason)
    ? reason
    : reason == null
      ? null
      : "other_reason";

// Build one structured log event from allowlisted fields only.
// Returns a frozen event, or null when the event name is unknown
// (fail-closed: unrecognised telemetry drops rather than logging
// free-form junk). `at` is host-supplied (ISO string or epoch ms);
// this module never reads a clock.
export function buildAdsLogEvent(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return null;
  const event = input.event;
  if (typeof event !== "string" || !EVENT_SET.has(event)) return null;

  const out = { schema: ADS_LOG_SCHEMA, event };

  if (typeof input.at === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(input.at))
    out.at = input.at;
  else if (Number.isInteger(input.at) && input.at >= 0)
    out.at = input.at;

  out.surface = SURFACE_SET.has(input.surface) ? input.surface : "next";
  out.outcome = OUTCOME_SET.has(input.outcome) ? input.outcome : "ok";

  const reason = safeReason(input.reason);
  if (reason !== null) out.reason = reason;
  if (Array.isArray(input.reasons)) {
    const reasons = [...new Set(input.reasons.map(safeReason)
      .filter((r) => r !== null))].slice(0, 8);
    if (reasons.length) out.reasons = Object.freeze(reasons);
  }

  if (input.plan !== undefined) out.plan = bucketPlan(input.plan);

  const creativeId = safeCreativeId(input.creativeId ?? input.creative_id);
  if (creativeId !== null) out.creativeId = creativeId;
  out.creativeKind = input.creativeKind === "house" ? "house" : "suppressed";

  for (const key of ["served", "viewable", "clicked", "servable",
                     "suppressed", "rejected"]) {
    if (isCount(input[key])) out[key] = input[key];
  }
  if (isCount(input.capRemaining))
    out.capRemaining = Math.min(input.capRemaining, DAILY_VIEWABLE_CAP);
  if (Number.isInteger(input.statusCode) &&
      input.statusCode >= 100 && input.statusCode <= 599)
    out.statusCode = input.statusCode;

  out.latencyBucket = latencyBucket(input.latencyMs);
  out.tags = Object.freeze(extractContextTags(
    input.tags && typeof input.tags === "object" ? input.tags : {}));
  out.revenue = HOUSE_REVENUE;
  return Object.freeze(out);
}

// Single-line JSON for log pipelines. JSON.stringify escapes any
// control characters, so one event is always exactly one line.
export function formatAdsLogEvent(event) {
  const built = event?.schema === ADS_LOG_SCHEMA
    ? event
    : buildAdsLogEvent(event);
  return built === null ? null : JSON.stringify(built);
}

// Host observer: emit() builds, formats, and hands the line to the
// host sink. Sampling is deterministic (every Nth event) — no
// randomness, so tests and replays agree. Sink failures are
// counted in stats().dropped, never thrown into serving.
export function createAdsObserver({ sink, sampleEvery = 1 } = {}) {
  const every = Number.isInteger(sampleEvery) && sampleEvery > 0
    ? sampleEvery
    : 1;
  let seen = 0, emitted = 0, dropped = 0, sampledOut = 0;
  return Object.freeze({
    emit(input) {
      const event = buildAdsLogEvent(input);
      if (event === null) { dropped += 1; return null; }
      seen += 1;
      if (seen % every !== 0) { sampledOut += 1; return event; }
      if (typeof sink !== "function") { dropped += 1; return event; }
      try {
        sink(formatAdsLogEvent(event), event);
        emitted += 1;
      } catch {
        dropped += 1;
      }
      return event;
    },
    stats: () => Object.freeze({ seen, emitted, dropped, sampledOut }),
  });
}

// Bounded in-memory metrics: counts by event/outcome/reason/
// latency bucket, plus per-creative served/viewable/clicked kept
// separate. Cardinality is capped (closed enums; creative ids
// beyond MAX_CREATIVE_KEYS fold into "other"), so a hostile or
// buggy caller cannot grow memory without bound. Snapshot revenue
// is the frozen zero; servable is whatever hosts recorded.
export function createAdsMetrics() {
  const byEvent = new Map();
  const byOutcome = new Map();
  const byReason = new Map();
  const byLatency = new Map();
  const byCreative = new Map();
  let total = 0, dropped = 0;

  const bump = (map, key, n = 1) => map.set(key, (map.get(key) ?? 0) + n);
  const plain = (map) => Object.freeze(Object.fromEntries(
    [...map.entries()].sort(([a], [b]) => a.localeCompare(b))));

  return Object.freeze({
    record(input) {
      const event = buildAdsLogEvent(input);
      if (event === null) { dropped += 1; return null; }
      total += 1;
      bump(byEvent, event.event);
      bump(byOutcome, event.outcome);
      if (event.reason) bump(byReason, event.reason);
      bump(byLatency, event.latencyBucket);
      if (event.creativeId) {
        let key = event.creativeId;
        if (!byCreative.has(key) && byCreative.size >= MAX_CREATIVE_KEYS)
          key = "other";
        const row = byCreative.get(key) ??
          { served: 0, viewable: 0, clicked: 0 };
        row.served += event.served ?? 0;
        row.viewable += event.viewable ?? 0;
        row.clicked += event.clicked ?? 0;
        byCreative.set(key, row);
      }
      return event;
    },
    snapshot() {
      return Object.freeze({
        schema: ADS_LOG_SCHEMA,
        total,
        dropped,
        byEvent: plain(byEvent),
        byOutcome: plain(byOutcome),
        byReason: plain(byReason),
        byLatencyBucket: plain(byLatency),
        byCreative: Object.freeze(Object.fromEntries(
          [...byCreative.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => [k, Object.freeze({ ...v })]))),
        cap: DAILY_VIEWABLE_CAP,
        revenue: HOUSE_REVENUE,
      });
    },
  });
}
