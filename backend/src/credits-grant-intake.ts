// Credits grant intake validator (BIZ nordicnode0010@gmail.com).
// Selective TS port of exact paste
// busker-credits-grant-intake-20261223-v1.py (9,301 B, sha256
// 697efaa4…) + tests (6,748 B, da4fe83f…, 35 passed). Inert
// decision only: validate a vendor-credits grant before ledger/
// pool. Credits are memo face value, vendor-locked, never cash;
// prospective/unknown-expiry/card-overage-unmitigated/LLC-or-
// funding-gated/unreviewed-terms all fail closed spendable 0.
// Never applies for, accepts, buys, or spends anything.
export class IntakeError extends Error {}
export const MONTHLY_CAP_CENTS = 1000;
export const SHORT_EXPIRY_DAYS = 90;
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = ["prospective", "received"] as const;
const GRANT_KEYS = new Set(["grant_id", "provider", "status",
  "face_cents", "received_on", "expires_on", "upfront_cost_cents",
  "min_spend_cents", "card_required", "auto_charge_overage",
  "hard_spend_cap_set", "billing_alert_set", "requires_llc",
  "requires_funding", "partner_referral_required", "vendor_locked",
  "cash_redeemable", "terms_reviewed"]);
const BOOL_KEYS = ["card_required", "auto_charge_overage",
  "hard_spend_cap_set", "billing_alert_set", "requires_llc",
  "requires_funding", "partner_referral_required", "vendor_locked",
  "cash_redeemable", "terms_reviewed"] as const;
const FORBIDDEN_KEYS = new Set(["user", "user_id", "username",
  "email", "phone", "full_name", "name", "address", "ip", "repo",
  "code", "prompt", "card", "card_number", "account_id", "api_key",
  "token", "password", "secret", "cookie", "bank_account"]);
const rec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
function checkId(name: string, v: unknown): string {
  if (typeof v !== "string" || !ID.test(v))
    throw new IntakeError(`${name} must be an opaque slug id`);
  return v;
}
function checkCents(name: string, v: unknown, lo = 0): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo)
    throw new IntakeError(`${name} must be int cents >= ${lo}`);
  return v;
}
function checkDate(name: string, v: unknown): Date | null {
  if (v === null) return null;
  if (typeof v !== "string" || !DATE.test(v))
    throw new IntakeError(`${name} must be YYYY-MM-DD or null`);
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) ||
      d.toISOString().slice(0, 10) !== v)
    throw new IntakeError(`${name} is not a real date`);
  return d;
}
const days = (a: Date, b: Date): number =>
  Math.round((a.getTime() - b.getTime()) / 86400000);
export interface GrantVerdict {
  grant_id: string; provider: string; status: string;
  face_cents: number; spendable_cents: number;
  verdict: "accepted" | "flagged"; flags: string[];
  expires_on: unknown; days_until_expiry: number | null;
  apply_authorized: false; spend_authorized: false;
  identities_included: false;
}
export function validateGrant(raw: unknown,
  today: Date): GrantVerdict {
  if (!(today instanceof Date) || Number.isNaN(today.getTime()))
    throw new IntakeError("today must be a date");
  if (!rec(raw) || !Object.keys(raw).length)
    throw new IntakeError("grant must be a non-empty dict");
  const bad = Object.keys(raw)
    .filter((k) => FORBIDDEN_KEYS.has(k.toLowerCase()));
  if (bad.length)
    throw new IntakeError(`forbidden keys present: ${bad.sort()}`);
  if (Object.keys(raw).length !== GRANT_KEYS.size ||
      Object.keys(raw).some((k) => !GRANT_KEYS.has(k))) {
    const extra = Object.keys(raw).filter((k) => !GRANT_KEYS.has(k));
    const missing = [...GRANT_KEYS].filter((k) => !(k in raw));
    throw new IntakeError(
      `grant keys must be exact; extra=${extra} missing=${missing}`);
  }
  const grant_id = checkId("grant_id", raw.grant_id);
  const provider = checkId("provider", raw.provider);
  if (!STATUSES.includes(raw.status as typeof STATUSES[number]))
    throw new IntakeError(`status must be one of ${STATUSES}`);
  const face = checkCents("face_cents", raw.face_cents, 1);
  const upfront = checkCents("upfront_cost_cents",
    raw.upfront_cost_cents);
  const min_spend = checkCents("min_spend_cents",
    raw.min_spend_cents);
  for (const k of BOOL_KEYS)
    if (typeof raw[k] !== "boolean")
      throw new IntakeError(`${k} must be a bool`);
  const received = checkDate("received_on", raw.received_on);
  const expires = checkDate("expires_on", raw.expires_on);
  if (raw.cash_redeemable)
    throw new IntakeError(
      "credits are never cash; cash_redeemable misdescribes");
  if (upfront > MONTHLY_CAP_CENTS)
    throw new IntakeError(
      "upfront cost over $10/month cap: zero-loss reject");
  if (received && expires && expires < received)
    throw new IntakeError("expires_on before received_on");
  if (raw.status === "received" && received === null)
    throw new IntakeError("received grant needs received_on");
  if (received && received > today)
    throw new IntakeError("received_on in the future");
  if (expires && expires < today)
    throw new IntakeError("grant already expired at intake");
  const flags: string[] = [];
  let spendable = face;
  if (raw.status === "prospective") {
    flags.push("prospective_not_received");
    spendable = 0;
  }
  if (expires === null) {
    flags.push("expiry_unknown_fail_closed");
    spendable = 0;
  } else if (days(expires, today) <= SHORT_EXPIRY_DAYS) {
    flags.push("short_expiry");
  }
  if (raw.card_required) flags.push("card_required");
  if (raw.auto_charge_overage) flags.push("auto_charge_overage");
  if (raw.card_required && raw.auto_charge_overage &&
      !raw.hard_spend_cap_set) {
    flags.push("card_overage_unmitigated");
    spendable = 0;
  }
  if (raw.billing_alert_set && !raw.hard_spend_cap_set)
    flags.push("billing_alert_not_a_cap");
  for (const [key, flag] of [["requires_llc",
      "requires_llc_ineligible_now"],
      ["requires_funding", "requires_funding_ineligible_now"],
      ["partner_referral_required",
      "partner_referral_required"]] as const) {
    if (raw[key]) { flags.push(flag); spendable = 0; }
  }
  if (upfront) flags.push("upfront_cost");
  if (min_spend) {
    flags.push("min_spend_commitment");
    if (min_spend > face) {
      flags.push("min_spend_exceeds_face");
      spendable = 0;
    }
  }
  if (!raw.vendor_locked)
    flags.push("not_vendor_locked_verify_terms");
  if (!raw.terms_reviewed) {
    flags.push("terms_not_reviewed");
    spendable = 0;
  }
  return {
    grant_id, provider, status: raw.status as string,
    face_cents: face, spendable_cents: spendable,
    verdict: flags.length ? "flagged" : "accepted", flags,
    expires_on: raw.expires_on,
    days_until_expiry: expires ? days(expires, today) : null,
    apply_authorized: false, spend_authorized: false,
    identities_included: false,
  };
}
export function validateBatch(records: unknown,
  today: Date): GrantVerdict[] {
  if (!Array.isArray(records))
    throw new IntakeError("records must be a list");
  const out: GrantVerdict[] = [];
  const seen = new Set<string>();
  for (const raw of records) {
    const verdict = validateGrant(raw, today);
    if (seen.has(verdict.grant_id))
      throw new IntakeError(`duplicate grant_id ${verdict.grant_id}`);
    seen.add(verdict.grant_id);
    out.push(verdict);
  }
  return out;
}
export function aggregateReport(
  verdicts: GrantVerdict[]): Record<string, unknown> {
  const flag_counts: Record<string, number> = {};
  for (const v of verdicts)
    for (const f of v.flags)
      flag_counts[f] = (flag_counts[f] ?? 0) + 1;
  return {
    grants: verdicts.length,
    accepted: verdicts.filter((v) => v.verdict === "accepted").length,
    flagged: verdicts.filter((v) => v.verdict === "flagged").length,
    face_cents_total: verdicts.reduce((n, v) => n + v.face_cents, 0),
    spendable_cents_total:
      verdicts.reduce((n, v) => n + v.spendable_cents, 0),
    flag_counts,
    apply_authorized: false,
    spend_authorized: false,
    identities_included: false,
  };
}
