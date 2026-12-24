// Age eligibility gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported age 6,738 B sha256 5dc80ef5… ok27 —
// the exact paste never arrived HAL-side, so this is a
// repo-native selective landing, not verbatim).
//
// Provisional policy, not legal clearance: account-based tiers
// (Guest, Free, Plus) and the lab data opt-in require an 18+
// self-attestation. No date of birth is ever accepted, read or
// stored — only the attestation boolean, its wording version
// and when it was given — so the gate cannot leak what it
// never holds. Unknown, stale-version, revoked or junk
// attestation fails closed; there is no guardian-consent path
// (none exists to verify), and a "guardian consented" claim
// does not open the gate. BYOK direct to the user's own
// provider account is the provider's terms, not gated here;
// the final minimum-age call remains Mikey's / counsel's.

export const MINIMUM_AGE_YEARS = 18;
export const AGE_ATTESTATION_VERSION = 1;

export const AGE_GATED_TIERS = Object.freeze([
  "guest", "free", "plus", "lab_opt_in",
]);

const FORBIDDEN_KEYS = new Set([
  "date_of_birth", "dob", "birthdate", "age", "age_years",
  "identity", "email", "name",
]);

const ALLOWED_KEYS = new Set([
  "tier", "attested_adult", "attestation_version",
  "attested_at_ms", "now_ms", "revoked", "guardian_consent",
]);

// Attestations older than a year must be re-given.
export const ATTESTATION_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

function snapshot(input) {
  if (input === null || typeof input !== "object" ||
      Array.isArray(input)) return null;
  try {
    const keys = Object.keys(input);
    if (keys.some((k) => FORBIDDEN_KEYS.has(k) ||
        !ALLOWED_KEYS.has(k))) return null;
    const out = {};
    for (const k of keys) out[k] = input[k];
    return out;
  } catch {
    return null;
  }
}

function deny(reason) {
  return Object.freeze({ allowed: false, reason });
}

// Decide age eligibility for one tier. Returns a frozen
// { allowed, reason }. Ungated tiers (byok) pass with
// reason "not_age_gated"; everything else needs a current,
// unrevoked, explicit adult attestation.
export function ageDecision(input = {}) {
  const rec = snapshot(input);
  if (!rec) return deny("unreadable_record");
  if (rec.tier === "byok") {
    return Object.freeze({ allowed: true, reason: "not_age_gated" });
  }
  if (!AGE_GATED_TIERS.includes(rec.tier)) {
    return deny("unknown_tier");
  }
  if (rec.revoked === true) return deny("attestation_revoked");
  if (rec.attested_adult !== true) return deny("not_attested_adult");
  if (rec.attestation_version !== AGE_ATTESTATION_VERSION) {
    return deny("stale_attestation_version");
  }
  const at = rec.attested_at_ms;
  const now = rec.now_ms;
  if (!Number.isSafeInteger(at) || at < 0 ||
      !Number.isSafeInteger(now) || now < at) {
    return deny("invalid_attestation_time");
  }
  if (now - at > ATTESTATION_MAX_AGE_MS) {
    return deny("attestation_expired");
  }
  return Object.freeze({ allowed: true, reason: "attested_adult" });
}
