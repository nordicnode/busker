// US state privacy-law gate.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// state module (2026-12-23, reported 14,898 B ok61; exact paste
// not received HAL-side — precedent PR #34/#53/#77/#109).
// Distinct from deletion-request.mjs / data-rights handling
// (individual requests) and region-gate.mjs (provider region
// exclusion): this decides whether a comprehensive state
// privacy law applies at Busker's volume in one state and
// whether the required rights machinery is recorded as built.
//
// The register below is PROVISIONAL policy data, not legal
// advice: thresholds, rights and cure periods change and must
// be verified by counsel before any launch decision. Unknown
// volume fails closed (applicability unknown, never assumed
// exempt). Busker invariants are hard blockers, not options:
// personal data is never sold or shared for cross-context
// advertising, and ads are contextual only, never targeted.
// Policy enforcement only; launchAuthorized is always false.

export const STATE_PRIVACY_REGISTER = Object.freeze({
  CA: { law: "CCPA/CPRA", consumers: 100_000, revenueGateCents: null, gpc: true, appeal: false, sensitive: "limit" },
  CO: { law: "CPA", consumers: 100_000, revenueGateCents: null, gpc: true, appeal: true, sensitive: "consent" },
  CT: { law: "CTDPA", consumers: 100_000, revenueGateCents: null, gpc: true, appeal: true, sensitive: "consent" },
  DE: { law: "DPDPA", consumers: 35_000, revenueGateCents: null, gpc: true, appeal: true, sensitive: "consent" },
  IA: { law: "ICDPA", consumers: 100_000, revenueGateCents: null, gpc: false, appeal: false, sensitive: "notice" },
  IN: { law: "INCDPA", consumers: 100_000, revenueGateCents: null, gpc: false, appeal: true, sensitive: "consent" },
  KY: { law: "KCDPA", consumers: 100_000, revenueGateCents: null, gpc: false, appeal: true, sensitive: "consent" },
  MD: { law: "MODPA", consumers: 35_000, revenueGateCents: null, gpc: true, appeal: true, sensitive: "consent" },
  MN: { law: "MCDPA", consumers: 100_000, revenueGateCents: null, gpc: true, appeal: true, sensitive: "consent" },
  MT: { law: "MCDPA-MT", consumers: 50_000, revenueGateCents: null, gpc: true, appeal: true, sensitive: "consent" },
  NE: { law: "NDPA", consumers: 0, revenueGateCents: null, gpc: true, appeal: true, sensitive: "consent" },
  NH: { law: "NHPA", consumers: 35_000, revenueGateCents: null, gpc: true, appeal: true, sensitive: "consent" },
  NJ: { law: "NJDPA", consumers: 100_000, revenueGateCents: null, gpc: true, appeal: true, sensitive: "consent" },
  OR: { law: "OCPA", consumers: 100_000, revenueGateCents: null, gpc: true, appeal: true, sensitive: "consent" },
  RI: { law: "RIDTPPA", consumers: 35_000, revenueGateCents: null, gpc: false, appeal: true, sensitive: "consent" },
  TN: { law: "TIPA", consumers: 175_000, revenueGateCents: 2_500_000_000, gpc: false, appeal: true, sensitive: "consent" },
  TX: { law: "TDPSA", consumers: 0, revenueGateCents: null, gpc: true, appeal: true, sensitive: "consent" },
  UT: { law: "UCPA", consumers: 100_000, revenueGateCents: 2_500_000_000, gpc: false, appeal: false, sensitive: "notice" },
  VA: { law: "VCDPA", consumers: 100_000, revenueGateCents: null, gpc: false, appeal: true, sensitive: "consent" },
});

const US_STATES = new Set([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL",
  "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME",
  "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH",
  "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI",
  "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY",
]);

function snapshot(input) {
  try {
    if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
    const out = {};
    for (const key of Object.keys(input)) out[key] = input[key];
    if (out.rights !== null && typeof out.rights === "object" && !Array.isArray(out.rights)) {
      const rights = {};
      for (const key of Object.keys(out.rights)) rights[key] = out.rights[key];
      out.rights = rights;
    }
    return out;
  } catch {
    return null;
  }
}

const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

/**
 * Assess one state. Input:
 * { state, consumersInState, annualRevenueCents,
 *   sellsOrShares, targetedAds, sensitiveData,
 *   rights: { access, delete, correct, optOutSaleShare,
 *     optOutTargeted, optOutProfiling, appeal },
 *   gpcHonoured, sensitiveConsent, sensitiveLimit,
 *   privacyNotice, dataMinimisation, processorContracts }
 * Returns frozen { state, law, applicability, blockers,
 * readyForReview, launchAuthorized: false }. Applicability is
 * "applicable", "below_threshold", "no_registered_law" or
 * "unknown" (fail closed). Junk is never echoed.
 */
export function assessStateLaw(input) {
  const snap = snapshot(input);
  const base = { state: null, law: null, applicability: "unknown", readyForReview: false, launchAuthorized: false };
  if (!snap) return Object.freeze({ ...base, blockers: Object.freeze(["unreadable_state_input"]) });

  const blockers = [];
  const state = typeof snap.state === "string" ? snap.state.trim().toUpperCase() : "";
  if (!US_STATES.has(state)) blockers.push("invalid_state");
  // Hard Busker invariants, in every state, at any volume.
  if (snap.sellsOrShares !== false) blockers.push("sale_or_share_forbidden");
  if (snap.targetedAds !== false) blockers.push("targeted_ads_forbidden");
  if (snap.privacyNotice !== true) blockers.push("privacy_notice_missing");
  if (snap.dataMinimisation !== true) blockers.push("data_minimisation_missing");
  if (snap.processorContracts !== true) blockers.push("processor_contracts_missing");
  if (blockers.length > 0 || !US_STATES.has(state)) {
    return Object.freeze({ ...base, state: US_STATES.has(state) ? state : null, blockers: Object.freeze(blockers) });
  }

  const entry = STATE_PRIVACY_REGISTER[state];
  if (!entry) {
    return Object.freeze({
      state, law: null, applicability: "no_registered_law",
      blockers: Object.freeze([]), readyForReview: true, launchAuthorized: false,
    });
  }
  if (!isCount(snap.consumersInState)) {
    return Object.freeze({
      ...base, state, law: entry.law,
      blockers: Object.freeze(["consumer_volume_unknown"]),
    });
  }
  const revenueGateMet = entry.revenueGateCents === null ||
    (isCount(snap.annualRevenueCents) && snap.annualRevenueCents >= entry.revenueGateCents);
  if (snap.consumersInState < entry.consumers || !revenueGateMet) {
    return Object.freeze({
      state, law: entry.law, applicability: "below_threshold",
      blockers: Object.freeze([]), readyForReview: true, launchAuthorized: false,
    });
  }

  const rights = snap.rights !== null && typeof snap.rights === "object" && !Array.isArray(snap.rights)
    ? snap.rights : {};
  for (const right of ["access", "delete", "correct", "optOutSaleShare", "optOutTargeted", "optOutProfiling"]) {
    if (rights[right] !== true) blockers.push(`right_missing_${right}`);
  }
  if (entry.appeal && rights.appeal !== true) blockers.push("right_missing_appeal");
  if (entry.gpc && snap.gpcHonoured !== true) blockers.push("gpc_not_honoured");
  if (snap.sensitiveData === true) {
    if (entry.sensitive === "consent" && snap.sensitiveConsent !== true) blockers.push("sensitive_consent_missing");
    if (entry.sensitive === "limit" && snap.sensitiveLimit !== true) blockers.push("sensitive_limit_missing");
    if (entry.sensitive === "notice" && snap.sensitiveNotice !== true) blockers.push("sensitive_notice_missing");
  } else if (snap.sensitiveData !== false) {
    blockers.push("sensitive_data_unknown");
  }
  return Object.freeze({
    state, law: entry.law, applicability: "applicable",
    blockers: Object.freeze(blockers),
    readyForReview: blockers.length === 0, launchAuthorized: false,
  });
}
