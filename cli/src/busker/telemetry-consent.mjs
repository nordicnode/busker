// Telemetry consent gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported telemetry-consent.ts 11172B sha256
// 09261450f04d4df2dcc20bf2645f450eb28a68a2c2f21d51d123ab228b9886c1,
// test 5783B ok45, default-off unknown deny opt-out wins — the
// exact paste never arrived, so this is a repo-native selective
// landing, not verbatim; semantics follow the report).
//
// Busker ships no telemetry sender today (see the absence
// scanner and SDK-absence check in cli/scripts/).
// This is the gate any future sender must pass, so consent cannot
// be bolted on afterwards: telemetry is OFF unless the user has
// explicitly opted in, unknown or garbled consent denies, and an
// opt-out in ANY source (environment, config, stored state) wins
// over a grant in any other. DO_NOT_TRACK is honoured as an
// opt-out; DO_NOT_TRACK=0 is not consent and grants nothing.
//
// Payloads are allowlist-only coarse aggregates. Code, prompts,
// paths, repo identity, file contents, messages, credentials and
// personal identifiers are rejected, not stripped, so a leaking
// caller fails loudly instead of silently shipping content.
// Unknown keys fail too (default-deny).
//
// This is policy enforcement, not legal clearance. It grants no
// licence, enables no sending, and changes no default: with no
// explicit opt-in the answer is always no.

const GRANT_VALUES = new Set([
  "1", "true", "yes", "on", "granted", "grant", "opt-in", "opt_in",
  "optin", "enabled", "allow", "allowed",
]);
const DENY_VALUES = new Set([
  "0", "false", "no", "off", "denied", "deny", "opt-out", "opt_out",
  "optout", "disabled", "disallow", "disallowed", "never",
]);

export const CONSENT_ENV_VARS = Object.freeze([
  "BUSKER_TELEMETRY",
  "BUSKER_TELEMETRY_CONSENT",
]);

// Parse one consent value. Returns "granted", "denied", "unknown"
// (absent/empty), or "invalid" (present but unparseable — callers
// must fail closed, never treat it as either answer).
export function parseConsentValue(value) {
  if (value === undefined || value === null) return "unknown";
  if (value === true || value === 1) return "granted";
  if (value === false || value === 0) return "denied";
  if (typeof value !== "string") return "invalid";
  const token = value.trim().toLowerCase();
  if (token === "") return "unknown";
  if (GRANT_VALUES.has(token)) return "granted";
  if (DENY_VALUES.has(token)) return "denied";
  return "invalid";
}

function safeGet(object, key) {
  try {
    return { ok: true, value: object?.[key] };
  } catch {
    return { ok: false, value: undefined };
  }
}

function isPlainishObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// One signal from a config/stored-shaped value. Accepts a bare
// boolean/string, or an object carrying any of:
//   telemetry / telemetry_consent / telemetryConsent / consent
//   enabled (boolean), opted_out / opt_out / optOut (boolean)
// An opt-out flag wins inside the object; contradictory or garbled
// shapes are "invalid", never a grant.
function signalFromRecord(record, source) {
  if (record === undefined || record === null) return null;
  if (!isPlainishObject(record)) {
    const state = parseConsentValue(record);
    return state === "unknown" ? null : { state, source };
  }
  const signals = [];
  for (const key of ["opted_out", "opt_out", "optOut"]) {
    const got = safeGet(record, key);
    if (!got.ok) return { state: "invalid", source };
    if (got.value === true) signals.push("denied");
    else if (got.value !== undefined && got.value !== false) {
      signals.push("invalid");
    }
  }
  for (const key of [
    "telemetry", "telemetry_consent", "telemetryConsent", "consent",
    "enabled",
  ]) {
    const got = safeGet(record, key);
    if (!got.ok) return { state: "invalid", source };
    if (got.value === undefined) continue;
    // A nested record (config.telemetry = { consent: ... }) is
    // resolved one level; deeper nesting is garbled, not consent.
    if (isPlainishObject(got.value)) {
      const nested = signalFromRecord(got.value, source);
      signals.push(nested === null ? "invalid" : nested.state);
    } else {
      signals.push(parseConsentValue(got.value));
    }
  }
  if (signals.length === 0) return null;
  if (signals.includes("denied")) return { state: "denied", source };
  if (signals.includes("invalid")) return { state: "invalid", source };
  if (signals.includes("granted")) return { state: "granted", source };
  return null;
}

function signalsFromEnv(env) {
  const signals = [];
  if (!isPlainishObject(env)) {
    return env === undefined || env === null
      ? signals
      : [{ state: "invalid", source: "env" }];
  }
  const dnt = safeGet(env, "DO_NOT_TRACK");
  if (!dnt.ok) {
    signals.push({ state: "invalid", source: "env:DO_NOT_TRACK" });
  } else if (dnt.value !== undefined) {
    // DO_NOT_TRACK=1/true/yes/on is an opt-out. Any other value
    // (including "0") is simply not an opt-out; it never grants.
    const token = typeof dnt.value === "string"
      ? dnt.value.trim().toLowerCase()
      : dnt.value;
    if (token === true || token === 1 ||
        ["1", "true", "yes", "on"].includes(token)) {
      signals.push({ state: "denied", source: "env:DO_NOT_TRACK" });
    }
  }
  for (const name of CONSENT_ENV_VARS) {
    const got = safeGet(env, name);
    if (!got.ok) {
      signals.push({ state: "invalid", source: `env:${name}` });
      continue;
    }
    if (got.value === undefined) continue;
    const state = parseConsentValue(got.value);
    if (state !== "unknown") signals.push({ state, source: `env:${name}` });
  }
  return signals;
}

// Resolve consent from every source. Opt-out wins: any explicit
// denial beats any grant. Any garbled signal beats a grant too
// (fail closed). Only an explicit grant with no denial and no
// garble allows telemetry. No signal at all is unknown = denied.
export function resolveTelemetryConsent(input = {}) {
  const safeInput = isPlainishObject(input) ? input : null;
  if (safeInput === null) {
    return Object.freeze({
      allowed: false, state: "invalid", reason: "invalid_consent_input",
      source: null,
    });
  }
  const signals = [
    ...signalsFromEnv(safeGet(safeInput, "env").value),
    signalFromRecord(safeGet(safeInput, "config").value, "config"),
    signalFromRecord(safeGet(safeInput, "stored").value, "stored"),
  ].filter((signal) => signal !== null);

  const denied = signals.find((signal) => signal.state === "denied");
  if (denied) {
    return Object.freeze({
      allowed: false, state: "denied", reason: "opted_out",
      source: denied.source,
    });
  }
  const invalid = signals.find((signal) => signal.state === "invalid");
  if (invalid) {
    return Object.freeze({
      allowed: false, state: "invalid", reason: "invalid_consent",
      source: invalid.source,
    });
  }
  const granted = signals.find((signal) => signal.state === "granted");
  if (granted) {
    return Object.freeze({
      allowed: true, state: "granted", reason: "explicit_opt_in",
      source: granted.source,
    });
  }
  return Object.freeze({
    allowed: false, state: "unknown", reason: "no_consent_default_off",
    source: null,
  });
}

export function telemetryAllowed(input) {
  return resolveTelemetryConsent(input).allowed;
}

// Coarse aggregate fields only. String values must be short
// tokens (no spaces, no path separators), numbers bounded
// integers, the one boolean a plain success flag. Anything else
// — above all content and identity — is rejected outright.
export const TELEMETRY_EVENT_KEYS = Object.freeze([
  "event", "version", "platform", "arch", "tier", "lang", "engine",
  "task", "country", "placement", "error_class",
]);
export const TELEMETRY_COUNT_KEYS = Object.freeze([
  "turn", "count", "duration_ms", "cache_hit_bps", "node_major",
]);
export const TELEMETRY_KEYS = Object.freeze([
  ...TELEMETRY_EVENT_KEYS, ...TELEMETRY_COUNT_KEYS, "success",
]);
export const FORBIDDEN_TELEMETRY_KEYS = Object.freeze([
  "code", "prompt", "prompts", "path", "paths", "repo", "repository",
  "file", "files", "cwd", "message", "messages", "diff", "content",
  "text", "query", "remote", "branch", "email", "user", "user_id",
  "username", "ip", "address", "token", "api_key", "apikey", "key",
  "secret", "password", "credential", "credentials", "session_id",
  "device_id", "install_id", "hostname", "home", "stack", "trace",
]);

const TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/;
const COUNT_BOUNDS = Object.freeze({
  turn: 100000,
  count: 1000000,
  duration_ms: 86400000,
  cache_hit_bps: 10000,
  node_major: 999,
});

export function validateTelemetryPayload(payload) {
  const { ok, failures } = validatePayloadSnapshot(payload);
  return { ok, failures };
}

// Validate and snapshot in one pass: every field is read exactly
// once, and the gate sends only these snapshotted values. Reading
// the payload again after validation would let a getter (or a
// mutating caller) swap a validated token for content, or throw.
function validatePayloadSnapshot(payload) {
  const failures = [];
  const values = {};
  if (!isPlainishObject(payload)) {
    return { ok: false, failures: ["payload: not an object"] };
  }
  let keys;
  try {
    keys = Object.keys(payload);
  } catch {
    return { ok: false, failures: ["payload: unreadable"] };
  }
  if (keys.length === 0) failures.push("payload: empty");
  for (const key of keys) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_TELEMETRY_KEYS.includes(lower)) {
      failures.push(`${key}: content/identity field must never be sent`);
      continue;
    }
    if (!TELEMETRY_KEYS.includes(key)) {
      failures.push(`${key}: unknown field (default-deny)`);
      continue;
    }
    const got = safeGet(payload, key);
    if (!got.ok) {
      failures.push(`${key}: unreadable`);
      continue;
    }
    const value = got.value;
    values[key] = value;
    if (TELEMETRY_EVENT_KEYS.includes(key)) {
      if (typeof value !== "string" || !TOKEN_PATTERN.test(value)) {
        failures.push(`${key}: not a coarse token`);
      }
    } else if (TELEMETRY_COUNT_KEYS.includes(key)) {
      if (!Number.isInteger(value) || value < 0 ||
          value > COUNT_BOUNDS[key]) {
        failures.push(`${key}: not a bounded non-negative integer`);
      }
    } else if (key === "success" && typeof value !== "boolean") {
      failures.push("success: not a boolean");
    }
  }
  if (values.event === undefined) failures.push("event: required");
  return { ok: failures.length === 0, failures, values };
}

// Gate one event: consent first, payload second. Returns a frozen
// allowlisted copy only when both pass; otherwise event is null
// and nothing may be sent.
export function gateTelemetryEvent(payload, consentInput) {
  const consent = resolveTelemetryConsent(consentInput);
  if (!consent.allowed) {
    return Object.freeze({
      send: false, reason: consent.reason, source: consent.source,
      failures: Object.freeze([]), event: null,
    });
  }
  const validation = validatePayloadSnapshot(payload);
  if (!validation.ok) {
    return Object.freeze({
      send: false, reason: "invalid_payload", source: consent.source,
      failures: Object.freeze(validation.failures), event: null,
    });
  }
  const event = {};
  for (const key of TELEMETRY_KEYS) {
    const value = validation.values[key];
    if (value !== undefined) event[key] = value;
  }
  return Object.freeze({
    send: true, reason: consent.reason, source: consent.source,
    failures: Object.freeze([]), event: Object.freeze(event),
  });
}

// Wrap a sender so it can only ever be called with a consented,
// allowlisted event. A throwing sender is swallowed into a
// result: telemetry must never break the CLI. Consent is
// re-resolved on every emit, so an opt-out takes effect at once.
export function createTelemetryGate({ consent, send } = {}) {
  return Object.freeze({
    emit(payload, consentOverride) {
      let gated;
      try {
        gated = gateTelemetryEvent(
          payload,
          consentOverride === undefined ? consent : consentOverride,
        );
      } catch {
        return Object.freeze({
          sent: false, reason: "invalid_payload",
          failures: Object.freeze([]),
        });
      }
      if (!gated.send) {
        return Object.freeze({
          sent: false, reason: gated.reason, failures: gated.failures,
        });
      }
      if (typeof send !== "function") {
        return Object.freeze({
          sent: false, reason: "no_sender", failures: Object.freeze([]),
        });
      }
      try {
        const result = send(gated.event);
        if (result && typeof result.catch === "function") {
          result.catch(() => {});
        }
      } catch {
        return Object.freeze({
          sent: false, reason: "send_failed", failures: Object.freeze([]),
        });
      }
      return Object.freeze({
        sent: true, reason: gated.reason, failures: Object.freeze([]),
      });
    },
  });
}
