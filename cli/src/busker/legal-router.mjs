// Legal router: which regimes and gates a proposed activity
// touches, before anyone builds or launches it.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// router module (2026-12-23, reported 24,362 B ok105; exact
// paste not received HAL-side — precedent PR #34/#53/#77/#109).
// Distinct from route-legal.mjs (provider routes) and
// route-pin.mjs (cache pinning): this routes an activity +
// jurisdictions to the legal gates that must clear it
// (state-law-gate, eu-gate, promo/pool/lab/telemetry/tax
// gates already on main or in flight).
//
// Fail closed: unknown activity or jurisdiction, an empty
// jurisdiction list, a minor audience, sale/share of personal
// data, targeted ads, or code/prompts reaching a sponsor or
// advertiser are blockers, never routed around. EU/EEA, GB
// and CH route to the EU gate and block on the plan's EU
// non-goal. Output is deterministic (sorted, de-duplicated),
// junk is never echoed, and authorized is always false: the
// router produces a review plan, it grants nothing.

import { isEuEeaCountry } from "./eu-gate.mjs";

export const ROUTED_ACTIVITIES = Object.freeze([
  "account", "byok_completions", "pool_completions",
  "promo_completions", "house_ads", "sponsor_ads",
  "lab_data_optin", "telemetry", "waitlist", "plus_sale",
  "support", "marketing_email",
]);

const ACTIVITY_GATES = Object.freeze({
  account: ["terms_acceptance", "age_eligibility", "deletion_request"],
  byok_completions: ["route_legal", "keychain", "region_gate", "badge_ack"],
  pool_completions: ["route_legal", "pool_gate", "zero_loss_budget", "sponsor_funds_received"],
  promo_completions: ["route_legal", "promo_gate", "badge_ack"],
  house_ads: ["house_ad_gate", "ad_destination", "sponsor_disclosure"],
  sponsor_ads: ["house_ad_gate", "ad_destination", "sponsor_disclosure", "sponsor_contract"],
  lab_data_optin: ["lab_consent", "lab_deletion", "scrub_preview", "counsel_review"],
  telemetry: ["telemetry_consent", "telemetry_absence"],
  waitlist: ["waitlist_consent"],
  plus_sale: ["tax_gate", "consumer_terms", "payment_terms"],
  support: ["support_gate", "log_redaction"],
  marketing_email: ["email_consent", "unsubscribe"],
});

const US_STATES = new Set([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL",
  "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME",
  "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH",
  "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI",
  "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY",
]);

function snapshot(input) {
  try {
    if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
    const out = {};
    for (const key of Object.keys(input)) out[key] = input[key];
    return out;
  } catch {
    return null;
  }
}

const sorted = (set) => Object.freeze([...set].sort());

/**
 * Route one proposed activity. Input:
 * { activity, jurisdictions, audienceMinors, sellsOrShares,
 *   targetedAds, codeOrPromptsToAdvertiser }
 * jurisdictions: US states as "US-CA" (bare "DE" is Germany,
 * not Delaware — ambiguity fails toward the stricter gate)
 * and/or country codes ("DE", "GB", "US" for federal-only). Returns frozen
 * { activity, regimes, gates, blockers, approvalsRequired,
 * authorized: false }.
 */
export function routeLegal(input) {
  const snap = snapshot(input);
  const regimes = new Set();
  const gates = new Set();
  const blockers = new Set();
  const approvals = new Set();
  if (!snap) blockers.add("unreadable_router_input");

  const activity = snap && typeof snap.activity === "string"
    ? snap.activity.trim().toLowerCase() : "";
  if (!ROUTED_ACTIVITIES.includes(activity)) blockers.add("unknown_activity");
  else for (const gate of ACTIVITY_GATES[activity]) gates.add(gate);

  if (snap) {
    if (snap.audienceMinors !== false) blockers.add("minor_audience_forbidden");
    if (snap.sellsOrShares !== false) blockers.add("sale_or_share_forbidden");
    if (snap.targetedAds !== false) blockers.add("targeted_ads_forbidden");
    if (snap.codeOrPromptsToAdvertiser !== false) blockers.add("code_or_prompts_to_advertiser_forbidden");
  }

  const jurisdictions = snap && Array.isArray(snap.jurisdictions) ? snap.jurisdictions : null;
  if (!jurisdictions || jurisdictions.length === 0 || jurisdictions.length > 80) {
    blockers.add("jurisdictions_missing");
  } else {
    for (const raw of jurisdictions) {
      const code = typeof raw === "string" ? raw.trim().toUpperCase() : "";
      if (/^US-[A-Z]{2}$/.test(code) && US_STATES.has(code.slice(3))) {
        regimes.add(`us_state_${code.slice(3).toLowerCase()}`);
        gates.add("state_law_gate");
      } else if (code === "US") {
        regimes.add("us_federal");
      } else if (isEuEeaCountry(code) || code === "GB" || code === "CH") {
        regimes.add(code === "GB" ? "uk" : code === "CH" ? "switzerland" : "eu_eea");
        gates.add("eu_gate");
        blockers.add("eu_launch_non_goal");
        approvals.add("mikey_eu_launch_decision");
      } else {
        blockers.add("jurisdiction_unassessed");
      }
    }
    if ([...regimes].some((r) => r.startsWith("us_"))) regimes.add("us_federal");
  }

  if (activity === "lab_data_optin") approvals.add("counsel_lab_data_review");
  if (activity === "plus_sale") approvals.add("mikey_pricing_and_tax_decision");
  if (activity === "sponsor_ads") approvals.add("mikey_sponsor_approval");
  if (activity === "pool_completions") approvals.add("sponsor_funds_received");

  return Object.freeze({
    activity: ROUTED_ACTIVITIES.includes(activity) ? activity : null,
    regimes: sorted(regimes),
    gates: sorted(gates),
    blockers: sorted(blockers),
    approvalsRequired: sorted(approvals),
    authorized: false,
  });
}
