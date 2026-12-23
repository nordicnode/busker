// Terms acceptance gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported terms 6,437 B sha256 504ea5ec… ok18
// — the exact paste never arrived HAL-side, so this is a
// repo-native selective landing, not verbatim).
//
// Plan section 11 requires Terms of Service, Privacy Policy, Ad
// Policy, Acceptable Use Policy and a Model Terms pass-through
// page before launch. This gate enforces acceptance of the
// CURRENT version of every required document before any
// account-backed service tier (guest promo, free, plus) is used:
//
// - Acceptance is per document + version, explicit only: a
//   pre-ticked / implied / bundled flag never counts; the record
//   must carry an explicit action marker.
// - A material version bump invalidates older acceptances for
//   that document until re-accepted. Non-material (patch) bumps
//   do not force re-acceptance.
// - Withdrawal of acceptance wins over any stored record and
//   blocks service tiers until re-accepted.
// - Pure BYOK direct (user key straight to provider, no Busker
//   service) is not gated here: no Busker account/service terms
//   attach to traffic Busker never touches.
// - Junk, garbled, future-dated or throwing-getter records deny,
//   never grant. Single-read snapshot: getters cannot validate
//   one value and ship another.
//
// Pure/host-injected: no network, storage, env or clock of its
// own. Policy enforcement, not legal clearance; it publishes no
// terms, enables no signup/serving, and the documents themselves
// remain Mikey/lawyer work. Ship NO-GO unchanged.

export const REQUIRED_DOCUMENTS = Object.freeze([
  "terms_of_service",
  "privacy_policy",
  "ad_policy",
  "acceptable_use_policy",
  "model_terms",
]);

const SERVICE_TIERS = new Set(["guest", "free", "plus"]);
const DOC_TOKEN = /^[a-z][a-z0-9_]{0,63}$/;
const VERSION = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;

function safeGet(object, key) {
  try {
    return { ok: true, value: object?.[key] };
  } catch {
    return { ok: false, value: undefined };
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" &&
    !Array.isArray(value);
}

function parseVersion(value) {
  if (typeof value !== "string") return null;
  const match = VERSION.exec(value);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

// Material = major or minor changed. Patch-only is editorial.
export function isMaterialVersionChange(fromVersion, toVersion) {
  const from = parseVersion(fromVersion);
  const to = parseVersion(toVersion);
  if (!from || !to) return true; // unparseable: fail closed
  return from[0] !== to[0] || from[1] !== to[1];
}

function snapshotAcceptances(record) {
  // Returns Map doc -> {version, explicit, acceptedAtMs} or null
  // on any junk. Unknown documents are junk, not ignored: a
  // record claiming acceptance of documents we do not publish
  // cannot be trusted for the ones we do.
  const list = safeGet(record, "acceptances");
  if (!list.ok || !Array.isArray(list.value) ||
      list.value.length > 32) {
    return null;
  }
  const byDoc = new Map();
  for (const entry of list.value) {
    if (!isRecord(entry)) return null;
    const doc = safeGet(entry, "document");
    const version = safeGet(entry, "version");
    const action = safeGet(entry, "action");
    const at = safeGet(entry, "accepted_at_ms");
    if (!doc.ok || !version.ok || !action.ok || !at.ok) return null;
    if (typeof doc.value !== "string" ||
        !DOC_TOKEN.test(doc.value) ||
        !REQUIRED_DOCUMENTS.includes(doc.value)) {
      return null;
    }
    if (!parseVersion(version.value)) return null;
    // Explicit action only: pre-ticked/implied never counts.
    if (action.value !== "explicit_accept") return null;
    if (!Number.isSafeInteger(at.value) || at.value <= 0) return null;
    if (byDoc.has(doc.value)) return null; // duplicate: ambiguous
    byDoc.set(doc.value, {
      version: version.value,
      acceptedAtMs: at.value,
    });
  }
  return byDoc;
}

// currentVersions: {document: "x.y.z"} for every required doc.
// record: stored acceptance record or null. nowMs: host clock.
// Returns frozen {allowed, reason, missing:[docs]}.
export function evaluateTermsAcceptance(input) {
  const deny = (reason, missing = []) => Object.freeze({
    allowed: false,
    reason,
    missing: Object.freeze(missing),
  });
  if (!isRecord(input)) return deny("terms_input_invalid");
  const tier = safeGet(input, "tier");
  const current = safeGet(input, "current_versions");
  const record = safeGet(input, "record");
  const now = safeGet(input, "now_ms");
  if (!tier.ok || !current.ok || !record.ok || !now.ok) {
    return deny("terms_input_invalid");
  }
  if (tier.value === "byok_direct") {
    return Object.freeze({
      allowed: true,
      reason: "byok_direct_not_gated",
      missing: Object.freeze([]),
    });
  }
  if (!SERVICE_TIERS.has(tier.value)) {
    return deny("terms_tier_unknown");
  }
  if (!Number.isSafeInteger(now.value) || now.value <= 0) {
    return deny("terms_clock_invalid");
  }
  if (!isRecord(current.value)) return deny("terms_versions_unknown");
  const currentByDoc = new Map();
  for (const doc of REQUIRED_DOCUMENTS) {
    const version = safeGet(current.value, doc);
    if (!version.ok || !parseVersion(version.value)) {
      return deny("terms_versions_unknown");
    }
    currentByDoc.set(doc, version.value);
  }
  if (!isRecord(record.value)) {
    return deny("terms_not_accepted", [...REQUIRED_DOCUMENTS]);
  }
  const withdrawn = safeGet(record.value, "withdrawn");
  if (!withdrawn.ok || typeof withdrawn.value !== "boolean") {
    return deny("terms_record_invalid");
  }
  if (withdrawn.value) {
    return deny("terms_withdrawn", [...REQUIRED_DOCUMENTS]);
  }
  const byDoc = snapshotAcceptances(record.value);
  if (!byDoc) return deny("terms_record_invalid");
  const missing = [];
  for (const doc of REQUIRED_DOCUMENTS) {
    const accepted = byDoc.get(doc);
    if (!accepted) {
      missing.push(doc);
      continue;
    }
    if (accepted.acceptedAtMs > now.value) {
      return deny("terms_record_invalid"); // future-dated
    }
    if (isMaterialVersionChange(
      accepted.version, currentByDoc.get(doc))) {
      missing.push(doc);
    }
  }
  if (missing.length > 0) return deny("terms_not_accepted", missing);
  return Object.freeze({
    allowed: true,
    reason: "terms_accepted",
    missing: Object.freeze([]),
  });
}
