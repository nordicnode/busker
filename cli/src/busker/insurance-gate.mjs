// Insurance gate: coverage gaps named, nothing bound, ever.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// insurance module (2026-12-23, reported 14,074 B, ok52; exact
// paste not received HAL-side, so this implements the reported
// intent, not verbatim bytes — precedent PR #34/#37/#53).
//
// Busker holds no policies and this gate buys none. It is the
// contract a future coverage review must pass: required cover
// follows actual activity (employees mean workers' comp,
// holding user data means cyber/privacy, shipping software
// means tech E&O), every required type needs a named insurer,
// a limit at or above the stated minimum, unexpired cover for
// the stated territory, and exclusions actually reviewed.
// Zero-loss applies in full: a premium is only ready for
// review when funded by revenue/credits already received, and
// a deductible must be covered by a stated reserve — never by
// Mikey personally and never by projected income. Policy
// enforcement only, not legal or insurance advice;
// bindAuthorized is always false and ship NO-GO is unchanged.

export const COVER_TYPES = Object.freeze([
  "general_liability", "tech_errors_omissions", "cyber_privacy",
  "directors_officers", "workers_compensation",
  "product_liability",
]);

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const JURISDICTION = /^[A-Z]{2}(-[A-Z0-9]{1,3})?$/;
const POLICY_KEYS = new Set([
  "type", "insurer", "limitMinor", "minimumLimitMinor",
  "deductibleMinor", "expiresAtMs", "territories",
  "exclusionsReviewed", "claimsMade", "tailCoverYears",
]);
const INPUT_KEYS = new Set([
  "activity", "policies", "premiumMinor", "receivedFundsMinor",
  "reserveMinor", "nowMs",
]);
const ACTIVITY_KEYS = new Set([
  "hasEmployees", "holdsUserData", "shipsSoftware",
  "hasDirectors", "territories",
]);

const refuse = (reason, gaps = []) => Object.freeze({
  ok: false, reason, gaps: Object.freeze(gaps),
  readyForReview: false, bindAuthorized: false,
});

function isMinorUnits(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validTerritories(value) {
  return Array.isArray(value) && value.length >= 1 && value.length <= 32
    && value.every((t) => typeof t === "string"
      && JURISDICTION.test(t))
    && new Set(value).size === value.length;
}

/** Cover types the stated activity requires. Junk gives null. */
export function requiredCover(activity) {
  try {
    if (!activity || typeof activity !== "object"
      || Array.isArray(activity)) return null;
    for (const key of Object.keys(activity)) {
      if (!ACTIVITY_KEYS.has(key)) return null;
    }
    for (const flag of ["hasEmployees", "holdsUserData",
      "shipsSoftware", "hasDirectors"]) {
      if (activity[flag] !== true && activity[flag] !== false) {
        return null;
      }
    }
    if (!validTerritories(activity.territories)) return null;
    const required = ["general_liability"];
    if (activity.shipsSoftware) {
      required.push("tech_errors_omissions", "product_liability");
    }
    if (activity.holdsUserData) required.push("cyber_privacy");
    if (activity.hasDirectors) required.push("directors_officers");
    if (activity.hasEmployees) required.push("workers_compensation");
    return Object.freeze(required);
  } catch {
    return null;
  }
}

/**
 * Verdict for a proposed coverage set. Ready-for-review only;
 * binding cover, paying a premium, and choosing an insurer
 * remain Mikey decisions, and any premium spend needs
 * received funds under zero-loss.
 */
export function evaluateCoverage(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return refuse("coverage_junk");
    }
    for (const key of Object.keys(input)) {
      if (!INPUT_KEYS.has(key)) return refuse("coverage_unknown_field");
    }
    const required = requiredCover(input.activity);
    if (required === null) return refuse("coverage_activity_junk");
    if (!Array.isArray(input.policies)
      || input.policies.length > COVER_TYPES.length) {
      return refuse("coverage_policies_junk");
    }
    if (!isMinorUnits(input.premiumMinor)
      || !isMinorUnits(input.receivedFundsMinor)
      || !isMinorUnits(input.reserveMinor)
      || !Number.isSafeInteger(input.nowMs) || input.nowMs <= 0) {
      return refuse("coverage_money_junk");
    }
    // Zero-loss: premium from received funds only, never
    // projected revenue and never Mikey's pocket beyond cap
    // accounting handled elsewhere; here received means received.
    if (input.premiumMinor > input.receivedFundsMinor) {
      return refuse("coverage_premium_not_funded_by_received");
    }

    const gaps = [];
    const seen = new Set();
    for (const policy of input.policies) {
      if (!policy || typeof policy !== "object"
        || Array.isArray(policy)) {
        return refuse("coverage_policy_junk");
      }
      for (const key of Object.keys(policy)) {
        if (!POLICY_KEYS.has(key)) {
          return refuse("coverage_policy_unknown_field");
        }
      }
      const p = {};
      for (const key of POLICY_KEYS) p[key] = policy[key];
      if (!COVER_TYPES.includes(p.type) || seen.has(p.type)) {
        return refuse("coverage_policy_type_junk");
      }
      seen.add(p.type);
      if (typeof p.insurer !== "string" || !TOKEN.test(p.insurer)) {
        gaps.push(`${p.type}:insurer_unnamed`);
      }
      if (!isMinorUnits(p.limitMinor)
        || !isMinorUnits(p.minimumLimitMinor)
        || p.minimumLimitMinor === 0
        || p.limitMinor < p.minimumLimitMinor) {
        gaps.push(`${p.type}:limit_below_minimum`);
      }
      if (!isMinorUnits(p.deductibleMinor)
        || p.deductibleMinor > input.reserveMinor) {
        gaps.push(`${p.type}:deductible_exceeds_reserve`);
      }
      if (!Number.isSafeInteger(p.expiresAtMs)
        || p.expiresAtMs <= input.nowMs) {
        gaps.push(`${p.type}:expired_or_junk_expiry`);
      }
      if (!validTerritories(p.territories)
        || !input.activity.territories.every(
          (t) => p.territories.includes(t))) {
        gaps.push(`${p.type}:territory_gap`);
      }
      if (p.exclusionsReviewed !== true) {
        gaps.push(`${p.type}:exclusions_unreviewed`);
      }
      if (p.claimsMade !== true && p.claimsMade !== false) {
        return refuse("coverage_policy_junk");
      }
      if (p.claimsMade
        && (!Number.isSafeInteger(p.tailCoverYears)
          || p.tailCoverYears < 1 || p.tailCoverYears > 10)) {
        gaps.push(`${p.type}:claims_made_without_tail`);
      }
    }
    for (const type of required) {
      if (!seen.has(type)) gaps.push(`${type}:missing`);
    }
    if (gaps.length > 0) return refuse("coverage_gaps", gaps);

    return Object.freeze({
      ok: true,
      reason: "ready_for_review",
      requiredCover: required,
      gaps: Object.freeze([]),
      readyForReview: true,
      bindAuthorized: false,
    });
  } catch {
    return refuse("coverage_junk");
  }
}
