// House pacing / waterfall decision for Busker ads (B-021, section 8).
//
// Launch contract (never-lose-money, house ads only): the waterfall
// order is direct -> Gravity -> EthicalAds -> Carbon -> house (house
// lowest), but every non-house tier is SUPPRESSED at launch:
//   - direct/sponsor/affiliate: parked; aggregate direct cap is
//     Mikey decision #6 (undecided, never invented here), pricing /
//     outreach need Mikey, so direct can never be selected;
//   - Gravity / EthicalAds / Carbon: research-only, no apply/contact,
//     never called (no network anywhere in this module);
//   - house: the only selectable tier, delegated to adsNext
//     (next.mjs) so eligibility, cap 6 viewable/day/user total,
//     placeholder rejection, coarse tags and fail-closed reasons are
//     exactly the shipped /v1/ads/next behaviour.
// Because paid tiers are suppressed rather than eligible, a paid
// candidate (or hasEligiblePaid) does NOT suppress house here: it is
// recorded as a suppressed tier and the waterfall falls through to
// house. As packaged the house creatives are placeholders
// (pending/.example/not_approved), so the decision serves nothing.
//
// Pacing (settled even pacing): a flight's allowance for today is
//   ceil(remaining / daysRemaining * 1.2)
// bounded by the hard cap 6 and by remaining itself. Pacing can only
// lower today's allowance, never raise a hard cap (AGG-21: at cap,
// the cap wins). Pacing is optional host input: absent = hard cap 6
// only; present but invalid = fail closed (pacing_invalid), never
// silently ignored. Within house, rotation is paced evenly: when the
// host supplies per-creative shown counts, the least-shown approved
// creative is picked (ties break in rotation order from index/after),
// so no house creative monopolises the slot.
//
// Pure and sync: no network, clock, storage or model output. The
// host owns counters/flight state and the <300ms decision budget;
// this function is O(creatives) with no I/O.

import {
  DAILY_VIEWABLE_CAP,
  PLACEHOLDER_HOUSE_CREATIVES,
  normalizeCreative,
  creativeExpiryReason,
  validateCreative,
} from "./house.mjs";
import { adsNext, sanitizeCoarseTags } from "./next.mjs";
import { classifyCreative } from "./suppression.mjs";

export const WATERFALL_TIERS = Object.freeze([
  "direct",
  "gravity",
  "ethicalads",
  "carbon",
  "house",
]);
export const SUPPRESSED_TIERS = Object.freeze([
  "direct",
  "gravity",
  "ethicalads",
  "carbon",
]);
export const PACING_FACTOR = 1.2;
export const WATERFALL_DECISION_BUDGET_MS = 300;

const SUPPRESSION_REASONS = Object.freeze({
  direct: "direct_suppressed_house_only_launch",
  gravity: "gravity_research_only_suppressed",
  ethicalads: "ethicalads_research_only_suppressed",
  carbon: "carbon_research_only_suppressed",
});

const isInt = (n) => Number.isInteger(n);

// Even-pacing allowance for today. remaining = flight impressions
// remaining including today; daysRemaining includes today (>= 1).
// Returns null on invalid input (caller fails closed). The result is
// always <= hardCap and <= remaining: pacing never raises a cap.
export function pacingAllowance({
  remaining,
  daysRemaining,
  hardCap = DAILY_VIEWABLE_CAP,
} = {}) {
  if (!isInt(remaining) || remaining < 0) return null;
  if (!isInt(daysRemaining) || daysRemaining < 1) return null;
  if (!isInt(hardCap) || hardCap < 0) return null;
  if (remaining === 0 || hardCap === 0) return 0;
  const even = Math.ceil((remaining / daysRemaining) * PACING_FACTOR);
  return Math.min(hardCap, remaining, even);
}

const creativeType = (c) =>
  c?.type ?? c?.kind ?? c?.advertiserType ?? c?.advertiser_type ?? "house";

// Approved house creatives in list order, mirroring adsNext's filter
// so an index computed here selects the same creative there.
function approvedHouse(creatives, nowMs) {
  if (!Array.isArray(creatives)) return [];
  const approved = [];
  const seen = new Set();
  for (let i = 0; i < creatives.length; i++) {
    try {
      const c = creatives[i];
      if (creativeType(c) !== "house" ||
          classifyCreative(c).suppressed || validateCreative(c).length ||
          creativeExpiryReason(c, nowMs))
        continue;
      const normalized = normalizeCreative(c);
      // Mirror adsNext duplicate-id rejection so a pick index
      // computed here selects the same creative there.
      if (seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      approved.push(normalized);
    } catch { /* junk creative: not approved, never throws */ }
  }
  return approved;
}

// Even house rotation: least-shown approved creative, ties broken in
// rotation order starting after `after` (or at `index`). Returns the
// index into approved, or null when shownCounts is corrupt (any
// non-integer/negative count) so the caller can fail closed. Counts
// for unknown ids are ignored; missing ids count as 0.
export function pickEvenIndex(approved, { shownCounts, index = 0, after = null } = {}) {
  if (!approved.length) return 0;
  let start = ((index % approved.length) + approved.length) % approved.length;
  if (after !== null && after !== undefined) {
    const at = approved.findIndex((c) => c.id === after);
    if (at >= 0) start = (at + 1) % approved.length;
  }
  if (shownCounts === null || shownCounts === undefined) return start;
  if (typeof shownCounts !== "object" || Array.isArray(shownCounts)) return null;
  try {
    for (const count of Object.values(shownCounts))
      if (!isInt(count) || count < 0) return null;
  } catch { return null; }
  let best = start;
  let bestCount;
  try { bestCount = shownCounts[approved[start].id] ?? 0; }
  catch { return null; }
  for (let step = 1; step < approved.length; step++) {
    const i = (start + step) % approved.length;
    let count;
    try { count = shownCounts[approved[i].id] ?? 0; }
    catch { return null; }
    if (count < bestCount) {
      best = i;
      bestCount = count;
    }
  }
  return best;
}

const suppressedTier = (tier) => ({
  tier,
  status: "suppressed",
  reason: SUPPRESSION_REASONS[tier],
});

// Waterfall decision. Accepts the adsNext server context plus:
//   pacing:      {remaining, daysRemaining} | null (optional flight)
//   shownCounts: {creativeId: shownToday} | null (even rotation)
//   paidCandidates / hasEligiblePaid: recorded as suppressed direct,
//                never selected, never suppress house at launch.
// Returns {tier, ad, reason, reasons, rejected, tags, cap, pacing,
// tiers, decisionBudgetMs}. tier is "house" only when an approved
// house creative actually serves; otherwise null with adsNext's (or
// pacing's) machine-readable reason. Non-house creative destinations
// are never echoed: adsNext rejects them as not_house_creative.
export function decideWaterfall(input = {}) {
  let enabled, killSwitch, creatives, plan, route, turnCount,
    viewableTodayHouseTotal, viewableByCreative, width,
    hasEligiblePaid, paidCandidates,
    pacing, shownCounts, index, after, rawTags, impressionIdFactory, nowMs;
  try {
    if (input === null || typeof input !== "object" || Array.isArray(input))
      input = {};
    ({
      enabled = false, killSwitch = false,
      creatives = PLACEHOLDER_HOUSE_CREATIVES, plan, route, turnCount,
      viewableTodayHouseTotal, viewableByCreative = undefined,
      width = null, hasEligiblePaid = false,
      paidCandidates = null, pacing = null, shownCounts = null,
      index = 0, after = null, tags: rawTags = {},
      impressionIdFactory = null, nowMs = null,
    } = input);
  } catch {
    enabled = false; killSwitch = true; creatives = [];
    rawTags = {}; index = 0; after = null;
  }
  void hasEligiblePaid; // suppressed tier at launch, see header
  const tags = sanitizeCoarseTags(rawTags);
  const tiers = SUPPRESSED_TIERS.map(suppressedTier);
  const finish = ({ tier = null, ad = null, reasons, rejected = [], pacingInfo = null }) => ({
    tier,
    ad,
    reason: reasons[0] ?? null,
    reasons,
    rejected,
    tags,
    cap: { houseViewablePerDay: DAILY_VIEWABLE_CAP },
    pacing: pacingInfo,
    tiers: [
      ...tiers,
      {
        tier: "house",
        status: ad ? "selected" : "not_selected",
        reason: ad ? null : (reasons[0] ?? null),
      },
    ],
    decisionBudgetMs: WATERFALL_DECISION_BUDGET_MS,
  });

  if (killSwitch !== false) return finish({ reasons: ["kill_switch"] });
  if (enabled !== true) return finish({ reasons: ["ads_disabled"] });
  if (paidCandidates !== null && paidCandidates !== undefined &&
      !Array.isArray(paidCandidates))
    return finish({ reasons: ["invalid_paid_candidates"] });
  if (!Number.isSafeInteger(index))
    return finish({ reasons: ["invalid_index"] });
  if (after !== null && after !== undefined && typeof after !== "string")
    return finish({ reasons: ["invalid_after"] });

  // Pacing validation up front: present-but-invalid fails closed.
  let pacingInfo = null;
  if (pacing !== null && pacing !== undefined) {
    let allowanceToday = null;
    try {
      allowanceToday =
        typeof pacing === "object" && !Array.isArray(pacing)
          ? pacingAllowance({
              remaining: pacing.remaining,
              daysRemaining: pacing.daysRemaining,
            })
          : null;
    } catch { allowanceToday = null; }
    if (allowanceToday === null) return finish({ reasons: ["pacing_invalid"] });
    let pacingRemaining, pacingDays;
    try {
      pacingRemaining = pacing.remaining;
      pacingDays = pacing.daysRemaining;
    } catch { return finish({ reasons: ["pacing_invalid"] }); }
    pacingInfo = {
      applied: true,
      factor: PACING_FACTOR,
      remaining: pacingRemaining,
      daysRemaining: pacingDays,
      allowanceToday,
    };
  }

  const approved = approvedHouse(creatives, nowMs);
  const pick = pickEvenIndex(approved, { shownCounts, index, after });
  if (pick === null) return finish({ reasons: ["invalid_shown_counts"], pacingInfo });

  // House decision, exactly as /v1/ads/next. hasEligiblePaid is
  // deliberately not forwarded: paid is suppressed at launch, so it
  // is not an eligible creative and must not suppress house.
  const house = adsNext({
    enabled,
    killSwitch,
    creatives,
    plan,
    route,
    turnCount,
    viewableTodayHouseTotal,
    viewableByCreative,
    width,
    hasEligiblePaid: false,
    index: pick,
    after: null,
    tags: rawTags,
    impressionIdFactory,
    nowMs,
  });
  if (!house.ad)
    return finish({ reasons: house.reasons, rejected: house.rejected, pacingInfo });

  // Pacing gate last: hard cap / eligibility reasons above win, and
  // pacing only ever lowers today's allowance below the cap.
  if (pacingInfo && viewableTodayHouseTotal >= pacingInfo.allowanceToday)
    return finish({
      reasons: ["pacing_limit_reached"],
      rejected: house.rejected,
      pacingInfo,
    });

  return finish({
    tier: "house",
    ad: house.ad,
    reasons: [],
    rejected: house.rejected,
    pacingInfo,
  });
}
