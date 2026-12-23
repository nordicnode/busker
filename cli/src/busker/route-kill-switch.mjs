// Model-route kill-switch gate (legal peer
// nordicnode008@gmail.com, 2026-12-23; peer reported kill
// 5,256 B sha256 4188bf41…, region/kill ok45 — the exact paste
// never arrived HAL-side, so this is a repo-native selective
// landing, not verbatim; semantics follow plan 9.5/ADR-0004).
//
// This is the CLI-side consumer of the runtime kill-switch
// state the host fetches (backend KV `kill-switch`, flippable
// with no redeploy). It is distinct from kill-switch.mjs, which
// gates house ads only. Here: paused is a hard stop for every
// tier including Plus and BYOK, signups can be closed
// independently, and individual model routes can be disabled
// (MODEL_ROUTE_DISABLED) without pausing everything.
//
// Fail closed, agreeing with the backend: missing, garbled or
// unreadable state reads as paused with signups off — a typo or
// a failed fetch must stop spend, never enable it. Config is
// snapshotted single-read, so flipping getters cannot validate
// one value and ship another. Creative/query/user input can
// never unpause: only the host-supplied state decides.
//
// Pure/host-injected: no network, storage, env or clock. Policy
// enforcement, not legal clearance; it enables no provider,
// route, signup or serving.

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const MODEL_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+\/-]{0,127}$/;
const MAX_DISABLED_ROUTES = 256;

export const ROUTE_KILL_REASON = "kill_switch";
export const SIGNUPS_DISABLED_REASON = "signups_disabled";
export const ROUTE_DISABLED_REASON = "route_disabled";

function safeGet(object, key) {
  try {
    return { ok: true, value: object?.[key] };
  } catch {
    return { ok: false, value: undefined };
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" &&
    !Array.isArray(value);
}

const CLOSED = Object.freeze({
  valid: false,
  paused: true,
  signupsEnabled: false,
  disabledRoutes: Object.freeze([]),
});

// Parse a boolean flag strictly: only literal true/false count.
// Strings/numbers/junk are garbled (null), never coerced live.
function strictBool(value) {
  if (value === true) return true;
  if (value === false) return false;
  return null;
}

// One disabled-route entry: "provider/model", "provider/*" or a
// bare "provider" (whole provider). Returns the normalised
// entry or null for junk.
function normalizeDisabledEntry(entry) {
  if (typeof entry !== "string") return null;
  const trimmed = entry.trim().toLowerCase();
  if (TOKEN.test(trimmed)) return trimmed;
  const slash = trimmed.indexOf("/");
  if (slash <= 0) return null;
  const provider = trimmed.slice(0, slash);
  const model = trimmed.slice(slash + 1);
  if (!TOKEN.test(provider)) return null;
  if (model === "*") return `${provider}/*`;
  return MODEL_TOKEN.test(model) ? `${provider}/${model}` : null;
}

// Snapshot host kill-switch state once. Accepted shape (snake
// or camel case, not both disagreeing):
//   { paused, signups_enabled|signupsEnabled,
//     model_route_disabled|disabledRoutes|disabled_routes: [] }
// `paused` must be present and boolean: an absent flag is a
// missing state, not a live one. Signups default OFF unless
// explicitly enabled. A missing/garbled record, disagreeing
// aliases, junk entries or an oversized list all fail closed
// to CLOSED.
// Unknown extra keys are ignored (forward compatibility), they
// can never unpause anything.
export function parseRouteKillSwitch(state) {
  if (!isRecord(state)) return CLOSED;
  const pausedGot = safeGet(state, "paused");
  if (!pausedGot.ok) return CLOSED;
  const paused = strictBool(pausedGot.value);
  if (paused === null) return CLOSED;
  let signupsEnabled = false;
  const signupValues = [];
  for (const key of ["signups_enabled", "signupsEnabled"]) {
    const got = safeGet(state, key);
    if (!got.ok) return CLOSED;
    if (got.value !== undefined) signupValues.push(got.value);
  }
  if (signupValues.length > 0) {
    const parsed = signupValues.map(strictBool);
    if (parsed.includes(null) ||
        new Set(parsed).size !== 1) return CLOSED;
    signupsEnabled = parsed[0];
  }
  const disabledLists = [];
  for (const key of [
    "model_route_disabled", "disabledRoutes", "disabled_routes",
  ]) {
    const got = safeGet(state, key);
    if (!got.ok) return CLOSED;
    if (got.value !== undefined) disabledLists.push(got.value);
  }
  const disabled = new Set();
  for (const list of disabledLists) {
    if (!Array.isArray(list) || list.length > MAX_DISABLED_ROUTES) {
      return CLOSED;
    }
    // Snapshot entries single-read before validating any of them.
    const entries = [];
    for (let i = 0; i < list.length; i += 1) {
      const got = safeGet(list, i);
      if (!got.ok) return CLOSED;
      entries.push(got.value);
    }
    for (const entry of entries) {
      const normalized = normalizeDisabledEntry(entry);
      if (normalized === null) return CLOSED;
      disabled.add(normalized);
    }
    if (disabled.size > MAX_DISABLED_ROUTES) return CLOSED;
  }
  return Object.freeze({
    valid: true,
    paused,
    signupsEnabled,
    disabledRoutes: Object.freeze([...disabled].sort()),
  });
}

function cleanRoute(route) {
  if (!isRecord(route)) return null;
  const providerGot = safeGet(route, "provider");
  const modelGot = safeGet(route, "model");
  if (!providerGot.ok || !modelGot.ok) return null;
  const provider = typeof providerGot.value === "string" &&
      TOKEN.test(providerGot.value)
    ? providerGot.value.toLowerCase()
    : null;
  const model = typeof modelGot.value === "string" &&
      MODEL_TOKEN.test(modelGot.value)
    ? modelGot.value.toLowerCase()
    : null;
  return provider && model ? { provider, model } : null;
}

export function routeIsDisabled(parsed, route) {
  const clean = cleanRoute(route);
  if (!clean || !isRecord(parsed) ||
      !Array.isArray(parsed.disabledRoutes)) return true;
  const disabled = parsed.disabledRoutes;
  return disabled.includes(clean.provider) ||
    disabled.includes(`${clean.provider}/*`) ||
    disabled.includes(`${clean.provider}/${clean.model}`);
}

// One decision. action: "inference" (default) or "signup".
// Paused denies everything, every tier (guest/free/plus/byok
// alike — tier is accepted for the caller's convenience and
// deliberately never consulted). Signups-disabled denies signup
// only. A disabled route denies that route only; a junk route
// descriptor denies rather than slipping past the list.
export function routeKillDecision(state, { action = "inference", route = null } = {}) {
  const parsed = parseRouteKillSwitch(state);
  if (!parsed.valid || parsed.paused) {
    return Object.freeze({
      allowed: false, reason: ROUTE_KILL_REASON,
      paused: true, signupsEnabled: false,
    });
  }
  if (action === "signup") {
    return Object.freeze({
      allowed: parsed.signupsEnabled,
      reason: parsed.signupsEnabled ? "allowed" : SIGNUPS_DISABLED_REASON,
      paused: false, signupsEnabled: parsed.signupsEnabled,
    });
  }
  if (action !== "inference") {
    return Object.freeze({
      allowed: false, reason: "invalid_action",
      paused: false, signupsEnabled: parsed.signupsEnabled,
    });
  }
  if (route !== null && routeIsDisabled(parsed, route)) {
    return Object.freeze({
      allowed: false, reason: ROUTE_DISABLED_REASON,
      paused: false, signupsEnabled: parsed.signupsEnabled,
    });
  }
  return Object.freeze({
    allowed: true, reason: "allowed",
    paused: false, signupsEnabled: parsed.signupsEnabled,
  });
}
