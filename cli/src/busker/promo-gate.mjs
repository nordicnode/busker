// Promo offer gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported promo 11,014 B ok9 — exact paste
// never arrived HAL-side, selective repo-native landing, not
// verbatim; semantics follow report + plan zero-loss/6.6).
//
// A $0 promo route may be offered only when every term is
// explicit and safe: exactly $0, allowlisted :free//promo model,
// pinned logging badge shown, per-user opt-in ack valid, terms
// reviewed, no card, no auto-renew/convert, no overage billing,
// expiry known and unexpired. Anything missing, junk, or
// throwing-getter fails closed: not offered. This enables no
// promo route; allowlist stays empty/off until Mikey approves a
// provider. Policy enforcement, not legal clearance.

import { PROMO_BADGE, badgeAckDecision } from "./badge-ack.mjs";

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._+:\/-]{0,127}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function get(object, key) {
  try { return { ok: true, value: object?.[key] }; }
  catch { return { ok: false, value: undefined }; }
}
function isRecord(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function validDate(v) {
  return typeof v === "string" && DATE.test(v) &&
    !Number.isNaN(Date.parse(v)) &&
    new Date(v).toISOString().slice(0, 10) === v;
}

// offer: {provider, model, costCents, badge, termsReviewed,
// requiresCard, autoRenews, overageBilling, expires, allowlist}
// ack/revoked as in badge-ack. now: YYYY-MM-DD host-supplied.
export function promoOfferDecision(offer, { ack = null, revoked = false, now } = {}) {
  const deny = (reason) => Object.freeze({
    allowed: false, reason, badge: PROMO_BADGE, costCents: 0,
  });
  if (!isRecord(offer) || !validDate(now)) return deny("invalid_offer");
  const f = {};
  for (const key of ["provider", "model", "costCents", "badge",
    "termsReviewed", "requiresCard", "autoRenews",
    "overageBilling", "expires", "allowlist"]) {
    const got = get(offer, key);
    if (!got.ok) return deny("offer_unreadable");
    f[key] = got.value;
  }
  if (typeof f.provider !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(f.provider)) {
    return deny("invalid_provider");
  }
  if (typeof f.model !== "string" || !MODEL.test(f.model) ||
      !(f.model.endsWith(":free") || f.model.includes("/promo"))) {
    return deny("model_not_promo");
  }
  if (!Array.isArray(f.allowlist) || f.allowlist.length === 0 ||
      f.allowlist.length > 64 || !f.allowlist.includes(f.model)) {
    return deny("not_allowlisted");
  }
  if (f.costCents !== 0) return deny("not_zero_cost");
  if (f.badge !== PROMO_BADGE) return deny("badge_mismatch");
  if (f.termsReviewed !== true) return deny("terms_unreviewed");
  if (f.requiresCard !== false) return deny("card_required");
  if (f.autoRenews !== false) return deny("auto_renews");
  if (f.overageBilling !== false) return deny("overage_billing");
  if (!validDate(f.expires)) return deny("expiry_unknown");
  if (f.expires < now) return deny("promo_expired");
  const ackDecision = badgeAckDecision(
    { provider: f.provider, model: f.model, kind: "promo", logsOrTrains: true },
    { ack, revoked },
  );
  if (!ackDecision.allowed) return deny(ackDecision.reason);
  return Object.freeze({
    allowed: true, reason: "promo_allowed", badge: PROMO_BADGE,
    costCents: 0, provider: f.provider, model: f.model,
    expires: f.expires,
  });
}
