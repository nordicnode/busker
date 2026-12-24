// Data-sharing gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported data 21,342 B sha256 1a94183e… ok65
// — the exact paste never arrived HAL-side, so this is a
// repo-native selective landing, not verbatim).
//
// Plan 4.5: opted-in traces go to model labs ONLY, never to
// sponsors/advertisers ("sponsors never see your code" stands
// unqualified). Off by default, per-repo/per-scope, revocable.
// This gate decides whether a trace may leave; it sends nothing.
//
// - Recipient kind must be "lab"; sponsor/advertiser/affiliate/
//   analytics kinds are refused by construction.
// - Consent must be explicit, current-version, scoped to this
//   repo + lab + purpose, and not revoked/withdrawn. Bundled
//   consent (tied to terms acceptance or a larger pool share
//   promised before lab payment is received) refuses.
// - Only training-allowed routes: a trace containing output from
//   a provider that forbids training competing models refuses.
// - Payload must have passed the permissive scrub preview the
//   user saw; unscanned or secret-bearing payloads refuse.
// - Junk/throwing getters fail closed. Reasons are closed enums;
//   payload content is never read or echoed.
//
// Policy enforcement, not legal clearance. Ship NO-GO unchanged.

export const DATA_SHARE_REASONS = Object.freeze([
  "recipient_not_lab",
  "consent_missing",
  "consent_revoked",
  "consent_stale_version",
  "scope_mismatch",
  "bundled_consent",
  "route_training_forbidden",
  "scrub_not_passed",
  "secret_detected",
  "junk_input",
]);

export const CONSENT_VERSION = 1;

function read(obj, key) {
  try {
    return obj?.[key];
  } catch {
    return Symbol("throw");
  }
}

export function evaluateDataShare(input) {
  const deny = (reason) => Object.freeze({ allowed: false, reason, send_authorized: false });
  if (!input || typeof input !== "object") return deny("junk_input");
  const recipientKind = read(input, "recipientKind");
  if (recipientKind !== "lab") return deny("recipient_not_lab");
  const consent = read(input, "consent");
  if (!consent || typeof consent !== "object") return deny("consent_missing");
  if (read(consent, "revoked") === true || read(consent, "withdrawn") === true)
    return deny("consent_revoked");
  if (read(consent, "explicit") !== true) return deny("consent_missing");
  if (read(consent, "version") !== CONSENT_VERSION) return deny("consent_stale_version");
  if (read(consent, "bundledWithTerms") === true || read(consent, "promisedShareBeforePayment") === true)
    return deny("bundled_consent");
  const repo = read(input, "repoId");
  const lab = read(input, "labId");
  if (
    typeof repo !== "string" || !repo ||
    typeof lab !== "string" || !lab ||
    read(consent, "repoId") !== repo ||
    read(consent, "labId") !== lab ||
    read(consent, "purpose") !== "training"
  )
    return deny("scope_mismatch");
  if (read(input, "routeTrainingAllowed") !== true) return deny("route_training_forbidden");
  if (read(input, "secretDetected") === true) return deny("secret_detected");
  if (read(input, "scrubPassed") !== true || read(input, "previewShown") !== true)
    return deny("scrub_not_passed");
  return Object.freeze({ allowed: true, reason: "ok", send_authorized: false });
}
