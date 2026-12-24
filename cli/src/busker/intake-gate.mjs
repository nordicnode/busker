// Intake gate: every legal notice is triaged, none is answered
// by accident.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// intake module (2026-12-23, reported 15,519 B sha256
// 33a86b0e..., ok87; exact paste not received HAL-side, so
// this implements the reported intent, not verbatim bytes —
// precedent PR #34/#37/#53). Support-gate covers user support
// sharing; nothing on main triages inbound legal notices.
//
// Rules: a notice is recorded with a known category, channel
// and receipt time (never from the future). Court, regulator
// and security notices always escalate and always put
// evidence on legal hold. Privacy requests need identity
// verification before any data moves. Attachments are
// referenced by sha256 digest only, never by path or content.
// The ceiling here is acknowledging receipt: no merits
// response, admission, settlement or auto-reply is
// representable, and a substantive response is never
// authorized by this gate. Each category carries a triage
// deadline in days; a passed deadline escalates. Pure and
// deterministic via host-injected `nowMs`; stores and sends
// nothing. Policy enforcement only, not legal clearance;
// ship NO-GO.

export const INTAKE_CATEGORIES = Object.freeze([
  "privacy", "copyright", "trademark", "security",
  "accessibility", "regulator", "court", "other",
]);
export const INTAKE_CHANNELS = Object.freeze([
  "email", "post", "web_form", "in_person", "other",
]);
// Provisional triage deadlines; Mikey/lawyer set the real ones.
export const INTAKE_TRIAGE_DAYS = Object.freeze({
  privacy: 7, copyright: 7, trademark: 14, security: 2,
  accessibility: 14, regulator: 3, court: 3, other: 14,
});
const ESCALATE_ALWAYS = Object.freeze(["court", "regulator", "security"]);

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const JURISDICTION = /^[A-Z]{2}(-[A-Z0-9]{1,3})?$/;
const DAY_MS = 86_400_000;
const SKEW_MS = 5 * 60_000;

const refuse = (reason) => Object.freeze({
  ok: false, reason, responseAuthorized: false,
  acknowledgementAuthorized: false,
});

function snapshot(input, fields) {
  const out = {};
  for (const field of fields) out[field] = input[field];
  return out;
}

function parseTime(value) {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isSafeInteger(ms) ? ms : null;
}

/**
 * Triage one inbound legal notice at `nowMs`. Reasons only;
 * sender and content are never echoed.
 */
export function assessIntake(input, nowMs) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return refuse("not_an_object");
    }
    if (!Number.isSafeInteger(nowMs) || nowMs <= 0) {
      return refuse("now_invalid");
    }
    const i = snapshot(input, [
      "id", "category", "channel", "receivedAt", "jurisdiction",
      "identityVerified", "attachmentDigests", "autoReply",
      "admissionClaim", "settlementClaim",
    ]);
    if (i.autoReply !== false) return refuse("auto_reply_refused");
    if (i.admissionClaim !== false) return refuse("admission_refused");
    if (i.settlementClaim !== false) return refuse("settlement_refused");
    if (typeof i.id !== "string" || !ID.test(i.id)) {
      return refuse("id_invalid");
    }
    if (!INTAKE_CATEGORIES.includes(i.category)) {
      return refuse("category_invalid");
    }
    if (!INTAKE_CHANNELS.includes(i.channel)) {
      return refuse("channel_invalid");
    }
    const receivedMs = parseTime(i.receivedAt);
    if (receivedMs === null || receivedMs > nowMs + SKEW_MS) {
      return refuse("received_at_invalid");
    }
    if (typeof i.jurisdiction !== "string" ||
        !JURISDICTION.test(i.jurisdiction)) {
      return refuse("jurisdiction_invalid");
    }
    if (typeof i.identityVerified !== "boolean") {
      return refuse("identity_flag_invalid");
    }
    if (!Array.isArray(i.attachmentDigests) ||
        i.attachmentDigests.length > 50 ||
        !i.attachmentDigests.every(
          (d) => typeof d === "string" && DIGEST.test(d))) {
      return refuse("attachments_invalid");
    }
    const escalateAlways = ESCALATE_ALWAYS.includes(i.category);
    const triageDueMs =
      receivedMs + INTAKE_TRIAGE_DAYS[i.category] * DAY_MS;
    const triageOverdue = nowMs > triageDueMs;
    return Object.freeze({
      ok: true,
      id: i.id,
      category: i.category,
      escalate: escalateAlways || triageOverdue,
      legalHold: escalateAlways,
      // Privacy data moves only after identity verification;
      // until then the record is triage-only.
      dataReleaseBlocked:
        i.category === "privacy" && !i.identityVerified,
      triageOverdue,
      // Receipt may be acknowledged; merits may not.
      acknowledgementAuthorized: true,
      responseAuthorized: false,
    });
  } catch {
    return refuse("assessment_failed");
  }
}
