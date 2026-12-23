// Approval gate (legal peer nordicnode008@gmail.com, 2026-12-23;
// peer reported approval 13,869 B sha256 14662619… ok64 — the
// exact paste never arrived HAL-side, so this is a repo-native
// selective landing, not verbatim).
//
// High-impact actions (enabling an ad destination, publishing
// Open Books, changing the pool formula, adding a subprocessor,
// shipping a release) need a recorded approval, not a chat
// message or a string "true" in config. This gate validates an
// approval record before any such action may proceed:
//
// - Scope is exact: the approval names one action kind and the
//   sha256 of the exact subject (creative, formula, list,
//   artefact). Approving one subject never approves another,
//   and a changed subject needs a fresh approval.
// - Separation of duties: the approver is never the requester,
//   and high-risk actions need 2 distinct approvers.
// - Approvals expire (max 30 days), are revocable, and a
//   revocation wins over the record. Future-dated, junk or
//   throwing-getter records deny, never grant.
// - Single-read snapshot: getters cannot validate one value
//   and ship another.
//
// Pure/host-injected: no network, storage, env or clock of its
// own. Policy enforcement, not legal clearance; it approves
// nothing itself and every result carries
// action_authorized:false — the named human decision (for
// several kinds, Mikey's) still has to happen outside this
// gate. Ship NO-GO unchanged.

export const APPROVAL_ACTIONS = Object.freeze([
  "ad_destination_enable",
  "open_books_publish",
  "pool_formula_change",
  "subprocessor_add",
  "release_ship",
  "sponsor_copy_publish",
]);

const HIGH_RISK = new Set([
  "ad_destination_enable",
  "pool_formula_change",
  "subprocessor_add",
  "release_ship",
]);

export const MAX_APPROVAL_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ID = /^[a-z][a-z0-9_-]{1,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;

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
  return Object.freeze({ approved: false, reason, action_authorized: false });
}

// input: { action, subject_sha256, requester, approvals:
//   [{ approver, action, subject_sha256, approved_at_ms,
//      expires_at_ms, revoked }], now_ms }
export function evaluateApproval(input) {
  if (!isRecord(input)) return deny("junk_input");
  const fields = {};
  for (const key of ["action", "subject_sha256", "requester",
    "approvals", "now_ms"]) {
    const r = read(input, key);
    if (!r.ok) return deny("throwing_getter");
    fields[key] = r.value;
  }
  if (!APPROVAL_ACTIONS.includes(fields.action)) {
    return deny("action_unknown");
  }
  if (typeof fields.subject_sha256 !== "string" ||
      !SHA256.test(fields.subject_sha256)) {
    return deny("subject_unpinned");
  }
  if (typeof fields.requester !== "string" ||
      !ID.test(fields.requester)) {
    return deny("requester_unknown");
  }
  if (!Number.isSafeInteger(fields.now_ms) || fields.now_ms <= 0) {
    return deny("junk_input");
  }
  if (!Array.isArray(fields.approvals) ||
      fields.approvals.length === 0 ||
      fields.approvals.length > 8) {
    return deny("approval_missing");
  }
  const approvers = new Set();
  for (const entry of fields.approvals) {
    if (!isRecord(entry)) return deny("junk_input");
    const a = {};
    for (const key of ["approver", "action", "subject_sha256",
      "approved_at_ms", "expires_at_ms", "revoked"]) {
      const r = read(entry, key);
      if (!r.ok) return deny("throwing_getter");
      a[key] = r.value;
    }
    if (a.revoked === true) return deny("approval_revoked");
    if (a.revoked !== false) return deny("junk_input");
    if (typeof a.approver !== "string" || !ID.test(a.approver)) {
      return deny("approver_unknown");
    }
    if (a.approver === fields.requester) {
      return deny("self_approval_forbidden");
    }
    if (a.action !== fields.action ||
        a.subject_sha256 !== fields.subject_sha256) {
      return deny("scope_mismatch");
    }
    if (!Number.isSafeInteger(a.approved_at_ms) ||
        !Number.isSafeInteger(a.expires_at_ms) ||
        a.approved_at_ms > fields.now_ms ||
        a.expires_at_ms <= a.approved_at_ms ||
        a.expires_at_ms - a.approved_at_ms > MAX_APPROVAL_TTL_MS) {
      return deny("approval_window_invalid");
    }
    if (a.expires_at_ms <= fields.now_ms) {
      return deny("approval_expired");
    }
    approvers.add(a.approver);
  }
  const needed = HIGH_RISK.has(fields.action) ? 2 : 1;
  if (approvers.size < needed) return deny("quorum_not_met");
  return Object.freeze({
    approved: true,
    reason: "approval_record_valid",
    approvers: approvers.size,
    action_authorized: false,
  });
}
