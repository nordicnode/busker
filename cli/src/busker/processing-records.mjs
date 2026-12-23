// Records of processing gate (legal peer
// nordicnode008@gmail.com, 2026-12-23; peer reported records
// 20,768 B ok55 — the exact paste never arrived HAL-side, so
// this is a repo-native selective landing, not verbatim).
//
// Before any personal-data processing goes live, its record
// (GDPR Art. 30 style register entry) must be complete and
// current. This gate validates one register entry:
//
// - Purpose, lawful basis, data categories, subject
//   categories, recipients, retention and security measures
//   are all named; a blank or "tbd" field fails closed.
// - Retention is finite and bounded (never "indefinite"),
//   with a named deletion method.
// - Code/prompts are never a category shared with sponsors or
//   advertisers — that promise is structural, not a policy
//   note. Lab trace sharing needs its own opt-in record kind.
// - International transfers need a named safeguard; an
//   unnamed transfer fails closed.
// - The entry carries a review date no older than 12 months
//   and a named owner; stale or ownerless records deny.
//
// Pure/host-injected: no network, storage, env or clock of its
// own. Policy enforcement, not legal clearance; it creates no
// record, starts no processing and carries
// processing_authorized:false. Ship NO-GO unchanged.

export const LAWFUL_BASES = Object.freeze([
  "consent",
  "contract",
  "legal_obligation",
  "legitimate_interests",
]);

const RECIPIENT_KINDS = new Set([
  "processor",
  "subprocessor",
  "lab_opt_in",
  "sponsor",
  "advertiser",
  "none",
]);

const CONTENT_CATEGORIES = new Set(["code", "prompts", "traces"]);
export const MAX_RETENTION_DAYS = 3650;
export const MAX_REVIEW_AGE_MS = 365 * 24 * 60 * 60 * 1000;
const ID = /^[a-z][a-z0-9_-]{1,63}$/;
const PLACEHOLDER = /^(tbd|todo|unknown|n\/?a|none|indefinite|-)$/i;

function read(obj, key) {
  try {
    return { ok: true, value: obj?.[key] };
  } catch {
    return { ok: false, value: undefined };
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" &&
    !Array.isArray(value);
}

function namedList(value, max = 16) {
  return Array.isArray(value) && value.length > 0 &&
    value.length <= max &&
    value.every((v) => typeof v === "string" && ID.test(v) &&
      !PLACEHOLDER.test(v)) &&
    new Set(value).size === value.length;
}

function deny(reason) {
  return Object.freeze({
    complete: false, reason, processing_authorized: false,
  });
}

// input: { activity, purpose, lawful_basis, data_categories,
//   subject_categories, recipients: [{kind, name}],
//   retention_days, deletion_method, security_measures,
//   transfer: { international, safeguard } | null,
//   owner, reviewed_at_ms, now_ms }
export function evaluateProcessingRecord(input) {
  if (!isRecord(input)) return deny("junk_input");
  const f = {};
  for (const key of ["activity", "purpose", "lawful_basis",
    "data_categories", "subject_categories", "recipients",
    "retention_days", "deletion_method", "security_measures",
    "transfer", "owner", "reviewed_at_ms", "now_ms"]) {
    const r = read(input, key);
    if (!r.ok) return deny("throwing_getter");
    f[key] = r.value;
  }
  if (typeof f.activity !== "string" || !ID.test(f.activity) ||
      typeof f.purpose !== "string" || !ID.test(f.purpose)) {
    return deny("activity_unnamed");
  }
  if (!LAWFUL_BASES.includes(f.lawful_basis)) {
    return deny("lawful_basis_missing");
  }
  if (!namedList(f.data_categories) ||
      !namedList(f.subject_categories)) {
    return deny("categories_incomplete");
  }
  if (!namedList(f.security_measures)) {
    return deny("security_measures_missing");
  }
  if (!Number.isSafeInteger(f.retention_days) ||
      f.retention_days < 0 ||
      f.retention_days > MAX_RETENTION_DAYS) {
    return deny("retention_unbounded");
  }
  if (typeof f.deletion_method !== "string" ||
      !ID.test(f.deletion_method) ||
      PLACEHOLDER.test(f.deletion_method)) {
    return deny("deletion_method_missing");
  }
  if (!Array.isArray(f.recipients) || f.recipients.length > 16) {
    return deny("recipients_incomplete");
  }
  const hasContent = f.data_categories.some(
    (c) => CONTENT_CATEGORIES.has(c));
  for (const recipient of f.recipients) {
    if (!isRecord(recipient)) return deny("junk_input");
    const kind = read(recipient, "kind");
    const name = read(recipient, "name");
    if (!kind.ok || !name.ok) return deny("throwing_getter");
    if (!RECIPIENT_KINDS.has(kind.value) ||
        typeof name.value !== "string" || !ID.test(name.value)) {
      return deny("recipients_incomplete");
    }
    if (hasContent &&
        (kind.value === "sponsor" || kind.value === "advertiser")) {
      return deny("content_to_advertiser_forbidden");
    }
    if (f.data_categories.includes("traces") &&
        kind.value !== "lab_opt_in" && kind.value !== "none" &&
        kind.value !== "processor") {
      return deny("traces_recipient_forbidden");
    }
  }
  if (f.transfer !== null) {
    if (!isRecord(f.transfer)) return deny("junk_input");
    const intl = read(f.transfer, "international");
    const safeguard = read(f.transfer, "safeguard");
    if (!intl.ok || !safeguard.ok) return deny("throwing_getter");
    if (intl.value === true &&
        (typeof safeguard.value !== "string" ||
         !ID.test(safeguard.value) ||
         PLACEHOLDER.test(safeguard.value))) {
      return deny("transfer_safeguard_missing");
    }
    if (intl.value !== true && intl.value !== false) {
      return deny("junk_input");
    }
  }
  if (typeof f.owner !== "string" || !ID.test(f.owner)) {
    return deny("owner_missing");
  }
  if (!Number.isSafeInteger(f.now_ms) || f.now_ms <= 0 ||
      !Number.isSafeInteger(f.reviewed_at_ms) ||
      f.reviewed_at_ms > f.now_ms ||
      f.now_ms - f.reviewed_at_ms > MAX_REVIEW_AGE_MS) {
    return deny("review_stale");
  }
  return Object.freeze({
    complete: true,
    reason: "record_complete",
    processing_authorized: false,
  });
}
