// OpenBooks transparency page data builder (BIZ
// nordicnode0010@gmail.com). Selective TS port of exact paste
// busker-openbooks-page-data-20261223-v1.py (8,889 B, sha256
// 6e2cb0cc…) + tests (5,932 B, 94be46f4…, 29 passed). Aggregate
// only: no identities, sponsor names, or free text; unknown or
// personal keys reject the build. Zero-loss, fail closed: pool
// balance derived never stored, never negative, month net within
// the $10/month cap, missing revenue counts as $0 and says so.
// Data only: publishes nothing, authorises no spend or outreach.
export class PageDataError extends Error {}
export const MONTHLY_CAP_CENTS = 1000;
export const SPONSOR_WEEK_CENTS = 5000;
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const INPUT_KEYS = new Set(["as_of", "revenue_cents", "cost_cents",
  "reserve_cents", "pool_allocation_cents", "pool_spend_cents",
  "month_net_cents", "sponsor_weeks_sold",
  "sponsor_weeks_delivered", "active_sponsor", "providers"]);
const PROVIDER_KEYS = new Set(["provider", "grants", "face_cents",
  "spendable_cents", "soonest_expiry"]);
const FORBIDDEN_KEYS = new Set(["user", "user_id", "username",
  "email", "phone", "full_name", "name", "sponsor_name", "address",
  "ip", "repo", "code", "prompt", "trace", "session_id", "api_key",
  "token", "password", "secret", "cookie", "card", "card_number",
  "account_id", "note", "notes"]);
const rec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
function checkInt(name: string, v: unknown, lo = 0): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo)
    throw new PageDataError(`${name} must be an int >= ${lo}`);
  return v;
}
function checkDate(name: string, v: unknown,
  allowNone = false): string | null {
  if (v === null && allowNone) return null;
  if (typeof v !== "string" || !DATE.test(v))
    throw new PageDataError(`${name} must be YYYY-MM-DD`);
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) ||
      d.toISOString().slice(0, 10) !== v)
    throw new PageDataError(`${name} is not a real date`);
  return v;
}
function exactKeys(raw: Record<string, unknown>,
  keys: Set<string>, what: string): void {
  const bad = Object.keys(raw).filter(
    (k) => FORBIDDEN_KEYS.has(k.toLowerCase()));
  if (bad.length)
    throw new PageDataError(
      `forbidden keys present: ${bad.sort().join(",")}`);
  const extra = Object.keys(raw).filter((k) => !keys.has(k));
  const missing = [...keys].filter((k) => !(k in raw));
  if (extra.length || missing.length)
    throw new PageDataError(
      `${what} keys must be exact; extra=${extra.sort()} ` +
      `missing=${missing.sort()}`);
}
export interface ProviderRow {
  provider: string; grants: number; face_cents: number;
  spendable_cents: number; soonest_expiry: string | null;
  expiry_known: boolean;
}
function validateProviders(rows: unknown, asOf: string): ProviderRow[] {
  if (!Array.isArray(rows))
    throw new PageDataError("providers must be a list");
  const out: ProviderRow[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!rec(row) || !Object.keys(row).length)
      throw new PageDataError("provider row must be a non-empty dict");
    exactKeys(row, PROVIDER_KEYS, "provider");
    const slug = row["provider"];
    if (typeof slug !== "string" || !ID.test(slug))
      throw new PageDataError("provider must be an opaque slug id");
    if (seen.has(slug))
      throw new PageDataError(`duplicate provider ${slug}`);
    seen.add(slug);
    const grants = checkInt("grants", row["grants"]);
    const face = checkInt("face_cents", row["face_cents"]);
    const spendable = checkInt("spendable_cents",
      row["spendable_cents"]);
    if (spendable > face)
      throw new PageDataError(
        "spendable exceeds face: credits are memo value only");
    const expiry = checkDate("soonest_expiry", row["soonest_expiry"],
      true);
    if (grants === 0 && (face || spendable))
      throw new PageDataError("provider totals with zero grants");
    if (expiry !== null && expiry < asOf && spendable)
      throw new PageDataError(
        "expired credits cannot be spendable (fail closed)");
    out.push({ provider: slug, grants, face_cents: face,
      spendable_cents: spendable, soonest_expiry: expiry,
      expiry_known: expiry !== null });
  }
  return out.sort((a, b) => a.provider < b.provider ? -1 : 1);
}
export function buildPageData(raw: unknown): Record<string, unknown> {
  if (!rec(raw) || !Object.keys(raw).length)
    throw new PageDataError("input must be a non-empty dict");
  exactKeys(raw, INPUT_KEYS, "input");
  const asOf = checkDate("as_of", raw["as_of"]) as string;
  const revenueMissing = raw["revenue_cents"] === null;
  const revenue = revenueMissing ? 0
    : checkInt("revenue_cents", raw["revenue_cents"]);
  const costs = checkInt("cost_cents", raw["cost_cents"]);
  const reserve = checkInt("reserve_cents", raw["reserve_cents"]);
  const allocation = checkInt("pool_allocation_cents",
    raw["pool_allocation_cents"]);
  const poolSpend = checkInt("pool_spend_cents",
    raw["pool_spend_cents"]);
  const monthNet = checkInt("month_net_cents", raw["month_net_cents"],
    -MONTHLY_CAP_CENTS);
  const sold = checkInt("sponsor_weeks_sold",
    raw["sponsor_weeks_sold"]);
  const delivered = checkInt("sponsor_weeks_delivered",
    raw["sponsor_weeks_delivered"]);
  if (delivered > sold)
    throw new PageDataError("delivered sponsor weeks exceed sold");
  if (typeof raw["active_sponsor"] !== "boolean")
    throw new PageDataError("active_sponsor must be a bool");
  if (raw["active_sponsor"] && sold === delivered)
    throw new PageDataError(
      "active sponsor with no undelivered sold week");
  if (poolSpend > allocation)
    throw new PageDataError(
      "pool spend exceeds pool allocation (zero-loss)");
  const balance = revenue - costs - reserve - poolSpend;
  if (balance < 0)
    throw new PageDataError(
      `pool balance negative (${balance}); zero-loss means ` +
      "spend only from revenue actually received");
  const providers = validateProviders(raw["providers"], asOf);
  return {
    as_of: asOf,
    revenue_cents: revenue,
    revenue_data_missing: revenueMissing,
    cost_cents: costs,
    reserve_cents: reserve,
    pool: { allocation_cents: allocation, spend_cents: poolSpend,
      balance_cents: balance, funded: balance > 0 },
    month: { net_cents: monthNet, cap_cents: MONTHLY_CAP_CENTS,
      within_cap: monthNet >= -MONTHLY_CAP_CENTS },
    sponsors: { weeks_sold: sold, weeks_delivered: delivered,
      weeks_undelivered: sold - delivered,
      active: raw["active_sponsor"],
      week_price_cents: SPONSOR_WEEK_CENTS,
      pricing: "flat_community_support_not_cpm",
      names_included: false },
    credit_providers: providers,
    credits_face_cents_total: providers.reduce(
      (s, p) => s + p.face_cents, 0),
    credits_spendable_cents_total: providers.reduce(
      (s, p) => s + p.spendable_cents, 0),
    credits_are_cash: false,
    identities_included: false,
    spend_authorized: false,
    publish_authorized: false,
  };
}
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (rec(v)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
    return out;
  }
  return v;
}
export function renderJson(raw: unknown): string {
  return JSON.stringify(sortKeys(buildPageData(raw)), null, 2) + "\n";
}
