// Installer gate: verify before execute, no pipe-to-shell.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// installer module (2026-12-23, reported 10,927 B, ok29; exact
// paste not received HAL-side, so this implements the reported
// intent, not verbatim bytes — precedent PR #34/#37/#53). The
// Godot template installer under cli/godot/installer is a
// different thing and is untouched.
//
// Distribution channels in the plan are npm, Homebrew, a curl
// installer, and GitHub Releases. Whichever ships, the contract
// is: licence/terms shown and accepted before install, artifact
// fetched over HTTPS from a non-reserved host and verified by
// SHA-256 plus signature before anything executes, no
// curl-pipe-to-shell, no admin/sudo by default, user-scoped
// install directory, PATH changes only with explicit consent
// and reversible, no bundled offers, no telemetry or signup
// bundled into installing, atomic replace with rollback, and
// uninstall that preserves user config unless purge is chosen
// explicitly. Nothing here downloads or executes. Policy only,
// not legal clearance; licence/D1 and channel choice are
// Mikey's, ship stays NO-GO.

export const INSTALL_CHANNELS = Object.freeze([
  "npm", "homebrew", "curl", "github_release",
]);
export const MAX_INSTALL_BYTES = 512 * 1024 * 1024;

const SHA256 = /^[0-9a-f]{64}$/;
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/;
const RESERVED_HOST =
  /(^|\.)example(\.|$)|\.(invalid|localhost|test|internal|local)$/i;
const PLAN_KEYS = new Set([
  "channel", "platform", "arch", "url", "sha256", "signature",
  "sizeBytes", "termsShown", "termsAccepted", "licenceNoticeShown",
  "pipeToShell", "requiresAdmin", "adminConsent", "installScope",
  "pathChange", "pathConsent", "pathReversible", "bundledOffers",
  "telemetryBundled", "signupBundled", "atomicReplace",
  "rollbackAvailable", "diskFreeBytes",
]);

// A signature reference is not a signature: nothing here verifies
// cryptography, and v1 artefacts are unsigned, so a placeholder
// string must never read as "signed". Reject unsigned/none/null/
// placeholder/example wording in any case or separator style,
// repeated-pattern filler, and anything outside a base64/base64url/
// hex reference shape. A real-looking reference still only means
// "a reference was supplied"; signed claims stay NO-GO until a
// verifier exists.
const UNSIGNED_WORDS = /(?:unsigned|not[-_ ]?signed|no[-_ ]?signature|placeholder|example|todo|changeme|dummy|fake)/i;
export function isSignatureRef(value) {
  if (typeof value !== "string") return false;
  if (value.length < 32 || value.length > 1024) return false;
  if (/[\u0000-\u0020\u007f]/.test(value)) return false;
  if (UNSIGNED_WORDS.test(value)) return false;
  if (/^(?:none|null|false|true|n\/a)[-_]*$/i.test(value)) return false;
  if (!/^[A-Za-z0-9+/=_-]+$/.test(value)) return false;
  // Repeated filler ("aaaa...", "unsigned-unsigned" shapes that
  // slip the word list via separators) is not a reference.
  const distinct = new Set(value.replace(/[-_=]/g, "")).size;
  if (distinct < 12) return false;
  return true;
}

const refuse = (reason) => Object.freeze({
  ok: false, reason, installAuthorized: false,
});

function snapshot(input, fields) {
  const out = {};
  for (const field of fields) out[field] = input[field];
  return out;
}

/** Assess an install plan. Pure; authorizes nothing to run. */
export function assessInstallPlan(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return refuse("not_an_object");
    }
    const i = snapshot(input, ["paused", "plan"]);
    if (i.paused !== false) return refuse("paused");
    const p = i.plan;
    if (!p || typeof p !== "object" || Array.isArray(p)) {
      return refuse("plan_invalid");
    }
    for (const key of Object.keys(p)) {
      if (!PLAN_KEYS.has(key)) return refuse("plan_unknown_key");
    }
    const plan = snapshot(p, [...PLAN_KEYS]);
    if (!INSTALL_CHANNELS.includes(plan.channel)) {
      return refuse("channel_invalid");
    }
    if (!TOKEN.test(plan.platform ?? "") || !TOKEN.test(plan.arch ?? "")) {
      return refuse("platform_invalid");
    }
    if (plan.pipeToShell !== false) return refuse("pipe_to_shell_refused");
    if (plan.termsShown !== true || plan.termsAccepted !== true) {
      return refuse("terms_not_accepted");
    }
    if (plan.licenceNoticeShown !== true) {
      return refuse("licence_notice_not_shown");
    }
    let url;
    try {
      url = new URL(plan.url);
    } catch {
      return refuse("url_invalid");
    }
    if (
      url.protocol !== "https:" || url.username || url.password ||
      RESERVED_HOST.test(url.hostname) ||
      /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) ||
      url.hostname.includes(":")
    ) {
      return refuse("url_not_allowed");
    }
    if (!SHA256.test(plan.sha256 ?? "")) return refuse("digest_missing");
    if (!isSignatureRef(plan.signature)) {
      return refuse("signature_missing");
    }
    if (
      !Number.isSafeInteger(plan.sizeBytes) ||
      plan.sizeBytes <= 0 || plan.sizeBytes > MAX_INSTALL_BYTES
    ) {
      return refuse("size_invalid");
    }
    if (
      !Number.isSafeInteger(plan.diskFreeBytes) ||
      plan.diskFreeBytes < plan.sizeBytes * 2
    ) {
      return refuse("insufficient_disk");
    }
    if (plan.requiresAdmin !== false && plan.adminConsent !== true) {
      return refuse("admin_not_consented");
    }
    if (plan.installScope !== "user" && plan.adminConsent !== true) {
      return refuse("scope_not_user");
    }
    if (plan.pathChange === true) {
      if (plan.pathConsent !== true) return refuse("path_not_consented");
      if (plan.pathReversible !== true) return refuse("path_not_reversible");
    } else if (plan.pathChange !== false) {
      return refuse("path_change_invalid");
    }
    if (plan.bundledOffers !== false) return refuse("bundled_offers_refused");
    if (plan.telemetryBundled !== false) {
      return refuse("telemetry_bundled_refused");
    }
    if (plan.signupBundled !== false) return refuse("signup_bundled_refused");
    if (plan.atomicReplace !== true) return refuse("atomic_replace_missing");
    if (plan.rollbackAvailable !== true) return refuse("rollback_missing");
    return Object.freeze({
      ok: true,
      installAuthorized: true,
      channel: plan.channel,
      verifyBeforeExecute: true,
      sha256: plan.sha256,
    });
  } catch {
    return refuse("invalid_input");
  }
}

/**
 * Uninstall contract: removing the binary never deletes user
 * config, keys, or history unless purge was chosen explicitly
 * as its own action. Pure decision, deletes nothing.
 */
export function assessUninstall(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return refuse("not_an_object");
    }
    const i = snapshot(input, ["purgeConfig", "purgeConsent"]);
    if (i.purgeConfig === true && i.purgeConsent !== true) {
      return refuse("purge_not_consented");
    }
    if (i.purgeConfig !== true && i.purgeConfig !== false &&
        i.purgeConfig !== undefined) {
      return refuse("purge_invalid");
    }
    return Object.freeze({
      ok: true,
      removeBinary: true,
      purgeConfig: i.purgeConfig === true,
      preserveConfig: i.purgeConfig !== true,
    });
  } catch {
    return refuse("invalid_input");
  }
}
