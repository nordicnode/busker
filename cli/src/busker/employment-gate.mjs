// Employment gate: classification by facts, never by label.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// employment module (2026-12-23, reported 14,722 B, ok42; exact
// paste not received HAL-side, so this implements the reported
// intent, not verbatim bytes — precedent PR #34/#37/#53).
//
// Busker has no employees or contractors and this gate hires
// nobody. It is the contract any future engagement must pass
// before a human reviews it: worker status follows the actual
// working facts (control, exclusivity, integration, economic
// dependence), so calling someone a contractor while treating
// them as an employee fails closed as misclassification risk.
// Pay must meet a stated jurisdiction wage floor in integer
// minor units, no fee may be charged to the worker, identity
// documents are never held or copied here (attestation booleans
// only, no dates of birth, no document numbers, no names), and
// tax-withholding responsibility must be named. Policy
// enforcement only, not legal clearance; engageAuthorized is
// always false and ship NO-GO is unchanged.

export const ENGAGEMENT_KINDS = Object.freeze(["employee", "contractor"]);
export const MAX_HOURS_PER_WEEK = 60;

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/;
const JURISDICTION = /^[A-Z]{2}(-[A-Z0-9]{1,3})?$/;
const KEYS = new Set([
  "kind", "jurisdiction", "writtenAgreement", "ageAttested18Plus",
  "rightToWorkChecked", "identityDocumentsHeld", "workerFeeMinor",
  "payRateMinorPerHour", "wageFloorMinorPerHour", "hoursPerWeek",
  "taxWithholdingBy", "ipAssignmentScoped", "confidentialityScoped",
  "noncompete", "noticeDays",
  // Working-facts factors, booleans only.
  "controlsSchedule", "controlsToolsAndMethods", "exclusive",
  "integratedInTeam", "economicallyDependent", "canSubstitute",
  "multipleClients", "bearsProfitLossRisk",
]);

const refuse = (reason) => Object.freeze({
  ok: false, reason, readyForReview: false, engageAuthorized: false,
});

function isMinorUnits(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * Employee-like fact count. Substitution rights, multiple
 * clients, and profit/loss risk point the other way and are
 * counted separately by the caller.
 */
export function employeeLikeFacts(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return null;
    }
    const facts = [
      "controlsSchedule", "controlsToolsAndMethods", "exclusive",
      "integratedInTeam", "economicallyDependent",
    ];
    let count = 0;
    for (const fact of facts) {
      if (input[fact] !== true && input[fact] !== false) return null;
      if (input[fact] === true) count += 1;
    }
    return count;
  } catch {
    return null;
  }
}

/**
 * Verdict for a proposed engagement. Ready-for-review only;
 * engaging anyone remains a human (Mikey) decision with real
 * legal advice, and spending on wages needs received revenue
 * under zero-loss, which this gate does not assess or grant.
 */
export function evaluateEngagement(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return refuse("engagement_junk");
    }
    for (const key of Object.keys(input)) {
      if (!KEYS.has(key)) return refuse("engagement_unknown_field");
    }
    const i = {};
    for (const key of KEYS) i[key] = input[key];

    if (!ENGAGEMENT_KINDS.includes(i.kind)) {
      return refuse("engagement_kind_unknown");
    }
    if (typeof i.jurisdiction !== "string"
      || !JURISDICTION.test(i.jurisdiction)) {
      return refuse("engagement_jurisdiction_missing");
    }
    if (i.writtenAgreement !== true) {
      return refuse("engagement_no_written_agreement");
    }
    if (i.ageAttested18Plus !== true) {
      return refuse("engagement_age_not_attested");
    }
    if (i.rightToWorkChecked !== true) {
      return refuse("engagement_right_to_work_unchecked");
    }
    if (i.identityDocumentsHeld !== false) {
      return refuse("engagement_identity_documents_held");
    }
    if (!isMinorUnits(i.workerFeeMinor) || i.workerFeeMinor !== 0) {
      return refuse("engagement_worker_fee");
    }
    if (!isMinorUnits(i.payRateMinorPerHour)
      || !isMinorUnits(i.wageFloorMinorPerHour)
      || i.wageFloorMinorPerHour === 0) {
      return refuse("engagement_pay_junk");
    }
    if (i.payRateMinorPerHour < i.wageFloorMinorPerHour) {
      return refuse("engagement_below_wage_floor");
    }
    if (!Number.isSafeInteger(i.hoursPerWeek)
      || i.hoursPerWeek < 1 || i.hoursPerWeek > MAX_HOURS_PER_WEEK) {
      return refuse("engagement_hours_junk");
    }
    if (typeof i.taxWithholdingBy !== "string"
      || !TOKEN.test(i.taxWithholdingBy)) {
      return refuse("engagement_tax_responsibility_unnamed");
    }
    if (i.kind === "employee" && i.taxWithholdingBy !== "busker") {
      return refuse("engagement_employee_tax_not_withheld");
    }
    if (i.ipAssignmentScoped !== true
      || i.confidentialityScoped !== true) {
      return refuse("engagement_ip_or_confidentiality_unscoped");
    }
    if (i.noncompete !== false) {
      return refuse("engagement_noncompete_refused");
    }
    if (!Number.isSafeInteger(i.noticeDays)
      || i.noticeDays < 0 || i.noticeDays > 365) {
      return refuse("engagement_notice_junk");
    }

    const like = employeeLikeFacts(i);
    if (like === null) return refuse("engagement_facts_junk");
    for (const fact of ["canSubstitute", "multipleClients",
      "bearsProfitLossRisk"]) {
      if (i[fact] !== true && i[fact] !== false) {
        return refuse("engagement_facts_junk");
      }
    }
    const independent = [i.canSubstitute, i.multipleClients,
      i.bearsProfitLossRisk].filter(Boolean).length;

    if (i.kind === "contractor") {
      // Label never beats facts: majority employee-like control
      // with no real independence is misclassification risk.
      if (like >= 3 || (like >= 2 && independent === 0)) {
        return refuse("engagement_misclassification_risk");
      }
      if (independent === 0) {
        return refuse("engagement_contractor_not_independent");
      }
    }

    return Object.freeze({
      ok: true,
      reason: "ready_for_review",
      kind: i.kind,
      employeeLikeFacts: like,
      independentFacts: independent,
      readyForReview: true,
      engageAuthorized: false,
    });
  } catch {
    return refuse("engagement_junk");
  }
}
