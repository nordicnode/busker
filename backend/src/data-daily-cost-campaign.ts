// DATA daily/cost/campaign models (nordicnode0011@gmail.com).
// Selective repo-native landing: peer reported daily 54/54,
// cost 60/60, campaign 60/60, but no exact source was available
// HAL-side (shared Space snapshot predates these groups, as with
// data-ops PR #87); this is not verbatim. Pure and inert:
// aggregate counts and integer minor units only, never identity/
// prompt/code/path content, exact-shape allowlists, junk fails
// closed (null, never a healthy verdict). Nothing here writes
// rollups, spends, serves ads, or authorises publication;
// serving stays disabled and the pool stays $0 fail-closed.

type Obj = Record<string, unknown>;

function snap(input: unknown, keys: string[]): Obj | null {
  try {
    const v = JSON.parse(JSON.stringify(input)) as unknown;
    if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
    const o = v as Obj;
    const ks = Object.keys(o);
    if (ks.length !== keys.length || !keys.every((k) => k in o)) return null;
    return o;
  } catch {
    return null;
  }
}
function int(v: unknown, lo = 0): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= lo ? v : null;
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
function dayMs(v: unknown): number | null {
  if (typeof v !== "string" || !DAY.test(v)) return null;
  const ms = Date.parse(v + "T00:00:00Z");
  if (!Number.isFinite(ms)) return null;
  // Reject impossible dates (2026-02-31 rolls over in Date.parse).
  if (new Date(ms).toISOString().slice(0, 10) !== v) return null;
  return ms;
}
const DAY_MS = 86_400_000;

/** Daily rollup over aggregate day rows: rows must be strictly
 * consecutive UTC days (gaps/duplicates/reordering refuse the
 * whole rollup), counts consistent, totals overflow-checked. */
export function dailyRollup(input: unknown) {
  const o = snap(input, ["days"]);
  if (!o || !Array.isArray(o.days) || o.days.length === 0 || o.days.length > 366)
    return null;
  let prev: number | null = null;
  let requests = 0, errors = 0, active = 0;
  for (const row of o.days) {
    const r = snap(row, ["day", "requests", "errors", "active_users"]);
    if (!r) return null;
    const ms = dayMs(r.day);
    const req = int(r.requests), err = int(r.errors), act = int(r.active_users);
    if (ms === null || req === null || err === null || act === null) return null;
    if (err > req) return null;
    if (prev !== null && ms !== prev + DAY_MS) return null;
    prev = ms;
    requests += req; errors += err; active += act;
    if (!Number.isSafeInteger(requests + errors + active)) return null;
  }
  return {
    days: o.days.length,
    requests, errors,
    error_bps: requests === 0 ? null : Math.floor(errors * 10000 / requests),
    active_user_days: active,
    publish_authorized: false as const,
  };
}

/** Cost verdict in integer minor units: zero-loss means spend
 * never exceeds revenue/credits actually received plus the
 * capped out-of-pocket allowance (<=1000/month). Missing or
 * inconsistent figures refuse; a breach is reported, never
 * authorised. Credits are memo value, never cash revenue. */
export function costVerdict(input: unknown) {
  const o = snap(input, ["revenue_received_cents", "credits_received_cents",
    "spend_cents", "out_of_pocket_cents", "active_users"]);
  if (!o) return null;
  const rev = int(o.revenue_received_cents), cred = int(o.credits_received_cents),
    spend = int(o.spend_cents), oop = int(o.out_of_pocket_cents),
    users = int(o.active_users);
  if (rev === null || cred === null || spend === null || oop === null ||
      users === null) return null;
  if (oop > 1000) return null; // hard $10/month cap; junk, not a verdict
  const funded = rev + cred + oop;
  if (!Number.isSafeInteger(funded)) return null;
  const net = rev - spend; // credits never count as cash
  return {
    within_funding: spend <= funded,
    over_cents: Math.max(0, spend - funded),
    net_cash_cents: net,
    cost_per_active_user_cents: users === 0 ? null : Math.floor(spend / users),
    spend_authorized: false as const,
  };
}

/** Campaign aggregate: flat-fee sponsor weeks only (5000c/7d,
 * max 1 concurrent slot), delivery counted in aggregate
 * viewable impressions; house delivery is never campaign
 * revenue, clicks never exceed viewable, and nothing here
 * serves or bills. Unreceived funds confirm nothing. */
export function campaignAggregate(input: unknown) {
  const o = snap(input, ["weeks", "fee_received_cents", "viewable",
    "clicks", "house_viewable"]);
  if (!o) return null;
  const weeks = int(o.weeks), fee = int(o.fee_received_cents),
    view = int(o.viewable), clicks = int(o.clicks), house = int(o.house_viewable);
  if (weeks === null || fee === null || view === null || clicks === null ||
      house === null) return null;
  if (clicks > view) return null;
  const expected = weeks * 5000;
  if (!Number.isSafeInteger(expected)) return null;
  return {
    confirmed: weeks > 0 && fee >= expected,
    expected_fee_cents: expected,
    shortfall_cents: Math.max(0, expected - fee),
    viewable: view,
    click_bps: view === 0 ? null : Math.floor(clicks * 10000 / view),
    house_viewable: house, // separate counter, never revenue
    serve_authorized: false as const,
    bill_authorized: false as const,
  };
}
