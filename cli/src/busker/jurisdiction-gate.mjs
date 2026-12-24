// Jurisdiction gate: Busker launches only where it was reviewed.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// jurisdiction module (2026-12-23, reported 13,058 B sha256
// 6b8c431f..., ok60; exact paste not received HAL-side, so this
// implements the reported intent, not verbatim bytes —
// precedent PR #34/#37/#53). Distinct from region-gate.mjs,
// which gates one provider's regional exclusion; this gate
// decides whether a country is in the reviewed launch set at
// all. Plan non-goal: no EU launch initially, so the approved
// set is explicit input, never assumed or defaulted wide.
//
// Rules: unknown or malformed country denies; comprehensively
// sanctioned jurisdictions deny even if someone lists them as
// approved (a junk approved list cannot widen the gate); a
// country outside the approved launch set denies; consumer,
// privacy and tax review for that jurisdiction must each be
// recorded strict-true, and sanctions screening must be
// recorded strict-true. String "true", 1 and other truthy junk
// never count. Pure: reads no IP, network, env or clock, and
// echoes no junk input back. Policy enforcement only, not
// legal clearance; launchAuthorized is always false — the
// launch decision is Mikey's, ship NO-GO unchanged.

export const SANCTIONED_JURISDICTIONS = Object.freeze([
  "BY", "CU", "IR", "KP", "RU", "SY",
]);

const ALPHA2 = /^[A-Z]{2}$/;
const REQUIRED_REVIEWS = Object.freeze([
  "sanctionsScreened",
  "consumerLawReviewed",
  "privacyLawReviewed",
  "taxReviewed",
]);

const refuse = (reason) => Object.freeze({
  ok: false, reason, launchAuthorized: false,
});

function snapshot(input, fields) {
  const out = {};
  for (const field of fields) out[field] = input[field];
  return out;
}

/**
 * Assess whether a country may be served. Pure: authorizes no
 * launch, signup or serving.
 */
export function assessJurisdiction(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return refuse("not_an_object");
    }
    const i = snapshot(input, [
      "country", "approvedLaunchCountries", ...REQUIRED_REVIEWS,
    ]);
    if (typeof i.country !== "string" || !ALPHA2.test(i.country)) {
      return refuse("country_unknown");
    }
    if (SANCTIONED_JURISDICTIONS.includes(i.country)) {
      return refuse("jurisdiction_sanctioned");
    }
    if (!Array.isArray(i.approvedLaunchCountries)
      || i.approvedLaunchCountries.length === 0
      || i.approvedLaunchCountries.length > 64
      || !i.approvedLaunchCountries.every(
        (c) => typeof c === "string" && ALPHA2.test(c))) {
      return refuse("approved_set_invalid");
    }
    if (!i.approvedLaunchCountries.includes(i.country)) {
      return refuse("jurisdiction_not_launched");
    }
    for (const review of REQUIRED_REVIEWS) {
      if (i[review] !== true) return refuse(`review_missing:${review}`);
    }
    return Object.freeze({
      ok: true, reason: "jurisdiction_reviewed", launchAuthorized: false,
    });
  } catch {
    return refuse("junk_input");
  }
}
