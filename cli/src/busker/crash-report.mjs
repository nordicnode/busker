// Crash reports: local, redacted, consent-gated, never auto-sent.
//
// Selective repo-native landing of nordicnode008@gmail.com's crash
// module (2026-12-23, reported 9,689 B sha256 c3c0606f..., ok34;
// exact paste not received HAL-side, so this implements the
// reported intent, not verbatim bytes — precedent PR #34/#37/#53).
//
// Rules: a crash report carries an error class, a redacted and
// truncated message, coarse context tokens, and a grouping
// fingerprint. It never carries a stack trace (paths and embedded
// request data ride along in stacks), file contents, prompts,
// code, repo identity, hostname, username, cwd, or environment.
// Absolute paths and control characters are stripped from the
// message on top of log-redaction's secret/email stripping.
// Building is fail-closed: junk input or a throwing getter yields
// null, never a partial report. Sending requires explicit
// telemetry consent (default-off, opt-out wins) AND a valid
// report AND a caller-supplied sender; with no sender nothing
// leaves the machine. Policy enforcement only, not legal
// clearance; no licence assumed or granted, ship stays NO-GO.

import { createHash } from "node:crypto";
import { redactString, REDACTED } from "./log-redaction.mjs";
import { telemetryAllowed } from "./telemetry-consent.mjs";

export const CRASH_REPORT_KIND = "busker-crash-report";
export const CRASH_REPORT_VERSION = 1;
export const MAX_CRASH_MESSAGE = 500;

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/;
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const FINGERPRINT = /^[0-9a-f]{16}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

// Coarse context only: short tokens and bounded integers, the
// same shape the telemetry allowlist accepts. Anything else a
// caller passes is dropped, never copied through.
const CONTEXT_TOKENS = Object.freeze([
  "component", "operation", "version", "platform", "arch", "tier",
  "engine",
]);
const CONTEXT_COUNTS = Object.freeze({
  exit_code: 255,
  duration_ms: 86400000,
  node_major: 999,
});
export const CRASH_CONTEXT_KEYS = Object.freeze([
  ...CONTEXT_TOKENS,
  ...Object.keys(CONTEXT_COUNTS),
]);

const REPORT_KEYS = new Set([
  "kind", "report_version", "error_name", "message", "fingerprint",
  "context", "occurred_at",
]);

function isPlainishObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeGet(object, key) {
  try {
    return { ok: true, value: object[key] };
  } catch {
    return { ok: false, value: undefined };
  }
}

// Strip what log-redaction does not: absolute paths (unix and
// windows, which embed usernames and repo layout), control
// characters, and terminal escapes.
export function sanitiseCrashMessage(value) {
  if (typeof value !== "string") return null;
  let out = redactString(value);
  out = out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, " ");
  out = out.replace(/[A-Za-z]:\\(?:[^\s\\]+\\)*[^\s\\]*/g, "[path]");
  out = out.replace(
    /(?:^|[\s("'`=:])\/(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]*/g,
    (match) => `${match.startsWith("/") ? "" : match[0]}[path]`,
  );
  out = out.replace(/[\x00-\x1f\x7f]+/g, " ");
  out = out.replace(/\s+/g, " ").trim();
  if (out.length > MAX_CRASH_MESSAGE) {
    out = `${out.slice(0, MAX_CRASH_MESSAGE - 1)}…`;
  }
  return out;
}

function fingerprintFor(errorName, message) {
  // Grouping only: digits normalised so ids/ports/counts in the
  // message do not split one bug into many fingerprints.
  const normalised = message.replace(/\d+/g, "#");
  return createHash("sha256")
    .update(`${errorName}\n${normalised}`)
    .digest("hex")
    .slice(0, 16);
}

function buildContext(context) {
  if (context === undefined || context === null) return {};
  if (!isPlainishObject(context)) return null;
  const out = {};
  for (const key of CONTEXT_TOKENS) {
    const got = safeGet(context, key);
    if (!got.ok) return null;
    if (got.value === undefined) continue;
    if (typeof got.value === "string" && TOKEN.test(got.value)) {
      out[key] = got.value;
    }
    // Invalid known fields are dropped, not copied or guessed.
  }
  for (const [key, max] of Object.entries(CONTEXT_COUNTS)) {
    const got = safeGet(context, key);
    if (!got.ok) return null;
    if (got.value === undefined) continue;
    if (
      Number.isSafeInteger(got.value) &&
      got.value >= 0 &&
      got.value <= max
    ) {
      out[key] = got.value;
    }
  }
  return out;
}

// Build a report, or null when the input cannot be trusted.
// Accepts an Error or a plain { name, message } pair; anything
// else (including a bare string, which could be content) fails.
export function buildCrashReport(input) {
  if (!isPlainishObject(input)) return null;
  const errorGot = safeGet(input, "error");
  const contextGot = safeGet(input, "context");
  const occurredGot = safeGet(input, "occurredAt");
  if (!errorGot.ok || !contextGot.ok || !occurredGot.ok) return null;

  const error = errorGot.value;
  if (!isPlainishObject(error) && !(error instanceof Error)) return null;
  const nameGot = safeGet(error, "name");
  const messageGot = safeGet(error, "message");
  if (!nameGot.ok || !messageGot.ok) return null;
  if (typeof nameGot.value !== "string" || !ERROR_NAME.test(nameGot.value)) {
    return null;
  }
  const message = sanitiseCrashMessage(messageGot.value);
  if (message === null || message === "") return null;

  const context = buildContext(contextGot.value);
  if (context === null) return null;

  const report = {
    kind: CRASH_REPORT_KIND,
    report_version: CRASH_REPORT_VERSION,
    error_name: nameGot.value,
    message,
    fingerprint: fingerprintFor(nameGot.value, message),
    context,
  };
  if (occurredGot.value !== undefined) {
    if (
      typeof occurredGot.value !== "string" ||
      !ISO_TIME.test(occurredGot.value)
    ) {
      return null;
    }
    report.occurred_at = occurredGot.value;
  }
  return Object.freeze(report);
}

// Exact-shape validation for a report about to be stored, bundled,
// or sent. Unknown keys, content-bearing keys, surviving secrets
// or paths, and oversize messages all fail closed.
export function validateCrashReport(report) {
  const failures = [];
  if (!isPlainishObject(report)) {
    return { ok: false, failures: ["report: not an object"] };
  }
  for (const key of Object.keys(report)) {
    if (!REPORT_KEYS.has(key)) failures.push(`report: unknown key ${key}`);
  }
  if (report.kind !== CRASH_REPORT_KIND) failures.push("kind: mismatch");
  if (report.report_version !== CRASH_REPORT_VERSION) {
    failures.push("report_version: mismatch");
  }
  if (typeof report.error_name !== "string" || !ERROR_NAME.test(report.error_name)) {
    failures.push("error_name: invalid");
  }
  if (
    typeof report.message !== "string" ||
    report.message === "" ||
    report.message.length > MAX_CRASH_MESSAGE ||
    sanitiseCrashMessage(report.message) !== report.message
  ) {
    failures.push("message: not sanitised");
  }
  if (
    typeof report.fingerprint !== "string" ||
    !FINGERPRINT.test(report.fingerprint) ||
    (typeof report.error_name === "string" &&
      typeof report.message === "string" &&
      report.fingerprint !== fingerprintFor(report.error_name, report.message))
  ) {
    failures.push("fingerprint: mismatch");
  }
  if (!isPlainishObject(report.context)) {
    failures.push("context: not an object");
  } else {
    const rebuilt = buildContext(report.context);
    if (
      rebuilt === null ||
      Object.keys(report.context).length !== Object.keys(rebuilt).length ||
      Object.entries(rebuilt).some(([k, v]) => report.context[k] !== v)
    ) {
      failures.push("context: not allowlisted");
    }
  }
  if (
    report.occurred_at !== undefined &&
    (typeof report.occurred_at !== "string" || !ISO_TIME.test(report.occurred_at))
  ) {
    failures.push("occurred_at: invalid");
  }
  return { ok: failures.length === 0, failures };
}

// The only sending path. Consent is re-resolved on every report
// (a function may supply fresh consent input), the report must
// validate, and a sender must have been supplied by the caller.
// Every failure is a quiet { sent: false } — a crash handler must
// never crash, and must never send on doubt.
export function createCrashReporter({ consent, send } = {}) {
  return Object.freeze({
    report(input) {
      try {
        const report = buildCrashReport(input);
        if (report === null) return { sent: false, reason: "invalid_report" };
        if (!validateCrashReport(report).ok) {
          return { sent: false, reason: "invalid_report" };
        }
        const consentInput = typeof consent === "function" ? consent() : consent;
        if (!telemetryAllowed(consentInput)) {
          return { sent: false, reason: "no_consent", report };
        }
        if (typeof send !== "function") {
          return { sent: false, reason: "no_sender", report };
        }
        send(report);
        return { sent: true, reason: "sent", report };
      } catch {
        return { sent: false, reason: "reporter_error" };
      }
    },
  });
}

export { REDACTED };
