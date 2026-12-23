// Egress allowlist, default deny (legal peer nordicnode008@gmail.com,
// 2026-12-23, egress f3440c6f; docs/egress-allowlist.md).
//
// Busker must not phone home to upstream: Zen/auth/Console/share,
// auto-update, models catalog, app proxy, Exa-by-default, telemetry,
// usage/ads network calls and Figma are denied. The only allowed
// network egress is what the user explicitly configured: their own
// BYOK provider (direct device -> provider, their key, their bill)
// or an MCP server they configured, plus loopback for the local
// fork serve/mock. Everything else — including unknown hosts — is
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
];

function hostMatches(host, list) {
  return list.some((entry) => host === entry || host.endsWith(`.${entry}`));
}

// BYOK hosts match exactly: a subdomain of a provider host is not
// the provider API and must not inherit the BYOK allowance.
function hostExact(host, list) {
  return list.includes(host);
}

function isLoopback(host) {
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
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
  if (parsed.protocol !== "https:" && !isLoopback(host)) {
    return { allow: false, category: "insecure", reason: "non-HTTPS egress denied", host };
  }
  if (isLoopback(host)) {
    return { allow: true, category: "loopback", reason: "local fork serve/mock", host };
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

export function assertEgressAllowed(url, options) {
  const decision = egressDecision(url, options);
  if (!decision.allow) {
    throw new Error(`egress denied (${decision.category}): ${decision.host ?? url} — ${decision.reason}`);
  }
  return decision;
}
