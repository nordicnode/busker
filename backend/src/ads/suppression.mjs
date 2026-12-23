// Affiliate/direct suppression guard for Busker ads (section 8,
// never-lose-money house-only launch).
//
// One authoritative gate every creative list, config object, decision
// and proposed action passes through before anything can serve, be
// approved, be priced or be contacted about. At launch ONLY house
// creatives may exist in the serving path:
//   - direct / sponsor (third-party promotion dressed as house is
//     direct): parked. Aggregate direct cap is Mikey decision #6
//     (undecided, never invented here); pricing and outreach need
//     Mikey, so no direct creative, price or contact is permitted.
//   - affiliate: parked. No affiliate link may be placed in the CLI
//     (Amazon/Namecheap/Hetzner/JetBrains ruled out for CLI;
//     DigitalOcean/1Password written-approval-only, no contact
//     without Mikey). Affiliate-shaped destinations (tracking /
//     referral parameters) are suppressed even when labelled house.
//   - Gravity / EthicalAds / Carbon and any other ad network:
//     research-only, no apply/contact, never called.
// Suppression is by signal, not by label: a creative that claims
// type:"house" but carries a third-party advertiser, a network name,
// pricing/commission fields or an affiliate destination is suppressed
// exactly like an honestly-labelled direct creative. Suppressed
// creatives are reported by id/kind/reason only -- their destinations
// and commercial terms are never echoed. A suppressed candidate does
// NOT suppress house (suppressed is not eligible; house falls
// through, as in waterfall.mjs).
//
// Pure and sync: no network, clock, storage, env or model output.
// This module cannot send mail, apply to a program, set a price or
// open a destination; guardAction refuses those actions outright so
// no caller can route around the launch scope through it.

import { PLACEHOLDER_HOUSE_CREATIVES, normalizeCreative } from "./house.mjs";

export const SUPPRESSED_KINDS = Object.freeze([
  "direct",
  "sponsor",
  "affiliate",
  "gravity",
  "ethicalads",
  "carbon",
  "network",
  "paid",
]);

export const SUPPRESSION_REASONS = Object.freeze({
  direct: "direct_suppressed_house_only_launch",
  sponsor: "sponsor_suppressed_house_only_launch",
  affiliate: "affiliate_suppressed_no_cli_placement_approval",
  gravity: "gravity_research_only_suppressed",
  ethicalads: "ethicalads_research_only_suppressed",
  carbon: "carbon_research_only_suppressed",
  network: "ad_network_research_only_suppressed",
  paid: "paid_suppressed_house_only_launch",
  unknown: "unknown_creative_kind_suppressed",
  disguised: "non_house_signal_suppressed",
});

// Kind words accepted in type/kind/advertiserType/network fields,
// normalised (lowercase, non-alphanumerics stripped) before lookup.
const KIND_ALIASES = Object.freeze({
  house: "house",
  housead: "house",
  internal: "house",
  direct: "direct",
  directsold: "direct",
  sponsor: "sponsor",
  sponsored: "sponsor",
  sponsorship: "sponsor",
  affiliate: "affiliate",
  referral: "affiliate",
  gravity: "gravity",
  trygravity: "gravity",
  ethicalads: "ethicalads",
  ethical: "ethicalads",
  carbon: "carbon",
  carbonads: "carbon",
  network: "network",
  adnetwork: "network",
  programmatic: "network",
  paid: "paid",
  premium: "paid",
  guaranteed: "paid",
  remnant: "paid",
});

// Commercial fields whose mere presence marks a creative as paid,
// whatever its label says. Values are never read or echoed.
const COMMERCIAL_FIELDS = Object.freeze([
  "price", "pricing", "cpm", "cpc", "cpa", "bid", "budget",
  "revShare", "rev_share", "revenueShare", "commission",
  "commissionRate", "commission_rate", "payout", "rateCard",
  "rate_card", "invoice", "campaignBudget", "flightBudget",
]);

// Affiliate identity fields, likewise presence-only.
const AFFILIATE_FIELDS = Object.freeze([
  "affiliateId", "affiliate_id", "affiliateTag", "affiliate_tag",
  "associateTag", "associate_tag", "referralCode", "referral_code",
  "partnerId", "partner_id", "trackingId", "tracking_id",
]);

// Destination query keys that mark an affiliate/referral link.
// utm_* is deliberately absent: campaign analytics on a house link
// is not an affiliate placement.
const AFFILIATE_QUERY_KEYS = new Set([
  "tag", "affiliate", "aff_id", "affid", "aff", "ref", "referral",
  "referrer", "partner", "partner_id", "clickid", "click_id",
  "subid", "sub_id", "irclickid", "ranmid", "awc", "cjevent",
]);

const normalizeWord = (value) =>
  typeof value === "string"
    ? value.toLowerCase().replace(/[^a-z0-9]/g, "")
    : "";

const hasControls = (text) =>
  [...String(text)].some((ch) => ch.codePointAt(0) < 32 || ch.codePointAt(0) === 127);

const safeId = (c) =>
  typeof c?.id === "string" && c.id && !hasControls(c.id) && !c.id.includes(";")
    ? c.id
    : null;

function affiliateDestination(destinationUrl) {
  let parsed;
  try {
    parsed = new URL(destinationUrl);
  } catch {
    return false; // validateCreative rejects it elsewhere; not our signal
  }
  for (const key of parsed.searchParams.keys())
    if (AFFILIATE_QUERY_KEYS.has(key.toLowerCase())) return true;
  return /(^|\/)(affiliate|referral|ref)(\/|$)/i.test(parsed.pathname);
}

// Classify one creative/candidate. Returns
// {kind, suppressed, reasons, signals} where signals are allowlist
// signal NAMES only (never values, destinations or terms). House is
// the absence of every non-house signal: explicit house/internal
// label or no label, Busker (or unset) advertiser, no commercial or
// affiliate fields, no affiliate-shaped destination. Anything else
// -- including an unrecognised kind word -- is suppressed, fail
// closed: an unknown kind is never assumed to be house.
export function classifyCreative(input) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return Object.freeze({
      kind: "unknown",
      suppressed: true,
      reasons: Object.freeze(["creative_invalid"]),
      signals: Object.freeze([]),
    });

  const signals = [];
  const kinds = new Set();
  for (const field of ["type", "kind", "advertiserType", "advertiser_type", "network", "source"]) {
    const word = normalizeWord(input[field]);
    if (!word) continue;
    const kind = KIND_ALIASES[word];
    if (kind === undefined) {
      signals.push(`unknown_kind:${field}`);
      kinds.add("unknown");
    } else if (kind !== "house") {
      signals.push(`kind:${field}`);
      kinds.add(kind);
    }
  }

  const c = normalizeCreative(input);
  const advertiser = typeof c.advertiser === "string" ? c.advertiser.trim() : "";
  if (advertiser && advertiser.toLowerCase() !== "busker") {
    signals.push("third_party_advertiser");
    kinds.add("direct");
  }
  for (const field of COMMERCIAL_FIELDS)
    if (input[field] !== undefined && input[field] !== null) {
      signals.push(`commercial_field:${field}`);
      kinds.add("paid");
    }
  for (const field of AFFILIATE_FIELDS)
    if (input[field] !== undefined && input[field] !== null) {
      signals.push(`affiliate_field:${field}`);
      kinds.add("affiliate");
    }
  if (typeof c.destinationUrl === "string" && affiliateDestination(c.destinationUrl)) {
    signals.push("affiliate_destination");
    kinds.add("affiliate");
  }

  if (!kinds.size)
    return Object.freeze({
      kind: "house",
      suppressed: false,
      reasons: Object.freeze([]),
      signals: Object.freeze([]),
    });

  // Most specific kind wins for the headline reason; every detected
  // kind contributes its reason so the audit trail is complete.
  const order = ["affiliate", "gravity", "ethicalads", "carbon", "network", "sponsor", "direct", "paid", "unknown"];
  const kind = order.find((k) => kinds.has(k)) ?? "unknown";
  const reasons = order
    .filter((k) => kinds.has(k))
    .map((k) => SUPPRESSION_REASONS[k]);
  return Object.freeze({
    kind,
    suppressed: true,
    reasons: Object.freeze(reasons),
    signals: Object.freeze(signals),
  });
}

export const isSuppressedCreative = (input) => classifyCreative(input).suppressed;

// Split a creative list into the house creatives that may proceed to
// validation/approval/serving and the suppressed remainder, reported
// as {id, kind, reasons, signals} with no destination or terms.
// Non-array input fails closed: nothing proceeds.
export function guardCreatives(creatives = PLACEHOLDER_HOUSE_CREATIVES) {
  if (!Array.isArray(creatives))
    return Object.freeze({
      ok: false,
      house: Object.freeze([]),
      suppressed: Object.freeze([]),
      reasons: Object.freeze(["invalid_creatives"]),
    });
  const house = [];
  const suppressed = [];
  for (const creative of creatives) {
    const verdict = classifyCreative(creative);
    if (verdict.suppressed)
      suppressed.push(Object.freeze({
        id: safeId(creative),
        kind: verdict.kind,
        reasons: verdict.reasons,
        signals: verdict.signals,
      }));
    else house.push(creative);
  }
  return Object.freeze({
    ok: true,
    house: Object.freeze(house),
    suppressed: Object.freeze(suppressed),
    reasons: Object.freeze([]),
  });
}

// Config guard: any attempt to enable a non-house tier, affiliate
// placement, outreach or pricing is stripped to false and reported.
// The returned config is a copy; the input is never mutated, and no
// value in it can re-enable a suppressed capability. House enable /
// kill-switch pass through untouched (HAL's flag, next.mjs rules).
const SUPPRESSED_CONFIG_KEYS = Object.freeze([
  "directEnabled", "direct_enabled", "sponsorEnabled", "sponsorsEnabled",
  "affiliateEnabled", "affiliatesEnabled", "affiliate_enabled",
  "gravityEnabled", "ethicalAdsEnabled", "ethicaladsEnabled",
  "carbonEnabled", "networkEnabled", "networksEnabled",
  "paidEnabled", "outreachEnabled", "pricingEnabled",
  "applyToNetworks", "contactSponsors",
]);

// Never-collect fields are dropped from config without reading
// their values (Space132 privacy audit): prompt/code/path/repo/
// remote/identity must not ride along into serving, logs, or
// storage even if a host config object accidentally carries them.
const NEVER_CONFIG_FIELDS = new Set([
  "prompt", "prompts", "code", "sourceCode", "path", "filePath",
  "filepath", "cwd", "repo", "repository", "remote", "identity",
  "email", "userId", "user_id", "accountId", "account_id", "ip",
  "ipAddress", "userAgent", "user_agent", "deviceId", "sessionId",
  "cookie", "authorization", "password", "installDayHash",
  "install_day_hash",
]);

export function guardConfig(config = {}) {
  const input = config && typeof config === "object" && !Array.isArray(config)
    ? config
    : {};
  const sanitized = {};
  const droppedNever = [];
  for (const key of Object.keys(input)) {
    if (NEVER_CONFIG_FIELDS.has(key)) { droppedNever.push(key); continue; }
    sanitized[key] = input[key];
  }
  const stripped = [...droppedNever];
  for (const key of SUPPRESSED_CONFIG_KEYS) {
    if (sanitized[key] !== undefined && sanitized[key] !== false) {
      stripped.push(key);
      sanitized[key] = false;
    }
  }
  // Commercial terms in config are dropped, not carried: no price,
  // rate or budget for a suppressed tier may ride along into serving.
  for (const field of COMMERCIAL_FIELDS)
    if (sanitized[field] !== undefined) {
      stripped.push(field);
      delete sanitized[field];
    }
  return Object.freeze({
    config: Object.freeze(sanitized),
    stripped: Object.freeze(stripped),
    reasons: Object.freeze(
      stripped.length ? ["non_house_config_suppressed"] : [],
    ),
  });
}

// Action guard: outreach, pricing, applying, contacting, negotiating
// and invoicing are refused outright at launch -- they need Mikey,
// and this module performs none of them. House-internal actions
// (serve/approve/reject/pause/resume/record) pass to their own
// modules, which enforce their own gates. Unknown actions fail
// closed.
const BLOCKED_ACTIONS = Object.freeze({
  outreach: "outreach_requires_mikey",
  contact: "outreach_requires_mikey",
  email: "outreach_requires_mikey",
  apply: "network_application_requires_mikey",
  signup: "network_application_requires_mikey",
  pricing: "pricing_requires_mikey",
  price: "pricing_requires_mikey",
  quote: "pricing_requires_mikey",
  negotiate: "pricing_requires_mikey",
  invoice: "billing_suppressed_house_only_launch",
  bill: "billing_suppressed_house_only_launch",
  charge: "billing_suppressed_house_only_launch",
});
const ALLOWED_ACTIONS = new Set([
  "serve", "next", "approve", "reject", "pause", "resume", "submit",
  "record", "impression", "receipt", "rotate", "render", "check",
]);

export function guardAction(action) {
  const word = normalizeWord(action);
  if (BLOCKED_ACTIONS[word])
    return Object.freeze({
      allowed: false,
      action: word,
      reasons: Object.freeze([BLOCKED_ACTIONS[word]]),
    });
  if (ALLOWED_ACTIONS.has(word))
    return Object.freeze({ allowed: true, action: word, reasons: Object.freeze([]) });
  return Object.freeze({
    allowed: false,
    action: word || null,
    reasons: Object.freeze(["unknown_action_suppressed"]),
  });
}

// Decision guard, last line before a decision leaves the backend: a
// decision naming a non-house tier, or carrying an ad that classifies
// non-house, is rewritten to serve nothing. House/null decisions pass
// through unchanged. The suppressed ad is never echoed back.
export function guardDecision(decision) {
  if (!decision || typeof decision !== "object" || Array.isArray(decision))
    return Object.freeze({
      ad: null, tier: null, reason: "decision_invalid",
      reasons: Object.freeze(["decision_invalid"]),
    });
  const tier = decision.tier ?? null;
  if (tier !== null && tier !== "house")
    return Object.freeze({
      ...decision,
      ad: null,
      tier: null,
      reason: SUPPRESSION_REASONS[tier] ?? SUPPRESSION_REASONS.unknown,
      reasons: Object.freeze([
        SUPPRESSION_REASONS[tier] ?? SUPPRESSION_REASONS.unknown,
      ]),
    });
  if (decision.ad) {
    const verdict = classifyCreative(decision.ad);
    if (verdict.suppressed)
      return Object.freeze({
        ...decision,
        ad: null,
        tier: null,
        reason: verdict.reasons[0],
        reasons: verdict.reasons,
      });
  }
  return decision;
}
