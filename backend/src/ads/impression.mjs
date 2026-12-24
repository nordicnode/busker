// POST /v1/ads/impression — house impression event endpoint (B-021).
//
// Framework-agnostic, in-memory stub: no network, no persistence, no
// clock. The host route supplies authoritative context (flag/kill
// switch, creative list) plus the parsed JSON body, and serializes
// {status, headers, body}. The real endpoint (D1 insert-or-ignore on
// (impression_id, type), signed receipts) replaces the store; the
// request/response contract and counting rules stay.
//
// Launch contract (never-lose-money, house ads only):
//   - default creatives are PLACEHOLDER_HOUSE_CREATIVES: pending,
//     .example destinations, not_approved, serve nothing; events for
//     them are accepted for counting-shape tests only and grant no
//     serving eligibility and zero revenue;
//   - type served|viewable|clicked, counted separately; dedupe by
//     (impressionId, type) — replay is a 200 no-op, checked before
//     the cap so a duplicate at cap is not an error; one click per
//     impression falls out of dedupe;
//   - viewable only at >=1000ms continuous focus or user action, and
//     only viewable consumes the house cap of 6/day/user TOTAL
//     (aggregate across creatives, keyed installDayHash+localDate);
//     7th viewable -> 409 daily_cap_reached, not recorded;
//     served/clicked never cap;
//   - allowlisted body fields only: prompt/code/path/repo/remote/
//     identity fields are dropped, never echoed, logged, or stored;
//     installDayHash is an opaque daily bucket;
//   - disabled by default: host must pass enabled:true (HAL flag).
//     Kill switch overrides enabled. Body fields can never enable
//     ads, lift the kill switch, or inject creatives. Invalid input
//     fails closed with a machine-readable reason, never a 500;
//   - plan gate: when the host supplies the session plan (as it
//     must for /next), Plus/BYOK/junk plans count nothing —
//     plan_not_free_or_guest, dedupe/cap unconsumed. A body plan
//     field is ignored both ways. Omitted plan keeps the legacy
//     counting-shape behavior for existing wiring; hosts should
//     always supply plan or a Plus/BYOK client can post events;
//   - route gate (main adaptation): a supplied BYOK/junk route
//     counts nothing (byok_route_no_ads / route_unknown_no_ads);
//   - first-turns gate: same shape — a supplied turnCount of
//     0-3 (first_turns_suppressed) or junk (invalid_turn_count)
//     counts nothing, dedupe/cap unconsumed; body turnCount is
//     ignored. Omitted turnCount keeps legacy behavior.

import {
  DAILY_VIEWABLE_CAP,
  PER_AD_CAP_REASON,
  PER_AD_VIEWABLE_CAP,
  isEligiblePlan,
  isViewable,
  PLAN_REASON,
  creativeExpiryReason,
  PLACEHOLDER_HOUSE_CREATIVES,
  routeAdsReason,
  turnCountReason,
} from "./house.mjs";

export const ADS_IMPRESSION_PATH = "/v1/ads/impression";
export const ADS_IMPRESSION_METHOD = "POST";
export const IMPRESSION_EVENT_TYPES = Object.freeze(["served", "viewable", "clicked"]);
export const HOUSE_CAMPAIGN_ID = "house-evergreen";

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

const knownIds = (creatives) =>
  new Set(
    (Array.isArray(creatives) ? creatives : [])
      .map((c) => c?.id)
      .filter((id) => typeof id === "string" && id),
  );

// Allowlist-only event. Unknown keys are dropped silently; dropped
// values are never returned or stored by this module.
export function sanitizeImpressionEvent(body = {}) {
  if (body === null || typeof body !== "object" || Array.isArray(body))
    return {};
  const event = {};
  for (const key of [
    "type", "impressionId", "creativeId", "localDate",
    "installDayHash", "focusedContinuousMs", "userAction",
  ]) {
    if (body[key] !== undefined) event[key] = body[key];
  }
  return event;
}

export function validateImpressionEvent(
  event = {},
  creatives = PLACEHOLDER_HOUSE_CREATIVES,
  nowMs = null,
) {
  const errors = [];
  if (event === null || typeof event !== "object" || Array.isArray(event))
    return ["event_invalid"];
  if (!IMPRESSION_EVENT_TYPES.includes(event.type)) errors.push("type_invalid");
  if (!isToken(event.impressionId)) errors.push("impression_id_invalid");
  if (!knownIds(creatives).has(event.creativeId)) errors.push("creative_unknown");
  else {
    // Expiry remainder: events for an expired / junk-expiry /
    // unprovable-expiry creative count nothing (dedupe/cap
    // unconsumed), so a dead creative cannot consume cap or
    // inflate served/viewable/clicked after its flight ends.
    const creative = (Array.isArray(creatives) ? creatives : [])
      .find((c) => c?.id === event.creativeId);
    const expiry = creativeExpiryReason(creative, nowMs);
    if (expiry) errors.push(expiry);
  }
  if (!isLocalDate(event.localDate)) errors.push("local_date_invalid");
  if (!isToken(event.installDayHash)) errors.push("install_day_hash_invalid");
  if (event.type === "viewable" && !isViewable(event))
    errors.push("viewable_below_1000ms");
  return errors;
}

// In-memory stub store. Swap for D1 insert-or-ignore on
// (impression_id, type) with the same dedupe/cap semantics.
export function createImpressionEndpoint({
  cap = DAILY_VIEWABLE_CAP,
  perAdCap = PER_AD_VIEWABLE_CAP,
  creatives = PLACEHOLDER_HOUSE_CREATIVES,
} = {}) {
  const seen = new Set(); // `${impressionId}:${type}`
  const counters = new Map(); // bucket -> {served,viewable,clicked}
  const perAd = new Map(); // bucket -> Map creativeId -> viewable
  const bucket = (key) => {
    if (!counters.has(key))
      counters.set(key, { served: 0, viewable: 0, clicked: 0 });
    return counters.get(key);
  };

  function handle(rawEvent = {}, { nowMs = null } = {}) {
    if (rawEvent === null || typeof rawEvent !== "object" ||
        Array.isArray(rawEvent))
      return { status: 422, counted: false, errors: ["event_invalid"] };
    const event = sanitizeImpressionEvent(rawEvent);
    const errors = validateImpressionEvent(event, creatives, nowMs);
    if (errors.length) return { status: 422, counted: false, errors };
    const key = `${event.installDayHash}:${event.localDate}`;
    const counts = bucket(key);
    const dedupeKey = `${event.impressionId}:${event.type}`;
    if (seen.has(dedupeKey))
      return { status: 200, counted: false, duplicate: true, counters: { ...counts } };
    if (event.type === "viewable" && counts.viewable >= cap)
      return {
        status: 409, counted: false, errors: ["daily_cap_reached"],
        counters: { ...counts },
      };
    // Per-ad cap: a 4th viewable for the same creative in one
    // bucket is refused even with total headroom; dedupe above
    // still makes a replay at cap a 200 no-op. Served/clicked
    // never cap. Junk perAdCap fails closed at the default.
    const adCap = Number.isInteger(perAdCap) && perAdCap >= 0
      ? perAdCap : PER_AD_VIEWABLE_CAP;
    if (event.type === "viewable" &&
        (perAd.get(key)?.get(event.creativeId) ?? 0) >= adCap)
      return {
        status: 409, counted: false, errors: [PER_AD_CAP_REASON],
        counters: { ...counts },
      };
    seen.add(dedupeKey);
    counts[event.type] += 1;
    if (event.type === "viewable") {
      if (!perAd.has(key)) perAd.set(key, new Map());
      const byAd = perAd.get(key);
      byAd.set(event.creativeId, (byAd.get(event.creativeId) ?? 0) + 1);
    }
    return { status: 202, counted: true, counters: { ...counts } };
  }

  return Object.freeze({
    handle,
    post: handle,
    snapshot: () => Object.fromEntries(
      [...counters].map(([k, v]) => [k, { ...v }])),
    perAdSnapshot: () => Object.fromEntries(
      [...perAd].map(([k, v]) => [k, Object.fromEntries(v)])),
  });
}

// HTTP-shaped adapter for the route. `body` is the host-parsed JSON
// object; enabled/killSwitch/creatives/endpoint are accepted only
// from server context, never from the body. A shared endpoint may be
// injected so counters persist across requests; otherwise each call
// uses a fresh stub (host wiring should inject one).
export function handleAdsImpressionRequest({
  method = ADS_IMPRESSION_METHOD,
  body = {},
  enabled = false,
  killSwitch = false,
  plan = undefined,
  route = undefined,
  turnCount = undefined,
  creatives = PLACEHOLDER_HOUSE_CREATIVES,
  endpoint = null,
  nowMs = null,
} = {}) {
  const headers = {
    "content-type": "application/json",
    "cache-control": "no-store",
  };
  const reply = (status, payload, extra = {}) => ({
    status, headers: { ...headers, ...extra }, body: payload,
  });
  if (String(method).toUpperCase() !== ADS_IMPRESSION_METHOD)
    return reply(405,
      { counted: false, errors: ["method_not_allowed"] },
      { allow: ADS_IMPRESSION_METHOD });
  if (killSwitch === true)
    return reply(200, { counted: false, errors: ["kill_switch"] });
  if (enabled !== true)
    return reply(200, { counted: false, errors: ["ads_disabled"] });
  if (plan !== undefined && !isEligiblePlan(plan))
    return reply(200, { counted: false, errors: [PLAN_REASON] });
  const routeReason = routeAdsReason(route);
  if (routeReason)
    return reply(200, { counted: false, errors: [routeReason] });
  if (turnCount !== undefined && turnCountReason(turnCount) !== null)
    return reply(200,
      { counted: false, errors: [turnCountReason(turnCount)] });
  if (!Array.isArray(creatives))
    return reply(422, { counted: false, errors: ["invalid_creatives"] });
  const ep = endpoint ?? createImpressionEndpoint({ creatives });
  const result = ep.handle(body, { nowMs });
  return reply(result.status, result);
}

// Host wiring helper: deps is a context object (may carry a shared
// endpoint), or a function of the request returning authoritative
// context. Sync and pure apart from the injected endpoint's counters.
export function createAdsImpressionHandler(deps = {}) {
  return (request = {}) => {
    const context = typeof deps === "function" ? deps(request) : deps;
    return handleAdsImpressionRequest({ ...request, ...context });
  };
}
