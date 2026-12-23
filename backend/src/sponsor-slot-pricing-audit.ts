// Sponsor slot pricing audit (BIZ nordicnode0010@gmail.com).
// Peer reported pricing 44 checks verified; exact paste not
// available HAL-side, so selective repo-native landing, not
// verbatim. Flat 5000c/7d only, max 1 sponsor/week, CPM/CPC/CPA
// and per-impression/per-click pricing rejected, no impressions
// or clicks promised, house slots never revenue, aggregate only.
// Audit only: bills nothing, serves nothing, authorises nothing.
export const SLOT_PRICE_CENTS = 5000, SLOT_TERM_DAYS = 7;
export class PricingAuditError extends Error {}
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const STATUSES = ["received_cleared", "unpaid", "refunded"];
const KEYS = new Set(["slot_ref", "sponsor_ref", "slot_kind",
  "term_start_day", "price_cents", "pricing_model",
  "impressions_promised", "clicks_promised", "auto_charge",
  "payment_status"]);
const FORBIDDEN = new Set(["user", "user_id", "username", "email",
  "phone", "name", "address", "ip", "repo", "code", "prompt",
  "card", "card_number", "account_id", "api_key", "token",
  "password", "contact", "copy", "cpm", "cpc", "cpa",
  "per_impression", "per_click", "impressions_guaranteed",
  "clicks_guaranteed", "ctr", "conversion_rate"]);
type Rec = Record<string, unknown>;
function shape(r: unknown): Rec {
  if (typeof r !== "object" || r === null || Array.isArray(r)
      || !Object.keys(r).length)
    throw new PricingAuditError("slot must be a non-empty dict");
  const rec = r as Rec;
  const bad = Object.keys(rec).filter(
    (k) => FORBIDDEN.has(k.toLowerCase()));
  if (bad.length)
    throw new PricingAuditError(`forbidden keys ${bad.sort()}`);
  if (Object.keys(rec).length !== KEYS.size
      || !Object.keys(rec).every((k) => KEYS.has(k)))
    throw new PricingAuditError(
      `slot keys must be exactly ${[...KEYS].sort()}`);
  return rec;
}
const id = (n: string, v: unknown): string => {
  if (typeof v !== "string" || !ID.test(v))
    throw new PricingAuditError(`${n} must be an opaque slug id`);
  return v;
};
const int = (n: string, v: unknown): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
    throw new PricingAuditError(`${n} must be an int >= 0`);
  return v;
};
const bool = (n: string, v: unknown): boolean => {
  if (typeof v !== "boolean")
    throw new PricingAuditError(`${n} must be a bool`);
  return v;
};
export interface Slot {
  slot_ref: string; sponsor_ref: string; slot_kind: string;
  term_start_day: number; price_cents: number;
  pricing_model: string; impressions_promised: boolean;
  clicks_promised: boolean; auto_charge: boolean;
  payment_status: string;
}
export function validateSlot(record: unknown): Slot {
  const r = shape(record);
  id("slot_ref", r.slot_ref); id("sponsor_ref", r.sponsor_ref);
  if (r.slot_kind !== "sponsor" && r.slot_kind !== "house")
    throw new PricingAuditError("slot_kind must be sponsor or house");
  int("term_start_day", r.term_start_day);
  int("price_cents", r.price_cents);
  if (typeof r.pricing_model !== "string" || !r.pricing_model)
    throw new PricingAuditError("pricing_model must be a string");
  bool("impressions_promised", r.impressions_promised);
  bool("clicks_promised", r.clicks_promised);
  bool("auto_charge", r.auto_charge);
  if (!STATUSES.includes(r.payment_status as string))
    throw new PricingAuditError(
      `payment_status must be one of ${STATUSES}`);
  return r as unknown as Slot;
}
const PERFORMANCE_MODELS = new Set(["cpm", "cpc", "cpa",
  "per_impression", "per_click", "per_conversion",
  "cost_per_mille", "pay_per_click"]);
export function auditPricing(records: unknown) {
  if (!Array.isArray(records))
    throw new PricingAuditError("records must be a list");
  const slots = records.map(validateSlot);
  if (new Set(slots.map((s) => s.slot_ref)).size !== slots.length)
    throw new PricingAuditError("duplicate slot_ref");
  const violations: { slot_ref: string; code: string }[] = [];
  const add = (s: Slot, code: string) =>
    violations.push({ slot_ref: s.slot_ref, code });
  for (const s of slots) {
    if (PERFORMANCE_MODELS.has(s.pricing_model.toLowerCase()))
      add(s, "performance_pricing_forbidden");
    else if (s.slot_kind === "sponsor"
        && s.pricing_model !== "flat_weekly")
      add(s, "pricing_model_not_flat_weekly");
    else if (s.slot_kind === "house" && s.pricing_model !== "house")
      add(s, "house_pricing_model_not_house");
    if (s.slot_kind === "sponsor"
        && s.price_cents !== SLOT_PRICE_CENTS)
      add(s, "price_not_flat_5000_cents");
    if (s.slot_kind === "house" && s.price_cents !== 0)
      add(s, "house_slot_priced");
    if (s.impressions_promised) add(s, "impressions_promised");
    if (s.clicks_promised) add(s, "clicks_promised");
    if (s.auto_charge) add(s, "auto_charge_forbidden");
    if (s.slot_kind === "house"
        && s.payment_status === "received_cleared")
      add(s, "house_counted_as_paid");
  }
  const paid = slots.filter((s) => s.slot_kind === "sponsor"
    && s.payment_status === "received_cleared");
  for (let i = 0; i < paid.length; i++)
    for (const o of paid.slice(i + 1))
      if (paid[i]!.term_start_day < o.term_start_day + SLOT_TERM_DAYS
          && o.term_start_day
            < paid[i]!.term_start_day + SLOT_TERM_DAYS)
        add(o, "overlapping_paid_terms_max_1_per_week");
  violations.sort((a, b) => a.slot_ref.localeCompare(b.slot_ref)
    || a.code.localeCompare(b.code));
  const compliantPaid = paid.filter((s) =>
    !violations.some((v) => v.slot_ref === s.slot_ref));
  return {
    ok: violations.length === 0,
    slots_checked: slots.length,
    sponsor_slots: slots.filter((s) => s.slot_kind === "sponsor").length,
    house_slots: slots.filter((s) => s.slot_kind === "house").length,
    paid_terms: paid.length,
    // Revenue counts compliant received_cleared sponsor terms only;
    // house, unpaid, refunded and non-compliant terms are $0 here.
    revenue_cents: compliantPaid.length * SLOT_PRICE_CENTS,
    violations,
    bill_authorized: false, serve_authorized: false,
    identities_included: false,
  };
}
export function aggregateReport(audit: ReturnType<typeof auditPricing>) {
  const byCode: Record<string, number> = {};
  for (const v of audit.violations)
    byCode[v.code] = (byCode[v.code] ?? 0) + 1;
  return { ok: audit.ok, slots_checked: audit.slots_checked,
    sponsor_slots: audit.sponsor_slots,
    house_slots: audit.house_slots, paid_terms: audit.paid_terms,
    revenue_cents: audit.revenue_cents, violations_by_code: byCode,
    bill_authorized: false, serve_authorized: false,
    identities_included: false };
}
