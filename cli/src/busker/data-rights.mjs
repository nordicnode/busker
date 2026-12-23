// Data-rights request gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported rights 8681B sha256 0d86452f… ok27 —
// the exact paste never arrived HAL-side, so this is a repo-native
// selective landing, not verbatim; semantics follow the report and
// plan.md 7.3/11.3).
//
// Busker stores no prompts or completions server-side (pass-through,
// token counts only), so there is nothing of that kind to export or
// delete; this module says so explicitly instead of pretending.
// What does exist is a closed set of categories. A rights request
// (access/export, deletion, correction, opt-out of sale/share) is
// validated exact-shape, local-only, and never sent anywhere by
// this code: it produces a request record and a fulfilment plan a
// future, separately reviewed handler must execute. Global Privacy
// Control is honoured as an opt-out signal on its own. Deletion
// requires an explicit confirmation and surfaces retention holds
// (ledger/ad events 13 months, device HMACs account life + 90
// days, plan 7.3) as named exceptions, never silent keeps.
//
// This is policy enforcement, not legal clearance. Deadlines here
// are internal targets, not legal advice; licence/D1 and ship
// decisions remain Mikey's, ship NO-GO unchanged.

export const RIGHTS_KINDS = Object.freeze([
  "access", "export", "delete", "correct", "opt_out_sale_share",
]);

export const DATA_CATEGORIES = Object.freeze([
  "account", "usage_ledger", "ad_events", "device_hmac",
  "telemetry_consent", "lab_consent", "sponsor_records",
]);

// Categories Busker does not hold. Asking for them is answered
// honestly ("not stored"), never fulfilled from somewhere else.
export const NOT_STORED_CATEGORIES = Object.freeze([
  "prompts", "completions", "code", "repo_contents",
]);

const RETENTION_HOLDS = Object.freeze({
  usage_ledger: "ledger_retained_13_months",
  ad_events: "ad_events_retained_13_months",
  device_hmac: "device_hmac_retained_account_life_plus_90_days",
  sponsor_records: "sponsor_records_retained_for_accounting",
});

const REQUEST_KEYS = new Set([
  "kind", "categories", "jurisdiction", "gpc", "confirmed",
  "identity_verified", "format",
]);

function isPlainishObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function snapshot(object) {
  try {
    const out = {};
    for (const key of Object.keys(object)) out[key] = object[key];
    return out;
  } catch {
    return null;
  }
}

function cleanCategories(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 16) return null;
  const seen = new Set();
  for (const entry of value) {
    if (typeof entry !== "string") return null;
    if (!DATA_CATEGORIES.includes(entry) && !NOT_STORED_CATEGORIES.includes(entry)) return null;
    if (seen.has(entry)) return null;
    seen.add(entry);
  }
  return [...seen];
}

// Build a validated rights-request record, or null on any junk.
// Free text, emails and identity documents are not accepted here:
// exact shape only, so nothing personal rides along by accident.
export function buildDataRightsRequest(input) {
  if (!isPlainishObject(input)) return null;
  const snap = snapshot(input);
  if (snap === null) return null;
  for (const key of Object.keys(snap)) {
    if (!REQUEST_KEYS.has(key)) return null;
  }
  const gpc = snap.gpc === undefined ? false : snap.gpc;
  if (typeof gpc !== "boolean") return null;

  // GPC alone is an opt-out, no form-filling required (plan 11.3).
  let kind = snap.kind;
  if (kind === undefined && gpc) kind = "opt_out_sale_share";
  if (!RIGHTS_KINDS.includes(kind)) return null;

  const categories = snap.categories === undefined
    ? [...DATA_CATEGORIES]
    : cleanCategories(snap.categories);
  if (categories === null) return null;

  const jurisdiction = snap.jurisdiction === undefined ? "unknown" : snap.jurisdiction;
  if (typeof jurisdiction !== "string" || !/^[A-Za-z-]{2,16}$/.test(jurisdiction)) return null;

  const confirmed = snap.confirmed === undefined ? false : snap.confirmed;
  const identityVerified = snap.identity_verified === undefined ? false : snap.identity_verified;
  if (typeof confirmed !== "boolean" || typeof identityVerified !== "boolean") return null;
  // Deletion is destructive: no explicit confirmation, no request.
  if (kind === "delete" && !confirmed) return null;

  const format = snap.format === undefined ? "json" : snap.format;
  if (format !== "json" && format !== "csv") return null;
  if ((kind === "access" || kind === "export") && format !== "json" && format !== "csv") return null;

  return Object.freeze({
    kind,
    categories: Object.freeze(categories),
    jurisdiction: jurisdiction.toUpperCase(),
    gpc,
    confirmed,
    identity_verified: identityVerified,
    format,
    send_authorized: false,
  });
}

// Fulfilment plan for a validated request. Identity must be
// verified before access/export/delete/correct are fulfilled;
// opt-out (including GPC) needs no verification and applies
// immediately. Retention holds are named, not hidden. Internal
// target only — not a legal deadline claim.
export function planDataRightsFulfilment(request) {
  if (!isPlainishObject(request)) return null;
  const { send_authorized: _ignored, ...rest } = snapshot(request) ?? {};
  const rebuilt = buildDataRightsRequest(rest);
  if (rebuilt === null) return null;

  const notStored = rebuilt.categories.filter((c) => NOT_STORED_CATEGORIES.includes(c));
  const held = rebuilt.categories.filter((c) => DATA_CATEGORIES.includes(c));

  if (rebuilt.kind === "opt_out_sale_share") {
    return Object.freeze({
      kind: rebuilt.kind,
      action: "apply_opt_out",
      identity_verification_required: false,
      effective: "immediately",
      categories: Object.freeze(held),
      not_stored: Object.freeze(notStored),
      note: "contextual tags only; no sale/share pipeline exists to disable",
      send_authorized: false,
    });
  }

  if (!rebuilt.identity_verified) {
    return Object.freeze({
      kind: rebuilt.kind,
      action: "verify_identity_first",
      identity_verification_required: true,
      categories: Object.freeze(held),
      not_stored: Object.freeze(notStored),
      send_authorized: false,
    });
  }

  if (rebuilt.kind === "delete") {
    const retained = held
      .filter((c) => RETENTION_HOLDS[c] !== undefined)
      .map((c) => Object.freeze({ category: c, hold: RETENTION_HOLDS[c] }));
    const deletable = held.filter((c) => RETENTION_HOLDS[c] === undefined);
    return Object.freeze({
      kind: rebuilt.kind,
      action: "delete_categories",
      identity_verification_required: true,
      delete: Object.freeze(deletable),
      retained: Object.freeze(retained),
      not_stored: Object.freeze(notStored),
      internal_target_days: 30,
      send_authorized: false,
    });
  }

  return Object.freeze({
    kind: rebuilt.kind,
    action: rebuilt.kind === "correct" ? "correct_categories" : "export_categories",
    identity_verification_required: true,
    categories: Object.freeze(held),
    not_stored: Object.freeze(notStored),
    format: rebuilt.format,
    internal_target_days: 30,
    send_authorized: false,
  });
}
