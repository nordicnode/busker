// Waitlist consent gate: collects nothing by default, double
// opt-in only, withdrawal always wins.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// waitlist module (2026-12-23, reported 4,644 B sha256
// 669448d2..., ok16; exact paste not received HAL-side, so this
// implements the reported intent, not verbatim bytes — precedent
// PR #34/#37/#53).
//
// The backend waitlist descriptor (runtime-config waitlistView)
// collects nothing and exposes no join route. This gate is the
// legal/privacy contract any future join flow must pass before a
// single address may be stored: signups must be explicitly open
// (strict true, never truthy junk, paused always wins), consent
// must be explicit and purpose-limited to launch updates (no
// pre-ticked marketing, no bundled purposes), confirmation is
// double opt-in (pending entries expire and may never be mailed),
// the address is validated but never echoed back in results or
// logs, retention is bounded, and withdrawal/deletion is always
// allowed from any state. No sale, sharing, profiling, or
// sponsor/advertiser access is representable in this shape.
// Policy enforcement only, not legal clearance; no licence
// assumed or granted, ship stays NO-GO, opening signups remains
// Mikey's decision.

export const WAITLIST_PURPOSE = "launch_updates";
export const WAITLIST_PENDING_TTL_MS = 72 * 60 * 60 * 1000;
export const WAITLIST_RETENTION_DAYS = 365;
export const WAITLIST_STATES = Object.freeze([
  "pending", "confirmed", "withdrawn", "expired",
]);

// Deliberately conservative: one @, dotted domain, no spaces or
// controls, bounded length. Deliverability is proven by the
// double opt-in round trip, not by this check.
const EMAIL = /^[^\s@\u0000-\u001f\u007f]{1,64}@[^\s@\u0000-\u001f\u007f]{1,190}\.[A-Za-z]{2,24}$/;
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;

const refuse = (reason) => Object.freeze({ ok: false, reason });

function snapshot(input, fields) {
  const out = {};
  for (const field of fields) out[field] = input[field];
  return out;
}

/**
 * Assess a waitlist join attempt. Pure: stores nothing, sends
 * nothing, and never returns the address. On success the caller
 * may store a `pending` entry and must complete double opt-in
 * before any mail; pending entries expire after the TTL.
 */
export function assessWaitlistJoin(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input))
      return refuse("not_an_object");
    const i = snapshot(input, [
      "signupsOpen", "paused", "email", "consent", "purpose",
      "marketingConsent", "ageAttested",
    ]);
    // Paused/killed always wins; truthy junk never opens signups.
    if (i.paused !== false) return refuse("paused");
    if (i.signupsOpen !== true) return refuse("signups_closed");
    if (typeof i.email !== "string" || i.email.length > 254 ||
        !EMAIL.test(i.email))
      return refuse("email_invalid");
    // Explicit, unbundled consent for exactly one purpose.
    if (i.consent !== true) return refuse("consent_missing");
    if (i.purpose !== WAITLIST_PURPOSE) return refuse("purpose_not_allowed");
    // Marketing consent is a separate choice; bundling it into the
    // waitlist join (or pre-ticking it) refuses the join outright.
    if (i.marketingConsent !== undefined && i.marketingConsent !== false)
      return refuse("bundled_marketing_consent");
    if (i.ageAttested !== true) return refuse("age_not_attested");
    return Object.freeze({
      ok: true,
      state: "pending",
      purpose: WAITLIST_PURPOSE,
      doubleOptInRequired: true,
      pendingTtlMs: WAITLIST_PENDING_TTL_MS,
      retentionDays: WAITLIST_RETENTION_DAYS,
      shareWithSponsorsOrAdvertisers: false,
    });
  } catch {
    return refuse("invalid_input");
  }
}

/**
 * Waitlist state transitions. Confirmation requires the pending
 * state, an unexpired entry, and a well-formed token; withdrawal
 * is allowed from every state and is terminal; expired pending
 * entries can never confirm. Returns the next state or a refusal.
 */
export function transitionWaitlist(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input))
      return refuse("not_an_object");
    const i = snapshot(input, [
      "state", "action", "token", "createdAtMs", "nowMs",
    ]);
    if (!WAITLIST_STATES.includes(i.state)) return refuse("state_invalid");
    if (!Number.isSafeInteger(i.createdAtMs) ||
        !Number.isSafeInteger(i.nowMs) || i.nowMs < i.createdAtMs)
      return refuse("time_invalid");
    if (i.action === "withdraw") {
      // Withdrawal/deletion always wins, even when paused/closed.
      return Object.freeze({ ok: true, state: "withdrawn", deleteEntry: true });
    }
    if (i.state === "withdrawn") return refuse("withdrawn_terminal");
    const pendingExpired = i.state === "pending" &&
      i.nowMs - i.createdAtMs > WAITLIST_PENDING_TTL_MS;
    if (i.action === "expire") {
      if (!pendingExpired) return refuse("not_expired");
      return Object.freeze({ ok: true, state: "expired", deleteEntry: true });
    }
    if (i.action === "confirm") {
      if (i.state !== "pending") return refuse("not_pending");
      if (pendingExpired) return refuse("pending_expired");
      if (typeof i.token !== "string" || !TOKEN.test(i.token))
        return refuse("token_invalid");
      return Object.freeze({ ok: true, state: "confirmed" });
    }
    return refuse("action_not_allowed");
  } catch {
    return refuse("invalid_input");
  }
}

/** May this entry be mailed launch updates right now? Confirmed
 * only, inside retention, never pending/expired/withdrawn. */
export function waitlistMailable(input) {
  try {
    if (!input || typeof input !== "object") return false;
    const i = snapshot(input, ["state", "confirmedAtMs", "nowMs"]);
    if (i.state !== "confirmed") return false;
    if (!Number.isSafeInteger(i.confirmedAtMs) ||
        !Number.isSafeInteger(i.nowMs) || i.nowMs < i.confirmedAtMs)
      return false;
    return i.nowMs - i.confirmedAtMs <=
      WAITLIST_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  } catch {
    return false;
  }
}
