// Kill/pool/promo/provider status surface for `busker doctor`.
//
// The backend's GET /v1/config is a public aggregate surface:
// live kill-switch pause + surfaces, pool enabled/funded state,
// promo $0 allowlist state, and provider wiring. Doctor renders
// those four states so an operator can see why paid/promo is or
// is not offerable without reading raw config. No values are
// ever shown: no pool amount, no model names, no provider id,
// no badge text — only booleans, allowlisted reason/surface
// codes, and counts. The payload is re-validated against the
// backend contract (exact sub-object key sets, closed
// allowlists, cross-field consistency); anything junk, forged,
// inconsistent or value-bearing renders every line "unknown"
// instead of being trusted. No session token is sent, the
// fetch is time-bounded and best-effort: doctor must never hang
// or fail because config is unreachable, and BYOK doctor works
// fully offline.
import { validateApiBase } from "./env-config-ad.mjs";

export const CONFIG_STATUS_FETCH_TIMEOUT_MS = 2_000;

// $1/day hard cap (backend DAILY_POOL_HARD_CAP_USD_MICROS): a
// reported daily pool above it is forged/buggy, never rendered.
const DAILY_POOL_HARD_CAP_USD_MICROS = 1_000_000;

const KILL_SURFACES = [
  "sponsor_line",
  "pool_inference",
  "promo_models",
  "lab_data",
  "waitlist_join",
];
const PROMO_DISABLED_REASONS = new Set([
  "promo_not_configured",
  "provider_not_configured",
  "paused",
  "promo_models_disabled",
]);
const PROVIDER_CAP_IDS = new Set(["deepseek", "fireworks"]);
const TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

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
// Exact key set for a sub-object: extra keys (where a value
// could hide) or missing keys refuse the whole payload.
function exactKeys(obj, expected) {
  if (!isPlainObject(obj)) return false;
  const keys = ownKeys(obj);
  if (!keys || keys.length !== expected.length) return false;
  return expected.every((k) => keys.includes(k));
}
const isBool = (v) => typeof v === "boolean";

// Validate the kill/pool/promo/provider slice of a /v1/config
// payload. Returns a normalized copy holding only booleans,
// allowlisted codes and counts — there is no field here that
// can carry an amount, a model name or a provider id — or null
// for anything junk/inconsistent/value-bearing.
export function validateConfigStatus(raw) {
  if (!isPlainObject(raw)) return null;

  const paused = read(raw, "service_paused");
  const completionsDisabled = read(raw, "completions_disabled");
  const poolEnabled = read(raw, "pool_enabled");
  const capsValid = read(raw, "caps_valid");
  const dailyPool = read(raw, "daily_paid_pool_usd_micros");
  const paidProviders = read(raw, "paid_providers");
  if (!isBool(paused) || !isBool(poolEnabled) || !isBool(capsValid)) {
    return null;
  }
  // Backend derives both from the same pause snapshot.
  if (completionsDisabled !== paused) return null;
  if (!Number.isSafeInteger(dailyPool) || dailyPool < 0 ||
      dailyPool > DAILY_POOL_HARD_CAP_USD_MICROS) return null;
  // Garbled runtime caps fail closed server-side: paused, pool
  // off, $0. Anything else claiming caps_valid:false is forged.
  if (!capsValid && (!paused || poolEnabled || dailyPool !== 0)) return null;
  if (!Array.isArray(paidProviders) || paidProviders.length > 64) {
    return null;
  }
  const providerNames = [];
  for (const name of paidProviders) {
    if (typeof name !== "string" || !TOKEN_RE.test(name) ||
        providerNames.includes(name)) return null;
    providerNames.push(name);
  }

  // Kill switch: one runtime KV key, fail-closed, BYOK exempt.
  const kill = read(raw, "kill");
  if (!exactKeys(kill, [
    "kv_key", "runtime_switch", "fail_closed", "paused",
    "surface_killed", "byok_direct_exempt",
  ])) return null;
  if (read(kill, "kv_key") !== "kill-switch" ||
      read(kill, "runtime_switch") !== true ||
      read(kill, "fail_closed") !== true ||
      read(kill, "byok_direct_exempt") !== true) return null;
  // Same snapshot as service_paused (see backend index.ts).
  if (read(kill, "paused") !== paused) return null;
  const surfaces = read(kill, "surface_killed");
  if (!exactKeys(surfaces, KILL_SURFACES)) return null;
  const killed = [];
  for (const surface of KILL_SURFACES) {
    const value = read(surfaces, surface);
    if (!isBool(value)) return null;
    if (value) killed.push(surface);
  }
  // lab_data is not launched: always killed. A pause kills
  // every surface. Either claim otherwise is forged.
  if (!killed.includes("lab_data")) return null;
  if (paused && killed.length !== KILL_SURFACES.length) return null;
  // Pool inference cannot be live while the pool flag is off.
  if (!poolEnabled && !killed.includes("pool_inference")) return null;

  // Promo: $0 only, badge + opt-in, never pool-funded. Models
  // are listed server-side only when promo can actually run;
  // doctor shows the count, never a model name or badge text.
  const promo = read(raw, "promo");
  if (!exactKeys(promo, [
    "enabled", "offerable", "disabled_reason", "models",
    "badge", "cost_usd_micros", "opt_in_required", "pool_funded",
  ])) return null;
  const promoEnabled = read(promo, "enabled");
  const promoReason = read(promo, "disabled_reason");
  const promoModels = read(promo, "models");
  if (!isBool(promoEnabled) || read(promo, "offerable") !== promoEnabled) {
    return null;
  }
  if (read(promo, "cost_usd_micros") !== 0 ||
      read(promo, "opt_in_required") !== true ||
      read(promo, "pool_funded") !== false) return null;
  if (typeof read(promo, "badge") !== "string" ||
      read(promo, "badge").length === 0 ||
      read(promo, "badge").length > 256) return null;
  if (!Array.isArray(promoModels) || promoModels.length > 64) return null;
  const modelNames = [];
  for (const name of promoModels) {
    if (typeof name !== "string" || !TOKEN_RE.test(name) ||
        modelNames.includes(name)) return null;
    modelNames.push(name);
  }
  if (promoEnabled) {
    if (promoReason !== null || modelNames.length === 0) return null;
    // Promo runs only not-paused with the promo_models surface live.
    if (paused || killed.includes("promo_models")) return null;
  } else {
    if (!PROMO_DISABLED_REASONS.has(promoReason) ||
        modelNames.length !== 0) return null;
    if (promoReason === "paused" && !paused) return null;
    if (promoReason === "promo_models_disabled" &&
        !killed.includes("promo_models")) return null;
  }

  // Provider cap source: wired only for a configured real
  // provider with an alert source. Doctor shows wired or not;
  // the provider id/source strings are validated, never shown.
  const providerCap = read(raw, "provider_cap");
  if (!exactKeys(providerCap, [
    "wired", "provider", "source", "cap_source", "spent_source",
    "thresholds_bps", "exceeded_blocks_paid_until_acked",
    "unsupported_provider_observes_nothing",
  ])) return null;
  const capWired = read(providerCap, "wired");
  const capProvider = read(providerCap, "provider");
  const capSource = read(providerCap, "source");
  if (!isBool(capWired)) return null;
  if (read(providerCap, "cap_source") !==
        "min(monthly_cap, usable_prepaid_net)" ||
      read(providerCap, "spent_source") !==
        "usage_ledger month-to-date settled cost>0" ||
      read(providerCap, "exceeded_blocks_paid_until_acked") !== true ||
      read(providerCap, "unsupported_provider_observes_nothing") !== true) {
    return null;
  }
  const thresholds = read(providerCap, "thresholds_bps");
  if (!Array.isArray(thresholds) || thresholds.length !== 2 ||
      thresholds[0] !== 8000 || thresholds[1] !== 9500) return null;
  if (capWired) {
    if (!PROVIDER_CAP_IDS.has(capProvider) ||
        capSource !== `provider_${capProvider}`) return null;
    // A wired cap source means a real provider is configured,
    // so promo cannot be refusing for lack of one.
    if (promoReason === "provider_not_configured") return null;
  } else if (capProvider !== null || capSource !== null) return null;

  return {
    paused,
    pool_enabled: poolEnabled,
    caps_valid: capsValid,
    // Funded is a boolean only; the amount never leaves here.
    pool_funded: poolEnabled && dailyPool > 0,
    paid_provider_count: providerNames.length,
    killed_surfaces: killed,
    promo_enabled: promoEnabled,
    promo_disabled_reason: promoReason,
    promo_model_count: modelNames.length,
    provider_cap_wired: capWired,
    // Known only when the payload proves it either way.
    provider_configured: promoEnabled || capWired
      ? true
      : promoReason === "provider_not_configured"
        ? false
        : null,
  };
}

const UNKNOWN_LINES = [
  "Kill switch: unknown (backend config unavailable or invalid; " +
    "paid/promo fail closed while paused, BYOK direct unaffected)",
  "Paid pool: unknown (treated as $0 fail-closed; BYOK/promo unaffected)",
  "Promo ($0 models): unknown (badge + opt-in required when enabled)",
  "Provider: unknown (no provider state trusted from this payload)",
];

// Four terminal-safe lines. `raw` is the whole /v1/config
// payload, or { unavailable: true } when the fetch failed.
// Only booleans, allowlisted codes and counts can appear.
export function formatConfigStatus(raw) {
  if (isPlainObject(raw) && read(raw, "unavailable") === true &&
      (ownKeys(raw)?.length ?? 0) === 1) return UNKNOWN_LINES;
  const status = validateConfigStatus(raw);
  if (!status) return UNKNOWN_LINES;
  const killed = status.killed_surfaces.length > 0
    ? status.killed_surfaces.join(", ")
    : "none";
  return [
    status.paused
      ? "Kill switch: PAUSED (runtime switch, fail-closed; " +
        `killed surfaces: ${killed}; BYOK direct exempt)`
      : "Kill switch: live (runtime switch, fail-closed; " +
        `killed surfaces: ${killed}; BYOK direct exempt)`,
    !status.caps_valid
      ? "Paid pool: disabled (runtime caps invalid; pool $0 " +
        "fail-closed, BYOK/promo unaffected)"
      : status.pool_funded
        ? "Paid pool: enabled and funded today (amount not shown; " +
          "spend capped by received revenue only)"
        : status.pool_enabled
          ? "Paid pool: enabled but $0 today (no received revenue " +
            "funding it; paid Free/Guest unavailable, BYOK/promo unaffected)"
          : "Paid pool: disabled (pool $0 fail-closed; " +
            "BYOK/promo unaffected)",
    status.promo_enabled
      ? `Promo ($0 models): enabled (${status.promo_model_count} ` +
        "model(s), names not shown; badge + opt-in required, " +
        "never pool-funded)"
      : "Promo ($0 models): disabled " +
        `(${status.promo_disabled_reason}; badge + opt-in ` +
        "required when enabled, never pool-funded)",
    status.provider_cap_wired
      ? "Provider: real provider configured, cap alerts wired " +
        "(provider not shown; figures stay server-side)"
      : status.provider_configured === false
        ? "Provider: not configured (paid/promo cannot dispatch; " +
          "BYOK direct unaffected)"
        : "Provider: cap alerts not wired (no supported real " +
          "provider confirmed; provider not shown)",
  ];
}

// Fetch GET /v1/config (public, no session token sent), bounded
// so doctor never hangs on a wedged backend. Any failure is
// { error } — callers render unknown lines and carry on; this
// never throws. The whole body is returned so doctor can read
// abuse_params from the same single fetch.
export async function fetchBackendConfig({
  env = process.env,
  fetchFn = fetch,
  timeoutMs = CONFIG_STATUS_FETCH_TIMEOUT_MS,
} = {}) {
  let base = null;
  try {
    base = validateApiBase(env?.BUSKER_API_URL);
  } catch {
    base = null;
  }
  if (!base) return { error: "api_url_unset" };
  const bound = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.min(timeoutMs, CONFIG_STATUS_FETCH_TIMEOUT_MS)
    : CONFIG_STATUS_FETCH_TIMEOUT_MS;
  let timer = null;
  const race = (promise) => Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), bound);
      timer.unref?.();
    }),
  ]);
  try {
    const res = await race(fetchFn(`${base}/v1/config`, { headers: {} }));
    if (timer !== null) { clearTimeout(timer); timer = null; }
    if (!res || res.status !== 200 || typeof res.json !== "function") {
      return { error: "config_unavailable" };
    }
    const body = await race(res.json());
    if (!isPlainObject(body)) return { error: "config_unavailable" };
    return { body };
  } catch {
    return { error: "config_unavailable" };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
