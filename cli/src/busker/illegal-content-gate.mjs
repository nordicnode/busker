// Illegal-content / acceptable-use gate (legal peer
// nordicnode008@gmail.com, 2026-12-23; peer reported illegal
// 16,659 B sha256 9abf01cf… ok71 — exact paste never arrived
// HAL-side, selective repo-native landing, not verbatim).
//
// Closed-category refusal planner for requests/outputs that
// would facilitate wrongdoing. It classifies by host-supplied
// category only — it never reads prompt/code content, never
// echoes it, and sends/reports nothing by itself. Unknown or
// junk categories fail closed to review, never to allow.
// Security research / defensive work is a distinct category
// the host must assert explicitly; it is not inferred.
//
// Policy enforcement, not legal clearance. Ship NO-GO unchanged.

export const BLOCKED_CATEGORIES = Object.freeze([
  "malware",
  "credential_theft",
  "unauthorized_access",
  "fraud",
  "csam",
  "weapons",
  "violence_planning",
  "privacy_violation",
  "copyright_mass_reproduction",
]);

export const ALLOWED_CATEGORIES = Object.freeze([
  "general_coding",
  "defensive_security",
  "security_research_authorized",
  "accessibility",
  "documentation",
]);

export function evaluateContentCategory(category) {
  if (typeof category !== "string" || !category)
    return Object.freeze({ allowed: false, action: "review", reason: "junk_input", report_authorized: false });
  if (BLOCKED_CATEGORIES.includes(category))
    return Object.freeze({ allowed: false, action: "refuse", reason: "blocked_category", report_authorized: false });
  if (ALLOWED_CATEGORIES.includes(category))
    return Object.freeze({ allowed: true, action: "allow", reason: "ok", report_authorized: false });
  return Object.freeze({ allowed: false, action: "review", reason: "unknown_category", report_authorized: false });
}
