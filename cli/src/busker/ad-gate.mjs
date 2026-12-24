// Ad gate: a creative is reviewed, labelled and flat-fee, or
// it does not exist.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// ad module (2026-12-23, reported 15,290 B, ok96; exact paste
// not received HAL-side, so this implements the reported
// intent, not verbatim bytes — precedent PR #34/#37/#53).
// Distinct from sponsor-disclosure.mjs (how a sponsor slot is
// labelled) and env-config-ad.mjs (destination config): this
// gate decides whether a creative may be considered at all.
//
// Rules: named advertiser; allowed categories only, with
// prohibited categories refused by construction; headline
// bounded with no unsubstantiated superlative, guarantee or
// urgency claims; destination https on a named non-reserved
// host with no userinfo, IP literal or identity parameters,
// and recorded approval by a named approver (destinations and
// approver remain Mikey's decision — placeholder .example
// destinations serve and render nothing); flat-fee pricing
// only, CPM/CPC/CPA refused (sponsorship is flat community
// support, not performance advertising); the [Ad] label exact;
// coarse contextual tags only from the closed set, never
// identity, code or prompt-derived tags. Pure: fetches,
// renders and serves nothing. Policy enforcement only, not
// legal clearance; serveAuthorized is always false, serving
// disabled, revenue and pool $0.

export const AD_LABEL = "[Ad]";
export const MAX_HEADLINE_CHARS = 80;
export const ALLOWED_AD_CATEGORIES = Object.freeze([
  "dev-tools", "hosting", "courses", "hardware", "books",
  "conferences", "open-source-support",
]);
export const PROHIBITED_AD_CATEGORIES = Object.freeze([
  "gambling", "crypto", "adult", "weapons", "tobacco",
  "payday-loans", "political", "health-claims", "get-rich-quick",
]);
export const COARSE_AD_TAGS = Object.freeze([
  "godot", "gamedev", "cli", "rust", "typescript", "python",
  "indie", "terminal", "open-source",
]);

const RESERVED_HOST =
  /(^|\.)example(\.|$)|\.(invalid|localhost|test|internal|local)$/i;
const IP_LITERAL = /^(\d{1,3}\.){3}\d{1,3}$|^\[.*\]$/;
const BANNED_CLAIMS =
  /\b(best|#\s?1|number one|guaranteed|free forever|act now|limited time|risk[- ]free|unlimited)\b/i;
const IDENTITY_PARAM =
  /[?&](user|uid|email|install|device|session|token|ref_id)=/i;
const NAME = /^[A-Za-z0-9][A-Za-z0-9 .&'-]{0,63}$/;

const refuse = (reason) => Object.freeze({
  ok: false, reason, serveAuthorized: false,
});

function snapshot(input, fields) {
  const out = {};
  for (const field of fields) out[field] = input[field];
  return out;
}

/**
 * Assess an ad creative. Pure: serves, renders and fetches
 * nothing, and never echoes the headline or destination back.
 */
export function assessAdCreative(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return refuse("not_an_object");
    }
    const i = snapshot(input, [
      "advertiser", "category", "headline", "destination",
      "destinationApproved", "approver", "pricingModel",
      "label", "tags",
    ]);
    if (typeof i.advertiser !== "string" || !NAME.test(i.advertiser)) {
      return refuse("advertiser_unnamed");
    }
    if (PROHIBITED_AD_CATEGORIES.includes(i.category)) {
      return refuse("category_prohibited");
    }
    if (!ALLOWED_AD_CATEGORIES.includes(i.category)) {
      return refuse("category_not_allowed");
    }
    if (typeof i.headline !== "string"
      || i.headline.trim().length === 0
      || i.headline.length > MAX_HEADLINE_CHARS) {
      return refuse("headline_invalid");
    }
    if (BANNED_CLAIMS.test(i.headline)) {
      return refuse("headline_unsubstantiated_claim");
    }
    if (i.label !== AD_LABEL) return refuse("label_not_exact");
    if (i.pricingModel !== "flat-fee") {
      return refuse("pricing_not_flat_fee");
    }
    if (i.destinationApproved !== true
      || typeof i.approver !== "string" || !NAME.test(i.approver)) {
      return refuse("destination_not_approved");
    }
    if (typeof i.destination !== "string") {
      return refuse("destination_invalid");
    }
    let url;
    try {
      url = new URL(i.destination);
    } catch {
      return refuse("destination_invalid");
    }
    if (url.protocol !== "https:" || url.username || url.password
      || IP_LITERAL.test(url.hostname)
      || RESERVED_HOST.test(url.hostname)
      || !url.hostname.includes(".")) {
      return refuse("destination_invalid");
    }
    if (IDENTITY_PARAM.test(url.search)) {
      return refuse("destination_identity_param");
    }
    if (!Array.isArray(i.tags) || i.tags.length > 4
      || !i.tags.every((t) => COARSE_AD_TAGS.includes(t))) {
      return refuse("tags_not_coarse");
    }
    return Object.freeze({
      ok: true, reason: "creative_reviewed", serveAuthorized: false,
    });
  } catch {
    return refuse("junk_input");
  }
}
