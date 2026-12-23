// Account/data deletion request gate (legal peer
// nordicnode008@gmail.com, 2026-12-23; peer reported deletion
// 10,470 B sha256 198de725… ok28 — the exact paste never arrived
// HAL-side, so this is a repo-native selective landing, not
// verbatim).
//
// Deletion is a lifecycle, never a single flag flip:
//
//   requested -> identity_verified -> confirmed -> grace_elapsed
//     -> executing -> complete
//
// - Nothing executes before identity verification, explicit
//   confirmation, and the grace period (cancellable) elapsing.
// - Scope is enumerated categories. Categories under a retention
//   duty (plan 7.3: ledger 13 months, ad events 13 months,
//   device HMACs life of account + 90 days; financial/sponsor
//   records) are retained-with-basis and must be disclosed as
//   retained, never silently kept or falsely reported deleted.
// - Lab data opt-in traces (plan 6.6) must propagate deletion to
//   every lab that received them; completion is impossible while
//   any propagation is unacknowledged. Already-trained models
//   cannot be untrained: that limit must be disclosed, not
//   hidden behind a "deleted" claim.
// - Aggregates that are genuinely anonymised may remain, and
//   must be labelled as such.
// - Completion requires every in-scope category either deleted
//   or retained-with-basis. Junk/throwing-getter state fails
//   closed: no execution, no completion claim.
//
// Pure/host-injected planner: it deletes nothing, sends nothing,
// and authorises nothing by itself (execution_authorized is only
// true when every precondition holds, for the host to act on).
// Policy enforcement, not legal clearance. Ship NO-GO unchanged.

export const DELETION_CATEGORIES = Object.freeze([
  "account",
  "sessions",
  "usage_ledger",
  "ad_events",
  "device_hmacs",
  "telemetry",
  "crash_reports",
  "support_bundles",
  "lab_traces",
  "sponsor_records",
  "waitlist",
]);

// Retention duties from plan 7.3 / financial record-keeping.
// These categories are retained-with-basis, disclosed to the
// user, and deleted only when the duty expires.
export const RETENTION_BASIS = Object.freeze({
  usage_ledger: "ledger_13_months",
  ad_events: "ad_events_13_months",
  device_hmacs: "hmac_life_plus_90_days",
  sponsor_records: "financial_records",
});

export const GRACE_PERIOD_MS = 7 * 24 * 60 * 60 * 1000;

const CATEGORY_SET = new Set(DELETION_CATEGORIES);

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

function snapshotCategories(value) {
  if (!Array.isArray(value) || value.length === 0 ||
      value.length > DELETION_CATEGORIES.length) {
    return null;
  }
  const seen = new Set();
  for (const category of value) {
    if (typeof category !== "string" ||
        !CATEGORY_SET.has(category) || seen.has(category)) {
      return null;
    }
    seen.add(category);
  }
  return seen;
}

function snapshotStringList(value, max) {
  if (!Array.isArray(value) || value.length > max) return null;
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(item) ||
        seen.has(item)) {
      return null;
    }
    seen.add(item);
  }
  return seen;
}

// Plan a deletion request. Input fields (single-read):
//   categories, identity_verified, confirmed, cancelled,
//   requested_at_ms, now_ms, lab_recipients,
//   lab_deletion_acknowledged, completed_categories
// Returns a frozen plan; execution_authorized only when every
// precondition holds. retained_disclosure always lists the
// retention-duty categories in scope.
export function planDeletion(input) {
  const deny = (reason) => Object.freeze({
    ok: false,
    reason,
    execution_authorized: false,
    complete: false,
    to_delete: Object.freeze([]),
    retained_disclosure: Object.freeze([]),
    pending_lab_propagation: Object.freeze([]),
    untraining_disclosure_required: false,
  });
  if (!isRecord(input)) return deny("deletion_input_invalid");
  const fields = {};
  for (const key of [
    "categories", "identity_verified", "confirmed", "cancelled",
    "requested_at_ms", "now_ms", "lab_recipients",
    "lab_deletion_acknowledged", "completed_categories",
  ]) {
    const field = safeGet(input, key);
    if (!field.ok) return deny("deletion_input_invalid");
    fields[key] = field.value;
  }
  const categories = snapshotCategories(fields.categories);
  if (!categories) return deny("deletion_categories_invalid");
  for (const key of ["identity_verified", "confirmed", "cancelled"]) {
    if (typeof fields[key] !== "boolean") {
      return deny("deletion_input_invalid");
    }
  }
  if (!Number.isSafeInteger(fields.requested_at_ms) ||
      fields.requested_at_ms <= 0 ||
      !Number.isSafeInteger(fields.now_ms) ||
      fields.now_ms < fields.requested_at_ms) {
    return deny("deletion_clock_invalid");
  }
  const labRecipients = snapshotStringList(fields.lab_recipients, 64);
  const labAcked = snapshotStringList(
    fields.lab_deletion_acknowledged, 64);
  const completed = fields.completed_categories === undefined ||
      (Array.isArray(fields.completed_categories) &&
        fields.completed_categories.length === 0)
    ? new Set()
    : snapshotCategories(fields.completed_categories);
  if (!labRecipients || !labAcked || !completed) {
    return deny("deletion_input_invalid");
  }
  for (const lab of labAcked) {
    if (!labRecipients.has(lab)) return deny("deletion_input_invalid");
  }
  for (const category of completed) {
    if (!categories.has(category)) {
      return deny("deletion_input_invalid");
    }
  }

  const retained = [...categories]
    .filter((category) => category in RETENTION_BASIS)
    .sort();
  const toDelete = [...categories]
    .filter((category) => !(category in RETENTION_BASIS))
    .sort();
  const pendingLabs = categories.has("lab_traces")
    ? [...labRecipients].filter((lab) => !labAcked.has(lab)).sort()
    : [];
  const base = {
    to_delete: Object.freeze(toDelete),
    retained_disclosure: Object.freeze(retained.map((category) =>
      Object.freeze({
        category,
        basis: RETENTION_BASIS[category],
      }))),
    pending_lab_propagation: Object.freeze(pendingLabs),
    // Traces already used for training cannot be untrained;
    // any lab_traces deletion must disclose that limit.
    untraining_disclosure_required: categories.has("lab_traces") &&
      labRecipients.size > 0,
  };

  if (fields.cancelled) {
    return Object.freeze({
      ok: true,
      reason: "deletion_cancelled",
      execution_authorized: false,
      complete: false,
      ...base,
    });
  }
  if (!fields.identity_verified) {
    return Object.freeze({
      ok: true,
      reason: "identity_verification_required",
      execution_authorized: false,
      complete: false,
      ...base,
    });
  }
  if (!fields.confirmed) {
    return Object.freeze({
      ok: true,
      reason: "confirmation_required",
      execution_authorized: false,
      complete: false,
      ...base,
    });
  }
  if (fields.now_ms - fields.requested_at_ms < GRACE_PERIOD_MS) {
    return Object.freeze({
      ok: true,
      reason: "grace_period",
      execution_authorized: false,
      complete: false,
      ...base,
    });
  }
  const allDeleted = toDelete.every(
    (category) => completed.has(category));
  const complete = allDeleted && pendingLabs.length === 0;
  return Object.freeze({
    ok: true,
    reason: complete ? "deletion_complete" : "deletion_executing",
    execution_authorized: true,
    complete,
    ...base,
  });
}
