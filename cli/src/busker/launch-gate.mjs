// Launch gate: every blocker named, or no launch.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// launch module (2026-12-23, reported 15,953 B sha256
// 643f7443..., ok69; exact paste not received HAL-side, so
// this implements the reported intent, not verbatim bytes —
// precedent PR #34/#37/#53).
//
// Rules: readiness is a closed checklist, each item recorded
// strict-true — string "true", 1 and other truthy junk never
// count, and a missing item is a blocker, not a default.
// Licence and D1 are Mikey's decisions: licenceDecided,
// licenceFilePresent and d1Decided must each be recorded, and
// no licence is assumed or granted by this gate. Zero-loss is
// structural: either sponsor funds actually received, or
// launch is BYOK/house-only with the paid pool at $0.
// SBOM licence unknowns must be exactly 0, LGPL components
// isolated or removed, and shipped assets provenance-cleared.
// The verdict lists blocker names only. Pure: publishes,
// provisions and launches nothing. Policy enforcement only,
// not legal clearance; launchAuthorized is always false —
// the ship decision is Mikey's, ship NO-GO until he says GO.

export const LAUNCH_CHECKLIST = Object.freeze([
  "licenceDecided",
  "licenceFilePresent",
  "d1Decided",
  "shipGoRecorded",
  "killSwitchVerified",
  "privacyPolicyPublished",
  "termsPublished",
  "supportDestinationDecided",
  "adDestinationsApproved",
  "lgplIsolatedOrRemoved",
  "assetsProvenanceCleared",
  "securityReviewDone",
  "backupsVerified",
]);

const refuse = (reason, blockers) => Object.freeze({
  ok: false, reason, blockers: Object.freeze(blockers),
  launchAuthorized: false,
});

function snapshot(input, fields) {
  const out = {};
  for (const field of fields) out[field] = input[field];
  return out;
}

/**
 * Assess launch readiness. Pure: authorizes no launch,
 * publication, provisioning or spend.
 */
export function assessLaunchReadiness(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return refuse("not_an_object", [...LAUNCH_CHECKLIST]);
    }
    const i = snapshot(input, [
      ...LAUNCH_CHECKLIST,
      "sponsorFundsReceived", "byokHouseOnly", "paidPoolCents",
      "sbomUnknownLicences",
    ]);
    const blockers = LAUNCH_CHECKLIST.filter((item) => i[item] !== true);
    // Zero-loss: paid pool may be non-zero only against sponsor
    // funds actually received; otherwise BYOK/house-only at $0.
    const poolOk = i.sponsorFundsReceived === true
      || (i.byokHouseOnly === true && i.paidPoolCents === 0);
    if (!poolOk) blockers.push("zeroLossFunding");
    if (i.sbomUnknownLicences !== 0) {
      blockers.push("sbomUnknownLicences");
    }
    if (blockers.length > 0) return refuse("launch_blocked", blockers);
    return Object.freeze({
      ok: true, reason: "checklist_complete",
      blockers: Object.freeze([]), launchAuthorized: false,
    });
  } catch {
    return refuse("junk_input", [...LAUNCH_CHECKLIST]);
  }
}
