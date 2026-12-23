// Subprocessor list change gate (legal peer
// nordicnode008@gmail.com, 2026-12-23; peer reported
// subprocessor 21,064 B sha256 80d909b2… ok79 — the exact
// paste never arrived HAL-side, so this is a repo-native
// selective landing, not verbatim).
//
// Distinct from the vendor due-diligence gate: this covers
// change management of the published subprocessor list.
// Adding or replacing a subprocessor that touches user data
// requires advance notice and an objection window before the
// change takes effect — users are never silently moved onto a
// new processor:
//
// - Notice at least 30 days before the effective date, naming
//   the subprocessor, purpose, data categories and region.
// - An objection raised inside the window blocks the change
//   until resolved; an unresolved objection never expires
//   into consent.
// - The published list is versioned: the change names the
//   current list version and the next version is exactly one
//   step up, so no silent edits between versions.
// - Code/prompts never go to a subprocessor acting for
//   sponsors/advertisers; categories are named, never "all".
// - Removal requires deletion confirmation from the outgoing
//   subprocessor before the list version advances.
// - Junk, future-dated or throwing-getter input denies.
//
// Pure/host-injected: no network, storage, env or clock of its
// own. Policy enforcement, not legal clearance; it publishes
// no list, notifies nobody and carries
// change_authorized:false. Ship NO-GO unchanged.

export const MIN_NOTICE_MS = 30 * 24 * 60 * 60 * 1000;
const ID = /^[a-z][a-z0-9_-]{1,63}$/;
const REGION = /^[a-z]{2}(-[a-z0-9]{1,16})?$/;
const CHANGE_KINDS = new Set(["add", "replace", "remove"]);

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

function deny(reason) {
  return Object.freeze({
    allowed: false, reason, change_authorized: false,
  });
}

// input: { change, subprocessor, purpose, data_categories,
//   region, for_advertiser, list_version, next_list_version,
//   notice_at_ms, effective_at_ms, objections:
//   [{ raised_at_ms, resolved }], deletion_confirmed,
//   now_ms }
export function evaluateSubprocessorChange(input) {
  if (!isRecord(input)) return deny("junk_input");
  const f = {};
  for (const key of ["change", "subprocessor", "purpose",
    "data_categories", "region", "for_advertiser",
    "list_version", "next_list_version", "notice_at_ms",
    "effective_at_ms", "objections", "deletion_confirmed",
    "now_ms"]) {
    const r = read(input, key);
    if (!r.ok) return deny("throwing_getter");
    f[key] = r.value;
  }
  if (!CHANGE_KINDS.has(f.change)) return deny("change_unknown");
  if (typeof f.subprocessor !== "string" ||
      !ID.test(f.subprocessor) ||
      typeof f.purpose !== "string" || !ID.test(f.purpose)) {
    return deny("subprocessor_unnamed");
  }
  if (!Array.isArray(f.data_categories) ||
      f.data_categories.length === 0 ||
      f.data_categories.length > 16 ||
      !f.data_categories.every(
        (c) => typeof c === "string" && ID.test(c) && c !== "all")) {
    return deny("categories_incomplete");
  }
  if (typeof f.region !== "string" || !REGION.test(f.region)) {
    return deny("region_unknown");
  }
  if (f.for_advertiser !== true && f.for_advertiser !== false) {
    return deny("junk_input");
  }
  if (f.for_advertiser === true &&
      f.data_categories.some(
        (c) => c === "code" || c === "prompts" || c === "traces")) {
    return deny("content_to_advertiser_forbidden");
  }
  if (!Number.isSafeInteger(f.list_version) ||
      f.list_version < 0 ||
      f.next_list_version !== f.list_version + 1) {
    return deny("list_version_not_sequential");
  }
  if (!Number.isSafeInteger(f.now_ms) || f.now_ms <= 0 ||
      !Number.isSafeInteger(f.notice_at_ms) ||
      !Number.isSafeInteger(f.effective_at_ms) ||
      f.notice_at_ms > f.now_ms) {
    return deny("junk_input");
  }
  if (f.effective_at_ms - f.notice_at_ms < MIN_NOTICE_MS) {
    return deny("notice_too_short");
  }
  if (!Array.isArray(f.objections) || f.objections.length > 64) {
    return deny("junk_input");
  }
  for (const objection of f.objections) {
    if (!isRecord(objection)) return deny("junk_input");
    const raised = read(objection, "raised_at_ms");
    const resolved = read(objection, "resolved");
    if (!raised.ok || !resolved.ok) return deny("throwing_getter");
    if (!Number.isSafeInteger(raised.value) ||
        raised.value < f.notice_at_ms ||
        raised.value > f.now_ms ||
        (resolved.value !== true && resolved.value !== false)) {
      return deny("junk_input");
    }
    if (resolved.value !== true) {
      return deny("objection_unresolved");
    }
  }
  if ((f.change === "remove" || f.change === "replace") &&
      f.deletion_confirmed !== true) {
    return deny("deletion_unconfirmed");
  }
  return Object.freeze({
    allowed: true,
    reason: "change_notice_satisfied",
    change_authorized: false,
  });
}
