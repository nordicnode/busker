// Sponsor house-ad config validation (BIZ lane, nordicnode0010@gmail.com).
//
// Canonical schema: ./house-ad-schema.json (5,753 bytes, SHA-256
// 860a0bc2aa19fbc641f5a42e5f940ae69dc99194d1f6358e933778f954e16e77,
// delivered by exact paste chunks and verified byte-for-byte).
// This dependency-free validator mirrors that schema and adds the
// cross-field zero-loss rules a JSON Schema cannot express:
//
//   - flat community support only, price TBD (amount_cents null);
//     CPM/CPC/any other pricing model or field is rejected;
//   - paid ads are disabled (paid_ads_enabled is const false) and a
//     sponsor config may not be enabled until sponsor revenue or
//     credits have actually been received (zero-loss: never spend
//     money that has not arrived);
//   - the paid pool may not exceed received revenue + credits minus
//     clawback reserve and undelivered liability;
//   - monthly out-of-pocket cap is at most 1000 cents ($10);
//   - ad copy never enters code, model output, diffs or AI answers;
//   - contextual targeting only, coarse categories, no code/prompts;
//   - an enabled config needs a real https destination (.example
//     placeholders serve nothing; destinations/approver are Mikey's
//     decision and stay unset until he names them), with no URL
//     credentials, tracking parameters, or loopback/private host;
//   - copy carries no terminal control/escape sequences, and money
//     figures are safe integers; enabling also requires net
//     available (received - clawback - undelivered) above zero, so a
//     sponsor whose payment is fully reserved cannot go live.
//
// Validation only: nothing here serves an ad, enables a route, or
// changes the disabled-by-default house-ad serving in next.mjs.

export const HOUSE_AD_SCHEMA_ID = "busker/house-ad/v1";
export const HOUSE_AD_SCHEMA_SHA256 =
  "860a0bc2aa19fbc641f5a42e5f940ae69dc99194d1f6358e933778f954e16e77";
export const HOUSE_AD_SCHEMA_BYTES = 5753;

const TOP_KEYS = new Set([
  "id", "kind", "enabled", "headline", "body", "url", "placement",
  "pricing", "targeting", "delivery", "zero_loss", "separation",
]);
const REQUIRED = [
  "id", "kind", "enabled", "headline", "placement", "pricing",
  "targeting", "delivery", "zero_loss", "separation",
];
const CATEGORIES = new Set(["godot", "game-dev", "dev-tools", "cli", "open-source"]);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isInt = (v) => Number.isSafeInteger(v);
// Personal-data / behavioural keys never allowed anywhere (peer validator).
const FORBIDDEN_KEYS = new Set([
  "user_id", "email", "device_id", "ip", "location", "age", "gender",
  "race", "religion", "health", "income", "browsing_history",
  "code_content", "prompt", "repository", "file_path",
]);
function scanForbidden(value, path, errors) {
  if (Array.isArray(value)) {
    value.forEach((v, i) => scanForbidden(v, `${path}[${i}]`, errors));
  } else if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k)) errors.push(`forbidden_personal_field:${path}.${k}`);
      scanForbidden(v, `${path}.${k}`, errors);
    }
  }
}

function checkKeys(obj, allowed, required, path, errors) {
  for (const key of Object.keys(obj))
    if (!allowed.has(key)) errors.push(`${path}_unknown_field:${key}`);
  for (const key of required)
    if (!(key in obj)) errors.push(`${path}_missing_field:${key}`);
}

export function validateSponsorConfig(config) {
  const errors = [];
  if (!isObj(config)) return ["config_not_object"];
  scanForbidden(config, "$", errors);
  checkKeys(config, TOP_KEYS, REQUIRED, "config", errors);

  if (typeof config.id !== "string" || !/^[a-z0-9][a-z0-9-]{2,63}$/.test(config.id))
    errors.push("id_invalid");
  if (config.kind !== "house") errors.push("kind_not_house");
  if (typeof config.enabled !== "boolean") errors.push("enabled_not_boolean");
  if (typeof config.headline !== "string" ||
      config.headline.length < 1 || config.headline.length > 60)
    errors.push("headline_length");
  if ("body" in config && config.body !== null &&
      (typeof config.body !== "string" || config.body.length > 140))
    errors.push("body_invalid");
  // Terminal chrome must never carry escape/control sequences from
  // sponsor copy (ANSI/OSC injection into the user's terminal).
  const hasControl = (v) => typeof v === "string" && /[\u0000-\u001f\u007f]/.test(v);
  if (hasControl(config.headline) || hasControl(config.body))
    errors.push("copy_control_characters");
  if ("url" in config && config.url !== null &&
      (typeof config.url !== "string" || !/^https:\/\//.test(config.url)))
    errors.push("url_not_https");
  if (!["status_line", "wait_card"].includes(config.placement))
    errors.push("placement_invalid");

  const pricing = config.pricing;
  if (!isObj(pricing)) errors.push("pricing_not_object");
  else {
    checkKeys(pricing, new Set(["model", "price_status", "amount_cents", "currency"]),
      ["model", "price_status", "amount_cents", "currency"], "pricing", errors);
    if (pricing.model !== "flat") errors.push("pricing_model_not_flat");
    if (pricing.price_status !== "TBD") errors.push("price_status_not_tbd");
    if (pricing.amount_cents !== null) errors.push("amount_not_null_tbd");
    if (pricing.currency !== "USD") errors.push("currency_not_usd");
  }

  const targeting = config.targeting;
  if (!isObj(targeting)) errors.push("targeting_not_object");
  else {
    checkKeys(targeting, new Set(["mode", "categories"]),
      ["mode", "categories"], "targeting", errors);
    if (targeting.mode !== "contextual") errors.push("targeting_not_contextual");
    if (!Array.isArray(targeting.categories) || targeting.categories.length < 1 ||
        new Set(targeting.categories).size !== targeting.categories.length ||
        targeting.categories.some((c) => !CATEGORIES.has(c)))
      errors.push("categories_invalid");
  }

  const delivery = config.delivery;
  if (!isObj(delivery)) errors.push("delivery_not_object");
  else {
    checkKeys(delivery,
      new Set(["label", "opt_in_required", "frequency_cap_per_day", "ci_silent", "non_tty_silent"]),
      ["label", "opt_in_required", "frequency_cap_per_day", "ci_silent", "non_tty_silent"],
      "delivery", errors);
    if (!["House", "Sponsored"].includes(delivery.label)) errors.push("label_invalid");
    if (delivery.opt_in_required !== true) errors.push("opt_in_required_not_true");
    if (!isInt(delivery.frequency_cap_per_day) ||
        delivery.frequency_cap_per_day < 1 || delivery.frequency_cap_per_day > 10)
      errors.push("frequency_cap_invalid");
    if (delivery.ci_silent !== true) errors.push("ci_silent_not_true");
    if (delivery.non_tty_silent !== true) errors.push("non_tty_silent_not_true");
  }

  const separation = config.separation;
  if (!isObj(separation)) errors.push("separation_not_object");
  else {
    const fields = ["copy_in_code", "copy_in_output", "copy_in_diff", "copy_in_ai_answers"];
    checkKeys(separation, new Set(fields), fields, "separation", errors);
    for (const field of fields)
      if (separation[field] !== false) errors.push(`separation_${field}_not_false`);
  }

  const zero = config.zero_loss;
  if (!isObj(zero)) errors.push("zero_loss_not_object");
  else {
    const money = [
      "revenue_received_cents", "credits_received_cents",
      "clawback_reserve_cents", "undelivered_liability_cents",
      "paid_pool_cents", "monthly_out_of_pocket_cap_cents",
    ];
    checkKeys(zero, new Set(["paid_ads_enabled", ...money]),
      ["paid_ads_enabled", ...money], "zero_loss", errors);
    if (zero.paid_ads_enabled !== false) errors.push("paid_ads_not_disabled");
    for (const field of money)
      if (!isInt(zero[field]) || zero[field] < 0)
        errors.push(`zero_loss_${field}_invalid`);
    if (isInt(zero.monthly_out_of_pocket_cap_cents) &&
        zero.monthly_out_of_pocket_cap_cents > 1000)
      errors.push("out_of_pocket_cap_over_10_usd");
    if (money.every((f) => isInt(zero[f]))) {
      const received = zero.revenue_received_cents + zero.credits_received_cents;
      const available = received - zero.clawback_reserve_cents -
        zero.undelivered_liability_cents;
      if (zero.paid_pool_cents > Math.max(available, 0))
        errors.push("paid_pool_exceeds_received");
      // Disabled until a sponsor has actually paid (zero-loss), and
      // until some of that payment is net available after reserves.
      if (config.enabled === true && received <= 0)
        errors.push("enabled_before_sponsor_paid");
      else if (config.enabled === true && available <= 0)
        errors.push("enabled_without_net_available");
    }
  }

  if (config.enabled === true) {
    let parsed = null;
    try { parsed = new URL(config.url); } catch { /* invalid */ }
    const host = parsed?.hostname.toLowerCase().replace(/\.$/, "") ?? null;
    const privateHost = !host || host === "localhost" ||
      host.endsWith(".localhost") || host.endsWith(".local") ||
      host.endsWith(".internal") || host === "::1" ||
      /^127\./.test(host) || /^10\./.test(host) ||
      /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /^169\.254\./.test(host) || host === "0.0.0.0";
    if (!host || host === "example" || host.endsWith(".example") || privateHost)
      errors.push("enabled_without_real_destination");
    if (parsed && (parsed.username || parsed.password))
      errors.push("destination_url_credentials");
    if (parsed) {
      const tracking = [...parsed.searchParams.keys()].some((k) =>
        /^(utm_|gclid$|fbclid$|msclkid$|mc_cid$|mc_eid$)/i.test(k));
      if (tracking) errors.push("destination_tracking_parameters");
    }
  }
  return errors;
}

export const isValidSponsorConfig = (config) =>
  validateSponsorConfig(config).length === 0;
