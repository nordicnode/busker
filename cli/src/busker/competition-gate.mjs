// Competition / fair-dealing gate (legal peer
// nordicnode008@gmail.com, 2026-12-23; peer reported competition
// 11,288 B ok50 — exact paste never arrived HAL-side, selective
// repo-native landing, not verbatim).
//
// Guards the claims and comparisons Busker may make about
// competitors (plan section 2 landscape) and the deals it may
// strike: no disparagement without dated evidence, no
// comparative claim without a like-for-like basis, no
// exclusivity/tying that locks a lab or sponsor out of rivals,
// no resale of another provider's access, no scraping a rival
// in breach of its terms. It publishes and signs nothing.
//
// Policy enforcement, not legal clearance. Ship NO-GO unchanged.

export const COMPETITION_REASONS = Object.freeze([
  "unsubstantiated_claim",
  "not_like_for_like",
  "stale_evidence",
  "disparagement",
  "exclusivity",
  "tying",
  "resale",
  "terms_breach",
  "junk_input",
]);

const MAX_EVIDENCE_AGE_MS = 90 * 24 * 60 * 60 * 1000;

function read(obj, key) {
  try {
    return obj?.[key];
  } catch {
    return Symbol("throw");
  }
}

export function evaluateCompetitorClaim(input, nowMs) {
  const deny = (reason) => Object.freeze({ allowed: false, reason, publish_authorized: false });
  if (!input || typeof input !== "object" || !Number.isFinite(nowMs)) return deny("junk_input");
  if (read(input, "disparaging") === true) return deny("disparagement");
  if (read(input, "substantiated") !== true) return deny("unsubstantiated_claim");
  if (read(input, "likeForLike") !== true) return deny("not_like_for_like");
  const evidenceAt = read(input, "evidenceAtMs");
  if (!Number.isFinite(evidenceAt) || evidenceAt > nowMs || nowMs - evidenceAt > MAX_EVIDENCE_AGE_MS)
    return deny("stale_evidence");
  return Object.freeze({ allowed: true, reason: "ok", publish_authorized: false });
}

export function evaluatePartnerDeal(input) {
  const deny = (reason) => Object.freeze({ allowed: false, reason, sign_authorized: false });
  if (!input || typeof input !== "object") return deny("junk_input");
  if (read(input, "exclusive") === true) return deny("exclusivity");
  if (read(input, "tied") === true) return deny("tying");
  if (read(input, "resellsProviderAccess") === true) return deny("resale");
  if (read(input, "breachesCounterpartyTerms") === true) return deny("terms_breach");
  if (read(input, "flatFee") !== true) return deny("junk_input");
  return Object.freeze({ allowed: true, reason: "ok", sign_authorized: false });
}
