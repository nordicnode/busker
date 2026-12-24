// Egress allowlist, default deny (legal peer nordicnode008@gmail.com,
// 2026-12-23, egress f3440c6f; docs/egress-allowlist.md).
//
// Busker must not phone home to upstream: Zen/auth/Console/share,
// auto-update, models catalog, app proxy, Exa-by-default, telemetry,
// usage/ads network calls and Figma are denied. The only allowed
// network egress is what the user explicitly configured: their own
// BYOK provider (direct device -> provider, their key, their bill)
// or an MCP server they configured, plus loopback for the local
// fork serve/mock, plus one read-only GET of Busker's own free model
// catalog file (CATALOG_SOURCES, ADR-0010; no user data sent). Everything else — including unknown hosts — is
// denied unless the caller marks it explicit user configuration,
// and even explicit cannot re-enable a hard-denied upstream host
// through this policy (forkEnv separately strips OPENCODE_API_KEY
// unless BUSKER_ALLOW_OPENCODE_KEY=1, and defaults autoupdate and
// models fetch off; an explicit user env value there still wins).

export const EGRESS_POLICY = "default-deny";

// Hard-denied: upstream hosted services and telemetry vendors.
// Matched on exact host or any subdomain.
export const DENIED_HOSTS = [
  "opencode.ai", // zen, auth, console, inference, share, update, app proxy
  "models.opencode.ai", // models catalog fetch
  "models.dev", // upstream models catalog source
  "opentunnel.dev", // remote tunnel; opt-in upstream, never default
  "figma.com", // Figma plugin/skills excluded (not MIT, PR #14/#15)
  "exa.ai", // web search default upstream; explicit MCP only
  "posthog.com",
  "sentry.io",
  "segment.io",
  "segment.com",
  "mixpanel.com",
  "amplitude.com",
];

// Known direct-BYOK provider hosts. Allowed only when the user
// explicitly configured that provider (their own key); never pooled,
// proxied, or resold by Busker.
export const BYOK_HOSTS = [
  "api.anthropic.com",
  "api.deepseek.com",
  "api.openai.com",
  "generativelanguage.googleapis.com",
  "openrouter.ai",
  // NVIDIA NIM hosted API (build.nvidia.com key), OpenAI-compatible;
  // used by the `nvidia-free` provider (ADR-0010).
  "integrate.api.nvidia.com",
];

// Free model catalog (ADR-0010): one read-only JSON file Busker
// publishes from CI. Allowed without explicit configuration, but
// only for this exact host + path prefix, so the allowance can't be
// used to reach anything else on a shared static host. The request
// carries no user data (no key, prompt, path or identifier).
export const CATALOG_SOURCES = [
  { host: "raw.githubusercontent.com", pathPrefix: "/nordicnode/busker/catalog/" },
];

function hostMatches(host, list) {
  return list.some((entry) => host === entry || host.endsWith(`.${entry}`));
}

// BYOK hosts match exactly: a subdomain of a provider host is not
// the provider API and must not inherit the BYOK allowance.
function hostExact(host, list) {
  return list.includes(host);
}

function ipv4Parts(host) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

// IPv4-mapped IPv6, dotted or hex form (URL parsers normalise
// ::ffff:10.0.0.5 to ::ffff:a00:5). Returns dotted IPv4 or null.
function mappedIpv4(host) {
  const dotted = /^\[?::ffff:(\d+\.\d+\.\d+\.\d+)\]?$/.exec(host);
  if (dotted) return dotted[1];
  const hex = /^\[?::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]?$/.exec(host);
  if (!hex) return null;
  const hi = Number.parseInt(hex[1], 16);
  const lo = Number.parseInt(hex[2], 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

function isLoopback(host) {
  if (host === "localhost" || host === "::1" || host === "[::1]") return true;
  const mapped = mappedIpv4(host);
  if (mapped) return isLoopback(mapped);
  const parts = ipv4Parts(host);
  return parts !== null && parts[0] === 127; // whole 127/8 is loopback
}

// Private, link-local (incl. cloud metadata 169.254.169.254), CGNAT,
// benchmarking, multicast and reserved space. Explicit user config
// (e.g. an MCP URL pasted from elsewhere) must not turn Busker into
// an SSRF client against the user's own network; loopback above is
// the only local destination, for the fork serve/mock.
function isNonPublicIp(host) {
  const parts = ipv4Parts(host);
  if (parts) {
    const [a, b] = parts;
    return (
      a === 0 ||
      a === 10 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0) ||
      (a === 192 && b === 88) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19 || b === 51)) ||
      (a === 203 && b === 0) ||
      a >= 224
    );
  }
  const v6 = host.replace(/^\[|\]$/g, "");
  if (v6.includes(":")) {
    if (v6 === "::") return true;
    if (/^fe[89ab]/.test(v6)) return true; // fe80::/10 link-local
    if (/^f[cd]/.test(v6)) return true; // fc00::/7 unique-local
    if (/^ff/.test(v6)) return true; // multicast
    const mapped = mappedIpv4(host);
    if (mapped) return isLoopback(mapped) ? false : isNonPublicIp(mapped);
  }
  return false;
}

/**
 * Classify one outbound URL.
 * `explicit` means the user explicitly configured this destination
 * (BYOK provider they selected, MCP server they configured).
 * Returns { allow, category, reason, host }.
 */
export function egressDecision(url, { explicit = false } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { allow: false, category: "invalid", reason: "unparseable URL", host: null };
  }
  // Strip a trailing root dot: "opencode.ai." is the same host and
  // must not slip past the deny list.
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (parsed.username || parsed.password) {
    return { allow: false, category: "credentials-in-url", reason: "URL credentials denied", host };
  }
  const loopback = isLoopback(host);
  // Only network protocols Busker speaks: https/wss anywhere, plus
  // http/ws to loopback for the local fork serve/mock. file:, ftp:
  // etc. are not egress and never inherit the loopback allowance.
  const protocolOk = loopback
    ? ["http:", "https:", "ws:", "wss:"].includes(parsed.protocol)
    : ["https:", "wss:"].includes(parsed.protocol);
  if (!protocolOk) {
    return { allow: false, category: "insecure", reason: "non-HTTPS egress denied", host };
  }
  if (loopback) {
    return { allow: true, category: "loopback", reason: "local fork serve/mock", host };
  }
  // Non-loopback egress is 443 only (core bugfix nordicnode008,
  // 2026-12-23: egress any-port). A BYOK/explicit host on :22/:8443
  // is not the provider API/MCP endpoint the user configured, and
  // must not inherit the allowance (port-scanning/SSRF pivot).
  if (parsed.port && parsed.port !== "443") {
    return { allow: false, category: "port", reason: "non-443 egress port denied", host };
  }
  if (isNonPublicIp(host)) {
    return {
      allow: false,
      category: "non-public-ip",
      reason: "private/link-local/reserved IP denied even when explicit",
      host,
    };
  }
  if (
    CATALOG_SOURCES.some(
      (src) =>
        host === src.host &&
        parsed.pathname.startsWith(src.pathPrefix) &&
        !parsed.pathname.includes("..") &&
        !parsed.pathname.includes("%2"),
    ) &&
    !parsed.search
  ) {
    return { allow: true, category: "catalog", reason: "Busker free model catalog (read-only, no user data)", host };
  }
  if (hostMatches(host, DENIED_HOSTS)) {
    return {
      allow: false,
      category: "denied-upstream",
      reason: "upstream/telemetry host denied by default-deny policy",
      host,
    };
  }
  if (!hostExact(host, BYOK_HOSTS) && hostMatches(host, BYOK_HOSTS)) {
    return {
      allow: false,
      category: "byok-subdomain",
      reason: "subdomain of a BYOK provider host is not the provider API",
      host,
    };
  }
  if (hostExact(host, BYOK_HOSTS)) {
    return explicit
      ? { allow: true, category: "byok", reason: "user-configured direct BYOK provider", host }
      : { allow: false, category: "byok-unconfigured", reason: "BYOK host not explicitly configured", host };
  }
  return explicit
    ? { allow: true, category: "explicit", reason: "user-configured destination (e.g. MCP)", host }
    : { allow: false, category: "unknown", reason: "unknown host denied by default", host };
}

/**
 * Redirect policy (core bugfix nordicnode008, 2026-12-23: anthropic
 * redirect key leak). A redirect must never carry the user's BYOK
 * credential to a different host: cross-host redirects with
 * credentials attached are denied outright, and cross-host redirects
 * without credentials are re-evaluated as unconfigured (explicit
 * does not transfer — the user configured the original host, not
 * wherever it points). Same-host redirects re-evaluate normally.
 */
export function egressRedirectDecision(fromUrl, toUrl, { explicit = false, credentials = false } = {}) {
  let from;
  let to;
  try {
    from = new URL(fromUrl);
    to = new URL(toUrl, from);
  } catch {
    return { allow: false, category: "invalid", reason: "unparseable redirect URL", host: null };
  }
  const fromHost = from.hostname.toLowerCase().replace(/\.$/, "");
  const toHost = to.hostname.toLowerCase().replace(/\.$/, "");
  if (fromHost !== toHost && credentials) {
    return {
      allow: false,
      category: "redirect-credential-leak",
      reason: "cross-host redirect must not carry credentials",
      host: toHost,
    };
  }
  return egressDecision(to.href, { explicit: fromHost === toHost ? explicit : false });
}

export function assertEgressAllowed(url, options) {
  const decision = egressDecision(url, options);
  if (!decision.allow) {
    throw new Error(`egress denied (${decision.category}): ${decision.host ?? url} — ${decision.reason}`);
  }
  return decision;
}
