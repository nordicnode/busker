// BYOK key storage: references only, never plaintext values.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// keychain module (2026-12-23, reported 9,062 B sha256 62c98ff3...,
// ok25; exact paste not received HAL-side, so this implements the
// reported intent, not verbatim bytes — precedent PR #34/#53/#77).
//
// Rules: a Busker config may hold a key *reference* — an env-var
// reference `{env:NAME}` or an OS keychain reference
// `keychain:busker/<provider>` — and nothing else. Raw key values,
// file paths, and inline secrets in config are violations; the
// audit reports counts and paths only, never the value. Storage
// plans name the platform keychain tool and pass the secret via
// stdin, never argv (argv is world-readable in `ps`). This module
// executes nothing and reads no secret. Policy enforcement only,
// not legal clearance; ship stays NO-GO.

export const KEYCHAIN_SERVICE = "busker";

const PROVIDER = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const ENV_REF = /^\{env:([A-Z][A-Z0-9_]{0,63})\}$/;
const KEYCHAIN_REF = /^keychain:busker\/([a-z0-9][a-z0-9._-]{0,31})$/;
// Shapes that look like a raw credential rather than a reference.
const RAW_KEY = /^(sk-|sk-ant-|AIza|ghp_|github_pat_|xox[baprs]-|AKIA|-----BEGIN)/;
const KEY_FIELD = /^(api[-_]?key|access[-_]?token|auth[-_]?token|secret|password|credential)$/i;

function snapshot(value) {
  try {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(snapshot);
    const out = {};
    for (const key of Object.keys(value)) out[key] = snapshot(value[key]);
    return out;
  } catch {
    return undefined; // throwing getter: fail closed
  }
}

/**
 * Classify one config value as a key reference.
 * Returns { kind: "env" | "keychain", ... } or null when the value
 * is not an acceptable reference (raw key, path, junk, empty).
 */
export function classifyKeyReference(value) {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (v.length === 0 || v.length > 128) return null;
  const env = ENV_REF.exec(v);
  if (env) return Object.freeze({ kind: "env", name: env[1] });
  const kc = KEYCHAIN_REF.exec(v);
  if (kc) return Object.freeze({ kind: "keychain", provider: kc[1] });
  return null;
}

export function isRawKeyValue(value) {
  return typeof value === "string" && RAW_KEY.test(value.trim());
}

/**
 * Audit a parsed config object for plaintext key material. Walks
 * nested plain objects/arrays; any key-shaped field whose value is
 * not an env/keychain reference is a violation. Reports paths and
 * counts only — values are never copied into the result.
 */
export function auditKeyConfig(config) {
  const snap = snapshot(config);
  if (snap === undefined || snap === null || typeof snap !== "object") {
    return Object.freeze({ ok: false, violations: Object.freeze(["<unreadable>"]), references: 0 });
  }
  const violations = [];
  let references = 0;
  const walk = (node, path, depth) => {
    if (depth > 12 || node === null || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      const here = path ? `${path}.${key}` : key;
      if (KEY_FIELD.test(key) && typeof value === "string" && value.trim().length > 0) {
        if (classifyKeyReference(value)) references += 1;
        else violations.push(here);
      } else if (typeof value === "string" && isRawKeyValue(value)) {
        violations.push(here);
      } else {
        walk(value, here, depth + 1);
      }
    }
  };
  walk(snap, "", 0);
  return Object.freeze({
    ok: violations.length === 0,
    violations: Object.freeze(violations),
    references,
  });
}

/**
 * Platform keychain storage plan for one provider key. Pure data:
 * the caller executes it, feeding the secret on stdin. The secret
 * itself never appears in argv. Unknown platform/provider -> null
 * (fail closed: no plaintext fallback is ever planned).
 */
export function keyStoragePlan(provider, platform) {
  if (typeof provider !== "string" || !PROVIDER.test(provider)) return null;
  const account = provider;
  switch (platform) {
    case "darwin":
      return Object.freeze({
        platform,
        store: Object.freeze(["security", "add-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"]),
        read: Object.freeze(["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"]),
        delete: Object.freeze(["security", "delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account]),
        secretVia: "stdin-prompt",
        reference: `keychain:${KEYCHAIN_SERVICE}/${account}`,
      });
    case "linux":
      return Object.freeze({
        platform,
        store: Object.freeze(["secret-tool", "store", "--label", `Busker ${account}`, "service", KEYCHAIN_SERVICE, "account", account]),
        read: Object.freeze(["secret-tool", "lookup", "service", KEYCHAIN_SERVICE, "account", account]),
        delete: Object.freeze(["secret-tool", "clear", "service", KEYCHAIN_SERVICE, "account", account]),
        secretVia: "stdin",
        reference: `keychain:${KEYCHAIN_SERVICE}/${account}`,
      });
    case "win32":
      return Object.freeze({
        platform,
        store: Object.freeze(["cmdkey", `/generic:${KEYCHAIN_SERVICE}/${account}`, `/user:${account}`]),
        read: null, // Credential Manager read needs a helper; never shell out with the secret
        delete: Object.freeze(["cmdkey", `/delete:${KEYCHAIN_SERVICE}/${account}`]),
        secretVia: "prompt",
        reference: `keychain:${KEYCHAIN_SERVICE}/${account}`,
      });
    default:
      return null;
  }
}

/**
 * Resolution order for a provider key: explicit env reference
 * first, then OS keychain, then nothing. Plaintext config is
 * never a source. Returns the reference to resolve, or null.
 */
export function keyResolutionOrder(provider, configValue) {
  if (typeof provider !== "string" || !PROVIDER.test(provider)) return null;
  const ref = classifyKeyReference(configValue);
  if (ref?.kind === "env") return Object.freeze([ref]);
  if (ref?.kind === "keychain" && ref.provider === provider) return Object.freeze([ref]);
  if (configValue !== undefined && configValue !== null && configValue !== "") return null;
  return Object.freeze([
    Object.freeze({ kind: "keychain", provider }),
  ]);
}
