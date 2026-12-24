// BIZ core flow wiring (nordicnode0010@gmail.com): sponsor
// received -> pool -> usage, Open Books aggregate, waitlist join
// preview. Selective repo-native landing of the core items
// reported 2026-12-23 (sponsor e2e 67, OpenBooks 34, waitlist 30
// checks); exact source not received HAL-side, implements the
// reported intent by wiring the modules already on main
// (biz-settlement-concentration, pool, open-books-page-data),
// not verbatim. Inert preview only: settles, spends, serves,
// publishes and collects nothing; every authorization flag is
// false and the waitlist join route is inert. Zero-loss:
// only received-and-cleared sponsor money, net of fees and the
// 20% clawback reserve, recognised across its service period,
// can fund the pool; house is never revenue; missing credits
// or infra figures fail closed to a $0 pool; spendable pool is
// capped at the $1/day runtime hard cap the pool reader enforces.
import {
  validateSettlement, BizSettlementError, type Settlement,
} from "./biz-settlement-concentration.ts";
import {
  computeDailyPaidPoolUsdMicros, perUserShareUsdMicros,
} from "./pool.ts";
import { buildPageData } from "./open-books-page-data.ts";

export class BizCoreError extends Error {}
export const DAILY_POOL_CAP_USD_MICROS = 1_000_000; // $1/day hard cap
export const WAITLIST_MIN_GITHUB_AGE_DAYS = 30;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{2,63}$/;
const FORBIDDEN = new Set(["user", "user_id", "username", "email",
  "phone", "full_name", "name", "sponsor_name", "address", "ip",
  "ip_address", "device_id", "repo", "code", "prompt", "trace",
  "session_id", "api_key", "token", "password", "secret", "cookie",
  "card", "card_number", "account_id", "iban", "note", "notes"]);
type Rec = Record<string, unknown>;

function record(v: unknown, keys: string[], what: string): Rec {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    throw new BizCoreError(`${what} must be an object`);
  let names: string[];
  try { names = Object.keys(v); }
  catch { throw new BizCoreError(`${what} keys unreadable`); }
  const bad = names.filter((k) => FORBIDDEN.has(k.toLowerCase()));
  if (bad.length)
    throw new BizCoreError(`forbidden keys ${bad.sort()}`);
  const want = new Set(keys);
  if (names.length !== want.size || !names.every((k) => want.has(k)))
    throw new BizCoreError(
      `${what} keys must be exactly ${[...want].sort()}`);
  const out: Rec = {};
  for (const k of names) {
    try { out[k] = (v as Rec)[k]; }
    catch { throw new BizCoreError(`${what}.${k} unreadable`); }
  }
  return out;
}
function cents(name: string, v: unknown, max = 1_000_000): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v)
      || v < 0 || v > max)
    throw new BizCoreError(`${name} must be an int 0..${max}`);
  return v;
}
function dayMs(name: string, v: unknown): number {
  if (typeof v !== "string" || !DATE.test(v))
    throw new BizCoreError(`${name} must be YYYY-MM-DD`);
  const ms = Date.parse(`${v}T00:00:00Z`);
  if (!Number.isFinite(ms)
      || new Date(ms).toISOString().slice(0, 10) !== v)
    throw new BizCoreError(`${name} is not a real date`);
  return ms;
}
interface Settled {
  sponsor_ref: string; cleared: boolean; house: boolean;
  start: number; end: number; net: number; reserve: number;
  eligible: number; received: number;
}
function settlements(v: unknown): Settled[] {
  if (!Array.isArray(v) || v.length > 1000)
    throw new BizCoreError("settlements must be a list of <=1000");
  const seen = new Set<string>();
  return v.map((row) => {
    let s: Settlement;
    try { s = validateSettlement(row); }
    catch (e) {
      if (e instanceof BizSettlementError)
        throw new BizCoreError(e.message);
      throw e;
    }
    const r = row as Rec;
    const start = dayMs("period_start", r.period_start);
    const end = dayMs("period_end", r.period_end);
    const key = `${s.sponsor_ref}|${String(r.period_start)}`;
    if (seen.has(key))
      throw new BizCoreError(`duplicate settlement ${key}`);
    seen.add(key);
    return {
      sponsor_ref: s.sponsor_ref,
      cleared: s.status !== "unreceived"
        && s.status !== "house_never_revenue",
      house: s.status === "house_never_revenue",
      start, end, net: s.net_received_cents,
      reserve: s.clawback_reserve_cents,
      eligible: s.pool_eligible_cents,
      received: s.received_cents,
    };
  });
}

export interface SponsorPoolUsage {
  day: string; sponsor_gate_open: boolean;
  recognised_eligible_cents: number;
  credits_allotted_cents: number | null;
  fixed_infra_cents: number | null;
  computed_pool_usd_micros: number;
  daily_paid_pool_usd_micros: number;
  over_cap_usd_micros: number;
  active_free_users: number;
  per_user_share_usd_micros: number;
  fallback: "paid_pool" | "promo_or_byok";
  providers: string[];
  preview_only: true;
  spend_authorized: false; serve_authorized: false;
  publish_authorized: false;
}

/** Sponsor received -> today's pool -> per-user usage share.
 * Reserve is already held by settlement, so the pool formula
 * applies no second holdback. */
export function sponsorPoolUsageFlow(input: unknown): SponsorPoolUsage {
  const r = record(input, ["day", "settlements",
    "credits_allotted_cents", "fixed_infra_cents",
    "active_free_users", "providers"], "sponsor_pool_usage");
  const day = dayMs("day", r.day);
  const rows = settlements(r.settlements);
  const credits = r.credits_allotted_cents === null ? null
    : cents("credits_allotted_cents", r.credits_allotted_cents);
  const infra = r.fixed_infra_cents === null ? null
    : cents("fixed_infra_cents", r.fixed_infra_cents);
  const active = cents("active_free_users", r.active_free_users,
    10_000_000);
  if (!Array.isArray(r.providers) || r.providers.length > 64
      || !r.providers.every((p) => typeof p === "string"
        && SLUG.test(p))
      || new Set(r.providers).size !== r.providers.length)
    throw new BizCoreError("providers must be unique slugs <=64");
  const gate = rows.some((s) => s.cleared && s.received > 0);
  let recognised = 0;
  for (const s of rows) {
    if (!s.cleared || day < s.start || day > s.end) continue;
    const days = Math.round((s.end - s.start) / 86_400_000) + 1;
    recognised += Math.floor(s.eligible / days);
  }
  const computed = computeDailyPaidPoolUsdMicros({
    yesterdayRevenueUsdMicros: recognised * 10_000,
    creditsAllottedUsdMicros:
      credits === null ? null : credits * 10_000,
    fixedInfraUsdMicros: infra === null ? null : infra * 10_000,
    sponsorGateOpen: gate,
    revenueHoldbackBps: 0,
  });
  const pool = Math.min(computed, DAILY_POOL_CAP_USD_MICROS);
  const share = perUserShareUsdMicros(pool, active);
  return {
    day: r.day as string, sponsor_gate_open: gate,
    recognised_eligible_cents: recognised,
    credits_allotted_cents: credits, fixed_infra_cents: infra,
    computed_pool_usd_micros: computed,
    daily_paid_pool_usd_micros: pool,
    over_cap_usd_micros: computed - pool,
    active_free_users: active,
    per_user_share_usd_micros: share,
    fallback: share > 0 ? "paid_pool" : "promo_or_byok",
    providers: pool > 0 ? [...(r.providers as string[])] : [],
    preview_only: true, spend_authorized: false,
    serve_authorized: false, publish_authorized: false,
  };
}

/** Open Books aggregate derived from settlements: revenue is
 * cleared sponsor net only, reserve and pool allocation come
 * from the same rows, so the page can never claim money the
 * settlement layer did not clear. Publishes nothing. */
export function openBooksAggregateFlow(input: unknown):
    Record<string, unknown> {
  const r = record(input, ["as_of", "settlements", "cost_cents",
    "pool_spend_cents", "month_net_cents", "sponsor_weeks_sold",
    "sponsor_weeks_delivered", "active_sponsor", "providers"],
  "open_books_aggregate");
  dayMs("as_of", r.as_of);
  const rows = settlements(r.settlements);
  const cleared = rows.filter((s) => s.cleared);
  const page = buildPageData({
    as_of: r.as_of,
    revenue_cents: cleared.reduce((a, s) => a + s.net, 0),
    cost_cents: cents("cost_cents", r.cost_cents),
    reserve_cents: cleared.reduce((a, s) => a + s.reserve, 0),
    pool_allocation_cents:
      cleared.reduce((a, s) => a + s.eligible, 0),
    pool_spend_cents: cents("pool_spend_cents", r.pool_spend_cents),
    month_net_cents: r.month_net_cents,
    sponsor_weeks_sold: r.sponsor_weeks_sold,
    sponsor_weeks_delivered: r.sponsor_weeks_delivered,
    active_sponsor: r.active_sponsor,
    providers: r.providers,
  });
  return {
    page, identities_included: false, preview_only: true,
    publish_authorized: false, spend_authorized: false,
  };
}

export interface WaitlistJoinPreview {
  outcome: "paused_no_join" | "consent_required"
    | "ineligible_github_age" | "waitlist_preview_only"
    | "ready_to_join_but_inert";
  position_preview: number | null;
  collects: never[]; join_route: "/v1/waitlist/join"; joined: false;
  preview_only: true; join_authorized: false;
}

/** Waitlist join flow, inert: identity fields are refused
 * outright, nothing is collected, and no outcome joins anyone
 * until storage exists and Mikey authorises signups. */
export function waitlistJoinFlow(input: unknown): WaitlistJoinPreview {
  const r = record(input, ["state", "signups_available", "consent",
    "github_age_days", "queue_length"], "waitlist_join");
  if (r.state !== "open" && r.state !== "waitlist"
      && r.state !== "paused")
    throw new BizCoreError("state must be open|waitlist|paused");
  if (typeof r.signups_available !== "boolean"
      || typeof r.consent !== "boolean")
    throw new BizCoreError("signups_available/consent must be bool");
  // Agree with waitlistView (runtime-config.ts): signups are
  // available exactly in the open state. An incoherent pair is
  // garbled config, never a position preview or ready outcome.
  if ((r.state === "open") !== r.signups_available)
    throw new BizCoreError("waitlist state/signups_available incoherent");
  const age = r.github_age_days === null ? null
    : cents("github_age_days", r.github_age_days, 100_000);
  const queue = cents("queue_length", r.queue_length, 10_000_000);
  const base = {
    collects: [] as never[], join_route: "/v1/waitlist/join" as const,
    joined: false as const,
    preview_only: true as const, join_authorized: false as const,
  };
  if (r.state === "paused")
    return { outcome: "paused_no_join", position_preview: null,
      ...base };
  if (!r.consent)
    return { outcome: "consent_required", position_preview: null,
      ...base };
  if (age === null || age < WAITLIST_MIN_GITHUB_AGE_DAYS)
    return { outcome: "ineligible_github_age",
      position_preview: null, ...base };
  if (r.state !== "open" || !r.signups_available)
    return { outcome: "waitlist_preview_only",
      position_preview: queue + 1, ...base };
  return { outcome: "ready_to_join_but_inert",
    position_preview: null, ...base };
}
