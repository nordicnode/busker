// GET /v1/ads/next — house-only decision handler (B-021, launch scope).
//
// Framework-agnostic and pure: no network, no clock, no storage, no
// model output. The host route supplies authoritative session context
// (plan, turnCount, viewableTodayHouseTotal, flag/kill-switch state,
// creative list) and serializes {status, headers, body} as JSON.
// Query parameters may only fill fields the host did not supply, and
// can never enable ads, lift the kill switch, or inject creatives.
//
// Launch contract (never-lose-money, house ads only):
//   - default creatives are PLACEHOLDER_HOUSE_CREATIVES: pending,
//     .example destinations, validateCreative rejects them as
//     not_approved, so this handler serves nothing as packaged;
//   - direct/paid/network creatives are rejected (not_house_creative),
//     and an eligible paid creative suppresses house (house lowest);
//   - aggregate direct cap is undecided (Mikey #6): nothing here
//     invents or applies one, because direct cannot serve at all;
//   - cap 6 viewable/day/user TOTAL house (counting >=1s/user action
//     stays with the client/impression path; this handler only reads
//     the persisted total the host supplies, e.g. rotation-store,
//     whose corrupt state fails closed at cap);
//   - coarse tags only (lang/engine/task/country), token-validated;
//     prompt/code/path/repo/remote/identity fields are dropped, never
//     echoed, and tags do not target house creatives at launch;
//   - the ad is a separate JSON field, never inside model output and
//     never model-generated; label is "[Ad]", first-class in payload;
//   - disabled by default: host must pass enabled:true (HAL flag).
//     Kill switch overrides enabled. Every invalid input fails closed
//     to {ad: null} with a machine-readable reason, never a 500.

import {
  DAILY_VIEWABLE_CAP,
  PER_AD_CAP_REASON,
  PER_AD_VIEWABLE_CAP,
  perAdViewableCount,
  LABEL,
  PLACEHOLDER_HOUSE_CREATIVES,
  isEligible,
  normalizeCreative,
  validateCreative,
  creativeExpiryReason,
} from "./house.mjs";
import { classifyCreative } from "./suppression.mjs";

export const ADS_NEXT_PATH = "/v1/ads/next";
export const ADS_NEXT_METHOD = "GET";
export const COARSE_TAG_KEYS = Object.freeze(["lang", "engine", "task", "country"]);

const TAG_TOKEN = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const COUNTRY = /^[A-Za-z]{2}$/;
const isInt = (n) => Number.isInteger(n);

// Allowlist-only coarse tags. Unknown keys (prompt, code, path, repo,
// remote, user, ...) and non-token values are dropped silently; the
// dropped values are never returned, logged, or stored by this module.
export function sanitizeCoarseTags(input = {}) {
  const tags = {};
  if (input === null || typeof input !== "object" || Array.isArray(input))
    return tags;
  for (const key of COARSE_TAG_KEYS) {
    let value;
    try { value = input[key]; } catch { continue; }
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (key === "country") {
      if (COUNTRY.test(trimmed)) tags.country = trimmed.toUpperCase();
    } else {
      const lower = trimmed.toLowerCase();
      if (TAG_TOKEN.test(lower)) tags[key] = lower;
    }
  }
  return tags;
}

const creativeType = (c) =>
  c?.type ?? c?.kind ?? c?.advertiserType ?? c?.advertiser_type ?? "house";

const safeId = (c) =>
  typeof c?.id === "string" && c.id && !/[\u0000-\u001f\u007f;]/.test(c.id)
    ? c.id
    : null;

function decision({ ad = null, reasons = [], rejected = [], tags = {} }) {
  return {
    ad,
    reason: reasons[0] ?? null,
    reasons,
    rejected,
    tags,
    cap: { houseViewablePerDay: DAILY_VIEWABLE_CAP,
      perAdViewablePerDay: PER_AD_VIEWABLE_CAP },
  };
}

// Pure decision. Server context is authoritative; see header for the
// trust boundary. Returns {ad, reason, reasons, rejected, tags, cap}.
export function adsNext(input = {}) {
  // Snapshot host fields: a throwing getter is junk input and
  // fails closed, never a 500 (header contract).
  let enabled, killSwitch, creatives, plan, route, turnCount,
    viewableTodayHouseTotal, viewableByCreative, width,
    hasEligiblePaid, index, after, nowMs,
    rawTags, impressionIdFactory;
  try {
    if (input === null || typeof input !== "object" || Array.isArray(input))
      return decision({ reasons: ["invalid_request"] });
    ({
      enabled = false, killSwitch = false,
      creatives = PLACEHOLDER_HOUSE_CREATIVES, plan, route, turnCount,
      viewableTodayHouseTotal, viewableByCreative = undefined,
      width = null, hasEligiblePaid = false,
      index = 0, after = null, tags: rawTags = {},
      impressionIdFactory = null, nowMs = null,
    } = input);
  } catch {
    return decision({ reasons: ["invalid_request"] });
  }
  const tags = sanitizeCoarseTags(rawTags);
  // Junk kill/paid signals fail closed: only an explicit boolean
  // false proves "not paused" / "no eligible paid creative".
  if (killSwitch !== false) return decision({ reasons: ["kill_switch"], tags });
  if (enabled !== true) return decision({ reasons: ["ads_disabled"], tags });
  if (!Array.isArray(creatives))
    return decision({ reasons: ["invalid_creatives"], tags });
  if (!isInt(turnCount) || turnCount < 0)
    return decision({ reasons: ["invalid_turn_count"], tags });
  if (!isInt(viewableTodayHouseTotal) || viewableTodayHouseTotal < 0)
    return decision({ reasons: ["invalid_viewable_counter"], tags });
  if (width !== null && width !== undefined && (!isInt(width) || width < 0))
    return decision({ reasons: ["invalid_width"], tags });
  if (!Number.isSafeInteger(index))
    return decision({ reasons: ["invalid_index"], tags });
  if (after !== null && after !== undefined && typeof after !== "string")
    return decision({ reasons: ["invalid_after"], tags });

  const approved = [];
  const rejected = [];
  const approvedIds = new Set();
  for (let i = 0; i < creatives.length; i++) {
    let creative;
    try {
      creative = creatives[i];
      // House-only by signal, not label: a type:"house" creative with
      // a third-party advertiser, commercial/affiliate fields or an
      // affiliate destination is direct in disguise (suppression.mjs).
      if (creativeType(creative) !== "house" ||
          classifyCreative(creative).suppressed) {
        rejected.push({ id: safeId(creative), errors: ["not_house_creative"] });
        continue;
      }
      const errors = validateCreative(creative);
      const expiry = creativeExpiryReason(creative, nowMs);
      if (expiry && !errors.includes(expiry)) errors.push(expiry);
      if (errors.length) {
        rejected.push({ id: safeId(creative), errors });
        continue;
      }
      const normalized = normalizeCreative(creative);
      // Duplicate approved ids break rotation identity (after=id
      // would serve the same id again) and per-creative caps:
      // first approved wins, later duplicates are rejected.
      if (approvedIds.has(normalized.id)) {
        rejected.push({ id: normalized.id, errors: ["duplicate_creative_id"] });
        continue;
      }
      approvedIds.add(normalized.id);
      approved.push(normalized);
    } catch {
      rejected.push({ id: null, errors: ["invalid_creative"] });
    }
  }

  const { eligible, reasons } = isEligible({
    plan,
    route,
    turnCount,
    viewableTodayHouseTotal,
    width: width ?? null,
    hasEligiblePaid: hasEligiblePaid !== false,
  });
  if (!eligible) return decision({ reasons, rejected, tags });
  if (!approved.length)
    return decision({ reasons: ["no_approved_creative"], rejected, tags });

  if (perAdViewableCount(viewableByCreative, "") === null)
    return decision({ reasons: ["invalid_viewable_counter"], rejected, tags });
  let pick = ((index % approved.length) + approved.length) % approved.length;
  if (after !== null && after !== undefined) {
    const at = approved.findIndex((c) => c.id === after);
    if (at >= 0) pick = (at + 1) % approved.length;
  }
  // Per-ad cap: rotation skips a creative already at 3 viewables
  // today; every approved creative capped = slot absent.
  let creative = null;
  for (let step = 0; step < approved.length; step++) {
    const candidate = approved[(pick + step) % approved.length];
    if (perAdViewableCount(viewableByCreative, candidate.id) <
        PER_AD_VIEWABLE_CAP) { creative = candidate; break; }
  }
  if (!creative)
    return decision({ reasons: [PER_AD_CAP_REASON], rejected, tags });

  let impressionId = creative.impressionId ?? null;
  if (impressionIdFactory !== null) {
    if (typeof impressionIdFactory !== "function")
      return decision({ reasons: ["impression_id_invalid"], rejected, tags });
    try { impressionId = impressionIdFactory(); }
    catch { return decision({ reasons: ["impression_id_invalid"], rejected, tags }); }
    if (typeof impressionId !== "string" || !impressionId ||
        validateCreative({ ...creative, impressionId }).length)
      return decision({ reasons: ["impression_id_invalid"], rejected, tags });
  }

  return decision({
    rejected,
    tags,
    ad: {
      type: "house",
      label: LABEL,
      id: creative.id,
      advertiser: creative.advertiser,
      headline: creative.headline,
      displayDomain: creative.displayDomain,
      destinationUrl: creative.destinationUrl,
      impressionId,
      // Carry the (earliest) expiry so the client can drop the
      // creative the moment it expires while shown; without it
      // the CLI could never enforce expiry after serve.
      expiresAt: creative.expiresAt ?? null,
    },
  });
}

const parseQueryInt = (value) => {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || !/^-?\d+$/.test(value.trim())) return NaN;
  return Number.parseInt(value, 10);
};

// HTTP-shaped adapter for the existing route. `query` is a plain object
// of strings (host parses the URL); server context fields win over
// query fields, and enabled/killSwitch/creatives/impressionIdFactory
// are accepted only from server context, never from the query.
export function handleAdsNextRequest(request = {}) {
  try {
    return handleAdsNextRequestInner(request);
  } catch {
    return {
      status: 200,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
      },
      body: decision({ reasons: ["invalid_request"] }),
    };
  }
}

function handleAdsNextRequestInner({ method = ADS_NEXT_METHOD, query = {}, ...context } = {}) {
  const headers = {
    "content-type": "application/json",
    "cache-control": "no-store",
  };
  if (String(method).toUpperCase() !== ADS_NEXT_METHOD) {
    return {
      status: 405,
      headers: { ...headers, allow: ADS_NEXT_METHOD },
      body: decision({ reasons: ["method_not_allowed"] }),
    };
  }
  const q = query !== null && typeof query === "object" ? query : {};
  const fromQuery = (key, ...aliases) => {
    for (const name of [key, ...aliases])
      if (q[name] !== undefined) return q[name];
    return undefined;
  };
  const pickField = (key, queryValue) =>
    context[key] !== undefined ? context[key] : queryValue;

  const body = adsNext({
    enabled: context.enabled,
    killSwitch: context.killSwitch,
    creatives: context.creatives,
    hasEligiblePaid: context.hasEligiblePaid,
    impressionIdFactory: context.impressionIdFactory,
    plan: pickField("plan", fromQuery("plan")),
    route: pickField("route", fromQuery("route")),
    turnCount: pickField(
      "turnCount",
      parseQueryInt(fromQuery("turnCount", "turn_count")),
    ),
    viewableTodayHouseTotal: pickField(
      "viewableTodayHouseTotal",
      parseQueryInt(
        fromQuery("viewableTodayHouseTotal", "viewable_today_house_total"),
      ),
    ),
    // Server context only, never query: per-ad counts are the
    // store's record, a client-supplied map could only reopen a
    // capped creative. (Was dropped here, so shared-store per-ad
    // counts never reached rotation through this handler.)
    viewableByCreative: context.viewableByCreative,
    // Host clock only, never query: a client-supplied now could
    // resurrect an expired house creative.
    nowMs: context.nowMs,
    width:
      context.width !== undefined
        ? context.width
        : q.width === undefined
          ? null
          : parseQueryInt(q.width),
    index:
      context.index !== undefined
        ? context.index
        : q.index === undefined
          ? 0
          : parseQueryInt(q.index),
    after: pickField("after", fromQuery("after") ?? null),
    tags: context.tags ?? {
      lang: q.lang,
      engine: q.engine,
      task: q.task,
      country: q.country,
      // Deliberately not forwarded: prompt/code/path/repo/anything else.
    },
  });
  return { status: 200, headers, body };
}

// Host wiring helper: deps is a context object, or a function of the
// request returning authoritative context (session plan/counters/flag).
// The returned handler is sync and pure; hosts needing async session
// lookup resolve context first, then call handleAdsNextRequest.
export function createAdsNextHandler(deps = {}) {
  return (request = {}) => {
    let context;
    try {
      context = typeof deps === "function" ? deps(request) : deps;
    } catch {
      return handleAdsNextRequest({ enabled: false });
    }
    if (context === null || typeof context !== "object" ||
        Array.isArray(context))
      return handleAdsNextRequest({ enabled: false });
    return handleAdsNextRequest({ ...request, ...context });
  };
}
