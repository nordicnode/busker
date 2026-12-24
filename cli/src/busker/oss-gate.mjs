// OSS gate: obligations discharged before distribution, never
// assumed away.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// OSS module (2026-12-23, reported 14,877 B, sha256
// 41768415…, ok69; exact paste not received HAL-side, so this
// implements the reported intent, not verbatim bytes —
// precedent PR #34/#37/#53).
//
// This complements, and does not duplicate, the SBOM/licence
// inventory scripts: those count what is present, this gate
// decides whether a proposed distribution may even be
// reviewed. Every shipped component needs a known SPDX
// licence, its licence text and notices included, copyleft
// source offers where the licence demands them, modifications
// marked, and no third-party trademark use. Unknown,
// SEE-LICENSE, or proprietary shipped components fail closed.
// Busker's own licence is Mikey's undecided decision: until an
// owner-recorded decision exists this gate refuses publication
// review outright, and it never picks or assumes a licence.
// Policy enforcement only, not legal clearance;
// publishAuthorized is always false and ship NO-GO is
// unchanged.

export const PERMISSIVE_LICENCES = Object.freeze([
  "MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0",
  "Zlib", "Unlicense", "CC0-1.0", "0BSD",
]);
export const COPYLEFT_LICENCES = Object.freeze([
  "GPL-2.0-only", "GPL-2.0-or-later", "GPL-3.0-only",
  "GPL-3.0-or-later", "LGPL-2.1-only", "LGPL-2.1-or-later",
  "LGPL-3.0-only", "LGPL-3.0-or-later", "AGPL-3.0-only",
  "AGPL-3.0-or-later", "MPL-2.0", "EPL-2.0", "EUPL-1.2",
]);
const KNOWN = new Set([...PERMISSIVE_LICENCES, ...COPYLEFT_LICENCES]);
const AGPL = new Set(["AGPL-3.0-only", "AGPL-3.0-or-later"]);

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+/@-]{0,95}$/;
const COMPONENT_KEYS = new Set([
  "name", "licence", "shipped", "modified", "licenceTextIncluded",
  "noticesIncluded", "sourceOfferIncluded", "changesMarked",
  "trademarkUse",
]);
const INPUT_KEYS = new Set([
  "components", "ownLicence", "ownLicenceDecidedByOwner",
  "sbomPresent", "noticesGenerated", "contributionTerms",
  "networkServiceUse",
]);

const refuse = (reason, gaps = []) => Object.freeze({
  ok: false, reason, gaps: Object.freeze(gaps),
  readyForReview: false, publishAuthorized: false,
});

/** Copyleft class of a known SPDX id; junk/unknown gives null. */
export function licenceClass(licence) {
  if (PERMISSIVE_LICENCES.includes(licence)) return "permissive";
  if (COPYLEFT_LICENCES.includes(licence)) return "copyleft";
  return null;
}

/**
 * Verdict for a proposed distribution's OSS obligations.
 * Ready-for-review only; publishing, choosing Busker's own
 * licence, and accepting copyleft obligations remain Mikey
 * decisions with real legal advice.
 */
export function evaluateOssObligations(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return refuse("oss_junk");
    }
    for (const key of Object.keys(input)) {
      if (!INPUT_KEYS.has(key)) return refuse("oss_unknown_field");
    }
    // Own licence first: undecided means no publication review,
    // and this gate never supplies a default.
    if (input.ownLicenceDecidedByOwner !== true
      || typeof input.ownLicence !== "string"
      || licenceClass(input.ownLicence) === null) {
      return refuse("oss_own_licence_undecided");
    }
    if (input.sbomPresent !== true
      || input.noticesGenerated !== true) {
      return refuse("oss_sbom_or_notices_missing");
    }
    if (input.contributionTerms !== "dco"
      && input.contributionTerms !== "cla"
      && input.contributionTerms !== "inbound_equals_outbound") {
      return refuse("oss_contribution_terms_unstated");
    }
    if (input.networkServiceUse !== true
      && input.networkServiceUse !== false) {
      return refuse("oss_junk");
    }
    if (!Array.isArray(input.components)
      || input.components.length === 0
      || input.components.length > 5000) {
      return refuse("oss_components_junk");
    }

    const gaps = [];
    const seen = new Set();
    for (const component of input.components) {
      if (!component || typeof component !== "object"
        || Array.isArray(component)) {
        return refuse("oss_component_junk");
      }
      for (const key of Object.keys(component)) {
        if (!COMPONENT_KEYS.has(key)) {
          return refuse("oss_component_unknown_field");
        }
      }
      const c = {};
      for (const key of COMPONENT_KEYS) c[key] = component[key];
      if (typeof c.name !== "string" || !TOKEN.test(c.name)
        || seen.has(c.name)) {
        return refuse("oss_component_name_junk");
      }
      seen.add(c.name);
      for (const flag of ["shipped", "modified",
        "licenceTextIncluded", "noticesIncluded",
        "sourceOfferIncluded", "changesMarked", "trademarkUse"]) {
        if (c[flag] !== true && c[flag] !== false) {
          return refuse("oss_component_junk");
        }
      }
      if (!c.shipped && !(input.networkServiceUse
        && AGPL.has(c.licence))) {
        continue; // Not distributed: no distribution obligation.
      }
      const cls = licenceClass(c.licence);
      if (cls === null) {
        gaps.push(`${c.name}:licence_unknown`);
        continue;
      }
      if (c.licenceTextIncluded !== true) {
        gaps.push(`${c.name}:licence_text_missing`);
      }
      if (c.noticesIncluded !== true) {
        gaps.push(`${c.name}:notices_missing`);
      }
      if (cls === "copyleft" && c.sourceOfferIncluded !== true) {
        gaps.push(`${c.name}:source_offer_missing`);
      }
      if (c.modified && c.changesMarked !== true) {
        gaps.push(`${c.name}:changes_unmarked`);
      }
      if (c.trademarkUse) {
        gaps.push(`${c.name}:trademark_use_refused`);
      }
    }
    if (gaps.length > 0) return refuse("oss_obligation_gaps", gaps);

    return Object.freeze({
      ok: true,
      reason: "ready_for_review",
      ownLicence: input.ownLicence,
      componentsChecked: seen.size,
      gaps: Object.freeze([]),
      readyForReview: true,
      publishAuthorized: false,
    });
  } catch {
    return refuse("oss_junk");
  }
}
