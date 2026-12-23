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

export const HOUSE_AD_DAILY_CAP = 6;
export const HOUSE_AD_FIRST_TURNS_SUPPRESSED = 3;
export const HOUSE_AD_LABEL = "Sponsored";
const ELIGIBLE_TIERS = new Set(["free", "guest"]);

const truthy = (v) => ["1", "true", "yes"].includes(String(v ?? "").trim().toLowerCase());

// Session token by reference only: BUSKER_SESSION_TOKEN, else the
// file named by BUSKER_SESSION_TOKEN_FILE. Returns null when unset
// or unreadable. Callers must never print the return value.
export function resolveSessionToken(env = process.env, readFile = readFileSync) {
  const direct = env.BUSKER_SESSION_TOKEN;
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const file = env.BUSKER_SESSION_TOKEN_FILE;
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
  const raw = env.BUSKER_API_URL;
  if (typeof raw !== "string" || !raw.trim()) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;
  return url.origin + url.pathname.replace(/\/$/, "");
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

// Plain rendering of /v1/usage. Nulls stay honest: share is unknown
// until the server has active-user counts, never faked client-side.
export function formatUsage(body = {}) {
  const tier = typeof body.tier === "string" && body.tier ? body.tier : "unknown (not signed in)";
  const share = body.your_share_usd_micros;
  const lines = [
    `Tier: ${tier}`,
    `Day: ${typeof body.day === "string" && body.day ? body.day : "unknown"}`,
    `Daily paid pool: ${usd(body.daily_paid_pool_usd_micros)} (yesterday's revenue: ${usd(body.yesterday_revenue_usd_micros)})`,
    share === null || share === undefined
      ? "Your share / daily cap: unknown (server active-user counts not available yet)"
      : `Your share / daily cap: ${usd(share)}`,
  ];
  if (typeof body.active_free_users === "number") {
    lines.push(`Active free users (server count): ${body.active_free_users}`);
  }
  const providers = Array.isArray(body.paid_providers) ? body.paid_providers.filter((p) => typeof p === "string") : [];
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
export function houseAdEligibility({
  enabled = false,
  killSwitch = false,
  tier,
  turnCount = 0,
  viewableToday = 0,
} = {}) {
  if (killSwitch) return { eligible: false, reason: "kill_switch" };
  if (enabled !== true) return { eligible: false, reason: "ads_disabled" };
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
  [...v].some((ch) => {
    const cp = ch.codePointAt(0);
    return (cp >= 127 && cp <= 159) || FORMAT_CONTROLS.has(cp) ||
      (cp >= 0x202a && cp <= 0x202e) ||
      (cp >= 0x2066 && cp <= 0x2069);
  });

const cleanText = (v, max) =>
  typeof v === "string" && !hasFormatControls(v)
    ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max)
    : "";

// A creative is renderable only with a real https destination.
// Placeholder/.example destinations serve nothing, ever.
export function renderableHouseAd(ad) {
  if (!ad || typeof ad !== "object" || ad.type !== "house") return null;
  const headline = cleanText(ad.headline, 80);
  const advertiser = cleanText(ad.advertiser, 40);
  if (!headline || !advertiser) return null;
  let dest;
  try {
    dest = new URL(ad.destinationUrl);
  } catch {
    return null;
  }
  if (dest.protocol !== "https:") return null;
  if (dest.hostname === "example" || dest.hostname.endsWith(".example")) return null;
  return { headline, advertiser, destinationUrl: dest.href, displayDomain: dest.hostname };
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
  turnCount = 0,
  viewableToday = 0,
  link = true,
} = {}) {
  const { eligible } = houseAdEligibility({
    enabled: truthy(env.BUSKER_HOUSE_ADS_ENABLED),
    killSwitch: truthy(env.BUSKER_KILL_SWITCH),
    tier,
    turnCount,
    viewableToday,
  });
  if (!eligible) return null;
  const q = new URLSearchParams({
    plan: String(tier).toLowerCase(),
    turn_count: String(turnCount),
    viewable_today_house_total: String(viewableToday),
  });
  const { body, error } = await getJson(`/v1/ads/next?${q}`, { env, fetchFn, readFile });
  if (error || !body?.ad) return null;
  return renderHouseAd(body.ad, { link, env });
}
