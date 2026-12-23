// Open Books export gate: aggregate-only, fail-closed, unpublished
// by default.
//
// Selective repo-native landing of nordicnode008@gmail.com's books
// export module (2026-12-23, reported 8,204 B sha256 8a2a4676...,
// ok21; exact paste not received HAL-side, so this implements the
// reported intent, not verbatim bytes — precedent PR #34/#37/#53).
//
// This is a legal/privacy gate in front of any Open Books export
// (backend open-books.ts builds the record; ads/export.mjs builds
// the internal ledger export). It re-validates a candidate record
// before it may leave the building: exact allowlist keys only,
// aggregate integer micros only, no identity / per-account /
// sponsor-name / counterparty / note / path / URL / email fields
// (unknown keys refuse the whole export, they are never stripped
// and shipped), house delivery never counts as revenue, spend
// never exceeds money actually received plus credits granted,
// the $10/month out-of-pocket cap holds, and publication requires
// an explicit recorded approval — absent that, the export is
// internal-only and `publishable` is false. Policy enforcement
// only, not legal clearance; no licence assumed or granted, ship
// stays NO-GO, publication remains Mikey's decision.

export const OPEN_BOOKS_EXPORT_KIND = "busker-open-books-export";
export const OPEN_BOOKS_EXPORT_VERSION = 1;
export const OUT_OF_POCKET_CAP_MICROS = 10_000_000;

export const OPEN_BOOKS_EXPORT_FIELDS = Object.freeze([
  "kind", "version", "month", "as_of", "currency",
  "cash_received_net_micros", "credits_granted_micros",
  "credits_expired_micros", "inference_cost_micros",
  "hosting_domain_tools_micros", "fees_refunds_clawbacks_micros",
  "out_of_pocket_micros", "reserve_held_micros",
  "reserve_released_micros", "net_month_micros", "revenue_micros",
  "house_served", "house_viewable", "house_clicked",
  "reconciled", "variance_micros", "zero_activity",
]);

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_FIELDS = Object.freeze([
  "cash_received_net_micros", "credits_granted_micros",
  "credits_expired_micros", "inference_cost_micros",
  "hosting_domain_tools_micros", "fees_refunds_clawbacks_micros",
  "out_of_pocket_micros", "reserve_held_micros",
  "reserve_released_micros", "net_month_micros", "revenue_micros",
  "variance_micros",
]);
const COUNT_FIELDS = Object.freeze([
  "house_served", "house_viewable", "house_clicked",
]);
// Anything that looks like identity or free text in a serialised
// export refuses it, even if it arrived inside an allowed field.
const FORBIDDEN_TEXT = [
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, // email
  /https?:\/\//i, // URL
  /(^|[\s"'])\/(home|Users|root|tmp|var|etc)\//, // absolute path
  /\b(sk|pk|ghp|github_pat|xox[baprs])[-_][A-Za-z0-9]/, // key-like
  /[\u0000-\u001f\u007f]/, // controls / terminal escapes
];

function isRealDate(value) {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d;
}

const refuse = (reason) => Object.freeze({ ok: false, reason });

/**
 * Validate a candidate Open Books export record.
 * Returns { ok:true, record, publishable } with a frozen copy
 * carrying only allowlisted fields, or { ok:false, reason } and
 * emits nothing. `publicationApproved` must be strict true (a
 * recorded Mikey decision) for publishable; anything else —
 * including truthy strings — keeps the export internal-only.
 */
export function validateOpenBooksExport(candidate, options = {}) {
  try {
    if (!candidate || typeof candidate !== "object" ||
        Array.isArray(candidate)) return refuse("not_an_object");
    // Snapshot keys once: getters cannot flip after validation.
    const keys = Object.keys(candidate);
    for (const key of keys) {
      if (!OPEN_BOOKS_EXPORT_FIELDS.includes(key))
        return refuse("field_not_allowlisted");
    }
    for (const field of OPEN_BOOKS_EXPORT_FIELDS) {
      if (!keys.includes(field)) return refuse("field_missing");
    }
    const r = {};
    for (const field of OPEN_BOOKS_EXPORT_FIELDS) r[field] = candidate[field];

    if (r.kind !== OPEN_BOOKS_EXPORT_KIND) return refuse("kind_invalid");
    if (r.version !== OPEN_BOOKS_EXPORT_VERSION)
      return refuse("version_invalid");
    if (typeof r.month !== "string" || !MONTH.test(r.month))
      return refuse("month_invalid");
    if (!isRealDate(r.as_of)) return refuse("as_of_invalid");
    if (r.as_of.slice(0, 7) < r.month) return refuse("as_of_before_month");
    if (r.currency !== "USD") return refuse("currency_invalid");
    if (typeof r.reconciled !== "boolean" ||
        typeof r.zero_activity !== "boolean")
      return refuse("flags_invalid");
    // Unreconciled or non-zero variance never exports: partial or
    // unexplained numbers are worse than no numbers.
    if (r.reconciled !== true) return refuse("not_reconciled");
    if (r.variance_micros !== 0) return refuse("variance_nonzero");

    for (const field of MONEY_FIELDS) {
      if (!Number.isSafeInteger(r[field])) return refuse("money_not_integer");
    }
    for (const field of COUNT_FIELDS) {
      if (!Number.isSafeInteger(r[field]) || r[field] < 0)
        return refuse("count_invalid");
    }
    if (r.house_viewable > r.house_served ||
        r.house_clicked > r.house_viewable)
      return refuse("house_funnel_invalid");

    // Zero-loss: revenue is cash net of fees only. Credits are not
    // cash, house delivery is never revenue, and spend cannot
    // exceed cash received plus credits actually granted.
    if (r.revenue_micros !== r.cash_received_net_micros)
      return refuse("revenue_not_cash_net");
    if (r.cash_received_net_micros < 0 || r.credits_granted_micros < 0 ||
        r.credits_expired_micros < 0 || r.inference_cost_micros < 0 ||
        r.hosting_domain_tools_micros < 0 ||
        r.fees_refunds_clawbacks_micros < 0 || r.reserve_held_micros < 0 ||
        r.reserve_released_micros < 0)
      return refuse("negative_figure");
    if (r.credits_expired_micros > r.credits_granted_micros)
      return refuse("credits_expired_exceeds_granted");
    if (r.reserve_released_micros > r.reserve_held_micros)
      return refuse("reserve_released_exceeds_held");
    const spend = r.inference_cost_micros + r.hosting_domain_tools_micros +
      r.fees_refunds_clawbacks_micros;
    const funded = r.cash_received_net_micros + r.credits_granted_micros +
      r.out_of_pocket_micros;
    if (!Number.isSafeInteger(spend) || !Number.isSafeInteger(funded) ||
        spend > funded)
      return refuse("spend_exceeds_received");
    if (r.out_of_pocket_micros < 0 ||
        r.out_of_pocket_micros > OUT_OF_POCKET_CAP_MICROS)
      return refuse("out_of_pocket_cap_breached");
    const net = r.cash_received_net_micros + r.credits_granted_micros -
      r.credits_expired_micros - spend;
    if (r.net_month_micros !== net) return refuse("net_mismatch");
    if (r.zero_activity !== (spend === 0 &&
        r.cash_received_net_micros === 0 && r.credits_granted_micros === 0 &&
        r.house_served === 0))
      return refuse("zero_activity_mismatch");

    const record = Object.freeze(r);
    const serialised = JSON.stringify(record);
    for (const pattern of FORBIDDEN_TEXT) {
      if (pattern.test(serialised)) return refuse("forbidden_text");
    }
    let approved = false;
    try { approved = options?.publicationApproved === true; } catch {
      approved = false;
    }
    return Object.freeze({ ok: true, record, publishable: approved });
  } catch {
    return refuse("invalid_input");
  }
}
