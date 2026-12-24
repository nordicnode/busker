// Obligations gate: tracked, owned, evidenced — or overdue.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// obligations module (2026-12-23, reported 18,747 B, ok67;
// exact paste not received HAL-side, so this implements the
// reported intent, not verbatim bytes — precedent
// PR #34/#37/#53). Nothing on main tracks legal obligations
// as records; terms/deletion/incident gates cover single
// flows, not the register behind them.
//
// Rules: every obligation names its source, jurisdiction,
// owner role and due time. "Satisfied" needs at least one
// evidence reference and a reviewer who is not the owner —
// self-certification is refused. Statutory and court
// obligations can never be waived here; any other waiver
// needs a written approval reference and an expiry, and an
// expired waiver is just an overdue obligation. Overdue
// escalates, it never silently lapses. A compliance claim is
// never authorized by this gate. Pure and deterministic via
// host-injected `nowMs`; policy enforcement only, not legal
// clearance; ship NO-GO.

export const OBLIGATION_SOURCES = Object.freeze([
  "statute", "regulation", "court", "contract", "regulator",
  "policy",
]);
export const OBLIGATION_STATUSES = Object.freeze([
  "open", "satisfied", "waived",
]);
const NON_WAIVABLE = Object.freeze(["statute", "regulation", "court"]);

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const JURISDICTION = /^[A-Z]{2}(-[A-Z0-9]{1,3})?$/;

const refuse = (reason) => Object.freeze({
  ok: false, reason, complianceClaimAuthorized: false,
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
 * Assess one obligation record at `nowMs`. Reasons only.
 */
export function assessObligation(input, nowMs) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return refuse("not_an_object");
    }
    if (!Number.isSafeInteger(nowMs) || nowMs <= 0) {
      return refuse("now_invalid");
    }
    const i = snapshot(input, [
      "id", "source", "jurisdiction", "ownerRole", "dueAt",
      "status", "evidenceRefs", "reviewerRole",
      "waiverApprovalRef", "waiverExpiresAt",
    ]);
    if (typeof i.id !== "string" || !ID.test(i.id)) {
      return refuse("id_invalid");
    }
    if (!OBLIGATION_SOURCES.includes(i.source)) {
      return refuse("source_invalid");
    }
    if (typeof i.jurisdiction !== "string" ||
        !JURISDICTION.test(i.jurisdiction)) {
      return refuse("jurisdiction_invalid");
    }
    if (typeof i.ownerRole !== "string" || !ID.test(i.ownerRole)) {
      return refuse("owner_invalid");
    }
    const dueMs = parseTime(i.dueAt);
    if (dueMs === null) return refuse("due_at_invalid");
    if (!OBLIGATION_STATUSES.includes(i.status)) {
      return refuse("status_invalid");
    }
    if (i.status === "satisfied") {
      if (!Array.isArray(i.evidenceRefs) ||
          i.evidenceRefs.length === 0 || i.evidenceRefs.length > 50 ||
          !i.evidenceRefs.every(
            (ref) => typeof ref === "string" && ID.test(ref))) {
        return refuse("evidence_missing");
      }
      if (typeof i.reviewerRole !== "string" ||
          !ID.test(i.reviewerRole)) {
        return refuse("reviewer_missing");
      }
      if (i.reviewerRole === i.ownerRole) {
        return refuse("self_certification_refused");
      }
      return Object.freeze({
        ok: true, id: i.id, status: "satisfied", overdue: false,
        escalate: false, complianceClaimAuthorized: false,
      });
    }
    if (i.status === "waived") {
      if (NON_WAIVABLE.includes(i.source)) {
        return refuse("non_waivable_source");
      }
      if (typeof i.waiverApprovalRef !== "string" ||
          !ID.test(i.waiverApprovalRef)) {
        return refuse("waiver_approval_missing");
      }
      const waiverMs = parseTime(i.waiverExpiresAt);
      if (waiverMs === null) return refuse("waiver_expiry_invalid");
      if (waiverMs <= nowMs) {
        // Expired waiver: the obligation is live again.
        return Object.freeze({
          ok: true, id: i.id, status: "open",
          overdue: nowMs > dueMs, escalate: true,
          reason: "waiver_expired",
          complianceClaimAuthorized: false,
        });
      }
      return Object.freeze({
        ok: true, id: i.id, status: "waived", overdue: false,
        escalate: false, complianceClaimAuthorized: false,
      });
    }
    const overdue = nowMs > dueMs;
    return Object.freeze({
      ok: true, id: i.id, status: "open", overdue,
      escalate: overdue, complianceClaimAuthorized: false,
    });
  } catch {
    return refuse("assessment_failed");
  }
}
