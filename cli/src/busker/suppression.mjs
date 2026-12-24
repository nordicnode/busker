// Affiliate/direct suppression guard for Busker CLI ads (section 8).
//
// Launch contract (never-lose-money, house ads only): direct,
// affiliate, sponsor, paid and network creatives are SUPPRESSED in
// the CLI. They can never be selected, rendered or opened, and —
// because suppressed is not eligible — they never suppress house
// either (house is lowest, but at launch it is the only tier).
// Gravity / EthicalAds / Carbon stay research-only: no apply, no
// contact, never called. Direct stays parked: the aggregate direct
// cap is Mikey decision #6 (undecided, never invented here) and
// pricing/outreach need Mikey, so this module has no pricing or
// outreach surface at all.
//
// Why a guard: renderableHouseAd (overlay.mjs) checks type house,
// https destination and placeholder domains, but not paid-arrangement
// markers, so a house-typed creative carrying affiliate/cpm fields
// would render today. The backend already rejects non-house as
// not_house_creative; this is the CLI-side equivalent. Hosts wire it
// by passing guardCreatives(list).allowed to the overlay, or by
// calling guardedNextAd / guardedRenderSlot.
//
// Fail closed: any non-house type marker wins over a house marker,
// unknown types are suppressed, and paid-arrangement fields
// (affiliate ids/urls, cpm/cpc/pricing) suppress even a creative
// typed "house". Untyped creatives keep the existing house shape
// (placeholder pending/.example creatives still serve nothing via
// renderableHouseAd). Suppression entries are allowlist-only
// ({id, type, reason}): destinations, headlines and pricing are
// never echoed. Pure: no network, clock or storage.
//
// Adapted on landing (HAL): Space version imported ads.mjs /
// ads-command.mjs, which are not on main; this version wires to
// overlay.mjs renderHouseAd/renderableHouseAd instead. Core
// classification is verbatim from the Space package.

import {
  houseAdEligibility,
  renderHouseAd,
  renderableHouseAd,
} from "./overlay.mjs";

export const SUPPRESSED_TYPES = Object.freeze([
  "direct",
  "affiliate",
  "sponsor",
  "paid",
  "network",
  "gravity",
  "ethicalads",
  "carbon",
]);

// Reason strings match the backend waterfall (waterfall.mjs) where
// the tier exists there; affiliate/sponsor/paid/network are the
// CLI-side equivalents of direct_suppressed_house_only_launch.
export const SUPPRESSION_REASONS = Object.freeze({
  direct: "direct_suppressed_house_only_launch",
  affiliate: "affiliate_suppressed_house_only_launch",
  sponsor: "sponsor_suppressed_house_only_launch",
  paid: "paid_suppressed_house_only_launch",
  network: "network_suppressed_house_only_launch",
  gravity: "gravity_research_only_suppressed",
  ethicalads: "ethicalads_research_only_suppressed",
  carbon: "carbon_research_only_suppressed",
  unknown: "unknown_creative_type_suppressed",
});

const TYPE_FIELDS = ["type", "kind", "advertiserType", "advertiser_type"];
const NETWORK_FIELDS = ["network", "provider"];
const FLAG_FIELDS = {
  paid: ["paid", "isPaid", "is_paid"],
  affiliate: ["affiliate", "isAffiliate", "is_affiliate"],
  // "promoted" is the same paid marker under another name (and never
  // an allowed label): suppress, never relabel (Space137 i18n).
  sponsor: ["sponsored", "isSponsored", "is_sponsored",
    "promoted", "isPromoted", "is_promoted"],
};
// Presence of any of these means a paid arrangement exists; at
// launch that alone suppresses, whatever the declared type.
const PAID_MARKER_FIELDS = [
  "affiliateUrl", "affiliate_url", "affiliateId", "affiliate_id",
  "affiliateCode", "affiliate_code", "cpm", "cpc", "cpa",
  "price", "pricing", "rateCard", "rate_card", "revShare", "rev_share",
];

const norm = (v) =>
  typeof v === "string" ? v.trim().toLowerCase().replace(/[\s_-]+/g, "") : null;

// Canonical type name: "EthicalAds"/"ethical_ads" -> "ethicalads".
const canonical = (v) => {
  const n = norm(v);
  if (n === null || n === "") return null;
  if (n === "house") return "house";
  return SUPPRESSED_TYPES.includes(n) ? n : "unknown";
};

const hasControls = (text) =>
  [...String(text)].some((ch) => ch.codePointAt(0) < 32 || ch.codePointAt(0) === 127);
const safeId = (c) =>
  typeof c?.id === "string" && c.id && !hasControls(c.id) ? c.id : null;

// Declared creative type. Any non-house marker wins over "house"
// (type:"house" + kind:"direct" is direct); absent markers keep
// the existing untyped house shape.
export function creativeType(creative) {
  if (!creative || typeof creative !== "object" || Array.isArray(creative))
    return "unknown";
  let sawHouse = false;
  for (const field of TYPE_FIELDS) {
    const t = canonical(creative[field]);
    if (t === null) continue;
    if (t !== "house") return t;
    sawHouse = true;
  }
  for (const field of NETWORK_FIELDS) {
    const t = canonical(creative[field]);
    if (t === null) continue;
    // A named network/provider is never house at launch.
    return t === "house" || t === "unknown" ? "network" : t;
  }
  for (const [type, fields] of Object.entries(FLAG_FIELDS))
    if (fields.some((f) => creative[f] === true)) return type;
  if (PAID_MARKER_FIELDS.some(
    (f) => creative[f] !== undefined && creative[f] !== null))
    return "paid";
  return sawHouse ? "house" : "house";
}

// Null when the creative may proceed to the normal house checks
// (approval/https/cap still apply); otherwise the suppression
// reason. Suppression is not approval: placeholders pass this
// guard and still serve nothing.
export function suppressionReason(creative) {
  const type = creativeType(creative);
  return type === "house" ? null : SUPPRESSION_REASONS[type];
}

export const isSuppressed = (creative) => suppressionReason(creative) !== null;
export const isHouseCreative = (creative) => creativeType(creative) === "house";

// Split a creative list into house creatives the slot may consider
// and suppressed entries (allowlist-only, nothing echoed). A
// non-array list fails closed: nothing is allowed.
export function guardCreatives(creatives = []) {
  if (!Array.isArray(creatives))
    return Object.freeze({
      allowed: Object.freeze([]),
      suppressed: Object.freeze([]),
      reasons: Object.freeze(["invalid_creatives"]),
    });
  const allowed = [];
  const suppressed = [];
  for (const creative of creatives) {
    const reason = suppressionReason(creative);
    if (reason === null) allowed.push(creative);
    else suppressed.push(Object.freeze({
      id: safeId(creative), type: creativeType(creative), reason,
    }));
  }
  return Object.freeze({
    allowed: Object.freeze(allowed),
    suppressed: Object.freeze(suppressed),
    reasons: Object.freeze([]),
  });
}

// Launch context for the overlay/next decision: paid candidates
// are recorded as suppressed and hasEligiblePaid is forced false,
// so a suppressed paid creative can never suppress house.
export function guardLaunchContext(input = {}) {
  const src = input && typeof input === "object" ? input : {};
  const creatives = src.creatives ?? [];
  const paidCandidates = src.paidCandidates ?? null;
  const hasEligiblePaid = src.hasEligiblePaid ?? false;
  const guard = guardCreatives(creatives);
  const paid = Array.isArray(paidCandidates)
    ? guardCreatives(paidCandidates).suppressed
    : Object.freeze([]);
  // Allowlisted context only (Space132 privacy audit): unknown
  // host fields (prompt, code, path, repo, identity, ...) are
  // never read or forwarded.
  const context = {};
  for (const field of ["plan", "tier", "turnCount",
    "viewableTodayHouseTotal", "viewableToday", "width", "linkMode",
    "link", "enabled", "index", "after"])
    if (src[field] !== undefined) context[field] = src[field];
  return Object.freeze({
    ...context,
    creatives: guard.allowed,
    hasEligiblePaid: false,
    suppressed: Object.freeze([...guard.suppressed, ...paid]),
    reasons: guard.reasons,
    // Recorded for audit only; never forwarded as eligibility.
    paidClaimedEligible: hasEligiblePaid === true,
  });
}

// renderHouseAd with the guard in front: suppressed creatives render
// nothing in either link mode, destination never emitted.
export function guardedRenderSlot(creative, opts = {}) {
  if (isSuppressed(creative)) return null;
  return renderHouseAd(creative, opts);
}

// Selection with the guard in front. Suppressed creatives join
// `rejected` as not_house_creative (backend parity) with their
// suppression reason. When the host supplies session facts
// (plan/tier, route, turnCount, viewableTodayHouseTotal, width),
// eligibility is houseAdEligibility's exactly — Plus/BYOK,
// first 3 turns and cap 6 hide the slot (Space153 parity);
// omitted facts keep the legacy selection-only shape. The first
// allowed creative that is renderable as a house ad (overlay
// rules: type house, https, non-placeholder) is selected, or
// index/after picks among renderable creatives. Nothing
// renderable serves nothing.
export function guardedNextAd(input = {}) {
  const src = input && typeof input === "object" ? input : {};
  // Safe reads (Space163 first/plan selective): throwing getters
  // are junk facts, never exceptions.
  const read = (key) => { try { return src[key]; } catch { return undefined; } };
  const creatives = read("creatives") ?? [];
  const link = read("link") ?? true;
  const guard = guardCreatives(creatives);
  if (guard.reasons.length)
    return {
      eligible: false, reasons: [...guard.reasons], creativeId: null,
      row: null, rejected: [], suppressed: [],
    };
  const rejected = guard.suppressed.map((s) => ({
    id: s.id, errors: ["not_house_creative", s.reason],
  }));
  const hasSession = ["plan", "tier", "route", "turnCount",
    "viewableTodayHouseTotal", "viewableToday", "width"]
    .some((f) => read(f) !== undefined);
  if (hasSession) {
    // Partial session facts fail closed (Space163): once a host
    // supplies any session fact, a missing plan is not "guest"
    // and a missing turn count is not turn 4 — unknown plan/turn
    // hide the slot on their canonical reasons. The no-session
    // legacy selection-only shape above is unchanged.
    let killSwitch = false;
    try { killSwitch = src.killSwitch ?? false; }
    catch { killSwitch = true; }
    let enabled = true;
    try { enabled = src.enabled ?? true; } catch { enabled = false; }
    const gate = houseAdEligibility({
      enabled,
      killSwitch,
      tier: read("plan") ?? read("tier"),
      route: read("route"),
      turnCount: read("turnCount"),
      viewableToday: read("viewableTodayHouseTotal") ??
        read("viewableToday") ?? 0,
    });
    if (!gate.eligible)
      return {
        eligible: false, reasons: [gate.reason], creativeId: null,
        row: null, rejected, suppressed: guard.suppressed,
      };
    const width = read("width");
    if (width !== undefined &&
        (!Number.isFinite(width) || width < 32))
      return {
        eligible: false, reasons: ["width_below_32"],
        creativeId: null, row: null, rejected,
        suppressed: guard.suppressed,
      };
  }
  const renderable = [];
  for (const creative of guard.allowed) {
    if (renderableHouseAd(creative, read("nowMs") ?? null))
      renderable.push(creative);
    else
      rejected.push({
        id: safeId(creative),
        errors: [creative?.status !== "approved"
          ? "not_approved" : "invalid_creative"],
      });
  }
  if (!renderable.length)
    return {
      eligible: false, reasons: ["no_approved_creative"],
      creativeId: null, row: null, rejected,
      suppressed: guard.suppressed,
    };
  const rawIndex = read("index");
  const index = Number.isInteger(rawIndex) ? rawIndex : 0;
  let pick = ((index % renderable.length) + renderable.length) %
    renderable.length;
  const after = read("after");
  if (after !== null && after !== undefined) {
    const at = renderable.findIndex((c) => c.id === after);
    if (at >= 0) pick = (at + 1) % renderable.length;
  }
  const creative = renderable[pick];
  const row = renderHouseAd(creative, {
    link: read("linkMode") ? read("linkMode") === "osc8" : link,
    width: read("width"),
    nowMs: read("nowMs") ?? null,
  });
  return {
    eligible: row !== null,
    reasons: row === null ? ["render_suppressed"] : [],
    creativeId: row === null ? null : safeId(creative),
    row,
    rejected,
    suppressed: guard.suppressed,
  };
}
