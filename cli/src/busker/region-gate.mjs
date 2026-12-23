// Region eligibility gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported region 4,461 B sha256 9ab6d0bf… —
// the exact paste never arrived HAL-side, so this is a
// repo-native selective landing, not verbatim).
//
// DeepSeek direct (own key) is excluded in the EEA, UK and
// Switzerland; that exclusion is enforced here, fail closed:
// a restricted provider with an unknown/garbled region denies,
// never assumes eligibility. Unrestricted providers are not
// region-gated by this module.
//
// Plan 9.4: VPN/hosting-ASN signals shrink the allowance
// (4 h vs 5 h, factor 0.8), they never ban. Plan 9.3: quotas are
// never keyed on IP — this module takes only a host-supplied
// coarse country signal, reads no IP, network, env or clock,
// and echoes no junk input back.
//
// Policy enforcement, not legal clearance. It enables no
// provider or route; DeepSeek stays direct-BYOK only, never
// pooled/proxied/resold, and serving stays disabled.

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

// EU27 + Iceland, Liechtenstein, Norway (EEA), plus GB and CH.
export const DEEPSEEK_EXCLUDED_REGIONS = Object.freeze([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR",
  "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL",
  "PL", "PT", "RO", "SK", "SI", "ES", "SE",
  "IS", "LI", "NO", "GB", "CH",
]);

export const REGION_RESTRICTED_PROVIDERS = Object.freeze({
  deepseek: DEEPSEEK_EXCLUDED_REGIONS,
});

// Plan 9.4 smaller allowance on VPN/hosting signals, not a ban.
export const VPN_ALLOWANCE_FACTOR = 0.8;

function safeGet(object, key) {
  try {
    return { ok: true, value: object?.[key] };
  } catch {
    return { ok: false, value: undefined };
  }
}

// Normalise a host country signal to alpha-2 uppercase, or null.
// Accepts a bare code ("gb") or a locale whose region part is
// alpha-2 ("en-GB"); subdivisions ("en-GB-ENG"), numeric
// regions ("es-419"), full names and junk yield null (unknown),
// never a guessed country.
export function normalizeRegion(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (/^[A-Za-z]{2}$/.test(trimmed)) return trimmed.toUpperCase();
  const locale = /^[A-Za-z]{2,3}[-_]([A-Za-z]{2})$/.exec(trimmed);
  return locale ? locale[1].toUpperCase() : null;
}

function cleanProvider(value) {
  return typeof value === "string" && TOKEN.test(value)
    ? value.toLowerCase()
    : null;
}

// Decide region eligibility for one provider. Input is read
// once (getters cannot flip between check and use):
//   { provider, region, vpn, hostingAsn }
// region is the host's coarse country signal (code or locale).
// Returns a frozen { allowed, reason, region, allowanceFactor }.
// allowanceFactor applies plan 9.4 on explicit VPN/hosting
// signals only; it never turns an allow into a ban, and a
// region denial reports factor 0.
export function regionDecision(input = {}) {
  const record = input !== null && typeof input === "object" &&
      !Array.isArray(input)
    ? input
    : null;
  if (!record) {
    return Object.freeze({
      allowed: false, reason: "invalid_region_input",
      region: null, allowanceFactor: 0,
    });
  }
  const providerGot = safeGet(record, "provider");
  const regionGot = safeGet(record, "region");
  const vpnGot = safeGet(record, "vpn");
  const hostingGot = safeGet(record, "hostingAsn");
  if (!providerGot.ok || !regionGot.ok || !vpnGot.ok ||
      !hostingGot.ok) {
    return Object.freeze({
      allowed: false, reason: "region_unreadable",
      region: null, allowanceFactor: 0,
    });
  }
  const provider = cleanProvider(providerGot.value);
  if (!provider) {
    return Object.freeze({
      allowed: false, reason: "invalid_provider",
      region: null, allowanceFactor: 0,
    });
  }
  const region = normalizeRegion(regionGot.value);
  const allowanceFactor = vpnGot.value === true ||
      hostingGot.value === true
    ? VPN_ALLOWANCE_FACTOR
    : 1;
  const excluded = REGION_RESTRICTED_PROVIDERS[provider];
  if (!excluded) {
    return Object.freeze({
      allowed: true, reason: "region_unrestricted",
      region, allowanceFactor,
    });
  }
  if (region === null) {
    // Restricted provider, unknown region: fail closed.
    return Object.freeze({
      allowed: false, reason: "region_unknown_restricted",
      region: null, allowanceFactor: 0,
    });
  }
  if (excluded.includes(region)) {
    return Object.freeze({
      allowed: false, reason: "region_excluded",
      region, allowanceFactor: 0,
    });
  }
  return Object.freeze({
    allowed: true, reason: "region_allowed",
    region, allowanceFactor,
  });
}

export function regionAllowed(input) {
  return regionDecision(input).allowed;
}
