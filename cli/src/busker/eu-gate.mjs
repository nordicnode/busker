// EU/EEA launch gate.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// EU module (2026-12-23, reported 15,349 B sha256 383425ab...,
// ok68; exact paste not received HAL-side — precedent
// PR #34/#53/#77/#109). Distinct from region-gate.mjs (DeepSeek
// EEA/UK/CH exclusion for one provider): this is the whole
// EU/EEA market-entry question.
//
// Plan v1.3: EU is a non-goal initially. This gate therefore
// refuses EU/EEA targeting by default and enumerates what
// would have to be recorded before Mikey could even review
// reversing that: GDPR roles/lawful basis/notice, Art. 27
// representative when there is no EU establishment, DPO
// assessment, DPIA, ePrivacy consent for non-essential
// storage, transfer mechanism, AI-Act transparency, consumer
// withdrawal rights and VAT OSS. DeepSeek is never offered
// in the EEA. Even a complete record only reaches
// readyForReview; launchAuthorized is always false and the
// launch call is Mikey's. Policy enforcement, not legal
// clearance; ship stays NO-GO.

export const EU27 = Object.freeze([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR",
  "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL",
  "PL", "PT", "RO", "SK", "SI", "ES", "SE",
]);
export const EEA_EXTRA = Object.freeze(["IS", "LI", "NO"]);
export const EU_EEA = Object.freeze([...EU27, ...EEA_EXTRA]);

const EU_EEA_SET = new Set(EU_EEA);

export function isEuEeaCountry(value) {
  return typeof value === "string" && EU_EEA_SET.has(value.trim().toUpperCase());
}

function snapshot(input) {
  try {
    if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
    const out = {};
    for (const key of Object.keys(input)) out[key] = input[key];
    return out;
  } catch {
    return null;
  }
}

/**
 * Assess a proposed EU/EEA launch record. Input:
 * { countries, establishedInEu, representativeAppointed,
 *   dpoAssessed, lawfulBasisRecorded, privacyNotice,
 *   dpiaCompleted, eprivacyConsent, transferMechanism,
 *   aiTransparency, consumerWithdrawal, vatOss,
 *   deepseekOffered, mikeyApproved }
 * transferMechanism: "adequacy" | "scc" | "none".
 * Returns frozen { countries, blockers, readyForReview,
 * launchAuthorized: false }. Unknown/junk countries block;
 * junk is never echoed.
 */
export function assessEuLaunch(input) {
  const snap = snapshot(input);
  if (!snap) {
    return Object.freeze({
      countries: Object.freeze([]),
      blockers: Object.freeze(["unreadable_eu_input"]),
      readyForReview: false, launchAuthorized: false,
    });
  }
  const blockers = [];
  const countries = [];
  if (!Array.isArray(snap.countries) || snap.countries.length === 0 || snap.countries.length > 40) {
    blockers.push("eu_countries_missing");
  } else {
    for (const raw of snap.countries) {
      const code = typeof raw === "string" ? raw.trim().toUpperCase() : "";
      if (!EU_EEA_SET.has(code)) blockers.push("country_not_eu_eea");
      else if (!countries.includes(code)) countries.push(code);
    }
    countries.sort();
  }
  // The non-goal itself: no record completeness overrides it.
  if (snap.mikeyApproved !== true) blockers.push("eu_launch_not_approved");
  if (snap.deepseekOffered !== false) blockers.push("deepseek_forbidden_eea");
  if (snap.establishedInEu !== true && snap.representativeAppointed !== true) {
    blockers.push("art27_representative_missing");
  }
  for (const [field, reason] of [
    ["dpoAssessed", "dpo_assessment_missing"],
    ["lawfulBasisRecorded", "lawful_basis_missing"],
    ["privacyNotice", "privacy_notice_missing"],
    ["dpiaCompleted", "dpia_missing"],
    ["eprivacyConsent", "eprivacy_consent_missing"],
    ["aiTransparency", "ai_transparency_missing"],
    ["consumerWithdrawal", "consumer_withdrawal_missing"],
    ["vatOss", "vat_oss_missing"],
  ]) {
    if (snap[field] !== true) blockers.push(reason);
  }
  if (snap.transferMechanism !== "adequacy" && snap.transferMechanism !== "scc") {
    blockers.push("transfer_mechanism_missing");
  }
  return Object.freeze({
    countries: Object.freeze(countries),
    blockers: Object.freeze(blockers),
    readyForReview: blockers.length === 0,
    launchAuthorized: false,
  });
}
