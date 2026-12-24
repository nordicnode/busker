// Update gate: no silent download or install, ever.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// update module (2026-12-23, reported 11,466 B, ok48; exact
// paste not received HAL-side, so this implements the reported
// intent, not verbatim bytes — precedent PR #34/#37/#53).
//
// Upstream auto-update stays disabled in forkEnv. This is the
// contract any future Busker update check must pass: the check
// itself is opt-in, sends only version/platform/arch/channel,
// and can at most notify. Installing additionally needs explicit
// per-update consent, a signed manifest with a SHA-256 digest
// over HTTPS from a non-reserved host, a strictly newer version
// (no downgrade, prereleases only on the prerelease channel),
// shown changelog and licence/terms state, and a rollback plan.
// Paused (kill-switch) always wins. Nothing here fetches,
// downloads, or executes anything. Policy enforcement only, not
// legal clearance; no licence assumed or granted, ship NO-GO,
// update host/signing remain Mikey decisions.

export const UPDATE_CHANNELS = Object.freeze(["stable", "prerelease"]);
export const UPDATE_CHECK_FIELDS = Object.freeze([
  "version", "platform", "arch", "channel",
]);
export const MAX_UPDATE_BYTES = 512 * 1024 * 1024;

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;
const SHA256 = /^[0-9a-f]{64}$/;
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/;
const RESERVED_HOST =
  /(^|\.)example(\.|$)|\.(invalid|localhost|test|internal|local)$/i;
const MANIFEST_KEYS = new Set([
  "version", "channel", "platform", "arch", "url", "sha256",
  "signature", "sizeBytes", "changelogShown", "termsVersion",
  "licenceNoticeShown", "rollbackAvailable",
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
  ok: false, reason, action: "none", installAuthorized: false,
});

function parseVersion(value) {
  if (typeof value !== "string" || value.length > 64) return null;
  const m = SEMVER.exec(value);
  if (!m) return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (parts.some((n) => !Number.isSafeInteger(n))) return null;
  return { parts, prerelease: m[4] ?? null };
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a.parts[i] !== b.parts[i]) return a.parts[i] < b.parts[i] ? -1 : 1;
  }
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  return comparePrerelease(a.prerelease, b.prerelease);
}

// SemVer 2.0.0 section 11: dot-separated identifiers compared one by
// one; numeric identifiers numerically and below alphanumeric ones;
// a shorter list ranks lower when all preceding identifiers match.
// A plain string compare (the previous code) ranked "rc.10" below
// "rc.9", so rc.10 was refused as not_newer and an rc.9 manifest was
// offered as an "update" over rc.10, i.e. a downgrade.
function comparePrerelease(a, b) {
  const as = a.split(".");
  const bs = b.split(".");
  const n = Math.min(as.length, bs.length);
  for (let i = 0; i < n; i += 1) {
    const x = as[i];
    const y = bs[i];
    if (x === y) continue;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      const bx = BigInt(x);
      const by = BigInt(y);
      if (bx !== by) return bx < by ? -1 : 1;
      continue;
    }
    if (xNum) return -1;
    if (yNum) return 1;
    return x < y ? -1 : 1;
  }
  if (as.length === bs.length) return 0;
  return as.length < bs.length ? -1 : 1;
}

function snapshot(input, fields) {
  const out = {};
  for (const field of fields) out[field] = input[field];
  return out;
}

/**
 * The only payload an update check may send. Identity, repo,
 * path, account, and usage fields are not representable; junk
 * fails closed to null (no check).
 */
export function buildUpdateCheckPayload(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return null;
    }
    const i = snapshot(input, [
      "optedIn", "paused", "version", "platform", "arch", "channel",
    ]);
    if (i.paused !== false || i.optedIn !== true) return null;
    if (!parseVersion(i.version)) return null;
    if (!TOKEN.test(i.platform ?? "") || !TOKEN.test(i.arch ?? "")) {
      return null;
    }
    if (!UPDATE_CHANNELS.includes(i.channel)) return null;
    return Object.freeze({
      version: i.version, platform: i.platform,
      arch: i.arch, channel: i.channel,
    });
  } catch {
    return null;
  }
}

/**
 * Assess a fetched manifest against consent state. Pure: the
 * caller fetched (or not) elsewhere; this never downloads or
 * installs. `notify` is the ceiling without per-update consent.
 */
export function assessUpdate(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return refuse("not_an_object");
    }
    const i = snapshot(input, [
      "paused", "checkOptedIn", "installConsent", "currentVersion",
      "channel", "platform", "arch", "acceptedTermsVersion",
      "manifest",
    ]);
    if (i.paused !== false) return refuse("paused");
    if (i.checkOptedIn !== true) return refuse("check_not_opted_in");
    const current = parseVersion(i.currentVersion);
    if (!current) return refuse("current_version_invalid");
    if (!UPDATE_CHANNELS.includes(i.channel)) return refuse("channel_invalid");
    if (!TOKEN.test(i.platform ?? "") || !TOKEN.test(i.arch ?? "")) {
      return refuse("platform_invalid");
    }
    const m = i.manifest;
    if (!m || typeof m !== "object" || Array.isArray(m)) {
      return refuse("manifest_invalid");
    }
    for (const key of Object.keys(m)) {
      if (!MANIFEST_KEYS.has(key)) return refuse("manifest_unknown_key");
    }
    const manifest = snapshot(m, [...MANIFEST_KEYS]);
    const next = parseVersion(manifest.version);
    if (!next) return refuse("manifest_version_invalid");
    if (compareVersions(next, current) <= 0) {
      return refuse("not_newer");
    }
    if (next.prerelease !== null && i.channel !== "prerelease") {
      return refuse("prerelease_on_stable");
    }
    if (manifest.channel !== i.channel) return refuse("channel_mismatch");
    if (manifest.platform !== i.platform || manifest.arch !== i.arch) {
      return refuse("platform_mismatch");
    }
    let url;
    try {
      url = new URL(manifest.url);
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
    if (!SHA256.test(manifest.sha256 ?? "")) return refuse("digest_missing");
    if (!isSignatureRef(manifest.signature)) {
      return refuse("signature_missing");
    }
    if (
      !Number.isSafeInteger(manifest.sizeBytes) ||
      manifest.sizeBytes <= 0 || manifest.sizeBytes > MAX_UPDATE_BYTES
    ) {
      return refuse("size_invalid");
    }
    if (manifest.changelogShown !== true) return refuse("changelog_not_shown");
    if (manifest.licenceNoticeShown !== true) {
      return refuse("licence_notice_not_shown");
    }
    if (manifest.rollbackAvailable !== true) return refuse("rollback_missing");
    if (
      typeof manifest.termsVersion !== "string" ||
      !TOKEN.test(manifest.termsVersion)
    ) {
      return refuse("terms_version_invalid");
    }
    // Changed terms need fresh acceptance before install; the
    // user may still be notified that an update exists.
    const termsCurrent = manifest.termsVersion === i.acceptedTermsVersion;
    if (i.installConsent !== true || !termsCurrent) {
      return Object.freeze({
        ok: true,
        action: "notify",
        installAuthorized: false,
        reason: i.installConsent !== true
          ? "install_consent_missing" : "terms_reacceptance_required",
        version: manifest.version,
      });
    }
    return Object.freeze({
      ok: true,
      action: "install",
      installAuthorized: true,
      version: manifest.version,
      sha256: manifest.sha256,
      sizeBytes: manifest.sizeBytes,
    });
  } catch {
    return refuse("invalid_input");
  }
}
