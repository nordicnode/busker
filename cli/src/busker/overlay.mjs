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
import { formatAbuseParams } from "./abuse-params.mjs";

export const HOUSE_AD_DAILY_CAP = 6;
// Per-ad frequency cap (Space165 cap6 selective, backend parity):
// no single creative may take more than 3 of the 6 daily viewables.
export const HOUSE_AD_PER_AD_CAP = 3;
export const HOUSE_AD_PER_AD_CAP_REASON = "per_ad_cap_reached";
export const perAdViewableCount = (map, id) => {
  if (map === undefined || map === null) return 0;
  if (typeof map !== "object" || Array.isArray(map)) return null;
  let value;
  try { value = map[id]; } catch { return HOUSE_AD_PER_AD_CAP; }
  if (value === undefined) return 0;
  return Number.isInteger(value) && value >= 0
    ? value : HOUSE_AD_PER_AD_CAP;
};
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

async function getJson(path, { env, fetchFn, readFile, auth = true }) {
  const base = resolveApiBase(env);
  if (!base) return { error: "BUSKER_API_URL is not set (or not https/loopback). Set it to your Busker backend." };
  // Public aggregates never need the session token: do not send it.
  const token = auth ? resolveSessionToken(env, readFile) : null;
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

// Public pool/Open Books aggregates (GET /v1/transparency): no
// session token is sent, aggregates only, nulls stay null.
export async function fetchTransparency({ env = process.env, fetchFn = fetch, readFile = readFileSync } = {}) {
  return getJson("/v1/transparency", { env, fetchFn, readFile, auth: false });
}

// Money display fails closed (Space159): only safe-integer
// micros in range render as dollars; negative/fractional/huge/
// junk reads "unknown", never a funded-looking amount. Daily
// pool/share cap is $1/day; yesterday revenue cap $100 sanity.
const validMicros = (v, cap) =>
  Number.isSafeInteger(v) && v >= 0 && v <= cap ? v : null;
const usd = (micros) =>
  micros === null
    ? "unknown"
    : `$${(micros / 1_000_000).toFixed(micros !== 0 && Math.abs(micros) < 10_000 ? 4 : 2)}`;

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

const isMicros = (v) => Number.isSafeInteger(v) && v >= 0;
const isBps = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 10_000;

// Pool transparency lines from /v1/transparency, reconciled against
// /v1/usage before anything is shown: same day, same pool, and
// spent/remaining/overspend/utilisation must agree arithmetically.
// Anything junk or mismatched renders "unknown", never a figure the
// two surfaces disagree on. Null transparency = caller did not ask
// (legacy rendering, no line); { unavailable: true } = fetch failed.
function transparencyLines(body, t) {
  if (t === null || t === undefined) return [];
  const unknown = ["Pool transparency: unknown (public aggregates unavailable or did not reconcile)"];
  if (typeof t !== "object" || Array.isArray(t) || t.unavailable === true) {
    return unknown;
  }
  const pool = body.daily_paid_pool_usd_micros;
  const spent = t.pool_spent_today_usd_micros;
  const remaining = t.pool_remaining_usd_micros;
  const overspend = t.pool_overspend_usd_micros;
  const utilisation = t.pool_utilisation_bps;
  if (
    t.day !== body.day || !isMicros(pool) ||
    t.daily_paid_pool_usd_micros !== pool ||
    !isMicros(spent) || !isMicros(remaining) || !isMicros(overspend) ||
    remaining !== Math.max(0, pool - spent) ||
    overspend !== Math.max(0, spent - pool) ||
    (pool > 0
      ? !(Number.isSafeInteger(utilisation) && utilisation >= 0 &&
          utilisation === Number((BigInt(spent) * 10_000n) / BigInt(pool)))
      : utilisation !== null)
  ) return unknown;
  const pct = utilisation === null
    ? "n/a ($0 pool)"
    : `${(utilisation / 100).toFixed(1)}%`;
  const lines = [
    `Pool spent today: ${usd(spent)} of ${usd(pool)} (${pct} used, ${usd(remaining)} remaining` +
      (overspend > 0 ? `, ${usd(overspend)} over pool` : "") + ")",
  ];
  const rev = t.yesterday_revenue_usd_micros;
  const ySpend = t.inference_spend_usd_micros;
  const net = t.net_usd_micros;
  if (isMicros(rev) && isMicros(ySpend) &&
      Number.isSafeInteger(net)) {
    lines.push(
      `Yesterday: revenue ${usd(rev)}, inference spend ${usd(ySpend)}, net ${usd(net)}`,
    );
  }
  const hit = t.cache_metrics?.totals?.cacheHitRateBps;
  if (isBps(hit)) {
    lines.push(`Yesterday cache hit rate: ${(hit / 100).toFixed(1)}%`);
  }
  return lines;
}

// Plain rendering of /v1/usage. Nulls stay honest: share is unknown
// until the server has active-user counts, never faked client-side.
// abuseParams is the /v1/config abuse_params payload (names/reasons
// only, values never shown; abuse-params.mjs re-validates it), or
// { unavailable: true } when that fetch failed. Null = caller did
// not ask (legacy rendering, no line).
export function formatUsage(body = {}, transparency = null, abuseParams = null) {
  const b = body && typeof body === "object" && !Array.isArray(body)
    ? body : {};
  const read = (key) => { try { return b[key]; } catch { return undefined; } };
  const tier = safeLabel(read("tier")) ?? "unknown (not signed in)";
  const pool = validMicros(read("daily_paid_pool_usd_micros"), 1_000_000);
  const revenue = validMicros(read("yesterday_revenue_usd_micros"), 100_000_000);
  const rawShare = validMicros(read("your_share_usd_micros"), 1_000_000);
  // Share cannot exceed a valid pool; inconsistent = unknown.
  const share = rawShare !== null && pool !== null && rawShare <= pool
    ? rawShare : null;
  // BYOK never draws the sponsor pool: no share, no cap from Busker.
  const byok = tier.trim().toLowerCase() === "byok" ||
    read("byok_direct") === true;
  const lines = [
    `Tier: ${tier}`,
    `Day: ${safeLabel(read("day"), 32) ?? "unknown"}`,
    `Daily paid pool: ${usd(pool)} (yesterday's revenue: ${usd(revenue)})`,
    byok
      ? "Your share / daily cap: not applicable (BYOK: your own key goes straight to your provider; no cap from Busker, never the sponsor pool)"
      : share === null
        ? "Your share / daily cap: unknown (server active-user counts not available yet)"
        : `Your share / daily cap: ${usd(share)}`,
  ];
  const active = read("active_free_users");
  if (Number.isSafeInteger(active) && active >= 0) {
    lines.push(`Active free users (server count): ${active}`);
  }
  // Paid providers only with a valid funded pool: at $0/junk pool
  // no provider is available, whatever the server claims.
  const rawProviders = read("paid_providers");
  const providers = pool !== null && pool > 0 && Array.isArray(rawProviders)
    ? [...new Set(rawProviders.map((p) => safeLabel(p)).filter(Boolean))].slice(0, 16)
    : [];
  lines.push(...transparencyLines(b, transparency));
  if (abuseParams !== null && abuseParams !== undefined) {
    lines.push(formatAbuseParams(abuseParams));
  }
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

// Single plan-normalization / first-turns rules, mirroring
// backend house.mjs (Space153 selective): trim + lowercase,
// strict string only; turns 0-3 suppressed, junk counts invalid,
// never coerced ("4" is not turn 4).
export const normalizePlan = (plan) =>
  typeof plan === "string" && /^[a-z]{1,32}$/.test(plan.trim().toLowerCase())
    ? plan.trim().toLowerCase()
    : null;
export const isEligiblePlan = (plan) =>
  ELIGIBLE_TIERS.has(normalizePlan(plan));
export const turnCountReason = (turnCount) =>
  !Number.isInteger(turnCount) || turnCount < 0
    ? "invalid_turn_count"
    : turnCount <= HOUSE_AD_FIRST_TURNS_SUPPRESSED
      ? "first_turns_suppressed"
      : null;

// House expiry (Space171, backend house.mjs mirror): expiresAt/
// expires_at epoch ms or ISO; absent = no expiry known, junk or
// unprovable (no host clock) fails closed, at/after expiry dead.

// Strict expiry parse (Space171 expiry remainder): epoch ms safe
// integer > 0, an ISO date (UTC midnight), or an ISO datetime WITH
// timezone. Calendar dates are real (2026-02-31 is junk, not
// 2026-03-03), times/offsets are in range, and a timezone-less
// datetime is junk: its instant depends on the host zone, so it
// cannot prove a creative unexpired. Returns epoch ms or null.
const EXPIRY_ISO =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2}))?$/;
function parseExpiryMs(raw) {
  if (Number.isSafeInteger(raw) && raw > 0) return raw;
  if (typeof raw !== "string") return null;
  const m = EXPIRY_ISO.exec(raw.trim());
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss, frac, tz] = m;
  const year = +y, month = +mo, day = +d;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year ||
      probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day)
    return null;
  if (hh === undefined) return probe.getTime();
  const hour = +hh, minute = +mm, second = ss === undefined ? 0 : +ss;
  if (hour > 23 || minute > 59 || second > 59) return null;
  let offsetMs = 0;
  if (tz !== "Z") {
    const digits = tz.slice(1).replace(":", "");
    const oh = +digits.slice(0, 2), om = +digits.slice(2);
    if (oh > 14 || om > 59 || (oh === 14 && om !== 0)) return null;
    offsetMs = (tz[0] === "-" ? -1 : 1) * (oh * 60 + om) * 60_000;
  }
  const ms = frac === undefined ? 0 : +frac.padEnd(3, "0");
  return Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMs;
}
// Both spellings may be present: the earliest expiry governs and
// a junk spelling is never hidden by a valid one. Returns
// {present, invalid, expiryMs} with expiryMs the earliest parsed.
function expiryFields(creative) {
  let camel, snake;
  try {
    camel = creative?.expiresAt;
    snake = creative?.expires_at;
  } catch { return { present: true, invalid: true, expiryMs: null }; }
  const raws = [camel, snake].filter((v) => v !== null && v !== undefined);
  if (!raws.length) return { present: false, invalid: false, expiryMs: null };
  let expiryMs = null;
  for (const raw of raws) {
    const parsed = parseExpiryMs(raw);
    if (parsed === null) return { present: true, invalid: true, expiryMs: null };
    expiryMs = expiryMs === null ? parsed : Math.min(expiryMs, parsed);
  }
  return { present: true, invalid: false, expiryMs };
}

export function creativeExpiryReason(creative, nowMs) {
  const fields = expiryFields(creative);
  if (!fields.present) return null;
  if (fields.invalid) return "creative_expiry_invalid";
  if (!Number.isSafeInteger(nowMs) || nowMs < 0)
    return "creative_expiry_unknown";
  return nowMs >= fields.expiryMs ? "creative_expired" : null;
}

export function houseAdEligibility({
  enabled = false,
  killSwitch = false,
  tier,
  route,
  turnCount = 0,
  viewableToday = 0,
} = {}) {
  // Junk kill signal fails closed: only explicit false is live.
  if (killSwitch !== false) return { eligible: false, reason: "kill_switch" };
  if (enabled !== true) return { eligible: false, reason: "ads_disabled" };
  const routeReason = routeAdsReason(route);
  if (routeReason) return { eligible: false, reason: routeReason };
  if (!isEligiblePlan(tier)) {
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

// A creative is renderable only with a real https destination.
// Placeholder/reserved destinations, userinfo and mimicry text
// serve nothing, ever (env-config-ad.mjs). Bidi/format controls in
// headline/advertiser are stripped to space by validateAdCreative
// (Space135 parity, merged main); the backend validateCreative
// rejects them outright, so a format-carrying creative never
// reaches the CLI from the server in the first place.
export function renderableHouseAd(ad, nowMs = null) {
  if (creativeExpiryReason(ad, nowMs)) return null;
  return validateAdCreative(ad);
}

// Labelled Sponsored line with an OSC8 hyperlink (plain fallback
// shows the domain). This is CLI chrome, never model output.

// Width / truncation (Space139 width slice, nordicnode009@gmail.com,
// adapted to this surface): width <32 hides the slot whole, junk
// widths fail closed, fractional widths floor; only the headline
// truncates (last cell …), label/advertiser/domain suffix never do;
// wide chars cost 2 cells and are never split at the cut. Width
// omitted keeps the legacy unbounded row for existing callers;
// fetchHouseAdLine/cli pass the real terminal width.
export const HOUSE_AD_MIN_WIDTH = 32;
const WIDE_RANGES = [
  [0x1100,0x115f],[0x231a,0x231b],[0x2329,0x232a],[0x23e9,0x23ec],[0x23f0,0x23f0],[0x23f3,0x23f3],
  [0x25fd,0x25fe],[0x2614,0x2615],[0x2648,0x2653],[0x267f,0x267f],[0x2693,0x2693],[0x26a1,0x26a1],
  [0x26aa,0x26ab],[0x26bd,0x26be],[0x26c4,0x26c5],[0x26ce,0x26ce],[0x26d4,0x26d4],[0x26ea,0x26ea],
  [0x26f2,0x26f3],[0x26f5,0x26f5],[0x26fa,0x26fa],[0x26fd,0x26fd],[0x2705,0x2705],[0x270a,0x270b],
  [0x2728,0x2728],[0x274c,0x274c],[0x274e,0x274e],[0x2753,0x2755],[0x2757,0x2757],[0x2795,0x2797],
  [0x27b0,0x27b0],[0x27bf,0x27bf],[0x2b1b,0x2b1c],[0x2b50,0x2b50],[0x2b55,0x2b55],[0x2e80,0x2e99],
  [0x2e9b,0x2ef3],[0x2f00,0x2fd5],[0x2ff0,0x2ffb],[0x3000,0x303e],[0x3041,0x3096],[0x3099,0x30ff],
  [0x3105,0x312f],[0x3131,0x318e],[0x3190,0x31e3],[0x31f0,0x321e],[0x3220,0x3247],[0x3250,0x4dbf],
  [0x4e00,0xa48c],[0xa490,0xa4c6],[0xa960,0xa97c],[0xac00,0xd7a3],[0xf900,0xfaff],[0xfe10,0xfe19],
  [0xfe30,0xfe52],[0xfe54,0xfe66],[0xfe68,0xfe6b],[0xff01,0xff60],[0xffe0,0xffe6],[0x16fe0,0x16fe4],
  [0x16ff0,0x16ff1],[0x17000,0x187f7],[0x18800,0x18cd5],[0x18d00,0x18d08],[0x1aff0,0x1aff3],[0x1aff5,0x1affb],
  [0x1affd,0x1affe],[0x1b000,0x1b122],[0x1b132,0x1b132],[0x1b150,0x1b152],[0x1b155,0x1b155],[0x1b164,0x1b167],
  [0x1b170,0x1b2fb],[0x1f004,0x1f004],[0x1f0cf,0x1f0cf],[0x1f18e,0x1f18e],[0x1f191,0x1f19a],[0x1f200,0x1f202],
  [0x1f210,0x1f23b],[0x1f240,0x1f248],[0x1f250,0x1f251],[0x1f260,0x1f265],[0x1f300,0x1f320],[0x1f32d,0x1f335],
  [0x1f337,0x1f37c],[0x1f37e,0x1f393],[0x1f3a0,0x1f3ca],[0x1f3cf,0x1f3d3],[0x1f3e0,0x1f3f0],[0x1f3f4,0x1f3f4],
  [0x1f3f8,0x1f43e],[0x1f440,0x1f440],[0x1f442,0x1f4fc],[0x1f4ff,0x1f53d],[0x1f54b,0x1f54e],[0x1f550,0x1f567],
  [0x1f57a,0x1f57a],[0x1f595,0x1f596],[0x1f5a4,0x1f5a4],[0x1f5fb,0x1f64f],[0x1f680,0x1f6c5],[0x1f6cc,0x1f6cc],
  [0x1f6d0,0x1f6d2],[0x1f6d5,0x1f6d7],[0x1f6dc,0x1f6df],[0x1f6eb,0x1f6ec],[0x1f6f4,0x1f6fc],[0x1f7e0,0x1f7eb],
  [0x1f7f0,0x1f7f0],[0x1f90c,0x1f93a],[0x1f93c,0x1f945],[0x1f947,0x1f9ff],[0x1fa70,0x1fa7c],[0x1fa80,0x1fa88],
  [0x1fa90,0x1fabd],[0x1fabf,0x1fac5],[0x1face,0x1fadb],[0x1fae0,0x1fae8],[0x1faf0,0x1faf8],[0x20000,0x2fffd],
  [0x30000,0x3fffd],
];
const charWidth = (ch) => {
  const cp = ch.codePointAt(0);
  return WIDE_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi) ? 2 : 1;
};
const cellWidth = (text) => [...text].reduce((n, ch) => n + charWidth(ch), 0);
function truncateCells(text, cells) {
  if (cellWidth(text) <= cells) return text;
  if (cells <= 0) return "";
  let out = "", used = 0;
  for (const ch of text) {
    const w = charWidth(ch);
    if (used + w > cells - 1) break;
    out += ch; used += w;
  }
  return out + "…";
}

export function renderHouseAd(ad, { link = true, width, env, nowMs = null } = {}) {
  const c = renderableHouseAd(ad, nowMs);
  if (!c) return null;
  const prefix = `[Ad] ${HOUSE_AD_LABEL} — ${c.advertiser}: `;
  const suffix = ` (${c.displayDomain})`;
  let headline = c.headline;
  if (width !== undefined) {
    if (!Number.isFinite(width) || width < HOUSE_AD_MIN_WIDTH) return null;
    const avail = Math.floor(width) - cellWidth(prefix) - cellWidth(suffix);
    if (avail < 1) return null;
    headline = truncateCells(c.headline, avail);
  }
  if (!link || noColorRequested(env)) return `${prefix}${headline}${suffix}`;
  return `${prefix}\x1b]8;;${c.destinationUrl}\x1b\\${headline}\x1b]8;;\x1b\\${suffix}`;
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
  width,
  nowMs = null,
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
  return renderHouseAd(body.ad, { link, width, env, nowMs });
}
