// Security release gate: a build ships only with a clean
// secret scan, no known critical/high dependency findings, an
// SBOM, and checksummed artefacts over TLS-only endpoints.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// security module (2026-12-23, reported 17,054 B sha256
// 8ec5efe5..., ok49; exact paste not received HAL-side, so this
// implements the reported intent, not verbatim bytes — precedent
// PR #34/#37/#53).
//
// Contract: secret-shaped material in scanned text refuses the
// release (findings are counted, never echoed), dependency
// findings at critical/high block while unknown severity fails
// closed, endpoints must be https with no userinfo/IP-literal/
// reserved host, artefact checksums must be sha256 hex, and
// the gate only ever reports readiness — releaseAuthorized is
// always false; shipping remains Mikey's call under ship NO-GO.
// Policy enforcement only, not a security audit or clearance.

export const BLOCKING_SEVERITIES = Object.freeze(["critical", "high"]);
const SEVERITIES = Object.freeze(["critical", "high", "medium", "low", "none"]);

const refuse = (reason) =>
  Object.freeze({ ok: false, reason, releaseAuthorized: false });

// Secret shapes: counted, never returned.
const SECRET_PATTERNS = Object.freeze([
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\b(?:api[_-]?key|secret|token|password)\s*[:=]\s*["'][^"'\s]{12,}["']/i,
]);
const SHA256 = /^[0-9a-f]{64}$/;
const RESERVED_HOST =
  /(^|\.)(example|invalid|test|localhost|local|internal)(\.|$)/i;

/** Count secret-shaped findings in text; never echoes them. */
export function scanForSecrets(text) {
  if (typeof text !== "string") return null;
  let count = 0;
  for (const pattern of SECRET_PATTERNS) {
    const matches = text.match(new RegExp(pattern, "g"));
    if (matches) count += matches.length;
  }
  return count;
}

/** Endpoints: https only, named public host, no userinfo. */
export function assessEndpoint(url) {
  try {
    if (typeof url !== "string" || url.length > 2048)
      return refuse("endpoint_invalid");
    const u = new URL(url);
    if (u.protocol !== "https:") return refuse("endpoint_not_tls");
    if (u.username || u.password) return refuse("endpoint_userinfo");
    if (/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) || u.hostname.includes(":"))
      return refuse("endpoint_ip_literal");
    if (!u.hostname.includes(".") || RESERVED_HOST.test(u.hostname))
      return refuse("endpoint_reserved_host");
    return Object.freeze({ ok: true, host: u.hostname, releaseAuthorized: false });
  } catch {
    return refuse("endpoint_invalid");
  }
}

/**
 * Assess release readiness. Junk or unknown severity fails
 * closed; readiness never authorises the release.
 */
export function assessReleaseSecurity(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input))
      return refuse("not_an_object");
    const i = {
      scannedText: input.scannedText,
      findings: input.findings,
      sbomPresent: input.sbomPresent,
      artefactSha256: input.artefactSha256,
      endpoints: input.endpoints,
    };
    const secrets = scanForSecrets(i.scannedText);
    if (secrets === null) return refuse("scan_missing");
    if (secrets > 0) return refuse("secrets_found");
    if (!Array.isArray(i.findings) || i.findings.length > 10000)
      return refuse("findings_invalid");
    for (const finding of i.findings) {
      const severity = finding?.severity;
      if (!SEVERITIES.includes(severity)) return refuse("severity_unknown");
      if (BLOCKING_SEVERITIES.includes(severity))
        return refuse("blocking_vulnerability");
    }
    if (i.sbomPresent !== true) return refuse("sbom_missing");
    if (typeof i.artefactSha256 !== "string" || !SHA256.test(i.artefactSha256))
      return refuse("checksum_missing");
    const endpoints = i.endpoints ?? [];
    if (!Array.isArray(endpoints) || endpoints.length > 64)
      return refuse("endpoints_invalid");
    for (const endpoint of endpoints) {
      const assessed = assessEndpoint(endpoint);
      if (!assessed.ok) return assessed;
    }
    return Object.freeze({
      ok: true,
      readyForReview: true,
      releaseAuthorized: false,
      findingCount: i.findings.length,
    });
  } catch {
    return refuse("unreadable_input");
  }
}
