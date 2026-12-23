// Credits burn forecast planner (BIZ nordicnode0010@gmail.com).
// Peer reported burn 36 checks verified; exact paste not
// available HAL-side, so selective repo-native landing, not
// verbatim. Only received, unexpired, known-expiry credits burn;
// prospective/expired/unknown-expiry grants are excluded with
// reasons. Soonest-expiry-first, shortfall reported and never
// filled from card or cash (zero-loss), expiring-unused waste
// reported. Planning only: spends nothing, authorises nothing.
export class BurnForecastError extends Error {}
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const GRANT_KEYS = new Set(["grant_id", "provider", "status",
  "remaining_cents", "expires_day"]);
const PARAM_KEYS = new Set(["today_day", "horizon_days",
  "daily_burn_cents"]);
const FORBIDDEN = new Set(["user", "user_id", "username", "email",
  "phone", "name", "address", "ip", "repo", "code", "prompt",
  "card", "card_number", "account_id", "api_key", "token",
  "password", "secret", "bank_account"]);
type Rec = Record<string, unknown>;
function shape(r: unknown, keys: Set<string>, label: string): Rec {
  if (typeof r !== "object" || r === null || Array.isArray(r)
      || !Object.keys(r).length)
    throw new BurnForecastError(`${label} must be a non-empty dict`);
  const rec = r as Rec;
  const bad = Object.keys(rec).filter(
    (k) => FORBIDDEN.has(k.toLowerCase()));
  if (bad.length)
    throw new BurnForecastError(`forbidden keys ${bad.sort()}`);
  if (Object.keys(rec).length !== keys.size
      || !Object.keys(rec).every((k) => keys.has(k)))
    throw new BurnForecastError(
      `${label} keys must be exactly ${[...keys].sort()}`);
  return rec;
}
const id = (n: string, v: unknown): string => {
  if (typeof v !== "string" || !ID.test(v))
    throw new BurnForecastError(`${n} must be an opaque slug id`);
  return v;
};
const int = (n: string, v: unknown, lo = 0): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo)
    throw new BurnForecastError(`${n} must be an int >= ${lo}`);
  return v;
};
export interface BurnGrant {
  grant_id: string; provider: string; status: string;
  remaining_cents: number; expires_day: number | null;
}
export function validateBurnGrant(record: unknown): BurnGrant {
  const r = shape(record, GRANT_KEYS, "grant");
  id("grant_id", r.grant_id); id("provider", r.provider);
  if (r.status !== "received" && r.status !== "prospective")
    throw new BurnForecastError("status must be received or prospective");
  int("remaining_cents", r.remaining_cents);
  if (r.expires_day !== null) int("expires_day", r.expires_day);
  return r as unknown as BurnGrant;
}
export function forecastBurn(records: unknown, params: unknown) {
  const p = shape(params, PARAM_KEYS, "params");
  const today = int("today_day", p.today_day);
  const horizon = int("horizon_days", p.horizon_days, 1);
  if (horizon > 366)
    throw new BurnForecastError("horizon_days must be <= 366");
  const daily = int("daily_burn_cents", p.daily_burn_cents);
  if (!Array.isArray(records))
    throw new BurnForecastError("records must be a list");
  const grants = records.map(validateBurnGrant);
  if (new Set(grants.map((g) => g.grant_id)).size !== grants.length)
    throw new BurnForecastError("duplicate grant_id");
  const excluded: { grant_id: string; reason: string }[] = [];
  const usable = grants.filter((g) => {
    const reason = g.status !== "received" ? "prospective_not_received"
      : g.expires_day === null ? "unknown_expiry"
      : g.expires_day < today ? "expired"
      : g.remaining_cents === 0 ? "exhausted" : null;
    if (reason) excluded.push({ grant_id: g.grant_id, reason });
    return reason === null;
  }).map((g) => ({ ...g, left: g.remaining_cents }))
    .sort((a, b) => a.expires_day! - b.expires_day!
      || a.grant_id.localeCompare(b.grant_id));
  let burned = 0, shortfall = 0, waste = 0;
  let firstShortfallDay: number | null = null;
  const days = [];
  for (let d = 0; d < horizon; d++) {
    const day = today + d;
    // Credits expiring before today+d are gone at start of day;
    // expires_day itself is the last usable day.
    for (const g of usable)
      if (g.left > 0 && g.expires_day! < day) {
        waste += g.left; g.left = 0;
      }
    let need = daily;
    for (const g of usable) {
      if (need === 0) break;
      const take = Math.min(g.left, need);
      g.left -= take; need -= take; burned += take;
    }
    if (need > 0) {
      shortfall += need;
      if (firstShortfallDay === null) firstShortfallDay = day;
    }
    days.push({ day, burned_cents: daily - need,
      shortfall_cents: need,
      remaining_cents: usable.reduce((n, g) => n + g.left, 0) });
  }
  // Waste after horizon is not counted: those credits may still
  // be usable beyond the forecast window.
  const byProvider: Record<string, number> = {};
  for (const g of usable)
    byProvider[g.provider] = (byProvider[g.provider] ?? 0) + g.left;
  return {
    today_day: today, horizon_days: horizon,
    daily_burn_cents: daily,
    usable_cents: usable.reduce(
      (n, g) => n + g.remaining_cents, 0),
    burned_cents: burned, shortfall_cents: shortfall,
    first_shortfall_day: firstShortfallDay,
    expiring_unused_cents: waste,
    remaining_cents: usable.reduce((n, g) => n + g.left, 0),
    remaining_by_provider: byProvider,
    excluded, days,
    // Shortfall is never filled from card/cash (zero-loss).
    cash_fill_cents: 0, spend_authorized: false,
    identities_included: false,
  };
}
export function aggregateReport(
  f: ReturnType<typeof forecastBurn>) {
  return { horizon_days: f.horizon_days,
    daily_burn_cents: f.daily_burn_cents,
    usable_cents: f.usable_cents, burned_cents: f.burned_cents,
    shortfall_cents: f.shortfall_cents,
    first_shortfall_day: f.first_shortfall_day,
    expiring_unused_cents: f.expiring_unused_cents,
    remaining_cents: f.remaining_cents,
    excluded_count: f.excluded.length,
    cash_fill_cents: 0, spend_authorized: false,
    identities_included: false };
}
