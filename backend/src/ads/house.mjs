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
export const FIRST_TURNS_SUPPRESSED = 3;
// Canonical eligibility reasons (Space95 taxonomy, adapted selective):
// single definition so next/waterfall/usage/perf cannot drift.
export const ELIGIBILITY_REASONS = Object.freeze({
  plan: "plan_not_free_or_guest",
  firstTurns: "first_turns_suppressed",
  dailyCap: "daily_cap_reached",
  width: "width_below_32",
  paidPrecedence: "paid_creative_takes_precedence",
});
export const PLAN_REASON = ELIGIBILITY_REASONS.plan;
export const FIRST_TURNS_REASON = ELIGIBILITY_REASONS.firstTurns;
export const DAILY_CAP_REASON = ELIGIBILITY_REASONS.dailyCap;
export const VIEWABLE_FOCUS_MS = 1000;
export const MAX_URL_BYTES = 2083;
export const ELIGIBLE_PLANS = new Set(["free", "guest"]);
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

export function validateCreative(input) {
  const c = normalizeCreative(input);
  const errors = [];
  if (typeof c.id !== "string" || !c.id || hasControls(c.id)) errors.push("id_missing_or_control");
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
  if (c.impressionId !== null &&
      (typeof c.impressionId !== "string" || !c.impressionId ||
       hasControls(c.impressionId) || c.impressionId.includes(";")))
    errors.push("impression_id_invalid");
  return errors;
}

export function isEligible({
  plan, turnCount, viewableTodayHouseTotal,
  width = null, hasEligiblePaid = false, creative = null,
  // snake_case aliases
  turn_count, viewable_today_house_total, has_eligible_paid,
} = {}) {
  turnCount ??= turn_count;
  viewableTodayHouseTotal ??= viewable_today_house_total;
  hasEligiblePaid = has_eligible_paid ?? hasEligiblePaid;
  const reasons = [];
  if (typeof plan !== "string" ||
      !ELIGIBLE_PLANS.has(plan.trim().toLowerCase()))
    reasons.push(PLAN_REASON);
  if (!Number.isFinite(turnCount) || turnCount <= FIRST_TURNS_SUPPRESSED) reasons.push(FIRST_TURNS_REASON);
  if (!Number.isFinite(viewableTodayHouseTotal) || viewableTodayHouseTotal < 0 ||
      viewableTodayHouseTotal >= DAILY_VIEWABLE_CAP) reasons.push(DAILY_CAP_REASON);
  if (width !== null && width !== undefined &&
      (!Number.isFinite(width) || width < MIN_WIDTH))
    reasons.push(ELIGIBILITY_REASONS.width);
  if (hasEligiblePaid) reasons.push(ELIGIBILITY_REASONS.paidPrecedence);
  if (creative !== null && creative !== undefined)
    reasons.push(...validateCreative(creative));
  return { eligible: reasons.length === 0, reasons };
}

export const canServe = (viewableTodayHouseTotal) =>
  Number.isFinite(viewableTodayHouseTotal) && viewableTodayHouseTotal >= 0 &&
  viewableTodayHouseTotal < DAILY_VIEWABLE_CAP; // 6th allowed, 7th blocked

export const recordViewable = (viewableTodayHouseTotal) =>
  canServe(viewableTodayHouseTotal) ? viewableTodayHouseTotal + 1 : null;

export const isViewable = ({ focusedContinuousMs = 0, userAction = false,
  focused_continuous_ms, user_action } = {}) =>
  (user_action ?? userAction) === true ||
  (Number.isFinite(focused_continuous_ms ?? focusedContinuousMs) &&
   (focused_continuous_ms ?? focusedContinuousMs) >= VIEWABLE_FOCUS_MS);

// East Asian Wide/Fullwidth ranges (wcwidth-style), mirroring Python
// unicodedata.east_asian_width(c) in "WF" -> 2 cells, else 1.
const WIDE_RANGES = [
  [0x1100,0x115f],[0x2329,0x232a],[0x2e80,0x303e],[0x3040,0xa4cf],
  [0xac00,0xd7a3],[0xf900,0xfaff],[0xfe10,0xfe19],[0xfe30,0xfe6f],
  [0xff00,0xff60],[0xffe0,0xffe6],[0x1f300,0x1f64f],[0x1f900,0x1f9ff],
  [0x20000,0x2fffd],[0x30000,0x3fffd],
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

export function renderSlot(input, { width, linkMode = "plain", link_mode } = {}) {
  const c = normalizeCreative(input);
  linkMode = link_mode ?? linkMode;
  if (!Number.isFinite(width) || width < MIN_WIDTH || validateCreative(c).length) return null;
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
