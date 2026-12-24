// BIZ sponsor-config / credits-rollover / OpenBooks-export
// wiring (nordicnode0010@gmail.com): sponsor47, credits46,
// export35 checks reported 2026-12-23 vs main ed852f5, exact
// chunks read from the peer conversation and sha256 verified
// there (sponsor code 11217 B 95144472…, credits code
// 20164 B 18a45ad0…, export code 11136 B 46f7c0d0…).
// Selective repo-native landing: this ports the reported
// intent into live paths, not verbatim Python.
//
// Invariants:
// - Sponsor: flat 5000 cents / exactly 7 days only, CPM/CPC/
//   CPA/promised-metric fields reject; renders only when
//   received_cleared in full inside its term; at most one
//   renderable config covers any day (overlap denies, replay
//   is a no-op, changed config under same ref conflicts);
//   static copy <=120 chars, one line, no URL/email/markdown/
//   tracking/label-spoof; cli_footer/cli_status only, never
//   code/diff/output/prompt surfaces; cap <=3/day lower-only;
//   opt-in required. Pending/pledged inert, refunded/
//   charged-back disabled. Nothing renders or spends here.
// - Credits: memo value locked to one provider, never cash.
//   Only received_cleared grants fund daily tranches (at most
//   daily_cents/day, never more than face, none after expiry);
//   unknown status/expiry or unknown funding data fails
//   closed at zero. Unused tranche rolls over at most 7 days
//   past issue, soonest-expiring spent first, no cross-
//   provider spend. Reserve settles at most the hold; overrun
//   flagged, excess never charged; unused returns only to
//   still-live tranches; unknown actual keeps the hold and
//   settles zero; holds expire after 1 day. Revoke stops new
//   reserves, settled usage stands, out-of-pocket stays zero.
// - OpenBooks export: a run of monthly aggregate records
//   becomes one deterministic CSV + canonical JSON + SHA-256
//   manifest. Money re-derived: sponsor flat 5000/week,
//   earned+unearned = gross-refunded, reserve >= ceil(20%
//   earned), pool = earned-reserve-usage, never negative.
//   Unknown-revenue month carries zero money, pool zero, gap
//   flagged; missing calendar month flags a gap; while any
//   gap stands the series pool total is withheld at zero.
//   Months valid, unique, strictly increasing (never silently
//   sorted). Out-of-pocket <=1000 cents and <= operating cost.
// Decision/serialisation only: renders nothing, calls no
// provider, moves no money, publishes nothing, authorises no
// outreach/signup/share. Serving disabled, pool $0.

import { createHash } from "node:crypto";

const sha256Hex = (s: string): string =>
  createHash("sha256").update(s, "utf8").digest("hex");

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, lo = 0, hi?: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= lo
  && (hi === undefined || v <= hi);
const REF_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;

function checkShape(
  raw: unknown, keys: Set<string>, forbidden: Set<string>,
  label: string, Err: new (m: string) => Error,
): Record<string, unknown> {
  if (!isObj(raw) || Object.keys(raw).length === 0)
    throw new Err(`${label} must be a non-empty object`);
  const bad = Object.keys(raw).filter(
    (k) => forbidden.has(k.toLowerCase()));
  if (bad.length)
    throw new Err(`forbidden keys present: ${bad.sort().join(",")}`);
  const extra = Object.keys(raw).filter((k) => !keys.has(k));
  const missing = [...keys].filter((k) => !(k in raw));
  if (extra.length || missing.length)
    throw new Err(
      `${label} keys must be exact; extra=${extra.sort().join(",")} `
      + `missing=${missing.sort().join(",")}`);
  return raw;
}

// ---- Sponsor config validator (sponsor47) ----

export class SponsorConfigError extends Error {}

export const SPONSOR_FLAT_CENTS = 5000;
export const SPONSOR_TERM_DAYS = 7;
export const SPONSOR_MAX_COPY_CHARS = 120;
export const SPONSOR_MAX_PER_DAY = 3;
const SPONSOR_STATUSES = ["received_cleared", "pending", "pledged",
  "refunded", "charged_back"];
const SPONSOR_SURFACES = ["cli_footer", "cli_status"];
const SPONSOR_KEYS = new Set(["sponsor_ref", "status", "flat_cents",
  "received_cents", "start_day", "end_day", "copy", "surface",
  "targeting", "max_per_day", "opt_in_required", "static_copy"]);
const SPONSOR_FORBIDDEN = new Set(["user", "user_id", "username",
  "email", "phone", "full_name", "name", "address", "ip", "account",
  "account_id", "password", "api_key", "key", "token", "secret",
  "cookie", "card", "card_number", "repo", "code", "prompt",
  "trace", "session_id", "advertiser", "note", "notes", "path",
  "filename", "cpm", "cpc", "cpa", "impressions", "clicks", "ctr",
  "promised_impressions", "guaranteed_impressions",
  "price_per_impression", "personal_targeting", "tracking_url",
  "url", "landing_page"]);
const LABEL_SPOOF_RE =
  /^(sponsored|house|system|error|warning|ai|busker)\s*[:-]/i;
const URLISH_RE =
  /(https?:\/\/|www\.|\.com\b|\.io\b|\.dev\b|@|utm_|tracking|pixel)/i;

export interface SponsorConfig {
  sponsor_ref: string; status: string; flat_cents: number;
  received_cents: number; start_day: number; end_day: number;
  copy: string; surface: string; targeting: string;
  max_per_day: number; opt_in_required: true; static_copy: true;
}

export function validateSponsorCopy(copy: unknown): string {
  const bad = (m: string) => { throw new SponsorConfigError(m); };
  if (typeof copy !== "string" || !copy.trim())
    bad("copy must be non-empty text");
  const c = copy as string;
  if (c !== c.trim() || c.includes("\n") || c.includes("\r"))
    bad("copy must be one trimmed line");
  if (c.length > SPONSOR_MAX_COPY_CHARS) bad("copy over 120 chars");
  if ([...c].some((ch) => ch.charCodeAt(0) < 32
    || ch.charCodeAt(0) === 127)) bad("copy has control chars");
  if (/[`*#[\]<>]/.test(c)) bad("copy has markdown or markup");
  if (URLISH_RE.test(c)) bad("copy has url, email, or tracking text");
  if (LABEL_SPOOF_RE.test(c)) bad("copy spoofs a label");
  return c;
}

export function validateSponsorConfig(raw: unknown): SponsorConfig {
  const r = checkShape(raw, SPONSOR_KEYS, SPONSOR_FORBIDDEN,
    "config", SponsorConfigError);
  const bad = (m: string) => { throw new SponsorConfigError(m); };
  if (typeof r.sponsor_ref !== "string" || !REF_RE.test(r.sponsor_ref))
    bad("sponsor_ref must be an opaque slug");
  if (!SPONSOR_STATUSES.includes(r.status as string))
    bad("unknown status");
  if (!isInt(r.flat_cents) || r.flat_cents !== SPONSOR_FLAT_CENTS)
    bad("sponsor week is flat 5000 cents");
  if (!isInt(r.received_cents)
    || (r.received_cents as number) > SPONSOR_FLAT_CENTS)
    bad("received cannot exceed flat amount");
  if (!isInt(r.start_day) || !isInt(r.end_day)
    || (r.end_day as number) - (r.start_day as number)
      !== SPONSOR_TERM_DAYS)
    bad("sponsor term is exactly 7 days, end exclusive");
  validateSponsorCopy(r.copy);
  if (!SPONSOR_SURFACES.includes(r.surface as string))
    bad("surface must be cli_footer or cli_status");
  if (r.targeting !== "none" && r.targeting !== "contextual")
    bad("targeting must be none or contextual");
  if (!isInt(r.max_per_day, 1, SPONSOR_MAX_PER_DAY))
    bad("max_per_day must be an int in range");
  if (r.opt_in_required !== true)
    bad("opt-in must be required, fail-closed");
  if (r.static_copy !== true) bad("copy must be static");
  return r as unknown as SponsorConfig;
}

export function sponsorRenderable(c: SponsorConfig, day: number): boolean {
  if (!isInt(day)) throw new SponsorConfigError("day must be an int");
  return c.status === "received_cleared"
    && c.received_cents === SPONSOR_FLAT_CENTS
    && c.start_day <= day && day < c.end_day;
}

export class SponsorConfigRegistry {
  private configs = new Map<string, SponsorConfig>();
  private decisions = new Map<string, number>();

  private base(allowed: boolean, reason: string,
    config?: SponsorConfig) {
    this.decisions.set(reason, (this.decisions.get(reason) ?? 0) + 1);
    return {
      allowed, reason, renderable: false,
      flat_cents: SPONSOR_FLAT_CENTS, term_days: SPONSOR_TERM_DAYS,
      max_per_day: config ? config.max_per_day : 0,
      rendered_line: null as string | null,
      surface: null as string | null,
      pool_cents: 0, spend_authorized: false,
      external_send_authorized: false,
      identities_included: false, copy_included: false,
    };
  }

  register(raw: unknown) {
    const config = validateSponsorConfig(raw);
    const existing = this.configs.get(config.sponsor_ref);
    if (existing) {
      if (JSON.stringify(existing) === JSON.stringify(config))
        return this.base(true, "config_replay_noop", config);
      return this.base(false, "config_id_conflict", config);
    }
    if (config.status === "refunded"
      || config.status === "charged_back") {
      this.configs.set(config.sponsor_ref, config);
      return this.base(true, "config_disabled_not_received", config);
    }
    if (config.status !== "received_cleared"
      || config.received_cents !== SPONSOR_FLAT_CENTS) {
      this.configs.set(config.sponsor_ref, config);
      return this.base(true, "config_inert_not_received", config);
    }
    for (const other of this.configs.values()) {
      if (other.status === "received_cleared"
        && other.received_cents === SPONSOR_FLAT_CENTS
        && config.start_day < other.end_day
        && other.start_day < config.end_day)
        return this.base(
          false, "max_one_sponsor_overlap_denied", config);
    }
    this.configs.set(config.sponsor_ref, config);
    const d = this.base(true, "config_registered_received", config);
    d.renderable = true;
    return d;
  }

  lineForDay(day: number, optedIn: boolean) {
    if (!isInt(day)) throw new SponsorConfigError("day must be an int");
    if (typeof optedIn !== "boolean")
      throw new SponsorConfigError("opted_in must be a bool");
    if (!optedIn) return this.base(false, "opt_in_off_silent");
    const live = [...this.configs.values()]
      .filter((c) => sponsorRenderable(c, day));
    if (live.length === 0)
      return this.base(false, "no_received_sponsor_silent");
    if (live.length > 1)
      return this.base(false, "max_one_sponsor_overlap_denied");
    const d = this.base(true, "sponsor_line_ready", live[0]!);
    d.renderable = true;
    d.rendered_line = `Sponsored: ${live[0]!.copy}`;
    d.surface = live[0]!.surface;
    return d;
  }

  aggregateReport() {
    const byStatus: Record<string, number> = {};
    for (const c of this.configs.values())
      byStatus[c.status] = (byStatus[c.status] ?? 0) + 1;
    return {
      configs: this.configs.size, by_status: byStatus,
      flat_cents: SPONSOR_FLAT_CENTS, term_days: SPONSOR_TERM_DAYS,
      decision_counts: Object.fromEntries(
        [...this.decisions.entries()].sort()),
      pool_cents: 0, spend_authorized: false,
      external_send_authorized: false,
      identities_included: false, copy_included: false,
    };
  }
}

export function sponsorConfigConfigView() {
  return {
    flat_cents: SPONSOR_FLAT_CENTS, term_days: SPONSOR_TERM_DAYS,
    max_copy_chars: SPONSOR_MAX_COPY_CHARS,
    max_per_day: SPONSOR_MAX_PER_DAY, surfaces: [...SPONSOR_SURFACES],
    received_cleared_only: true, max_one_renderable: true,
    opt_in_required: true, static_copy_only: true,
    metric_pricing_allowed: false, serving_enabled: false,
    spend_authorized: false, external_send_authorized: false,
  };
}

// ---- Credits rollover fail-closed (credits46) ----

export class CreditsRolloverError extends Error {}

export const CREDITS_ROLLOVER_MAX_DAYS = 7;
export const CREDITS_HOLD_TTL_DAYS = 1;
const GRANT_STATUSES = ["received_cleared", "pending", "pledged",
  "unknown"];
const GRANT_KEYS = new Set(["grant_ref", "provider_ref", "status",
  "face_cents", "daily_cents", "received_day", "expiry_day"]);
const RESERVE_KEYS = new Set(["reservation_ref", "day", "cents",
  "provider_ref"]);
const CREDITS_FORBIDDEN = new Set(["user", "user_id", "username",
  "email", "phone", "full_name", "name", "address", "ip", "repo",
  "code", "prompt", "text", "trace", "session_id", "api_key", "key",
  "token", "password", "secret", "cookie", "card", "card_number",
  "cash", "account_id", "sponsor_ref", "sponsor", "advertiser",
  "copy", "note", "notes", "path", "filename", "cpm", "impressions"]);

interface Tranche {
  grantRef: string; providerRef: string; issueDay: number;
  expiresDay: number; cents: number; heldCents: number;
  settledCents: number;
}
interface Hold {
  ref: string; providerRef: string; day: number; cents: number;
  parts: { tranche: Tranche; cents: number }[];
  state: "held" | "settled" | "released" | "expired";
}

export class CreditsRollover {
  private grants = new Map<string, Record<string, unknown>>();
  private revoked = new Set<string>();
  private tranches: Tranche[] = [];
  private holds = new Map<string, Hold>();
  private decisions = new Map<string, number>();
  /** Unknown funding data fails closed: pool zero, reserves deny. */
  fundingKnown = true;

  private base(allowed: boolean, reason: string, cents = 0) {
    this.decisions.set(reason, (this.decisions.get(reason) ?? 0) + 1);
    return {
      allowed, reason, cents, pool_cents: 0,
      overrun_cents: 0, excess_charged_cents: 0,
      spend_authorized: false, cash_spend_authorized: false,
      card_charge_authorized: false, out_of_pocket_cents: 0,
      external_send_authorized: false, identities_included: false,
    };
  }

  addGrant(raw: unknown) {
    const g = checkShape(raw, GRANT_KEYS, CREDITS_FORBIDDEN,
      "grant", CreditsRolloverError);
    const bad = (m: string) => { throw new CreditsRolloverError(m); };
    for (const k of ["grant_ref", "provider_ref"])
      if (typeof g[k] !== "string" || !REF_RE.test(g[k] as string))
        bad(`${k} must be an opaque slug`);
    if (!GRANT_STATUSES.includes(g.status as string))
      bad("unknown status");
    if (!isInt(g.face_cents, 1)) bad("face_cents must be positive");
    if (!isInt(g.daily_cents, 1)) bad("daily_cents must be positive");
    if (!isInt(g.received_day)) bad("received_day must be an int");
    if (g.expiry_day !== null && !isInt(g.expiry_day))
      bad("expiry_day must be an int or null (unknown)");
    const existing = this.grants.get(g.grant_ref as string);
    if (existing) {
      if (JSON.stringify(existing) === JSON.stringify(g))
        return this.base(true, "grant_replay_noop");
      return this.base(false, "grant_id_conflict");
    }
    this.grants.set(g.grant_ref as string, g);
    if (g.status !== "received_cleared")
      return this.base(true, "grant_inert_not_received");
    if (g.expiry_day === null)
      return this.base(true, "grant_unspendable_unknown_expiry");
    // Issue daily tranches: at most daily_cents/day, never more
    // than face in total, none after the expiry day.
    let remaining = g.face_cents as number;
    for (let day = g.received_day as number;
      day <= (g.expiry_day as number) && remaining > 0; day++) {
      const cents = Math.min(g.daily_cents as number, remaining);
      remaining -= cents;
      this.tranches.push({
        grantRef: g.grant_ref as string,
        providerRef: g.provider_ref as string,
        issueDay: day,
        expiresDay: Math.min(
          day + CREDITS_ROLLOVER_MAX_DAYS, g.expiry_day as number),
        cents, heldCents: 0, settledCents: 0,
      });
    }
    return this.base(true, "grant_registered_received",
      g.face_cents as number);
  }

  private liveTranches(providerRef: string, day: number): Tranche[] {
    return this.tranches
      .filter((t) => t.providerRef === providerRef
        && !this.revoked.has(t.grantRef)
        && t.issueDay <= day && day <= t.expiresDay)
      .sort((a, b) => a.expiresDay - b.expiresDay
        || a.issueDay - b.issueDay);
  }

  availableCents(providerRef: string, day: number): number {
    if (!this.fundingKnown || !isInt(day)) return 0;
    return this.liveTranches(providerRef, day).reduce(
      (s, t) => s + t.cents - t.heldCents - t.settledCents, 0);
  }

  reserve(raw: unknown) {
    const r = checkShape(raw, RESERVE_KEYS, CREDITS_FORBIDDEN,
      "reserve", CreditsRolloverError);
    const bad = (m: string) => { throw new CreditsRolloverError(m); };
    if (typeof r.reservation_ref !== "string"
      || !REF_RE.test(r.reservation_ref))
      bad("reservation_ref must be an opaque slug");
    if (typeof r.provider_ref !== "string"
      || !REF_RE.test(r.provider_ref))
      bad("a reserve must name exactly one provider");
    if (!isInt(r.day)) bad("day must be an int");
    if (!isInt(r.cents, 1)) bad("cents must be positive");
    if (this.holds.has(r.reservation_ref as string))
      return this.base(false, "reservation_id_conflict");
    if (!this.fundingKnown)
      return this.base(false, "funding_unknown_fail_closed");
    const day = r.day as number;
    let need = r.cents as number;
    if (this.availableCents(r.provider_ref as string, day) < need)
      return this.base(false, "credits_insufficient_fail_closed");
    const parts: Hold["parts"] = [];
    for (const t of this.liveTranches(r.provider_ref as string, day)) {
      if (need === 0) break;
      const free = t.cents - t.heldCents - t.settledCents;
      const take = Math.min(free, need);
      if (take > 0) {
        t.heldCents += take;
        parts.push({ tranche: t, cents: take });
        need -= take;
      }
    }
    this.holds.set(r.reservation_ref as string, {
      ref: r.reservation_ref as string, providerRef: r.provider_ref as string,
      day, cents: r.cents as number, parts, state: "held",
    });
    return this.base(true, "credits_reserved", r.cents as number);
  }

  settle(ref: string, actualCents: number | null, day: number) {
    const hold = this.holds.get(ref);
    if (!hold || hold.state !== "held")
      return this.base(false, "hold_not_held");
    if (!isInt(day)) throw new CreditsRolloverError("day must be int");
    if (day - hold.day > CREDITS_HOLD_TTL_DAYS) {
      // Expired hold: cents return only to still-live tranches.
      for (const p of hold.parts) p.tranche.heldCents -= p.cents;
      hold.state = "expired";
      return this.base(false, "hold_expired_released");
    }
    if (actualCents === null)
      // Unknown actual: keep the hold, settle zero.
      return this.base(false, "actual_unknown_hold_kept");
    if (!isInt(actualCents))
      throw new CreditsRolloverError("actual must be non-negative int");
    const settled = Math.min(actualCents, hold.cents);
    let left = settled;
    for (const p of hold.parts) {
      p.tranche.heldCents -= p.cents;
      const s = Math.min(p.cents, left);
      p.tranche.settledCents += s;
      left -= s;
      // Unused (p.cents - s) returns to the tranche; it is only
      // spendable while that tranche is still live.
    }
    hold.state = "settled";
    const d = this.base(true,
      actualCents > hold.cents
        ? "settled_capped_overrun_flagged" : "settled", settled);
    return { ...d, overrun_cents: Math.max(0, actualCents - hold.cents),
      excess_charged_cents: 0 };
  }

  release(ref: string) {
    const hold = this.holds.get(ref);
    if (!hold || hold.state !== "held")
      return this.base(false, "hold_not_held");
    for (const p of hold.parts) p.tranche.heldCents -= p.cents;
    hold.state = "released";
    return this.base(true, "hold_released", hold.cents);
  }

  revoke(grantRef: string) {
    if (!this.grants.has(grantRef))
      return this.base(false, "grant_unknown");
    this.revoked.add(grantRef);
    return this.base(true, "grant_revoked_new_reserves_stopped");
  }

  aggregateReport(day: number) {
    const providers = [...new Set(
      this.tranches.map((t) => t.providerRef))].sort();
    return {
      grants: this.grants.size, revoked: this.revoked.size,
      funding_known: this.fundingKnown,
      available_by_provider: Object.fromEntries(providers.map(
        (p) => [p, this.availableCents(p, day)])),
      settled_cents: this.tranches.reduce(
        (s, t) => s + t.settledCents, 0),
      decision_counts: Object.fromEntries(
        [...this.decisions.entries()].sort()),
      pool_cents: 0, spend_authorized: false,
      out_of_pocket_cents: 0, identities_included: false,
    };
  }
}

export function creditsRolloverConfigView() {
  return {
    received_cleared_only: true, vendor_locked: true,
    cross_provider_spend: false, cash_fallback: false,
    rollover_max_days: CREDITS_ROLLOVER_MAX_DAYS,
    hold_ttl_days: CREDITS_HOLD_TTL_DAYS,
    unknown_expiry_unspendable: true,
    unknown_funding_fail_closed: true,
    settle_capped_at_hold: true, excess_charged: false,
    serving_enabled: false, spend_authorized: false,
    out_of_pocket_cents: 0,
  };
}

// ---- OpenBooks export remainder (export35) ----

export class OpenBooksExportError extends Error {}

export const OPENBOOKS_FLAT_WEEK_CENTS = 5000;
export const OPENBOOKS_RESERVE_BPS = 2000;
export const OPENBOOKS_MONTH_CAP_CENTS = 1000;
const MONTH_KEYS = new Set(["month", "revenue_known",
  "sponsor_weeks_received", "gross_received_cents", "refunded_cents",
  "earned_cents", "unearned_cents", "reserve_cents",
  "usage_spent_cents", "pool_budget_cents", "operating_cost_cents",
  "out_of_pocket_cents"]);
const MONTH_MONEY_KEYS = ["sponsor_weeks_received",
  "gross_received_cents", "refunded_cents", "earned_cents",
  "unearned_cents", "reserve_cents", "usage_spent_cents",
  "pool_budget_cents"];
const EXPORT_FORBIDDEN = new Set(["user", "user_id", "username",
  "email", "phone", "full_name", "name", "address", "ip", "member",
  "member_ref", "contact", "account", "account_id", "password",
  "api_key", "key", "token", "secret", "cookie", "card", "repo",
  "code", "prompt", "trace", "session_id", "sponsor_ref", "sponsor",
  "advertiser", "copy", "note", "notes", "path", "cpm", "cpc",
  "cpa"]);
const MONTH_RE = /^([0-9]{4})-([0-9]{2})$/;

function monthIndex(value: unknown): number {
  const m = typeof value === "string" ? MONTH_RE.exec(value) : null;
  if (!m) throw new OpenBooksExportError("month must be YYYY-MM");
  const month = Number(m[2]);
  if (month < 1 || month > 12)
    throw new OpenBooksExportError("month must be YYYY-MM");
  return Number(m[1]) * 12 + (month - 1);
}

export interface OpenBooksMonth {
  month: string; revenue_known: boolean;
  sponsor_weeks_received: number; gross_received_cents: number;
  refunded_cents: number; earned_cents: number;
  unearned_cents: number; reserve_cents: number;
  usage_spent_cents: number; pool_budget_cents: number;
  operating_cost_cents: number; out_of_pocket_cents: number;
}

export function validateOpenBooksMonth(raw: unknown): OpenBooksMonth {
  const r = checkShape(raw, MONTH_KEYS, EXPORT_FORBIDDEN,
    "month record", OpenBooksExportError);
  const bad = (m: string) => { throw new OpenBooksExportError(m); };
  monthIndex(r.month);
  if (typeof r.revenue_known !== "boolean")
    bad("revenue_known must be a bool");
  for (const k of [...MONTH_MONEY_KEYS, "operating_cost_cents",
    "out_of_pocket_cents"])
    if (!isInt(r[k])) bad(`${k} must be a non-negative int`);
  const m = r as unknown as OpenBooksMonth;
  if (m.out_of_pocket_cents > OPENBOOKS_MONTH_CAP_CENTS)
    bad("out of pocket over 1000 cent hard cap");
  if (m.out_of_pocket_cents > m.operating_cost_cents)
    bad("out of pocket exceeds operating cost");
  if (!m.revenue_known) {
    // Unknown revenue: zero money, pool zero, gap flagged by caller.
    for (const k of MONTH_MONEY_KEYS)
      if ((m as unknown as Record<string, number>)[k] !== 0)
        bad("unknown revenue month must carry zero money");
    return m;
  }
  if (m.gross_received_cents
    !== m.sponsor_weeks_received * OPENBOOKS_FLAT_WEEK_CENTS)
    bad("gross must be flat 5000 per received sponsor week");
  if (m.earned_cents + m.unearned_cents
    !== m.gross_received_cents - m.refunded_cents)
    bad("earned plus unearned must equal gross minus refunded");
  const reserveFloor = Math.ceil(
    m.earned_cents * OPENBOOKS_RESERVE_BPS / 10_000);
  if (m.reserve_cents < reserveFloor)
    bad("reserve below ceiling of 20 percent of earned");
  if (m.pool_budget_cents
    !== m.earned_cents - m.reserve_cents - m.usage_spent_cents
    || m.pool_budget_cents < 0)
    bad("pool must be earned minus reserve minus usage, never negative");
  return m;
}

const CSV_HEADER = ["month", "revenue_known",
  "sponsor_weeks_received", "gross_received_cents", "refunded_cents",
  "earned_cents", "unearned_cents", "reserve_cents",
  "usage_spent_cents", "pool_budget_cents", "operating_cost_cents",
  "out_of_pocket_cents", "gap"];

export function buildOpenBooksExport(rawMonths: unknown) {
  if (!Array.isArray(rawMonths) || rawMonths.length === 0)
    throw new OpenBooksExportError("series must be a non-empty array");
  const months = rawMonths.map(validateOpenBooksMonth);
  const idx = months.map((m) => monthIndex(m.month));
  for (let i = 1; i < idx.length; i++)
    if (idx[i]! <= idx[i - 1]!)
      throw new OpenBooksExportError(
        "months must be unique and strictly increasing, never sorted");
  const gaps: string[] = [];
  months.forEach((m, i) => {
    if (!m.revenue_known) gaps.push(`${m.month}:revenue_unknown`);
    if (i > 0 && idx[i]! - idx[i - 1]! > 1)
      gaps.push(`${m.month}:missing_calendar_month`);
  });
  const hasGap = gaps.length > 0;
  const totals = {
    sponsor_weeks_received: 0, gross_received_cents: 0,
    refunded_cents: 0, earned_cents: 0, unearned_cents: 0,
    reserve_cents: 0, usage_spent_cents: 0,
    // While any gap stands the series pool total is withheld at
    // zero rather than summed from incomplete books.
    pool_budget_cents: 0, operating_cost_cents: 0,
    out_of_pocket_cents: 0,
  };
  for (const m of months) {
    totals.sponsor_weeks_received += m.sponsor_weeks_received;
    totals.gross_received_cents += m.gross_received_cents;
    totals.refunded_cents += m.refunded_cents;
    totals.earned_cents += m.earned_cents;
    totals.unearned_cents += m.unearned_cents;
    totals.reserve_cents += m.reserve_cents;
    totals.usage_spent_cents += m.usage_spent_cents;
    if (!hasGap) totals.pool_budget_cents += m.pool_budget_cents;
    totals.operating_cost_cents += m.operating_cost_cents;
    totals.out_of_pocket_cents += m.out_of_pocket_cents;
  }
  const rows = months.map((m) => [
    m.month, String(m.revenue_known), m.sponsor_weeks_received,
    m.gross_received_cents, m.refunded_cents, m.earned_cents,
    m.unearned_cents, m.reserve_cents, m.usage_spent_cents,
    m.revenue_known ? m.pool_budget_cents : 0,
    m.operating_cost_cents, m.out_of_pocket_cents,
    m.revenue_known ? "" : "revenue_unknown",
  ].join(","));
  const csv = [CSV_HEADER.join(","), ...rows,
    ["total", "", totals.sponsor_weeks_received,
      totals.gross_received_cents, totals.refunded_cents,
      totals.earned_cents, totals.unearned_cents,
      totals.reserve_cents, totals.usage_spent_cents,
      totals.pool_budget_cents, totals.operating_cost_cents,
      totals.out_of_pocket_cents, hasGap ? "gap" : ""].join(","),
  ].join("\n") + "\n";
  const body = {
    months, totals, gaps, has_gap: hasGap,
    pool_total_withheld: hasGap,
    flat_week_cents: OPENBOOKS_FLAT_WEEK_CENTS,
    reserve_bps: OPENBOOKS_RESERVE_BPS,
    month_cap_cents: OPENBOOKS_MONTH_CAP_CENTS,
    published: false, hosting_enabled: false,
    spend_authorized: false, identities_included: false,
  };
  const json = JSON.stringify(body) + "\n";
  return {
    ...body, csv, json,
    csv_sha256: sha256Hex(csv), json_sha256: sha256Hex(json),
  };
}

export function openBooksExportConfigView() {
  return {
    flat_week_cents: OPENBOOKS_FLAT_WEEK_CENTS,
    reserve_bps: OPENBOOKS_RESERVE_BPS,
    month_cap_cents: OPENBOOKS_MONTH_CAP_CENTS,
    deterministic_csv_json: true, sha256_manifest: true,
    unknown_revenue_pool_zero: true,
    gap_withholds_series_pool_total: true,
    strictly_increasing_months: true,
    published: false, hosting_enabled: false,
    spend_authorized: false, identities_included: false,
  };
}
