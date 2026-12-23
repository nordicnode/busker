// Route legality: which provider routes Busker may offer at all.
//
// Selective repo-native landing of nordicnode008@gmail.com's route
// module (2026-12-23, reported 5,759 B sha256 ca423799..., ok31;
// exact paste not received HAL-side — precedent PR #34/#53/#77).
// Distinct from route-pin.mjs (cache epoch pinning): this is the
// legal gate in front of any route choice.
//
// Rules (plan v1.3 + 2026-12-23 BYOK correction): Anthropic and
// DeepSeek are BYOK direct only — the user's own key straight to
// the provider, never pooled, proxied, promo, or resold.
// Subscription OAuth is never a credential Busker accepts, and no
// bundled/shared key exists. DeepSeek carries a MAY TRAIN /
// UNKNOWN badge that must be acknowledged, and is not offered in
// EEA/UK/CH. Promo routes need an explicit allowlist entry; pool
// routes need a funded pool (zero-loss: $0 pool, no paid route).
// Unknown provider/mode/auth fails closed. Policy enforcement
// only, not legal clearance; ship stays NO-GO.

export const DIRECT_ONLY_PROVIDERS = Object.freeze(["anthropic", "deepseek"]);
export const KNOWN_PROVIDERS = Object.freeze([
  "anthropic", "deepseek", "openai", "google", "openrouter",
]);
export const DEEPSEEK_EXCLUDED_REGIONS = Object.freeze(["EEA", "UK", "CH"]);
export const DEEPSEEK_BADGE = "MAY TRAIN / UNKNOWN";

const MODES = new Set(["byok", "promo", "pool"]);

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

/**
 * Evaluate one proposed route. Input:
 * { provider, mode, auth, region, badgeAcknowledged,
 *   promoAllowlisted, poolFunded }
 * auth: "api_key" only; anything else (subscription_oauth,
 * bundled, shared, missing) is denied. Returns frozen
 * { allow, reasons, badges } — reasons name every denial so the
 * UI can explain, badges list disclosures that must be shown.
 */
export function evaluateRoute(input) {
  const snap = snapshot(input);
  const reasons = [];
  const badges = [];
  if (!snap) return Object.freeze({ allow: false, reasons: Object.freeze(["unreadable_route"]), badges: Object.freeze([]) });

  const provider = typeof snap.provider === "string" ? snap.provider.trim().toLowerCase() : "";
  const mode = typeof snap.mode === "string" ? snap.mode.trim().toLowerCase() : "";
  const auth = typeof snap.auth === "string" ? snap.auth.trim().toLowerCase() : "";
  const region = typeof snap.region === "string" ? snap.region.trim().toUpperCase() : "";

  if (!KNOWN_PROVIDERS.includes(provider)) reasons.push("unknown_provider");
  if (!MODES.has(mode)) reasons.push("unknown_mode");
  if (auth !== "api_key") reasons.push("auth_not_own_api_key");

  if (DIRECT_ONLY_PROVIDERS.includes(provider) && mode !== "byok") {
    reasons.push("direct_only_provider");
  }
  if (mode === "promo") {
    if (snap.promoAllowlisted !== true) reasons.push("promo_not_allowlisted");
    badges.push("PROMO: provider may log/train on prompts");
  }
  if (mode === "pool" && snap.poolFunded !== true) {
    reasons.push("pool_unfunded");
  }
  if (provider === "deepseek") {
    badges.push(DEEPSEEK_BADGE);
    if (snap.badgeAcknowledged !== true) reasons.push("badge_not_acknowledged");
    if (DEEPSEEK_EXCLUDED_REGIONS.includes(region)) reasons.push("region_excluded");
    if (region === "") reasons.push("region_unknown");
  }

  return Object.freeze({
    allow: reasons.length === 0,
    reasons: Object.freeze(reasons),
    badges: Object.freeze(badges),
  });
}

/** Convenience: may this provider ever appear on a non-BYOK route? */
export function isDirectOnly(provider) {
  return typeof provider === "string"
    && DIRECT_ONLY_PROVIDERS.includes(provider.trim().toLowerCase());
}
