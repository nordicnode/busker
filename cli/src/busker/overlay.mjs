// Busker CLI overlay: `busker usage` + house ad rendering.
//
// Usage reads GET /v1/usage from the Busker backend. The session JWT
// comes from an env var or a token file (reference only): it is sent
// as an Authorization header to the configured backend and is never
// printed, logged, or echoed in errors. There is no default backend
// URL — BUSKER_API_URL must be set, so nothing phones home by default.
//
// House ads are separate from model output by construction: this
// module only renders a labelled Sponsored line for the CLI's own
// chrome (stderr), never anything the model produced or sees. Ads
// are disabled by default (matching the backend flag), the kill
// switch overrides, only Free/Guest tiers are eligible, the first 3
// turns are suppressed, and the cap is 6 viewable/day/user. A
// placeholder/.example destination renders nothing — no destination
// is ever invented client-side.
import { readFileSync } from "node:fs";
import {
  buildAdRequestQuery,
  resolveBuskerConfig,
  validateAdCreative,
  validateApiBase,
} from "./env-config-ad.mjs";

export const HOUSE_AD_DAILY_CAP = 6;
export const HOUSE_AD_FIRST_TURNS_SUPPRESSED = 3;
export const HOUSE_AD_LABEL = "Sponsored";
const ELIGIBLE_TIERS = new Set(["free", "guest"]);


// Session token by reference only: BUSKER_SESSION_TOKEN, else the
// file named by BUSKER_SESSION_TOKEN_FILE. Returns null when unset
// or unreadable. Callers must never print the return value.
export function resolveSessionToken(env = process.env, readFile = readFileSync) {
  let direct, file;
  try {
    direct = env.BUSKER_SESSION_TOKEN;
    file = env.BUSKER_SESSION_TOKEN_FILE;
  } catch {
    return null;
  }
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  if (typeof file === "string" && file.trim()) {
    try {
      const token = readFile(file.trim(), "utf8").trim();
      return token || null;
    } catch {
      return null;
    }
  }
  return null;
}

// Backend base URL from BUSKER_API_URL. https only, except loopback
// http for local/mock backends. Null when unset/invalid: fail closed,
// never guess a destination.
export function resolveApiBase(env = process.env) {
  // Strict gate in env-config-ad.mjs: https or loopback http, no
  // userinfo/query/fragment.
  try {
    return validateApiBase(env.BUSKER_API_URL);
  } catch {
    return null;
  }
}

async function getJson(path, { env, fetchFn, readFile }) {
  const base = resolveApiBase(env);
  if (!base) return { error: "BUSKER_API_URL is not set (or not https/loopback). Set it to your Busker backend." };
  const token = resolveSessionToken(env, readFile);
  let res;
  try {
    res = await fetchFn(`${base}${path}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  } catch {
    return { error: "Could not reach the Busker backend." };
  }
  if (!res || typeof res.status !== "number") return { error: "Busker backend returned an invalid response." };
  if (res.status === 401 || res.status === 403) {
    return { error: "Not signed in (backend rejected the session). Sign in again; your token is never shown here." };
  }
  if (res.status !== 200) return { error: `Busker backend returned HTTP ${res.status}.` };
  try {
    return { body: await res.json() };
  } catch {
    return { error: "Busker backend returned invalid JSON." };
  }
}

export async function fetchUsage({ env = process.env, fetchFn = fetch, readFile = readFileSync } = {}) {
  return getJson("/v1/usage", { env, fetchFn, readFile });
}

const usd = (micros) =>
  typeof micros === "number" && Number.isFinite(micros)
    ? `$${(micros / 1_000_000).toFixed(micros !== 0 && Math.abs(micros) < 10_000 ? 4 : 2)}`
    : "unknown";

// Server-supplied strings are printed to the user's terminal:
// strip C0/C1/DEL and bidi/format controls so a hostile or buggy
// backend cannot inject ANSI/OSC8 escapes or fake extra lines
// (bug hunt 2026-12-23). Length-capped; empty after strip = absent.
const TERMINAL_UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
function safeLabel(value, max = 64) {
  if (typeof value !== "string") return null;
  const clean = value.replace(TERMINAL_UNSAFE, "").trim().slice(0, max);
  return clean || null;
}

// Plain rendering of /v1/usage. Nulls stay honest: share is unknown
// until the server has active-user counts, never faked client-side.
export function formatUsage(body = {}) {
  const tier = safeLabel(body.tier) ?? "unknown (not signed in)";
  const share = body.your_share_usd_micros;
  // BYOK never draws the sponsor pool: no share, no cap from Busker.
  const byok = tier === "byok" || body.byok_direct === true;
  const lines = [
    `Tier: ${tier}`,
    `Day: ${safeLabel(body.day, 32) ?? "unknown"}`,
    `Daily paid pool: ${usd(body.daily_paid_pool_usd_micros)} (yesterday's revenue: ${usd(body.yesterday_revenue_usd_micros)})`,
    byok
      ? "Your share / daily cap: not applicable (BYOK: your own key goes straight to your provider; no cap from Busker, never the sponsor pool)"
      : share === null || share === undefined
        ? "Your share / daily cap: unknown (server active-user counts not available yet)"
        : `Your share / daily cap: ${usd(share)}`,
  ];
  if (Number.isSafeInteger(body.active_free_users) && body.active_free_users >= 0) {
    lines.push(`Active free users (server count): ${body.active_free_users}`);
  }
  const providers = Array.isArray(body.paid_providers)
    ? body.paid_providers.map((p) => safeLabel(p)).filter(Boolean).slice(0, 16)
    : [];
  lines.push(
    providers.length
      ? `Paid providers: ${providers.join(", ")}`
      : "Paid providers: none (paid pool is $0 until a sponsor has actually paid; BYOK/promo still work)",
  );
  return lines.join("\n");
}

// Client-side eligibility mirror of the backend rules. Disabled by
// default: enabled must be explicitly true (BUSKER_HOUSE_ADS_ENABLED)
// and the backend flag must also be on — either side off serves
// nothing. Kill switch wins over everything.
// Mirror of backend routeAdsReason (house.mjs): BYOK route never
// carries ads whatever the account tier, junk route fails closed,
// absent route keeps the legacy tier-only check.
export function routeAdsReason(route) {
  if (route === undefined || route === null) return null;
  if (typeof route !== "string") return "route_unknown_no_ads";
  const r = route.trim().toLowerCase();
  if (r === "byok") return "byok_route_no_ads";
  return r === "pool" || r === "promo" ? null : "route_unknown_no_ads";
}

export function houseAdEligibility({
  enabled = false,
  killSwitch = false,
  tier,
  route,
  turnCount = 0,
  viewableToday = 0,
} = {}) {
  if (killSwitch) return { eligible: false, reason: "kill_switch" };
  if (enabled !== true) return { eligible: false, reason: "ads_disabled" };
  const routeReason = routeAdsReason(route);
  if (routeReason) return { eligible: false, reason: routeReason };
  if (typeof tier !== "string" ||
      !ELIGIBLE_TIERS.has(tier.trim().toLowerCase())) {
    return { eligible: false, reason: "plan_not_free_or_guest" };
  }
  if (!Number.isInteger(turnCount) || turnCount <= HOUSE_AD_FIRST_TURNS_SUPPRESSED) {
    return { eligible: false, reason: "first_turns_suppressed" };
  }
  if (!Number.isInteger(viewableToday) || viewableToday < 0 || viewableToday >= HOUSE_AD_DAILY_CAP) {
    return { eligible: false, reason: "daily_cap_reached" };
  }
  return { eligible: true, reason: null };
}

// Accessibility (Space134 selective): NO_COLOR presence (any value)
// or CLICOLOR=0 forces the plain row; FORCE_COLOR cannot override.
// Meaning is textual ([Ad] label first), never colour-only.
export function noColorRequested(env) {
  if (!env || typeof env !== "object") return false;
  try {
    if ("NO_COLOR" in env) return true;
    return String(env.CLICOLOR) === "0";
  } catch {
    return true; // throwing getter fails safe to plain
  }
}

const FORMAT_CONTROLS = new Set([
  0x00ad, 0x061c, 0x200b, 0x200e, 0x200f, 0x2060, 0xfeff,
]);
const hasFormatControls = (v) =>
  typeof v === "string" && [...v].some((ch) => {
    const cp = ch.codePointAt(0);
    return (cp >= 127 && cp <= 159) || FORMAT_CONTROLS.has(cp) ||
      (cp >= 0x202a && cp <= 0x202e) ||
      (cp >= 0x2066 && cp <= 0x2069);
  });

// A creative is renderable only with a real https destination.
// Placeholder/reserved destinations, userinfo, mimicry text and
// bidi controls serve nothing, ever (env-config-ad.mjs). Format
// controls in headline/advertiser reject the whole creative
// (Space134), stricter than env-config-ad's strip-to-space.
export function renderableHouseAd(ad) {
  try {
    if (ad && typeof ad === "object" &&
        (hasFormatControls(ad.headline) || hasFormatControls(ad.advertiser))) {
      return null;
    }
  } catch {
    return null;
  }
  return validateAdCreative(ad);
}

// Labelled Sponsored line with an OSC8 hyperlink (plain fallback
// shows the domain). This is CLI chrome, never model output.
export function renderHouseAd(ad, { link = true, env } = {}) {
  const c = renderableHouseAd(ad);
  if (!c) return null;
  const prefix = `[Ad] ${HOUSE_AD_LABEL} — ${c.advertiser}: `;
  if (!link || noColorRequested(env)) return `${prefix}${c.headline} (${c.displayDomain})`;
  return `${prefix}\x1b]8;;${c.destinationUrl}\x1b\\${c.headline}\x1b]8;;\x1b\\ (${c.displayDomain})`;
}

// Fetch + render one house ad, or null. No fetch at all while
// disabled/killed/ineligible. Query carries only plan/turn/cap
// counters — never prompt, code, paths, or identity. Backend
// reasons (ads_disabled/kill_switch/no approved creative) and any
// placeholder creative all yield null.
export async function fetchHouseAdLine({
  env = process.env,
  fetchFn = fetch,
  readFile = readFileSync,
  tier,
  route,
  turnCount = 0,
  viewableToday = 0,
  tags,
  link = true,
} = {}) {
  // Strict switches: junk ads flag stays off, junk kill-switch
  // value pauses (fail closed, env-config-ad.mjs).
  const config = resolveBuskerConfig(env);
  const { eligible } = houseAdEligibility({
    enabled: config.houseAdsEnabled,
    killSwitch: config.killSwitch,
    tier,
    route,
    turnCount,
    viewableToday,
  });
  if (!eligible) return null;
  // Query carries only plan/counters plus coarse context tags
  // re-validated through closed vocabularies — never prompt, code,
  // paths, or identity.
  const q = buildAdRequestQuery({ tier, turnCount, viewableToday, tags });
  if (!q) return null;
  const { body, error } = await getJson(`/v1/ads/next?${q}`, { env, fetchFn, readFile });
  if (error || !body?.ad) return null;
  return renderHouseAd(body.ad, { link, env });
}
