// Support bundle: a user-reviewed, local-only diagnostics summary.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// support module (2026-12-23, reported 7,512 B sha256
// f983ad35..., ok30; exact paste not received HAL-side, so this
// implements the reported intent, not verbatim bytes — precedent
// PR #34/#37/#53).
//
// Rules: a bundle is built locally for the user to read and
// choose to share; building one sends nothing, and this module
// has no sending path at all. Contents are allowlist-only:
// app/platform tokens, account tier, a few boolean/enum settings,
// telemetry consent state, and up to 10 already-validated crash
// reports. No environment dump, cwd, hostname, username, repo
// name or path, file contents, prompts, code, emails, or keys —
// unknown input fields are dropped, invalid known fields are
// dropped, and junk or throwing getters fail the whole build
// closed (null). The rendered text says plainly that nothing was
// sent and to review before sharing. Policy enforcement only,
// not legal clearance; no licence assumed or granted, ship
// stays NO-GO.

import { redactString } from "./log-redaction.mjs";
import { resolveTelemetryConsent } from "./telemetry-consent.mjs";
import { validateCrashReport } from "./crash-report.mjs";

export const SUPPORT_BUNDLE_KIND = "busker-support-bundle";
export const SUPPORT_BUNDLE_VERSION = 1;
export const MAX_BUNDLE_ERRORS = 10;
export const MAX_BUNDLE_BYTES = 32768;

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/;
const TIERS = new Set(["guest", "free", "plus", "byok", "unknown"]);
const CONSENT_STATES = new Set(["granted", "denied", "unknown", "invalid"]);

// Boolean settings and enum settings a support reader may see.
// Everything else in a settings object is dropped.
const SETTING_BOOLEANS = Object.freeze([
  "ads_enabled", "kill_switch_paused", "signups_enabled",
  "promo_enabled", "pool_enabled",
]);
const SETTING_ENUMS = Object.freeze({
  provider_route: new Set(["byok", "promo", "paid", "none", "unknown"]),
  ad_mode: new Set(["house", "sponsor", "off", "unknown"]),
});
export const SUPPORT_SETTING_KEYS = Object.freeze([
  ...SETTING_BOOLEANS,
  ...Object.keys(SETTING_ENUMS),
]);

const BUNDLE_KEYS = new Set([
  "kind", "bundle_version", "app", "tier", "settings",
  "telemetry_consent", "errors", "generated_at",
]);
const APP_KEYS = Object.freeze(["version", "platform", "arch", "node_major"]);
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

// Shape alone accepts 9999-99-99T99:99:99Z; require a real calendar
// instant that round-trips through Date unchanged.
function isRealIsoTime(value) {
  if (typeof value !== "string" || !ISO_TIME.test(value)) return false;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return false;
  const [datePart, timePart] = value.split("T");
  const [y, mo, d] = datePart.split("-").map(Number);
  const [h, mi, sec] = timePart.replace(/Z$/, "").split(":").map((x) => Math.floor(Number(x)));
  return (
    parsed.getUTCFullYear() === y && parsed.getUTCMonth() + 1 === mo &&
    parsed.getUTCDate() === d && parsed.getUTCHours() === h &&
    parsed.getUTCMinutes() === mi && parsed.getUTCSeconds() === sec
  );
}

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

function buildApp(app) {
  if (app === undefined || app === null) return {};
  if (!isPlainishObject(app)) return null;
  const out = {};
  for (const key of ["version", "platform", "arch"]) {
    const got = safeGet(app, key);
    if (!got.ok) return null;
    if (got.value === undefined) continue;
    if (typeof got.value === "string" && TOKEN.test(got.value)) {
      out[key] = got.value;
    }
  }
  const node = safeGet(app, "node_major");
  if (!node.ok) return null;
  if (
    node.value !== undefined &&
    Number.isSafeInteger(node.value) &&
    node.value >= 0 &&
    node.value <= 999
  ) {
    out.node_major = node.value;
  }
  return out;
}

function buildSettings(settings) {
  if (settings === undefined || settings === null) return {};
  if (!isPlainishObject(settings)) return null;
  const out = {};
  for (const key of SETTING_BOOLEANS) {
    const got = safeGet(settings, key);
    if (!got.ok) return null;
    if (typeof got.value === "boolean") out[key] = got.value;
  }
  for (const [key, allowed] of Object.entries(SETTING_ENUMS)) {
    const got = safeGet(settings, key);
    if (!got.ok) return null;
    if (typeof got.value === "string" && allowed.has(got.value)) {
      out[key] = got.value;
    }
  }
  return out;
}

function buildErrors(errors) {
  if (errors === undefined || errors === null) return [];
  if (!Array.isArray(errors)) return null;
  const out = [];
  for (const entry of errors) {
    if (out.length >= MAX_BUNDLE_ERRORS) break;
    // Only reports that pass exact-shape validation ride along;
    // anything else is dropped, never repaired into the bundle.
    // Copy + freeze: the bundle must not change after validation
    // because the caller mutated a report it still holds.
    if (validateCrashReport(entry).ok) {
      out.push(Object.freeze({
        ...entry,
        context: Object.freeze({ ...(entry.context ?? {}) }),
      }));
    }
  }
  return out;
}

// Build a bundle, or null when the input cannot be trusted.
// Consent input is resolved to its state only — the raw consent
// sources (env/config/stored) never enter the bundle.
export function buildSupportBundle(input) {
  if (!isPlainishObject(input)) return null;
  const appGot = safeGet(input, "app");
  const tierGot = safeGet(input, "tier");
  const settingsGot = safeGet(input, "settings");
  const consentGot = safeGet(input, "consent");
  const errorsGot = safeGet(input, "errors");
  const generatedGot = safeGet(input, "generatedAt");
  if (
    !appGot.ok || !tierGot.ok || !settingsGot.ok || !consentGot.ok ||
    !errorsGot.ok || !generatedGot.ok
  ) {
    return null;
  }

  const app = buildApp(appGot.value);
  const settings = buildSettings(settingsGot.value);
  const errors = buildErrors(errorsGot.value);
  if (app === null || settings === null || errors === null) return null;

  const tier =
    typeof tierGot.value === "string" && TIERS.has(tierGot.value)
      ? tierGot.value
      : "unknown";
  const consentState = resolveTelemetryConsent(consentGot.value).state;

  const bundle = {
    kind: SUPPORT_BUNDLE_KIND,
    bundle_version: SUPPORT_BUNDLE_VERSION,
    app,
    tier,
    settings,
    telemetry_consent: CONSENT_STATES.has(consentState)
      ? consentState
      : "invalid",
    errors,
  };
  if (generatedGot.value !== undefined) {
    if (
      !isRealIsoTime(generatedGot.value)
    ) {
      return null;
    }
    bundle.generated_at = generatedGot.value;
  }
  if (!validateSupportBundle(bundle).ok) return null;
  bundle.errors = Object.freeze(bundle.errors);
  bundle.app = Object.freeze(bundle.app);
  bundle.settings = Object.freeze(bundle.settings);
  return Object.freeze(bundle);
}

// Exact-shape validation, including a final scan of the
// serialised bundle: if a secret, email, or absolute path somehow
// survived projection, the bundle fails closed instead of
// shipping it to a support reader.
export function validateSupportBundle(bundle) {
  try {
    return validateSupportBundleInner(bundle);
  } catch {
    // Throwing getters / proxies fail closed, never throw the
    // caller's junk back at it (header promise).
    return { ok: false, failures: ["bundle: unreadable"] };
  }
}

function validateSupportBundleInner(bundle) {
  const failures = [];
  if (!isPlainishObject(bundle)) {
    return { ok: false, failures: ["bundle: not an object"] };
  }
  for (const key of Object.keys(bundle)) {
    if (!BUNDLE_KEYS.has(key)) failures.push(`bundle: unknown key ${key}`);
  }
  if (bundle.kind !== SUPPORT_BUNDLE_KIND) failures.push("kind: mismatch");
  if (bundle.bundle_version !== SUPPORT_BUNDLE_VERSION) {
    failures.push("bundle_version: mismatch");
  }
  if (!isPlainishObject(bundle.app)) {
    failures.push("app: not an object");
  } else {
    const rebuilt = buildApp(bundle.app);
    if (
      rebuilt === null ||
      Object.keys(bundle.app).some((k) => !APP_KEYS.includes(k)) ||
      Object.keys(bundle.app).length !== Object.keys(rebuilt).length ||
      Object.entries(rebuilt).some(([k, v]) => bundle.app[k] !== v)
    ) {
      failures.push("app: not allowlisted");
    }
  }
  if (typeof bundle.tier !== "string" || !TIERS.has(bundle.tier)) {
    failures.push("tier: invalid");
  }
  if (!isPlainishObject(bundle.settings)) {
    failures.push("settings: not an object");
  } else {
    const rebuilt = buildSettings(bundle.settings);
    if (
      rebuilt === null ||
      Object.keys(bundle.settings).length !== Object.keys(rebuilt).length ||
      Object.entries(rebuilt).some(([k, v]) => bundle.settings[k] !== v)
    ) {
      failures.push("settings: not allowlisted");
    }
  }
  if (!CONSENT_STATES.has(bundle.telemetry_consent)) {
    failures.push("telemetry_consent: invalid");
  }
  if (!Array.isArray(bundle.errors) || bundle.errors.length > MAX_BUNDLE_ERRORS) {
    failures.push("errors: invalid");
  } else if (bundle.errors.some((entry) => !validateCrashReport(entry).ok)) {
    failures.push("errors: invalid report");
  }
  if (
    bundle.generated_at !== undefined &&
    !isRealIsoTime(bundle.generated_at)
  ) {
    failures.push("generated_at: invalid");
  }
  if (failures.length === 0) {
    let serialised;
    try {
      serialised = JSON.stringify(bundle);
    } catch {
      serialised = null;
    }
    if (serialised === null || serialised.length > MAX_BUNDLE_BYTES) {
      failures.push("bundle: oversize");
    } else if (
      redactString(serialised) !== serialised ||
      /(?:^|[\s"'(=:])\/(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]*/.test(serialised) ||
      /[A-Za-z]:\\/.test(serialised)
    ) {
      failures.push("bundle: secret or path survived");
    }
  }
  return { ok: failures.length === 0, failures };
}

// Human-readable rendering for the user to review and paste.
// Returns null for an invalid bundle rather than rendering
// something unvalidated.
export function renderSupportBundleText(bundle) {
  if (!validateSupportBundle(bundle).ok) return null;
  const lines = [
    "Busker support bundle (built locally; nothing was sent).",
    "Review before sharing: it should contain no code, prompts,",
    "file contents, paths, emails, or keys.",
    "",
    `version: ${bundle.app.version ?? "unknown"}`,
    `platform: ${bundle.app.platform ?? "unknown"} ${bundle.app.arch ?? ""}`.trimEnd(),
    `node_major: ${bundle.app.node_major ?? "unknown"}`,
    `tier: ${bundle.tier}`,
    `telemetry_consent: ${bundle.telemetry_consent}`,
  ];
  for (const key of SUPPORT_SETTING_KEYS) {
    if (bundle.settings[key] !== undefined) {
      lines.push(`${key}: ${bundle.settings[key]}`);
    }
  }
  if (bundle.generated_at) lines.push(`generated_at: ${bundle.generated_at}`);
  lines.push("", `recent errors: ${bundle.errors.length}`);
  for (const entry of bundle.errors) {
    lines.push(
      `- ${entry.error_name} [${entry.fingerprint}] ${entry.message}`,
    );
  }
  return lines.join("\n");
}
