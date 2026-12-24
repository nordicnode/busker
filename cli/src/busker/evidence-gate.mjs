// Evidence gate: preserved, hashed, chained — or it is not evidence.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// evidence module (2026-12-23, reported 19,386 B sha256
// 33a490ea..., ok73; exact paste not received HAL-side, so this
// implements the reported intent, not verbatim bytes —
// precedent PR #34/#37/#53). No evidence register exists on
// main; claims-surface.mjs only checks that registered claims
// cite evidence, it does not validate the evidence itself.
//
// Rules: an item is ready for review only with a sane id, a
// known kind, a sha256 digest, a named source and custodian
// role, a capture time not in the future, the original
// preserved unaltered, and a monotonic chain of custody whose
// last entry is the current custodian. Personal data needs a
// stated lawful basis and a redaction state; never-collect
// content (prompts, code, paths, secrets) is refused by field
// name, unread. Legal hold blocks any disposal verdict.
// Disclosure/publication is never authorized here. Pure:
// stores nothing, sends nothing, echoes no content. Policy
// enforcement only, not legal clearance; ship NO-GO.

export const EVIDENCE_KINDS = Object.freeze([
  "screenshot", "log_excerpt", "document", "record_export",
  "correspondence", "measurement", "other",
]);
export const EVIDENCE_REDACTION_STATES = Object.freeze([
  "none_needed", "redacted", "pending",
]);
export const MAX_EVIDENCE_RETENTION_DAYS = 2555; // 7 years ceiling

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const NEVER_COLLECT = Object.freeze([
  "prompt", "code", "path", "repo", "secret", "token",
  "password", "email", "content", "body",
]);
const DAY_MS = 86_400_000;

const refuse = (reason) => Object.freeze({
  ok: false, reason, disclosureAuthorized: false,
  disposalAuthorized: false,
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
 * Assess one evidence item. `nowMs` is host-injected so the
 * verdict is deterministic. Reasons only; nothing echoed.
 */
export function assessEvidenceItem(input, nowMs) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return refuse("not_an_object");
    }
    if (!Number.isSafeInteger(nowMs) || nowMs <= 0) {
      return refuse("now_invalid");
    }
    for (const field of NEVER_COLLECT) {
      if (field in input) return refuse("never_collect_field");
    }
    const i = snapshot(input, [
      "id", "kind", "sha256", "source", "custodianRole",
      "capturedAt", "originalPreserved", "altered", "chain",
      "containsPersonalData", "lawfulBasis", "redactionState",
      "legalHold", "retentionDays",
    ]);
    if (typeof i.id !== "string" || !ID.test(i.id)) {
      return refuse("id_invalid");
    }
    if (!EVIDENCE_KINDS.includes(i.kind)) return refuse("kind_invalid");
    if (typeof i.sha256 !== "string" || !DIGEST.test(i.sha256)) {
      return refuse("digest_invalid");
    }
    if (typeof i.source !== "string" || !ID.test(i.source)) {
      return refuse("source_invalid");
    }
    if (typeof i.custodianRole !== "string" || !ID.test(i.custodianRole)) {
      return refuse("custodian_invalid");
    }
    const capturedMs = parseTime(i.capturedAt);
    if (capturedMs === null || capturedMs > nowMs) {
      return refuse("captured_at_invalid");
    }
    if (i.originalPreserved !== true) return refuse("original_not_preserved");
    if (i.altered !== false) return refuse("altered_refused");
    if (!Array.isArray(i.chain) || i.chain.length === 0 ||
        i.chain.length > 100) {
      return refuse("chain_invalid");
    }
    let previousMs = capturedMs;
    let lastCustodian = null;
    for (const entry of i.chain) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return refuse("chain_entry_invalid");
      }
      const e = snapshot(entry, ["custodianRole", "at", "action"]);
      if (typeof e.custodianRole !== "string" ||
          !ID.test(e.custodianRole)) {
        return refuse("chain_custodian_invalid");
      }
      if (!["captured", "transferred", "reviewed", "copied"]
        .includes(e.action)) {
        return refuse("chain_action_invalid");
      }
      const atMs = parseTime(e.at);
      if (atMs === null || atMs < previousMs || atMs > nowMs) {
        return refuse("chain_time_invalid");
      }
      previousMs = atMs;
      lastCustodian = e.custodianRole;
    }
    if (lastCustodian !== i.custodianRole) {
      return refuse("chain_custodian_mismatch");
    }
    if (typeof i.containsPersonalData !== "boolean") {
      return refuse("personal_data_flag_invalid");
    }
    if (!EVIDENCE_REDACTION_STATES.includes(i.redactionState)) {
      return refuse("redaction_state_invalid");
    }
    if (i.containsPersonalData) {
      if (typeof i.lawfulBasis !== "string" || !ID.test(i.lawfulBasis)) {
        return refuse("lawful_basis_missing");
      }
      if (i.redactionState === "none_needed") {
        return refuse("redaction_state_inconsistent");
      }
    }
    if (typeof i.legalHold !== "boolean") {
      return refuse("legal_hold_flag_invalid");
    }
    if (!Number.isSafeInteger(i.retentionDays) ||
        i.retentionDays < 1 ||
        i.retentionDays > MAX_EVIDENCE_RETENTION_DAYS) {
      return refuse("retention_invalid");
    }
    const expiresMs = capturedMs + i.retentionDays * DAY_MS;
    return Object.freeze({
      ok: true,
      id: i.id,
      kind: i.kind,
      legalHold: i.legalHold,
      retentionExpired: !i.legalHold && nowMs > expiresMs,
      // Even an expired, unheld item needs a human disposal
      // decision; this gate never authorizes deletion.
      disclosureAuthorized: false,
      disposalAuthorized: false,
    });
  } catch {
    return refuse("assessment_failed");
  }
}
