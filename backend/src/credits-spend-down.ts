// Credits spend-down order planner (BIZ nordicnode0010@gmail.com).
// Selective TS port of exact paste
// busker-credits-spend-down-20261223-v1.py (9,189 B, sha256
// 90c51999…) + tests (6,241 B, 55c9b18e…, 31 passed).
// Soonest-expiry-first within a provider; credits vendor-locked
// and non-fungible, shortfall reported never filled from card or
// cash (zero-loss). Unknown expiry, unmitigated card-overage,
// prospective, expired, unreviewed-terms, not-vendor-locked, and
// exhausted grants excluded fail closed with stated reasons.
// Planning only: spends nothing, authorises nothing.
export class SpendDownError extends Error {}
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = ["prospective", "received"];
const GRANT_KEYS = new Set(["grant_id", "provider", "status",
  "remaining_cents", "expires_on", "card_required",
  "auto_charge_overage", "hard_spend_cap_set", "billing_alert_set",
  "vendor_locked", "terms_reviewed"]);
const BOOL_KEYS = ["card_required", "auto_charge_overage",
  "hard_spend_cap_set", "billing_alert_set", "vendor_locked",
  "terms_reviewed"];
const FORBIDDEN_KEYS = new Set(["user", "user_id", "username",
  "email", "phone", "full_name", "name", "address", "ip", "repo",
  "code", "prompt", "card", "card_number", "account_id", "api_key",
  "token", "password", "secret", "cookie", "bank_account"]);
const rec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
function checkId(name: string, v: unknown): string {
  if (typeof v !== "string" || !ID.test(v))
    throw new SpendDownError(`${name} must be an opaque slug id`);
  return v;
}
function checkCents(name: string, v: unknown, lo = 0): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo)
    throw new SpendDownError(`${name} must be int cents >= ${lo}`);
  return v;
}
function checkDate(name: string, v: unknown): string | null {
  if (v === null) return null;
  if (typeof v !== "string" || !DATE.test(v))
    throw new SpendDownError(`${name} must be YYYY-MM-DD or null`);
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) ||
      d.toISOString().slice(0, 10) !== v)
    throw new SpendDownError(`${name} is not a real date`);
  return v;
}
export interface Grant {
  grant_id: string; provider: string; status: string;
  remaining_cents: number; expires_on: string | null;
  card_required: boolean; auto_charge_overage: boolean;
  hard_spend_cap_set: boolean; billing_alert_set: boolean;
  vendor_locked: boolean; terms_reviewed: boolean;
}
export function validateGrant(raw: unknown): Grant {
  if (!rec(raw) || !Object.keys(raw).length)
    throw new SpendDownError("grant must be a non-empty dict");
  const bad = Object.keys(raw).filter(
    (k) => FORBIDDEN_KEYS.has(k.toLowerCase()));
  if (bad.length)
    throw new SpendDownError(`forbidden keys present: ${bad.sort()}`);
  const extra = Object.keys(raw).filter((k) => !GRANT_KEYS.has(k));
  const missing = [...GRANT_KEYS].filter((k) => !(k in raw));
  if (extra.length || missing.length)
    throw new SpendDownError(
      `grant keys must be exact; extra=${extra.sort()} ` +
      `missing=${missing.sort()}`);
  checkId("grant_id", raw["grant_id"]);
  checkId("provider", raw["provider"]);
  if (!STATUSES.includes(raw["status"] as string))
    throw new SpendDownError(`status must be one of ${STATUSES}`);
  checkCents("remaining_cents", raw["remaining_cents"]);
  for (const key of BOOL_KEYS)
    if (typeof raw[key] !== "boolean")
      throw new SpendDownError(`${key} must be a bool`);
  checkDate("expires_on", raw["expires_on"]);
  return raw as unknown as Grant;
}
export function exclusionReason(grant: Grant,
  today: string): string | null {
  if (grant.status !== "received") return "prospective_not_received";
  const expires = checkDate("expires_on", grant.expires_on);
  if (expires === null) return "expiry_unknown_fail_closed";
  if (expires < today) return "expired";
  if (grant.card_required && grant.auto_charge_overage &&
      !grant.hard_spend_cap_set)
    return "card_overage_unmitigated";
  if (!grant.terms_reviewed) return "terms_not_reviewed";
  if (!grant.vendor_locked) return "not_vendor_locked_unverified";
  if (grant.remaining_cents === 0) return "exhausted";
  return null;
}
interface Excluded {
  grant_id: string; provider: string; remaining_cents: number;
  reason: string;
}
function prepare(grants: unknown,
  today: string): [Grant[], Excluded[]] {
  if (typeof today !== "string" || !DATE.test(today) ||
      checkDate("today", today) === null)
    throw new SpendDownError("today must be a date");
  if (!Array.isArray(grants))
    throw new SpendDownError("grants must be a list");
  const seen = new Set<string>();
  const eligible: Grant[] = [];
  const excluded: Excluded[] = [];
  for (const raw of grants) {
    const grant = validateGrant(raw);
    if (seen.has(grant.grant_id))
      throw new SpendDownError(`duplicate grant_id ${grant.grant_id}`);
    seen.add(grant.grant_id);
    const reason = exclusionReason(grant, today);
    if (reason === null) eligible.push(grant);
    else excluded.push({ grant_id: grant.grant_id,
      provider: grant.provider,
      remaining_cents: grant.remaining_cents, reason });
  }
  eligible.sort((a, b) =>
    (a.expires_on as string) < (b.expires_on as string) ? -1
    : (a.expires_on as string) > (b.expires_on as string) ? 1
    : a.grant_id < b.grant_id ? -1 : 1);
  excluded.sort((a, b) => a.grant_id < b.grant_id ? -1 : 1);
  return [eligible, excluded];
}
const daysUntil = (expiry: string, today: string): number =>
  Math.round((Date.parse(`${expiry}T00:00:00Z`) -
    Date.parse(`${today}T00:00:00Z`)) / 86400000);
export function spendDownOrder(grants: unknown,
  today: string): Record<string, unknown> {
  const [eligible, excluded] = prepare(grants, today);
  return {
    order: eligible.map((g) => ({ grant_id: g.grant_id,
      provider: g.provider, expires_on: g.expires_on,
      days_until_expiry: daysUntil(g.expires_on as string, today),
      remaining_cents: g.remaining_cents })),
    excluded,
    eligible_cents_total: eligible.reduce(
      (s, g) => s + g.remaining_cents, 0),
    excluded_cents_total: excluded.reduce(
      (s, e) => s + e.remaining_cents, 0),
    spend_authorized: false,
    identities_included: false,
  };
}
export function planSpend(grants: unknown, provider: unknown,
  amountCents: unknown, today: string): Record<string, unknown> {
  checkId("provider", provider);
  checkCents("amount_cents", amountCents, 1);
  const [eligible, excluded] = prepare(grants, today);
  const mine = eligible.filter((g) => g.provider === provider);
  const allocations: Record<string, unknown>[] = [];
  let needed = amountCents as number;
  for (const grant of mine) {
    if (needed === 0) break;
    const take = Math.min(grant.remaining_cents, needed);
    allocations.push({ grant_id: grant.grant_id,
      expires_on: grant.expires_on, allocate_cents: take,
      remaining_after_cents: grant.remaining_cents - take });
    needed -= take;
  }
  return {
    provider,
    requested_cents: amountCents,
    allocated_cents: (amountCents as number) - needed,
    shortfall_cents: needed,
    fully_covered: needed === 0,
    allocations,
    excluded: excluded.filter((e) => e.provider === provider),
    other_provider_credits_used: false,
    shortfall_filled_from_card_or_cash: false,
    spend_authorized: false,
    identities_included: false,
  };
}
export function aggregateReport(grants: unknown,
  today: string): Record<string, unknown> {
  const [eligible, excluded] = prepare(grants, today);
  const reasons: Record<string, number> = {};
  for (const e of excluded) reasons[e.reason] = (reasons[e.reason] ?? 0) + 1;
  return {
    grants: eligible.length + excluded.length,
    eligible: eligible.length,
    excluded: excluded.length,
    eligible_cents_total: eligible.reduce(
      (s, g) => s + g.remaining_cents, 0),
    excluded_cents_total: excluded.reduce(
      (s, e) => s + e.remaining_cents, 0),
    exclusion_reasons: reasons,
    eligible_providers: new Set(eligible.map((g) => g.provider)).size,
    soonest_expiry: eligible.length ? eligible[0]!.expires_on : null,
    spend_authorized: false,
    identities_included: false,
  };
}
