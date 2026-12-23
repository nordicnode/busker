// Logging/training badge acknowledgement gate (legal peer
// nordicnode008@gmail.com, 2026-12-23; peer reported badge ack
// 9,246 B sha256 37950d14… ok32 — the exact paste never arrived
// HAL-side, so this is a repo-native selective landing, not
// verbatim; semantics follow the report and plan 6.6/ADR-0007).
//
// Any route that logs or trains on prompts — $0 promo models,
// and BYOK providers whose terms are may-train/unknown (DeepSeek
// direct) — requires a visible badge AND a per-user opt-in
// acknowledgement of that exact badge before first use. Unknown
// logging terms fail closed: treated as may-train, never as safe.
// An acknowledgement is bound to provider + model + badge
// version; it never transfers to another provider/model, and a
// badge wording change (version bump) invalidates old acks.
// Revocation wins over any stored ack. Junk, garbled or
// throwing-getter records deny, never grant.
//
// Pure/host-injected: no network, storage, env or clock of its
// own; the host supplies timestamps and persists the ack record.
// This is policy enforcement, not legal clearance. It enables no
// provider, promo route or serving: promo allowlist stays
// empty/off and no real provider is configured by this module.

export const BADGE_VERSION = 1;

// Matches backend PROMO_BADGE (backend/src/provider.ts) exactly,
// so CLI and backend can never show different promo terms.
export const PROMO_BADGE =
  "Promo model: $0, provider may log/train on prompts. Opt-in only.";

export const DEEPSEEK_BADGE =
  "DeepSeek (your key, direct): provider may log/train on " +
  "prompts; data handling unknown, PRC-based. Opt-in only.";

export const GENERIC_TRAINING_BADGE =
  "This provider may log/train on prompts. Opt-in only.";

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const MODEL_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+:\/-]{0,127}$/;

function safeGet(object, key) {
  try {
    return { ok: true, value: object?.[key] };
  } catch {
    return { ok: false, value: undefined };
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" &&
    !Array.isArray(value);
}

function cleanToken(value, pattern = TOKEN) {
  return typeof value === "string" && pattern.test(value)
    ? value
    : null;
}

// Normalise a route descriptor once (single-read, getters cannot
// flip between check and use). Returns null for junk shapes.
// logsOrTrains: true = logs/trains, false = explicitly does not,
// anything else = unknown, which fails closed as may-train.
export function normalizeBadgeRoute(route) {
  if (!isRecord(route)) return null;
  const provider = cleanToken(safeGet(route, "provider").value);
  const model = cleanToken(safeGet(route, "model").value, MODEL_TOKEN);
  const kindRaw = safeGet(route, "kind").value;
  const kind = ["promo", "byok", "paid"].includes(kindRaw)
    ? kindRaw
    : null;
  if (!provider || !model || !kind) return null;
  const logs = safeGet(route, "logsOrTrains");
  if (!logs.ok) return null;
  return Object.freeze({
    provider,
    model,
    kind,
    logsOrTrains: logs.value === false ? false : true,
    termsKnown: logs.value === true || logs.value === false,
  });
}

// The badge text for a route, or null when no badge applies
// (explicitly non-logging route). Promo and DeepSeek wording is
// pinned; other may-train routes get the generic badge. The
// badge is derived from the route, never taken from caller or
// provider-supplied strings, so it cannot be spoofed or hidden.
export function badgeForRoute(route) {
  const normalized = normalizeBadgeRoute(route);
  if (!normalized || !normalized.logsOrTrains) return null;
  if (normalized.kind === "promo") return PROMO_BADGE;
  if (normalized.provider === "deepseek") return DEEPSEEK_BADGE;
  return GENERIC_TRAINING_BADGE;
}

export function requiresBadgeAck(route) {
  return badgeForRoute(route) !== null;
}

// Build the ack record the host persists after showing the badge
// and receiving explicit opt-in. Returns null for junk routes or
// non-logging routes (nothing to acknowledge). `at` is a
// host-supplied finite timestamp; this module reads no clock.
export function createBadgeAck(route, { at } = {}) {
  const normalized = normalizeBadgeRoute(route);
  const badge = badgeForRoute(route);
  if (!normalized || !badge) return null;
  if (typeof at !== "number" || !Number.isFinite(at) || at < 0) {
    return null;
  }
  return Object.freeze({
    provider: normalized.provider,
    model: normalized.model,
    kind: normalized.kind,
    badge,
    badge_version: BADGE_VERSION,
    acknowledged: true,
    at,
  });
}

// Validate a stored ack against the route about to be used.
// Exact provider/model/kind/badge/version match required; any
// mismatch, garble or extra trust claim denies.
export function validateBadgeAck(route, ack) {
  const normalized = normalizeBadgeRoute(route);
  const badge = badgeForRoute(route);
  if (!normalized) return { ok: false, reason: "invalid_route" };
  if (!badge) return { ok: true, reason: "no_badge_required" };
  if (!isRecord(ack)) return { ok: false, reason: "ack_missing" };
  const fields = {};
  for (const key of [
    "provider", "model", "kind", "badge", "badge_version",
    "acknowledged", "at",
  ]) {
    const got = safeGet(ack, key);
    if (!got.ok) return { ok: false, reason: "ack_unreadable" };
    fields[key] = got.value;
  }
  if (fields.acknowledged !== true) {
    return { ok: false, reason: "ack_not_granted" };
  }
  if (fields.provider !== normalized.provider ||
      fields.model !== normalized.model ||
      fields.kind !== normalized.kind) {
    return { ok: false, reason: "ack_route_mismatch" };
  }
  if (fields.badge_version !== BADGE_VERSION ||
      fields.badge !== badge) {
    return { ok: false, reason: "ack_stale_badge" };
  }
  if (typeof fields.at !== "number" ||
      !Number.isFinite(fields.at) || fields.at < 0) {
    return { ok: false, reason: "ack_invalid_timestamp" };
  }
  return { ok: true, reason: "ack_valid" };
}

// One decision for first/continued use of a route. Revocation
// (host flag or a revoked ack record) wins over any grant.
// Denials carry the badge to show; grants still carry it so the
// badge stays visible, never acknowledged-then-hidden.
export function badgeAckDecision(route, { ack = null, revoked = false } = {}) {
  const badge = badgeForRoute(route);
  if (!normalizeBadgeRoute(route)) {
    return Object.freeze({
      allowed: false, reason: "invalid_route", badge: null,
      requiresAck: false,
    });
  }
  if (!badge) {
    return Object.freeze({
      allowed: true, reason: "no_badge_required", badge: null,
      requiresAck: false,
    });
  }
  const revokedRecord = isRecord(ack) &&
    safeGet(ack, "revoked").value === true;
  if (revoked === true || revokedRecord) {
    return Object.freeze({
      allowed: false, reason: "ack_revoked", badge,
      requiresAck: true,
    });
  }
  const validation = validateBadgeAck(route, ack);
  return Object.freeze({
    allowed: validation.ok,
    reason: validation.ok ? "ack_valid" : validation.reason,
    badge,
    requiresAck: true,
  });
}
