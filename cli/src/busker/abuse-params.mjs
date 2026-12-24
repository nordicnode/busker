// Abuse-params status surface for `busker doctor` / `busker usage`.
//
// The backend's GET /v1/config carries `abuse_params` (PR #224):
// names + reasons only for the HAL-SET ABUSE_* limits, values
// never echoed, no defaults invented, anything missing/garbled is
// params_unset and paid Free/Guest admission denies. This module
// renders that status for the CLI without ever showing a value:
// the server payload is re-validated against closed allowlists
// (param names, reasons, cross-field codes, exact key set,
// internal consistency) and anything junk, forged, inconsistent
// or value-bearing renders "unknown" instead of being trusted.
// /v1/config is a public aggregate surface, so no session token
// is sent. The fetch is time-bounded and best-effort: doctor and
// usage must never hang or fail because config is unreachable.
import { validateApiBase } from "./env-config-ad.mjs";

export const ABUSE_PARAMS_FETCH_TIMEOUT_MS = 2_000;

// Mirror of backend ABUSE_PARAM_NAMES (backend/src/abuse/
// rate-limit.ts). Closed list: a name outside it is never printed.
export const ABUSE_PARAM_NAMES = [
  "ABUSE_DEVICE_REQ_PER_MIN",
  "ABUSE_ACCOUNT_REQ_PER_MIN",
  "ABUSE_NETWORK_LAYER_ENABLED",
  "ABUSE_NETWORK_REQ_PER_MIN",
  "ABUSE_DEVICE_CONCURRENCY",
  "ABUSE_ACCOUNT_CONCURRENCY",
  "ABUSE_ACCOUNT_DAILY_COST_MICROS",
  "ABUSE_COHORT_PROBATIONARY_DAILY_MICROS",
  "ABUSE_COHORT_ESTABLISHED_DAILY_MICROS",
  "ABUSE_COHORT_RESTRICTED_DAILY_MICROS",
  "ABUSE_TIGHTEN_BPS_THROTTLED",
  "ABUSE_TIGHTEN_BPS_DEGRADED",
  "ABUSE_WATCH_BPS",
  "ABUSE_LEASE_TTL_MS",
];
const NAME_SET = new Set(ABUSE_PARAM_NAMES);
const REASON_SET = new Set([
  "not_boolean",
  "not_a_string",
  "not_canonical_integer",
  "out_of_range",
]);
const CROSS_SET = new Set([
  "cohort_daily_sum_above_hard_cap",
  "tighten_bps_degraded_above_throttled",
]);
const STATUS_KEYS = new Set([
  "configured",
  "valid",
  "params_unset",
  "network_layer_enabled",
  "missing",
  "invalid",
  "cross_field_invalid",
  "defaults_invented",
  "admission_when_invalid",
]);

const isPlainObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

// Safe own-key read: throwing getters read as absent, never crash.
function read(obj, key) {
  try {
    return obj[key];
  } catch {
    return undefined;
  }
}
function ownKeys(obj) {
  try {
    return Object.keys(obj);
  } catch {
    return null;
  }
}

// Validate a server-supplied abuse_params payload. Returns a
// normalized copy containing only allowlisted names/reasons, or
// null for anything junk/inconsistent/value-bearing. Values are
// never carried through: there is no field here that can hold one.
export function validateAbuseParams(raw) {
  if (!isPlainObject(raw)) return null;
  const keys = ownKeys(raw);
  if (!keys || keys.length !== STATUS_KEYS.size) return null;
  for (const key of keys) if (!STATUS_KEYS.has(key)) return null;

  const configured = read(raw, "configured");
  const valid = read(raw, "valid");
  const paramsUnset = read(raw, "params_unset");
  const network = read(raw, "network_layer_enabled");
  const missing = read(raw, "missing");
  const invalid = read(raw, "invalid");
  const cross = read(raw, "cross_field_invalid");
  if (typeof configured !== "boolean" || typeof valid !== "boolean" ||
      typeof paramsUnset !== "boolean") return null;
  if (configured !== valid || paramsUnset === valid) return null;
  if (network !== true && network !== false && network !== null) return null;
  if (read(raw, "defaults_invented") !== false) return null;
  if (read(raw, "admission_when_invalid") !== "deny_params_unset") return null;
  if (!Array.isArray(missing) || !Array.isArray(invalid) ||
      !Array.isArray(cross)) return null;
  if (missing.length > ABUSE_PARAM_NAMES.length ||
      invalid.length > ABUSE_PARAM_NAMES.length ||
      cross.length > CROSS_SET.size) return null;

  const missingNames = [];
  for (const name of missing) {
    if (!NAME_SET.has(name) || missingNames.includes(name)) return null;
    missingNames.push(name);
  }
  const invalidEntries = [];
  for (const entry of invalid) {
    if (!isPlainObject(entry)) return null;
    const entryKeys = ownKeys(entry);
    if (!entryKeys || entryKeys.length !== 2 ||
        !entryKeys.includes("name") || !entryKeys.includes("reason")) {
      return null;
    }
    const name = read(entry, "name");
    const reason = read(entry, "reason");
    if (!NAME_SET.has(name) || !REASON_SET.has(reason)) return null;
    if (missingNames.includes(name) ||
        invalidEntries.some((e) => e.name === name)) return null;
    invalidEntries.push({ name, reason });
  }
  const crossCodes = [];
  for (const code of cross) {
    if (!CROSS_SET.has(code) || crossCodes.includes(code)) return null;
    crossCodes.push(code);
  }

  const problems = missingNames.length + invalidEntries.length +
    crossCodes.length;
  // valid/configured must agree with the problem lists exactly:
  // a payload claiming configured while listing problems (or
  // params_unset with none) is forged/buggy and renders unknown.
  if (valid !== (problems === 0)) return null;
  // Network-layer coherence with the backend rules: the flag is
  // unknown exactly when it is missing/invalid, and the network
  // rate is waived only when the layer is explicitly off.
  const flagProblem = missingNames.includes("ABUSE_NETWORK_LAYER_ENABLED") ||
    invalidEntries.some((e) => e.name === "ABUSE_NETWORK_LAYER_ENABLED");
  if ((network === null) !== flagProblem) return null;
  if (network === false &&
      missingNames.includes("ABUSE_NETWORK_REQ_PER_MIN")) return null;

  return {
    configured,
    valid,
    params_unset: paramsUnset,
    network_layer_enabled: network,
    missing: missingNames,
    invalid: invalidEntries,
    cross_field_invalid: crossCodes,
    defaults_invented: false,
    admission_when_invalid: "deny_params_unset",
  };
}

const UNKNOWN_LINE =
  "Abuse limits (paid Free/Guest): unknown (backend config " +
  "unavailable or invalid; paid admission fails closed while " +
  "params are unset, BYOK/promo unaffected)";

// One terminal-safe line. `raw` is the abuse_params payload, or
// { unavailable: true } when the config fetch failed. Only
// allowlisted names/reasons/counts can appear; never a value.
export function formatAbuseParams(raw) {
  if (isPlainObject(raw) && read(raw, "unavailable") === true &&
      (ownKeys(raw)?.length ?? 0) === 1) return UNKNOWN_LINE;
  const status = validateAbuseParams(raw);
  if (!status) return UNKNOWN_LINE;
  if (status.valid) {
    return "Abuse limits (paid Free/Guest): configured " +
      `(network layer ${status.network_layer_enabled ? "on" : "off"}; ` +
      "values not shown)";
  }
  const parts = [];
  if (status.missing.length > 0) {
    parts.push(`missing ${status.missing.join(", ")}`);
  }
  if (status.invalid.length > 0) {
    parts.push("invalid " + status.invalid
      .map((e) => `${e.name} (${e.reason})`).join(", "));
  }
  if (status.cross_field_invalid.length > 0) {
    parts.push(`cross-field ${status.cross_field_invalid.join(", ")}`);
  }
  return "Abuse limits (paid Free/Guest): not configured — paid " +
    "admission denied (params_unset, no defaults invented; " +
    "BYOK/promo unaffected). " + parts.join("; ") + ".";
}

// Fetch GET /v1/config (public, no session token sent) and return
// its abuse_params payload, bounded so doctor/usage never hang on
// a wedged backend. Any failure is { error } — callers render the
// unknown line and carry on; this never throws.
export async function fetchAbuseParams({
  env = process.env,
  fetchFn = fetch,
  timeoutMs = ABUSE_PARAMS_FETCH_TIMEOUT_MS,
} = {}) {
  let base = null;
  try {
    base = validateApiBase(env?.BUSKER_API_URL);
  } catch {
    base = null;
  }
  if (!base) return { error: "api_url_unset" };
  const bound = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.min(timeoutMs, ABUSE_PARAMS_FETCH_TIMEOUT_MS)
    : ABUSE_PARAMS_FETCH_TIMEOUT_MS;
  let timer = null;
  try {
    const res = await Promise.race([
      fetchFn(`${base}/v1/config`, { headers: {} }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), bound);
        timer.unref?.();
      }),
    ]);
    if (timer !== null) { clearTimeout(timer); timer = null; }
    if (!res || res.status !== 200 || typeof res.json !== "function") {
      return { error: "config_unavailable" };
    }
    const body = await Promise.race([
      res.json(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), bound);
        timer.unref?.();
      }),
    ]);
    if (!isPlainObject(body)) return { error: "config_unavailable" };
    return { body: read(body, "abuse_params") };
  } catch {
    return { error: "config_unavailable" };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
