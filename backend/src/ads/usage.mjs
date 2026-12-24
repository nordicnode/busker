// /usage ads transparency — backend report (house-only launch).
//
// GET /v1/ads/usage answers "what ads have I seen, why, and what did
// Busker earn from them?" from authoritative host context only:
// plan, turn count, today's house counters, flag/kill-switch state,
// and the creative list. It is a read-only transparency surface:
//
//   - house ads only at launch; direct/affiliate/sponsor/network
//     creatives are counted as suppressed and never echoed (no
//     destination, headline, or commercial terms);
//   - revenue is zero BY CONSTRUCTION, not by measurement: house
//     creatives are Busker's own promos, billable:false, credit 0.
//     No input can raise it — revenue-shaped fields are never read;
//   - served/viewable/clicked stay separate counters; viewable is
//     the cap counter (6 viewable/day/user TOTAL house, counting
//     >=1s continuous focus or user action, enforced upstream);
//   - placeholder creatives (pending, .example, not_approved) are
//     reported as servable:0 — nothing serves, and this report says
//     so plainly instead of implying an ad ran;
//   - paused (kill switch) / disabled state is reported, not hidden:
//     transparency while paused is the point of the surface;
//   - privacy allowlist: only the fields below are read. Prompt,
//     code, path, repo, remote, identity, install_day_hash, and
//     coarse-tag breakdowns are never accessed, echoed, or stored.
//     Counters are the requesting user's own daily totals supplied
//     by the host; there is no per-user lookup in this module.
//
// Framework-agnostic and pure: no network, no clock, no storage.
// The host route supplies server context and serializes
// {status, headers, body}; query parameters are ignored entirely
// and can never enable ads, lift the kill switch, set counters,
// or inject revenue/creatives.

import {
  DAILY_VIEWABLE_CAP,
  DAILY_CAP_REASON,
  ELIGIBLE_PLANS,
  PLAN_REASON,
  FIRST_TURNS_SUPPRESSED,
  LABEL,
  normalizePlan,
  turnCountReason,
  PLACEHOLDER_HOUSE_CREATIVES,
  VIEWABLE_FOCUS_MS,
  creativeExpiryReason,
  validateCreative,
} from "./house.mjs";

export const ADS_USAGE_PATH = "/v1/ads/usage";
export const ADS_USAGE_COMMAND = "/usage";
export const ADS_USAGE_METHOD = "GET";

// House revenue at launch. Frozen so no caller can mutate the
// zero into a claim; a future billable tier needs a new module
// revision plus Mikey's aggregate-cap/pricing decisions (#6).
export const HOUSE_REVENUE = Object.freeze({
  amount: 0,
  currency: "USD",
  source: "house_ads",
  billable: false,
  credit: 0,
});

const MAX_COUNTER = 1_000_000;
// $1/day hard cap (runtime-config DAILY_CAP_HARD_USD_MICROS): a
// larger claimed daily pool is junk, never funded (Space159).
export const POOL_DAILY_CAP_USD_MICROS = 1_000_000;
const validPoolMicros = (v) =>
  Number.isSafeInteger(v) && v >= 0 && v <= POOL_DAILY_CAP_USD_MICROS
    ? v : null;
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const isCount = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_COUNTER;

function isRealLocalDate(value) {
  if (typeof value !== "string" || !LOCAL_DATE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d;
}

const creativeType = (c) =>
  String(c?.type ?? c?.kind ?? c?.advertiserType ?? c?.advertiser_type ??
    "house").toLowerCase();

// Reserved/placeholder destinations can never serve (approval.mjs
// is the gate; this is the report-side mirror so a hand-stamped
// "approved" placeholder still reads servable:false here).
function isPlaceholderDestination(creative) {
  for (const raw of [creative?.destinationUrl, creative?.displayDomain]) {
    if (typeof raw !== "string") continue;
    let host = raw.toLowerCase();
    try { host = new URL(raw).hostname.toLowerCase(); } catch { /* bare domain */ }
    if (host === "localhost" || !host.includes(".") ||
        /\.(example|invalid|test|localhost|local|internal)$/.test(host) ||
        host === "example.com" || host.endsWith(".example.com"))
      return true;
  }
  return creative?.placeholder === true;
}

// Creative transparency summary: ids + status + servable only.
// Destinations, headlines, and commercial terms never leave here.
export function summarizeCreatives(
  creatives = PLACEHOLDER_HOUSE_CREATIVES, nowMs = null) {
  if (!Array.isArray(creatives))
    return { valid: false, total: 0, house: 0, suppressed: 0,
             servable: 0, creatives: [] };
  const rows = [];
  let house = 0, suppressed = 0, servable = 0;
  for (const creative of creatives) {
    const type = creativeType(creative);
    const id = typeof creative?.id === "string" && SAFE_ID.test(creative.id)
      ? creative.id : null;
    if (type !== "house") {
      suppressed += 1;
      rows.push({ id, type, status: "suppressed", servable: false });
      continue;
    }
    house += 1;
    const ok = !isPlaceholderDestination(creative) &&
      validateCreative(creative).length === 0 &&
      creativeExpiryReason(creative, nowMs) === null;
    if (ok) servable += 1;
    rows.push({
      id,
      type: "house",
      status: typeof creative?.status === "string" &&
          /^[a-z_]{1,32}$/.test(creative.status)
        ? creative.status : "unknown",
      servable: ok,
    });
  }
  return { valid: true, total: creatives.length, house, suppressed,
           servable, creatives: rows };
}

// Pure report. Server context is authoritative; unknown/hostile
// fields in the input object are never read (allowlist destructure
// of named fields only, each validated before use).
export function adsUsage({
  enabled = false,
  killSwitch = false,
  plan = null,
  turnCount = null,
  localDate = null,
  counters = null,
  creatives = PLACEHOLDER_HOUSE_CREATIVES,
  poolUsdMicros = null,
  dailyPaidPoolUsdMicros = null,
  nowMs = null,
} = {}) {
  // Junk kill-switch shape pauses (Space159): only explicit
  // false/null/undefined reads live; "paused"/1/{} never serve.
  const paused = !(killSwitch === false || killSwitch === null ||
    killSwitch === undefined);
  const summary = summarizeCreatives(creatives, nowMs);

  // Counters: host-supplied daily totals for this user. Missing or
  // corrupt counters fail closed to zeros + dataQuality flag —
  // never invented, never negative, cap remaining never negative.
  let served = 0, viewable = 0, clicked = 0, countersValid = true;
  if (counters === null || counters === undefined) {
    countersValid = false;
  } else if (typeof counters === "object" && !Array.isArray(counters) &&
      isCount(counters.served ?? 0) && isCount(counters.viewable ?? 0) &&
      isCount(counters.clicked ?? 0)) {
    served = counters.served ?? 0;
    viewable = counters.viewable ?? 0;
    clicked = counters.clicked ?? 0;
  } else {
    countersValid = false;
  }
  // Inconsistent counters (clicked>viewable or viewable>served)
  // are flagged, and the cap counter fails closed to the larger
  // of viewable/clicked so junk can never reopen the cap.
  if (countersValid && (clicked > viewable || viewable > served))
    countersValid = false;
  const capViewable = Math.max(viewable, clicked);
  const capReached = capViewable >= DAILY_VIEWABLE_CAP;
  const remaining = Math.max(0, DAILY_VIEWABLE_CAP - capViewable);
  // Pool fail-closed (Space159): missing/junk/negative/fractional/
  // over-$1-day-cap pool is $0 and unfunded; funded only when a
  // valid positive pool, ads enabled, and not paused. House
  // revenue below stays $0 regardless — pool is sponsor money
  // for inference, never ad revenue.
  const poolMicros = validPoolMicros(
    poolUsdMicros ?? dailyPaidPoolUsdMicros);
  const pool = {
    dailyPaidPoolUsdMicros: poolMicros ?? 0,
    valid: poolMicros !== null,
    funded: poolMicros !== null && poolMicros > 0 &&
      enabled === true && !paused,
    reason: poolMicros === null ? "pool_unknown_fail_closed"
      : poolMicros === 0 ? "pool_empty"
      : paused ? "kill_switch"
      : enabled !== true ? "ads_disabled" : null,
  };

  // Same normalization as eligibility (house.normalizePlan):
  // "Free"/" guest " serve in /next, so they must not read
  // ineligible here; Plus/BYOK report their normalized name.
  const planName = normalizePlan(plan);
  const turns = Number.isInteger(turnCount) && turnCount >= 0
    ? turnCount : null;

  // Why no ad is showing, in gate order. Exactly one primary
  // reason; "serving" only when an approved house creative exists
  // and every gate passes.
  let state, reason;
  if (paused) { state = "paused"; reason = "kill_switch"; }
  else if (enabled !== true) { state = "disabled"; reason = "ads_disabled"; }
  else if (!ELIGIBLE_PLANS.has(planName)) {
    // Free/Guest only — same gate/reason as next/waterfall,
    // including unknown or missing plan (fail closed).
    state = "ineligible"; reason = PLAN_REASON;
  } else if (turnCountReason(turnCount) !== null) {
    // Unknown/junk turn count fails closed like /next
    // (invalid_turn_count), never reads serving by omission.
    state = "ineligible"; reason = turnCountReason(turnCount);
  } else if (capReached) { state = "capped"; reason = DAILY_CAP_REASON; }
  else if (!summary.valid) { state = "unavailable"; reason = "invalid_creatives"; }
  else if (summary.servable === 0) {
    state = "placeholder"; reason = "no_approved_creative";
  } else { state = "serving"; reason = null; }

  return {
    command: ADS_USAGE_COMMAND,
    label: LABEL,
    state,
    reason,
    plan: planName,
    turnCount: turns,
    localDate: isRealLocalDate(localDate) ? localDate : null,
    today: { served, viewable, clicked },
    countersValid,
    pool,
    cap: {
      houseViewablePerDay: DAILY_VIEWABLE_CAP,
      viewableToday: capViewable,
      remaining,
      reached: capReached,
      counting: `viewable = >=${VIEWABLE_FOCUS_MS}ms continuous focus or user action`,
    },
    creatives: summary,
    revenue: { ...HOUSE_REVENUE },
    policy: {
      houseOnly: true,
      directSuppressed: true,
      affiliateSuppressed: true,
      networksResearchOnly: true,
      coarseTagsOnly: ["lang", "engine", "task", "country"],
      firstTurnsSuppressed: FIRST_TURNS_SUPPRESSED,
      plusByokAds: false,
    },
  };
}

// Plain-text rendering for the CLI /usage surface. Single block,
// no destination/headline, revenue stated as $0.00 explicitly —
// an explicit zero, never an omitted line.
export function formatAdsUsage(report) {
  const r = report && typeof report === "object" &&
    report.today && report.cap && report.creatives
    ? report : adsUsage();
  const safeWord = (v) => typeof v === "string" &&
    /^[a-z_]{1,32}$/.test(v) ? v : "unknown";
  const safeCount = (v) => isCount(v) ? v : 0;
  const poolMicros = validPoolMicros(r.pool?.dailyPaidPoolUsdMicros);
  const lines = [
    // The disclosure label is a module constant, never report data:
    // a forged/localized report label cannot replace [Ad] here.
    `${LABEL} House ads — usage`,
    `State: ${safeWord(r.state)}${r.reason ? ` (${safeWord(r.reason)})` : ""}`,
    `Today: served ${safeCount(r.today.served)}, viewable ${safeCount(r.today.viewable)}, ` +
      `clicked ${safeCount(r.today.clicked)}`,
    `Cap: ${safeCount(r.cap.viewableToday)}/${DAILY_VIEWABLE_CAP} viewable ` +
      `today, ${safeCount(r.cap.remaining)} remaining`,
    `Daily paid pool: $${((poolMicros ?? 0) / 1_000_000).toFixed(2)}` +
      (r.pool?.funded === true && poolMicros > 0
        ? " (funded by received sponsor revenue/credits)"
        : " (fail-closed: paid Free off until a sponsor has actually paid)"),
    `Creatives: ${safeCount(r.creatives.servable)} servable of ` +
      `${safeCount(r.creatives.house)} house` +
      (safeCount(r.creatives.suppressed)
        ? `, ${safeCount(r.creatives.suppressed)} direct/affiliate suppressed` : ""),
    `Revenue from ads: $0.00 (house ads only, not billable)`,
  ];
  if (!r.countersValid) lines.push("Counters: unavailable (reported as 0)");
  return lines.join("\n");
}

// HTTP-shaped adapter matching next.mjs conventions. Query is
// accepted for signature parity and ignored: it cannot enable
// ads, lift the kill switch, set counters, or inject revenue.
export function handleAdsUsageRequest({
  method = ADS_USAGE_METHOD,
  query = {},
  ...context
} = {}) {
  void query;
  const headers = { "cache-control": "no-store" };
  if (String(method).toUpperCase() !== ADS_USAGE_METHOD)
    return { status: 405, headers: { ...headers, allow: ADS_USAGE_METHOD },
             body: { error: "method_not_allowed" } };
  return { status: 200, headers, body: adsUsage(context) };
}

export function createAdsUsageHandler(deps = {}) {
  return (request = {}) => handleAdsUsageRequest({ ...deps, ...request,
    // Host deps stay authoritative over per-request claims for the
    // gate fields; counters/plan come from server context either way.
    enabled: deps.enabled, killSwitch: deps.killSwitch,
    creatives: deps.creatives });
}
