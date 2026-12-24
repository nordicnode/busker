// Backend house-ad core for Busker (plan section 8 / B-021).
// Exact port of cli/src/busker/ads.mjs (itself a port of
// house_ad_slot/core.py). No I/O, no clock, no network:
// callers own time, storage and rendering surfaces.
//
// Rules: [Ad] label first, outside OSC 8; headline 1-80 rejected not
// truncated at validation (render truncates headline only, last cell …);
// width <32 hides slot; rotate 60s A->B->C, freeze on C at idle >=30.000s
// (exactly 30.000 included), resume D at activity+60s, no burst/skip;
// cap 6 viewable/day/user total house; Free/Guest only, Plus/BYOK none,
// first 3 turns none; house lowest; approved-only, https destination
// matching display domain, no controls/mimicry; viewable >=1000ms
// continuous focus or user action.

export const LABEL = "[Ad]";
export const MAX_HEADLINE = 80;
export const MIN_WIDTH = 32;
export const ROTATE_SECONDS = 60.0;
export const FREEZE_IDLE_SECONDS = 30.0;
export const FREEZE_AFTER_SHOWN = 3;
export const DAILY_VIEWABLE_CAP = 6;
// Per-ad frequency cap (Space165 cap6 selective): no single
// creative may take more than 3 of the 6 daily viewables.
export const PER_AD_VIEWABLE_CAP = 3;
export const PER_AD_CAP_REASON = "per_ad_cap_reached";
// Count for one creative from a host-supplied map. Absent map/id
// = 0; a junk count for a known id fails closed at the cap, and
// a junk container is invalid (null) so callers refuse outright.
export const perAdViewableCount = (map, id) => {
  if (map === undefined || map === null) return 0;
  if (typeof map !== "object" || Array.isArray(map)) return null;
  let value;
  try { value = map[id]; } catch { return PER_AD_VIEWABLE_CAP; }
  if (value === undefined) return 0;
  return Number.isInteger(value) && value >= 0
    ? value : PER_AD_VIEWABLE_CAP;
};
export const FIRST_TURNS_SUPPRESSED = 3;
// Canonical eligibility reasons (Space95 taxonomy, adapted selective):
// single definition so next/waterfall/usage/perf cannot drift.
export const ELIGIBILITY_REASONS = Object.freeze({
  plan: "plan_not_free_or_guest",
  byokRoute: "byok_route_no_ads",
  unknownRoute: "route_unknown_no_ads",
  firstTurns: "first_turns_suppressed",
  dailyCap: "daily_cap_reached",
  perAdCap: "per_ad_cap_reached",
  width: "width_below_32",
  paidPrecedence: "paid_creative_takes_precedence",
});
export const PLAN_REASON = ELIGIBILITY_REASONS.plan;
export const FIRST_TURNS_REASON = ELIGIBILITY_REASONS.firstTurns;
export const DAILY_CAP_REASON = ELIGIBILITY_REASONS.dailyCap;
export const VIEWABLE_FOCUS_MS = 1000;
export const MAX_URL_BYTES = 2083;
export const ELIGIBLE_PLANS = new Set(["free", "guest"]);
// Single plan-normalization rule for every surface (next,
// waterfall, usage, impression): trim + lowercase, strict string
// only — "Free"/" guest " are free/guest, Plus/BYOK/junk never
// coerce into eligibility. (Space153 selective.)
export const normalizePlan = (plan) =>
  typeof plan === "string" && /^[a-z]{1,32}$/.test(plan.trim().toLowerCase())
    ? plan.trim().toLowerCase()
    : null;
export const isEligiblePlan = (plan) =>
  ELIGIBLE_PLANS.has(normalizePlan(plan));
// Single first-turns gate for every surface (next, waterfall,
// usage, impression): turns 0-3 suppressed, junk/missing counts
// are invalid, never coerced ("4" is not turn 4). Returns the
// canonical reason, or null from turn 4 on. (Space153 selective.)
export const turnCountReason = (turnCount) =>
  !Number.isInteger(turnCount) || turnCount < 0
    ? "invalid_turn_count"
    : turnCount <= FIRST_TURNS_SUPPRESSED
      ? FIRST_TURNS_REASON
      : null;
// Ads fund Busker-served inference only. A BYOK route (user's own
// key, direct to provider, their bill) never carries ads, whatever
// the account plan says -- a Free account on its own key is BYOK.
// Route is optional for legacy callers (plan check alone), but a
// supplied route must be a known Busker-served route: byok refuses
// outright and junk fails closed rather than falling back to plan.
export const AD_ELIGIBLE_ROUTES = new Set(["pool", "promo"]);
export function routeAdsReason(route) {
  if (route === undefined || route === null) return null;
  if (typeof route !== "string") return ELIGIBILITY_REASONS.unknownRoute;
  const r = route.trim().toLowerCase();
  if (r === "byok") return ELIGIBILITY_REASONS.byokRoute;
  return AD_ELIGIBLE_ROUTES.has(r) ? null : ELIGIBILITY_REASONS.unknownRoute;
}
export const PLAIN_SUFFIX = " (/ad)";
const MIMICRY_PREFIXES = ["error:", "warning:", "warn:", "system:", "notice:"];

// Placeholder house creatives: copy-only, NOT approved, destinations are
// .example placeholders. Replace destination/displayDomain and set
// status/approvedBy/approvedAt only on real approval; validateCreative
// rejects these as packaged (not_approved), so they can never serve.
export const PLACEHOLDER_HOUSE_CREATIVES = Object.freeze([
  { id: "waitlist", headline: "Join the Busker waitlist for launch updates", displayDomain: "busker.example", destinationUrl: "https://busker.example/waitlist", advertiser: "Busker", status: "pending", approvedBy: null, approvedAt: null, impressionId: null },
  { id: "github", headline: "Star Busker on GitHub to follow development", displayDomain: "busker.example", destinationUrl: "https://busker.example/github", advertiser: "Busker", status: "pending", approvedBy: null, approvedAt: null, impressionId: null },
  { id: "plus", headline: "Join the Busker Plus waitlist for early access", displayDomain: "busker.example", destinationUrl: "https://busker.example/plus", advertiser: "Busker", status: "pending", approvedBy: null, approvedAt: null, impressionId: null },
  { id: "sponsor", headline: "Sponsor Busker to reach terminal-first developers", displayDomain: "busker.example", destinationUrl: "https://busker.example/sponsor", advertiser: "Busker", status: "pending", approvedBy: null, approvedAt: null, impressionId: null },
].map(Object.freeze));

// Earliest of expiresAt/expires_at, preserving a junk spelling
// verbatim so validateCreative still rejects it (never laundered
// away by a valid twin field).
function normalizedExpiry(c) {
  const fields = expiryFields(c);
  if (!fields.present) return null;
  if (fields.invalid) {
    try { return c.expiresAt ?? c.expires_at ?? null; }
    catch { return "invalid"; }
  }
  return fields.expiryMs;
}

// Accept camelCase or Python snake_case fields; apply Python defaults.
export function normalizeCreative(c = {}) {
  if (!c || typeof c !== "object" || Array.isArray(c)) c = {};
  return {
    id: c.id ?? "",
    headline: c.headline ?? "",
    displayDomain: c.displayDomain ?? c.display_domain ?? "",
    destinationUrl: c.destinationUrl ?? c.destination_url ?? "",
    advertiser: c.advertiser ?? "Busker",
    status: c.status ?? "approved",
    approvedBy: c.approvedBy ?? c.approved_by ?? null,
    approvedAt: c.approvedAt ?? c.approved_at ?? null,
    impressionId: c.impressionId ?? c.impression_id ?? null,
    expiresAt: normalizedExpiry(c),
  };
}

// Bidi/format parity (Space135 selective): C0/C1/DEL plus invisible
// format characters that reorder or hide rendered text (bidi
// embeddings/overrides/isolates, directional marks, zero-width
// space, word joiner, BOM, soft hyphen) are controls. ZWJ/ZWNJ stay
// allowed: load-bearing in emoji and Arabic-script words.
const FORMAT_CONTROLS = new Set([
  0x00ad, 0x061c, 0x200b, 0x200e, 0x200f,
  0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
  0x2060, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff,
]);
const hasControls = (text) =>
  [...String(text)].some((ch) => {
    const cp = ch.codePointAt(0);
    return cp < 32 || (cp >= 127 && cp <= 159) || FORMAT_CONTROLS.has(cp);
  });
const codePointLength = (text) => [...String(text)].length;

// House expiry (Space171): an approved creative may carry
// expiresAt/expires_at (epoch ms or ISO date/datetime). Absent =
// no expiry known (legacy). Present-but-junk, or present with no
// host clock to prove it unexpired, fails closed; at/after the
// expiry instant the creative is dead and rotation must skip it.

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

export function validateCreative(input) {
  const c = normalizeCreative(input);
  const errors = [];
  // Id is the rotation/impression identity: a strict token, so
  // spaces/semicolons can never split OSC 8 params or alias ids.
  if (typeof c.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(c.id))
    errors.push("id_missing_or_control");
  if (typeof c.advertiser !== "string" || !c.advertiser.trim() || hasControls(c.advertiser)) errors.push("advertiser_missing_or_control");
  if (!(codePointLength(c.headline) >= 1 && codePointLength(c.headline) <= MAX_HEADLINE))
    errors.push("headline_length");
  else if (typeof c.headline === "string" && !c.headline.trim())
    errors.push("headline_blank");
  if (hasControls(c.headline)) errors.push("headline_control_chars");
  if (typeof c.headline !== "string" ||
      MIMICRY_PREFIXES.some((p) => c.headline.trim().toLowerCase().startsWith(p)))
    errors.push("headline_mimicry");
  if (c.status !== "approved") errors.push("not_approved");
  else if (typeof c.approvedBy !== "string" || !c.approvedBy.trim() ||
           !((typeof c.approvedAt === "string" && c.approvedAt.trim()) ||
             (typeof c.approvedAt === "number" && Number.isFinite(c.approvedAt))))
    errors.push("approved_without_approver");
  if (typeof c.destinationUrl !== "string" || hasControls(c.destinationUrl) ||
      new TextEncoder().encode(c.destinationUrl).length >= MAX_URL_BYTES)
    errors.push("url_control_or_too_long");
  let parsed = null;
  try { parsed = new URL(c.destinationUrl); } catch { /* invalid */ }
  if (!parsed || parsed.protocol !== "https:" || !parsed.hostname)
    errors.push("destination_not_https");
  else if (typeof c.displayDomain !== "string" || !c.displayDomain ||
           (parsed.hostname !== c.displayDomain &&
           !parsed.hostname.endsWith("." + c.displayDomain)))
    errors.push("domain_mismatch");
  // Embedded credentials are never a house destination, even on
  // the right host (checked after domain so confusable-host
  // URLs keep the domain_mismatch taxonomy).
  else if (parsed.username || parsed.password)
    errors.push("destination_not_https");
  if (expiryFields(c).invalid) errors.push("creative_expiry_invalid");
  if (c.impressionId !== null &&
      (typeof c.impressionId !== "string" || !c.impressionId ||
       hasControls(c.impressionId) || c.impressionId.includes(";")))
    errors.push("impression_id_invalid");
  return errors;
}

export function isEligible(input = {}) {
  // Safe reads (Space163 first/plan selective): a throwing getter
  // on plan/turn/counters is junk, never an exception — it fails
  // closed on the same canonical reason as a missing value.
  const src = input && typeof input === "object" ? input : {};
  const read = (key) => { try { return src[key]; } catch { return undefined; } };
  const plan = read("plan");
  const route = read("route");
  let turnCount = read("turnCount");
  turnCount ??= read("turn_count");
  let viewableTodayHouseTotal = read("viewableTodayHouseTotal");
  viewableTodayHouseTotal ??= read("viewable_today_house_total");
  const width = read("width") ?? null;
  const hasEligiblePaid = read("has_eligible_paid") ??
    read("hasEligiblePaid") ?? false;
  const creative = read("creative") ?? null;
  let nowMs = read("nowMs");
  nowMs ??= read("now_ms");
  const reasons = [];
  const routeReason = routeAdsReason(route);
  if (routeReason) reasons.push(routeReason);
  if (!isEligiblePlan(plan)) reasons.push(PLAN_REASON);
  // Strict integers (Space163): fractional counts are junk, never
  // eligible by comparison accident — turn 3.5 is not past the
  // first-3 gate and 5.5 viewable is not under the cap of 6.
  // Mirrors turnCountReason / the CLI houseAdEligibility gate.
  if (!Number.isInteger(turnCount) || turnCount <= FIRST_TURNS_SUPPRESSED) reasons.push(FIRST_TURNS_REASON);
  if (!Number.isInteger(viewableTodayHouseTotal) || viewableTodayHouseTotal < 0 ||
      viewableTodayHouseTotal >= DAILY_VIEWABLE_CAP) reasons.push(DAILY_CAP_REASON);
  if (width !== null && width !== undefined &&
      (!Number.isFinite(width) || width < MIN_WIDTH))
    reasons.push(ELIGIBILITY_REASONS.width);
  if (hasEligiblePaid) reasons.push(ELIGIBILITY_REASONS.paidPrecedence);
  if (creative !== null && creative !== undefined) {
    reasons.push(...validateCreative(creative));
    const expiry = creativeExpiryReason(creative, nowMs);
    if (expiry && !reasons.includes(expiry)) reasons.push(expiry);
  }
  return { eligible: reasons.length === 0, reasons };
}

export const canServe = (viewableTodayHouseTotal) =>
  Number.isInteger(viewableTodayHouseTotal) && viewableTodayHouseTotal >= 0 &&
  viewableTodayHouseTotal < DAILY_VIEWABLE_CAP; // 6th allowed, 7th blocked

export const recordViewable = (viewableTodayHouseTotal) =>
  canServe(viewableTodayHouseTotal) ? viewableTodayHouseTotal + 1 : null;

export const isViewable = ({ focusedContinuousMs = 0, userAction = false,
  focused_continuous_ms, user_action } = {}) =>
  (user_action ?? userAction) === true ||
  (Number.isFinite(focused_continuous_ms ?? focusedContinuousMs) &&
   (focused_continuous_ms ?? focusedContinuousMs) >= VIEWABLE_FOCUS_MS);

// East Asian Wide/Fullwidth ranges, exact Unicode 15.0.0
// east_asian_width in "WF" -> 2 cells, else 1: identical to
// Python unicodedata in house_ad_slot/core.py, so backend/CLI/Python
// truncation agree cell for cell (incl. emoji planes
// 1F680/1F7E0/1FA70 and symbols like U+2B50 that a hand-shortened
// table missed, letting rows overflow the terminal width).
// Space140 selective: table verbatim from nordicnode009@gmail.com
// Space busker-house-ad-package backend/src/ads/house.mjs
// (15,742 B, sha256 fce58104...); verified range-for-range
// against Python unicodedata 15.0.0 (121 ranges).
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

export function renderSlot(input, { width, linkMode = "plain", link_mode, nowMs, now_ms } = {}) {
  const c = normalizeCreative(input);
  linkMode = link_mode ?? linkMode;
  if (!Number.isFinite(width) || width < MIN_WIDTH || validateCreative(c).length ||
      creativeExpiryReason(c, nowMs ?? now_ms)) return null;
  if (linkMode !== "plain" && linkMode !== "osc8")
    throw new Error(`unknown link_mode: ${JSON.stringify(linkMode)}`);
  const prefix = `${LABEL} ${c.advertiser}: `;
  const suffix = linkMode === "plain" ? PLAIN_SUFFIX : "";
  const avail = width - cellWidth(prefix) - cellWidth(suffix);
  if (avail < 1) return null;
  const headline = truncateCells(c.headline, avail);
  if (linkMode === "plain") return `${prefix}${headline}${suffix}`;
  const imp = c.impressionId ? `id=${c.impressionId};` : ";";
  return `${prefix}\x1b]8;${imp}${c.destinationUrl}\x1b\\${headline}\x1b]8;;\x1b\\`;
}

function rotationState(fields) {
  return Object.freeze({
    ...fields,
    get currentId() {
      return this.creativeIds.length ? this.creativeIds[this.index] : null;
    },
    get current_id() { return this.currentId; },
  });
}

export function startRotation(creativeIds, { now = 0.0 } = {}) {
  return rotationState({
    creativeIds: [...creativeIds], index: 0, shown: 1,
    nextRotationAt: now + ROTATE_SECONDS, lastActivityAt: now,
    frozen: false, frozenAt: null, freezeExemptNext: false,
  });
}

function rotateOnce(s, boundary, now) {
  let nxt = boundary + ROTATE_SECONDS;
  if (nxt <= now) nxt = now + ROTATE_SECONDS; // one step only, no burst
  return rotationState({
    ...s, index: (s.index + 1) % s.creativeIds.length, shown: s.shown + 1,
    nextRotationAt: nxt, frozen: false, frozenAt: null, freezeExemptNext: false,
  });
}

export function advance(s, { now, lastActivityAt, busy = false, last_activity_at } = {}) {
  lastActivityAt = last_activity_at ?? lastActivityAt;
  if (!s || !Array.isArray(s.creativeIds) || !s.creativeIds.length || busy ||
      !Number.isFinite(now) || !Number.isFinite(lastActivityAt) ||
      !Number.isFinite(s.nextRotationAt) || !Number.isFinite(s.lastActivityAt))
    return s;
  s = rotationState({ ...s, lastActivityAt: Math.max(s.lastActivityAt, lastActivityAt) });

  if (s.frozen) {
    if (s.lastActivityAt <= s.frozenAt) return s; // still idle, D withheld
    const resumeBoundary = s.lastActivityAt + ROTATE_SECONDS;
    if (now < resumeBoundary)
      return rotationState({ ...s, frozen: false, frozenAt: null,
        freezeExemptNext: true, nextRotationAt: resumeBoundary });
    return rotateOnce(s, resumeBoundary, now);
  }

  if (now < s.nextRotationAt) return s;
  const boundary = s.nextRotationAt;
  const idleAtBoundary = boundary - s.lastActivityAt;
  if (!s.freezeExemptNext && s.shown >= FREEZE_AFTER_SHOWN &&
      idleAtBoundary >= FREEZE_IDLE_SECONDS) {
    const frozen = rotationState({ ...s, frozen: true, frozenAt: boundary });
    if (s.lastActivityAt > boundary)
      return advance(frozen, { now, lastActivityAt: s.lastActivityAt });
    return frozen;
  }
  return rotateOnce(s, boundary, now);
}

// Python-name aliases for parity tests / mechanical porting.
export const validate_creative = validateCreative;
export const is_eligible = isEligible;
export const can_serve = canServe;
export const record_viewable = recordViewable;
export const is_viewable = isViewable;
export const render_slot = renderSlot;
export const start_rotation = startRotation;

export function directBlockReason({ aggregateCap=null, aggregateToday=0, campaignToday=0 }={}) {
  if (!Number.isInteger(aggregateCap) || aggregateCap <= 0) return "aggregate_cap_undecided";
  if (!Number.isInteger(campaignToday) || campaignToday < 0 ||
      campaignToday >= DAILY_VIEWABLE_CAP) return "campaign_cap_reached";
  if (!Number.isInteger(aggregateToday) || aggregateToday < 0 ||
      aggregateToday >= aggregateCap) return "aggregate_cap_reached";
  return null;
}
export const direct_block_reason = directBlockReason;
