// Incident declaration gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported incident 10,329 B ok42 — the exact
// paste never arrived HAL-side, so this is a repo-native
// selective landing, not verbatim).
//
// One fail-closed decision point for security/privacy/spend
// incidents: classify from closed signals, compute notification
// planning deadlines from the awareness time, and emit the
// containment checklist. It sends nothing, publishes nothing
// and authorises no statement: send_authorized and
// publish_authorized are always false, and any external
// notification stays a human (Mikey) decision. Deadlines are
// planning clocks (72-hour regulator clock, 24-hour internal
// escalation), not legal advice or clearance.
//
// Aggregate counts only. Content, code, prompts, identities
// and secrets are forbidden keys: their presence rejects the
// whole record rather than being read or echoed. Junk or
// throwing getters escalate as unknown, never read as
// "not an incident".

export const INCIDENT_CATEGORIES = Object.freeze([
  "credential_leak",
  "personal_data_breach",
  "ad_privacy_leak",
  "pool_overspend",
  "provider_compromise",
  "kill_switch_failure",
  "other_security",
]);

// Categories that always declare, whatever the count.
const ALWAYS_DECLARE = new Set([
  "credential_leak",
  "personal_data_breach",
  "ad_privacy_leak",
  "provider_compromise",
  "kill_switch_failure",
]);

const FORBIDDEN_KEYS = new Set([
  "code", "prompt", "content", "secret", "token", "key",
  "email", "identity", "user_id", "username", "path", "repo",
  "headline", "destination",
]);

const ALLOWED_KEYS = new Set([
  "category", "aware_at_ms", "now_ms", "affected_users",
  "spend_at_risk_cents", "contained", "secrets_rotated",
  "evidence_preserved",
]);

export const REGULATOR_CLOCK_MS = 72 * 60 * 60 * 1000;
export const ESCALATION_CLOCK_MS = 24 * 60 * 60 * 1000;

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

function nonNegInt(v) {
  return Number.isSafeInteger(v) && v >= 0 ? v : null;
}

function decision(fields) {
  return Object.freeze({
    send_authorized: false,
    publish_authorized: false,
    ...fields,
    actions: Object.freeze(fields.actions ?? []),
  });
}

// Decide one incident record. Returns a frozen decision:
// { declared, severity, reason, regulator_deadline_ms,
//   escalation_deadline_ms, overdue, actions,
//   send_authorized:false, publish_authorized:false }
// Unknown/junk input declares at high severity: an unreadable
// incident report is treated as an incident, not dismissed.
export function incidentDecision(input = {}) {
  const rec = snapshot(input);
  if (!rec) {
    return decision({
      declared: true, severity: "high", reason: "unreadable_record",
      regulator_deadline_ms: null, escalation_deadline_ms: null,
      overdue: false,
      actions: ["escalate_to_owner", "preserve_evidence"],
    });
  }
  const category = INCIDENT_CATEGORIES.includes(rec.category)
    ? rec.category : null;
  const aware = nonNegInt(rec.aware_at_ms);
  const now = nonNegInt(rec.now_ms);
  const affected = rec.affected_users === undefined
    ? 0 : nonNegInt(rec.affected_users);
  const spend = rec.spend_at_risk_cents === undefined
    ? 0 : nonNegInt(rec.spend_at_risk_cents);
  if (!category || aware === null || now === null ||
      affected === null || spend === null || now < aware) {
    return decision({
      declared: true, severity: "high", reason: "invalid_record",
      regulator_deadline_ms: null, escalation_deadline_ms: null,
      overdue: false,
      actions: ["escalate_to_owner", "preserve_evidence"],
    });
  }

  const declared = ALWAYS_DECLARE.has(category) ||
    affected > 0 || spend > 0;
  if (!declared) {
    return decision({
      declared: false, severity: "none", reason: "no_impact",
      regulator_deadline_ms: null, escalation_deadline_ms: null,
      overdue: false, actions: ["log_only"],
    });
  }

  const severity = category === "credential_leak" ||
      category === "personal_data_breach" || affected >= 1000 ||
      spend >= 10000
    ? "critical"
    : affected >= 100 || spend >= 1000 ? "high" : "medium";

  const actions = ["escalate_to_owner", "preserve_evidence"];
  if (rec.contained !== true) actions.push("contain");
  if ((category === "credential_leak" ||
       category === "provider_compromise") &&
      rec.secrets_rotated !== true) actions.push("rotate_secrets");
  if (category === "pool_overspend" ||
      category === "kill_switch_failure" ||
      category === "ad_privacy_leak") {
    actions.push("pause_kill_switch");
  }
  if (rec.evidence_preserved !== true &&
      !actions.includes("preserve_evidence")) {
    actions.push("preserve_evidence");
  }
  actions.push("prepare_regulator_notice", "prepare_user_notice");

  const regulator = aware + REGULATOR_CLOCK_MS;
  return decision({
    declared: true,
    severity,
    reason: category,
    regulator_deadline_ms: regulator,
    escalation_deadline_ms: aware + ESCALATION_CLOCK_MS,
    overdue: now > regulator,
    actions,
  });
}
