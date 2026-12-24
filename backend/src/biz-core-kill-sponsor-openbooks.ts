// BIZ core (nordicnode0010@gmail.com): kill-switch surface check +
// runtime-KV adapter (32+42 checks), sponsor/credits rollover e2e
// (48), Open Books + waitlist aggregate CSV (38). Selective
// repo-native landing vs main e9f36fd of exact pastes
// busker-kill-switch-check-20261223-v1.py (7893B, 04b8aaa5…),
// busker-kill-switch-runtime-kv-20261223-v2.py (11108B, f174e3d8…),
// busker-sponsor-credits-rollover-e2e-20261223-v1.py (17384B,
// df93398b…), busker-openbooks-waitlist-csv-20261223-v1.py
// (11771B, 34dee638…); not verbatim. Inert: reads no network
// itself (caller supplies KV getter), spends/publishes/contacts
// nothing, every authorization flag false. Zero-loss: only
// received-cleared flat sponsor money (earned, less ceil-20%
// clawback reserve) and received/reviewed/mitigated/unexpired
// vendor-locked credits fund buckets; missing data = $0; BYOK
// direct is not gated by the surface kill switch.

export class BizCore2Error extends Error {}
type Rec = Record<string, unknown>;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
function isRec(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function exact(v: unknown, keys: string[], what: string): Rec {
  if (!isRec(v)) throw new BizCore2Error(`${what} must be an object`);
  const names = Object.keys(v);
  if (names.length !== keys.length || !names.every((k) => keys.includes(k)))
    throw new BizCore2Error(`${what} keys must be exactly ${keys.sort()}`);
  const out: Rec = {};
  for (const k of names) out[k] = v[k];
  return out;
}
function int(name: string, v: unknown, lo = 0): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo)
    throw new BizCore2Error(`${name} must be an int >= ${lo}`);
  return v;
}
function bool(name: string, v: unknown): boolean {
  if (typeof v !== "boolean") throw new BizCore2Error(`${name} must be bool`);
  return v;
}
function id(name: string, v: unknown): string {
  if (typeof v !== "string" || !ID.test(v))
    throw new BizCore2Error(`${name} must be an opaque slug id`);
  return v;
}

// --- kill-switch surface check + runtime KV -----------------------
export const KILL_SURFACES = ["sponsor_line", "pool_inference",
  "promo_models", "lab_data", "waitlist_join"] as const;
export type KillSurface = (typeof KILL_SURFACES)[number];
export const KILL_KV_KEY = "busker:kill-switch:v1";
const MAX_KV_BYTES = 16384, MAX_VALIDITY_DAYS = 7;
export interface KillState {
  switch_version: number; issued_day: number; expires_day: number;
  global_kill: boolean; min_safe_version: number;
  surface_killed: Record<KillSurface, boolean>;
}
export function validateKillState(raw: unknown): KillState {
  const s = exact(raw, ["switch_version", "issued_day", "expires_day",
    "global_kill", "min_safe_version", "surface_killed"], "kill state");
  int("switch_version", s.switch_version, 1);
  int("issued_day", s.issued_day); int("expires_day", s.expires_day);
  if ((s.expires_day as number) < (s.issued_day as number)
      || (s.expires_day as number) - (s.issued_day as number) > MAX_VALIDITY_DAYS)
    throw new BizCore2Error("validity window must be 0..7 days: all-clear must be fresh");
  bool("global_kill", s.global_kill);
  int("min_safe_version", s.min_safe_version, 1);
  const killed = exact(s.surface_killed, [...KILL_SURFACES], "surface_killed");
  for (const f of KILL_SURFACES) bool(`surface_killed.${f}`, killed[f]);
  return { ...(s as unknown as KillState),
    surface_killed: killed as Record<KillSurface, boolean> };
}
export interface KillDecision {
  surface: string; allowed: boolean; reason: string;
  fail_closed: true; spend_authorized: false;
  external_send_authorized: false; identities_included: false;
}
const deny = (surface: string, reason: string): KillDecision => ({
  surface, allowed: false, reason, fail_closed: true,
  spend_authorized: false, external_send_authorized: false,
  identities_included: false });
export function decideKill(state: unknown, surface: string, day: unknown,
    clientVersion: unknown, lastSeenVersion?: number | null): KillDecision {
  if (!(KILL_SURFACES as readonly string[]).includes(surface))
    return deny(surface, "unknown_surface_denied");
  if (typeof day !== "number" || !Number.isSafeInteger(day) || day < 0)
    return deny(surface, "invalid_day_denied");
  if (typeof clientVersion !== "number"
      || !Number.isSafeInteger(clientVersion) || clientVersion < 1)
    return deny(surface, "invalid_client_version_denied");
  if (lastSeenVersion != null && (!Number.isSafeInteger(lastSeenVersion)
      || lastSeenVersion < 1))
    return deny(surface, "invalid_last_seen_version_denied");
  if (state == null) return deny(surface, "no_switch_state_fail_closed");
  let s: KillState;
  try { s = validateKillState(state); }
  catch { return deny(surface, "invalid_state_denied"); }
  if (lastSeenVersion != null && s.switch_version < lastSeenVersion)
    return deny(surface, "switch_version_rollback_denied");
  if (day < s.issued_day) return deny(surface, "state_not_yet_issued_denied");
  if (day > s.expires_day) return deny(surface, "state_stale_denied");
  if (clientVersion < s.min_safe_version)
    return deny(surface, "client_version_blocked");
  if (s.global_kill) return deny(surface, "global_kill_active");
  if (s.surface_killed[surface as KillSurface])
    return deny(surface, "surface_kill_active");
  return { ...deny(surface, "all_clear"), allowed: true };
}
export function encodeKillState(state: unknown): string {
  const s = validateKillState(state);
  const sorted: Rec = {};
  for (const k of Object.keys(s).sort()) sorted[k] = (s as unknown as Rec)[k];
  return JSON.stringify(sorted) + "\n";
}
/** Read-only runtime gate over a caller-supplied KV getter. Every
 * failure denies, never raises; no cached all-clear; watermark
 * only rises, so a rolled-back KV read cannot resurrect a kill. */
export class KillSwitchRuntime {
  #get: (key: string) => Promise<unknown> | unknown;
  #key: string; #lastSeen: number | null;
  constructor(kvGet: (key: string) => Promise<unknown> | unknown,
      key = KILL_KV_KEY, lastSeenVersion: number | null = null) {
    if (typeof kvGet !== "function" || !key.trim())
      throw new BizCore2Error("kv getter and non-empty key required");
    if (lastSeenVersion != null) int("last_seen_version", lastSeenVersion, 1);
    this.#get = kvGet; this.#key = key; this.#lastSeen = lastSeenVersion;
  }
  get lastSeenVersion(): number | null { return this.#lastSeen; }
  async decide(surface: string, day: number,
      clientVersion: number): Promise<KillDecision> {
    let value: unknown;
    try { value = await this.#get(this.#key); }
    catch { return deny(surface, "kv_get_failed_denied"); }
    if (value == null || (typeof value === "string" && !value.trim()))
      return deny(surface, "kv_missing_denied");
    if (value instanceof Uint8Array) {
      if (value.byteLength > MAX_KV_BYTES)
        return deny(surface, "kv_value_oversize_denied");
      try { value = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(value); }
      catch { return deny(surface, "kv_value_malformed_denied"); }
    }
    if (typeof value === "string") {
      if (new TextEncoder().encode(value).byteLength > MAX_KV_BYTES)
        return deny(surface, "kv_value_oversize_denied");
      try { value = JSON.parse(value); }
      catch { return deny(surface, "kv_value_malformed_denied"); }
    }
    if (!isRec(value)) return deny(surface, "kv_value_malformed_denied");
    let state: KillState;
    try { state = validateKillState(value); }
    catch { return deny(surface, "invalid_state_denied"); }
    const decision = decideKill(state, surface, day, clientVersion, this.#lastSeen);
    if (this.#lastSeen == null || state.switch_version > this.#lastSeen)
      this.#lastSeen = state.switch_version;
    return decision;
  }
  async aggregateReport(day: number, clientVersion: number) {
    const decisions: KillDecision[] = [];
    for (const s of KILL_SURFACES)
      decisions.push(await this.decide(s, day, clientVersion));
    const allowed = decisions.filter((d) => d.allowed).length;
    return { surfaces: decisions.length, allowed,
      denied: decisions.length - allowed, fail_closed: true as const,
      last_seen_version: this.#lastSeen, identities_included: false as const,
      spend_authorized: false as const, external_send_authorized: false as const };
  }
}

// --- sponsor + credits rollover -----------------------------------
export const SPONSOR_WEEK_CENTS = 5000, TERM_DAYS = 7, ROLLOVER_DAYS = 7;
const EARNED = [0, 715, 1430, 2144, 2858, 3572, 4286, 5000];
interface Payment { payment_id: string; sponsor_ref: string;
  amount_cents: number; status: string; term_start_day: number;
  term_days: number; received_day: number | null }
interface Grant { grant_id: string; provider_ref: string;
  remaining_cents: number; status: string; received_day: number | null;
  expires_day: number | null; terms_reviewed: boolean;
  overage_risk_mitigated: boolean }
interface Bucket { seq: number; issued_day: number; provider_ref: string;
  sponsor_cents: number; credits_cents: number; credits_expires_day: number }
export class SponsorCreditsRolloverPool {
  #cap: number | null; #dataKnown = true;
  #payments = new Map<string, Payment>();
  #reversed = new Map<string, [string, number]>();
  #grants = new Map<string, Grant>();
  #buckets: Bucket[] = []; #allocations = new Map<string, string>();
  #usage = new Map<string, string>(); #settledSponsor = 0;
  #settledCredits = new Map<string, number>();
  #userDay = new Map<string, number>(); #expiredTotal = 0; #seq = 0;
  constructor(perUserDailyCapCents: number | null = null) {
    if (perUserDailyCapCents != null)
      int("per_user_daily_cap_cents", perUserDailyCapCents, 1);
    this.#cap = perUserDailyCapCents;
  }
  setDataKnown(known: unknown): void { this.#dataKnown = bool("data_known", known); }
  addSponsorPayment(raw: unknown) {
    const r = exact(raw, ["payment_id", "sponsor_ref", "amount_cents",
      "status", "term_start_day", "term_days", "received_day"], "payment");
    id("payment_id", r.payment_id); id("sponsor_ref", r.sponsor_ref);
    if (int("amount_cents", r.amount_cents) !== SPONSOR_WEEK_CENTS)
      throw new BizCore2Error("flat 5000c sponsor week only, not CPM");
    if (r.status !== "received_cleared" && r.status !== "unpaid")
      throw new BizCore2Error("unknown payment status");
    int("term_start_day", r.term_start_day);
    if (r.term_days !== TERM_DAYS) throw new BizCore2Error("7-day term only");
    if (r.status === "received_cleared") int("received_day", r.received_day);
    else if (r.received_day !== null)
      throw new BizCore2Error("unpaid has no received_day");
    const p = r as unknown as Payment;
    const prior = this.#payments.get(p.payment_id);
    if (prior) {
      if (JSON.stringify(prior) !== JSON.stringify(p))
        throw new BizCore2Error("payment_id reused with different payload");
      return { recorded: false, duplicate: true };
    }
    if (p.status === "received_cleared")
      for (const q of this.#payments.values())
        if (q.status === "received_cleared"
            && p.term_start_day < q.term_start_day + TERM_DAYS
            && q.term_start_day < p.term_start_day + TERM_DAYS)
          throw new BizCore2Error("overlapping received sponsor term");
    this.#payments.set(p.payment_id, { ...p });
    return { recorded: true, duplicate: false };
  }
  reverseSponsorPayment(paymentId: unknown, kind: unknown, day: unknown) {
    id("payment_id", paymentId); int("day", day);
    if (kind !== "refund" && kind !== "chargeback")
      throw new BizCore2Error("reversal kind must be refund/chargeback");
    if (!this.#payments.has(paymentId as string))
      throw new BizCore2Error("unknown payment_id");
    const prior = this.#reversed.get(paymentId as string);
    if (prior) {
      if (prior[0] !== kind || prior[1] !== day)
        throw new BizCore2Error("already reversed");
      return { recorded: false, duplicate: true };
    }
    this.#reversed.set(paymentId as string, [kind, day as number]);
    return { recorded: true, duplicate: false };
  }
  addCreditsGrant(raw: unknown) {
    const r = exact(raw, ["grant_id", "provider_ref", "remaining_cents",
      "status", "received_day", "expires_day", "terms_reviewed",
      "overage_risk_mitigated"], "credits grant");
    id("grant_id", r.grant_id); id("provider_ref", r.provider_ref);
    int("remaining_cents", r.remaining_cents);
    if (r.status !== "received" && r.status !== "prospective")
      throw new BizCore2Error("unknown grant status");
    if (r.status === "received") int("received_day", r.received_day);
    else if (r.received_day !== null)
      throw new BizCore2Error("prospective has no received_day");
    if (r.expires_day !== null) int("expires_day", r.expires_day);
    bool("terms_reviewed", r.terms_reviewed);
    bool("overage_risk_mitigated", r.overage_risk_mitigated);
    const g = r as unknown as Grant;
    const prior = this.#grants.get(g.grant_id);
    if (prior) {
      if (JSON.stringify(prior) !== JSON.stringify(g))
        throw new BizCore2Error("grant_id reused with different payload");
      return { recorded: false, duplicate: true };
    }
    this.#grants.set(g.grant_id, { ...g });
    return { recorded: true, duplicate: false };
  }
  #earned(day: number): number {
    let earned = 0;
    for (const [pid, p] of this.#payments) {
      if (p.status !== "received_cleared" || (p.received_day ?? 0) > day) continue;
      const rev = this.#reversed.get(pid);
      if (rev && rev[1] <= day) continue;
      earned += EARNED[Math.min(TERM_DAYS, Math.max(0, day - p.term_start_day))] ?? 0;
    }
    return earned;
  }
  #grantEligible(g: Grant, day: number): boolean {
    return g.status === "received" && g.terms_reviewed
      && g.overage_risk_mitigated && g.expires_day !== null
      && (g.received_day ?? 0) <= day && day <= g.expires_day;
  }
  #live(day: number): Bucket[] {
    return this.#buckets.filter((b) => day - b.issued_day >= 0
      && day - b.issued_day <= ROLLOVER_DAYS
      && b.sponsor_cents + b.credits_cents > 0);
  }
  #expire(day: number): number {
    let expired = 0;
    for (const b of this.#buckets) {
      if (day - b.issued_day > ROLLOVER_DAYS) {
        expired += b.sponsor_cents + b.credits_cents;
        b.sponsor_cents = b.credits_cents = 0;
      } else if (day > b.credits_expires_day) {
        expired += b.credits_cents; b.credits_cents = 0;
      }
    }
    this.#expiredTotal += expired; return expired;
  }
  availableToAllocate(day: number, providerRef: string) {
    int("day", day); id("provider_ref", providerRef); this.#expire(day);
    if (!this.#dataKnown)
      return { sponsor_cents: 0, credits_cents: 0, total_cents: 0, data_known: false };
    const live = this.#live(day);
    const earned = this.#earned(day);
    const sponsorBudget = Math.max(0, earned - Math.ceil(earned * 20 / 100));
    const sponsorFree = sponsorBudget - this.#settledSponsor
      - live.reduce((a, b) => a + b.sponsor_cents, 0);
    const creditsBudget = [...this.#grants.values()]
      .filter((g) => g.provider_ref === providerRef && this.#grantEligible(g, day))
      .reduce((a, g) => a + g.remaining_cents, 0);
    const creditsFree = creditsBudget - (this.#settledCredits.get(providerRef) ?? 0)
      - live.filter((b) => b.provider_ref === providerRef)
        .reduce((a, b) => a + b.credits_cents, 0);
    const s = Math.max(0, sponsorFree), c = Math.max(0, creditsFree);
    return { sponsor_cents: s, credits_cents: c, total_cents: s + c, data_known: true };
  }
  allocate(allocationId: string, day: number, providerRef: string, cents: number) {
    id("allocation_id", allocationId); int("day", day);
    id("provider_ref", providerRef); int("cents", cents, 1);
    const payload = JSON.stringify([day, providerRef, cents]);
    const prior = this.#allocations.get(allocationId);
    if (prior) {
      if (prior !== payload)
        throw new BizCore2Error("allocation_id reused with different payload");
      return { allocated: false, duplicate: true, cents };
    }
    if (!this.#dataKnown)
      throw new BizCore2Error("data unknown: allocation fail-closed at $0");
    const free = this.availableToAllocate(day, providerRef);
    if (cents > free.total_cents)
      throw new BizCore2Error("allocation exceeds received funding: refused whole, no debt");
    const credits = Math.min(cents, free.credits_cents);
    const eligible = [...this.#grants.values()].filter(
      (g) => g.provider_ref === providerRef && this.#grantEligible(g, day));
    this.#buckets.push({ seq: ++this.#seq, issued_day: day,
      provider_ref: providerRef, sponsor_cents: cents - credits,
      credits_cents: credits,
      credits_expires_day: eligible.length
        ? Math.min(...eligible.map((g) => g.expires_day as number)) : day });
    this.#allocations.set(allocationId, payload);
    return { allocated: true, duplicate: false, cents,
      credits_cents: credits, sponsor_cents: cents - credits,
      expires_after_day: day + ROLLOVER_DAYS };
  }
  usable(day: number, providerRef: string): number {
    int("day", day); id("provider_ref", providerRef); this.#expire(day);
    if (!this.#dataKnown) return 0;
    return this.#live(day).reduce((a, b) => a + b.sponsor_cents
      + (b.provider_ref === providerRef ? b.credits_cents : 0), 0);
  }
  recordUsage(usageId: string, userRef: string, providerRef: string,
      day: number, cents: number) {
    id("usage_id", usageId); id("user_ref", userRef);
    id("provider_ref", providerRef); int("day", day); int("cents", cents, 1);
    const payload = JSON.stringify([userRef, providerRef, day, cents]);
    const prior = this.#usage.get(usageId);
    if (prior) {
      if (prior !== payload)
        throw new BizCore2Error("usage_id reused with different payload");
      return { recorded: false, duplicate: true, cents };
    }
    if (!this.#dataKnown)
      throw new BizCore2Error("data unknown: usage fail-closed at $0");
    const key = `${userRef}|${day}`;
    if (this.#cap !== null && (this.#userDay.get(key) ?? 0) + cents > this.#cap)
      throw new BizCore2Error("per-user daily cap exceeded");
    if (cents > this.usable(day, providerRef))
      throw new BizCore2Error("usage exceeds live rollover buckets: refused whole, no debt");
    let left = cents, creditsUsed = 0, sponsorUsed = 0;
    for (const b of this.#live(day).sort((x, y) => x.seq - y.seq)) {
      if (!left) break;
      // Credits portion is vendor-locked and expires sooner: spend first.
      if (b.provider_ref === providerRef && b.credits_cents > 0) {
        const take = Math.min(left, b.credits_cents);
        b.credits_cents -= take; left -= take; creditsUsed += take;
      }
      if (left && b.sponsor_cents > 0) {
        const take = Math.min(left, b.sponsor_cents);
        b.sponsor_cents -= take; left -= take; sponsorUsed += take;
      }
    }
    this.#settledSponsor += sponsorUsed;
    this.#settledCredits.set(providerRef,
      (this.#settledCredits.get(providerRef) ?? 0) + creditsUsed);
    this.#userDay.set(key, (this.#userDay.get(key) ?? 0) + cents);
    this.#usage.set(usageId, payload);
    return { recorded: true, duplicate: false, cents,
      credits_cents: creditsUsed, sponsor_cents: sponsorUsed };
  }
  aggregateReport(day: number) {
    int("day", day);
    const expired = this.#expire(day), live = this.#live(day);
    const earned = this.#dataKnown ? this.#earned(day) : 0;
    return { sponsor_earned_cents: earned,
      clawback_reserve_cents: Math.ceil(earned * 20 / 100),
      credits_grants_received: [...this.#grants.values()]
        .filter((g) => g.status === "received").length,
      live_bucket_cents: live.reduce((a, b) => a + b.sponsor_cents + b.credits_cents, 0),
      live_buckets: live.length,
      settled_sponsor_cents: this.#settledSponsor,
      settled_credits_cents: [...this.#settledCredits.values()]
        .reduce((a, b) => a + b, 0),
      expired_this_check_cents: expired,
      expired_total_cents: this.#expiredTotal,
      distinct_users: new Set([...this.#userDay.keys()]
        .map((k) => k.split("|")[0])).size,
      out_of_pocket_cents: 0, identities_included: false as const,
      spend_authorized: false as const, external_send_authorized: false as const };
  }
}

// --- Open Books + waitlist aggregate CSV --------------------------
export const MONTHLY_CAP_CENTS = 1000;
const BOOK_ROWS = ["sponsor_price_cents_per_week", "sponsor_weeks_received",
  "sponsor_weeks_unpaid", "sponsor_weeks_refunded", "sponsor_days_delivered",
  "sponsor_days_undelivered", "gross_received_cents", "refunded_cents",
  "earned_revenue_cents", "unearned_liability_cents", "clawback_reserve_cents",
  "pool_budget_cents", "pool_used_cents", "pool_remaining_cents", "pool_users",
  "pool_requests", "pool_tokens", "fixed_costs_cents", "other_costs_cents",
  "operating_costs_cents", "net_cents", "out_of_pocket_cents",
  "monthly_cap_cents"] as const;
const INTERESTS = ["godot", "indie_game_dev", "general_coding"];
function falseFlag(r: Rec, k: string): void {
  if (r[k] !== false) throw new BizCore2Error(`${k} must be False`);
}
export function renderOpenBooksWaitlistCsv(booksRaw: unknown,
    waitlistRaw: unknown): string {
  const b = exact(booksRaw, ["sponsor_model", "revenue_data_missing",
    ...BOOK_ROWS, "identities_included", "spend_authorized",
    "publish_authorized", "external_send_authorized"], "open books");
  if (b.sponsor_model !== "flat_community_support_not_cpm")
    throw new BizCore2Error("sponsor model is flat community support, not CPM");
  bool("revenue_data_missing", b.revenue_data_missing);
  for (const k of ["identities_included", "spend_authorized",
    "publish_authorized", "external_send_authorized"]) falseFlag(b, k);
  const v = {} as Record<(typeof BOOK_ROWS)[number], number>;
  for (const k of BOOK_ROWS) if (k !== "net_cents") v[k] = int(k, b[k]);
  if (typeof b.net_cents !== "number" || !Number.isSafeInteger(b.net_cents))
    throw new BizCore2Error("net_cents must be an int");
  v.net_cents = b.net_cents;
  if (v.sponsor_price_cents_per_week !== SPONSOR_WEEK_CENTS
      || v.monthly_cap_cents !== MONTHLY_CAP_CENTS)
    throw new BizCore2Error("flat 5000c week and 1000c monthly cap only");
  const weeks = v.sponsor_weeks_received;
  const reserve = Math.ceil(v.earned_revenue_cents * 20 / 100);
  const checks: [boolean, string][] = [
    [v.gross_received_cents === SPONSOR_WEEK_CENTS * weeks, "gross != 5000c x weeks"],
    [v.refunded_cents === SPONSOR_WEEK_CENTS * v.sponsor_weeks_refunded, "refunded drift"],
    [v.sponsor_days_delivered + v.sponsor_days_undelivered === TERM_DAYS * weeks, "term days drift"],
    [v.earned_revenue_cents + v.unearned_liability_cents === v.gross_received_cents, "earned+unearned != gross"],
    [v.clawback_reserve_cents === reserve, "reserve != ceil(20% earned)"],
    [v.pool_budget_cents === v.earned_revenue_cents - reserve, "pool budget drift"],
    [v.pool_used_cents <= v.pool_budget_cents, "pool overspend: zero-loss violation"],
    [v.pool_remaining_cents === v.pool_budget_cents - v.pool_used_cents, "pool remaining is derived"],
    [v.operating_costs_cents === v.fixed_costs_cents + v.other_costs_cents, "operating drift"],
    [v.net_cents === v.earned_revenue_cents - v.operating_costs_cents, "net drift"],
    [v.out_of_pocket_cents === Math.max(0, -v.net_cents), "out-of-pocket is derived"],
    [v.out_of_pocket_cents <= MONTHLY_CAP_CENTS, "out-of-pocket over $10/month cap"],
  ];
  for (const [ok, msg] of checks) if (!ok) throw new BizCore2Error(msg);
  if (b.revenue_data_missing && (weeks || v.gross_received_cents
      || v.earned_revenue_cents || v.pool_budget_cents || v.pool_used_cents))
    throw new BizCore2Error("missing revenue data fails closed at $0 pool");
  const w = exact(waitlistRaw, ["total_joined", "by_interest", "by_joined_day",
    "max_size", "identities_included", "outreach_authorized",
    "external_send_authorized"], "waitlist");
  for (const k of ["identities_included", "outreach_authorized",
    "external_send_authorized"]) falseFlag(w, k);
  const total = int("total_joined", w.total_joined);
  const byInterest = exact(w.by_interest, INTERESTS, "by_interest");
  let sum = 0;
  for (const k of INTERESTS) sum += int(k, byInterest[k]);
  if (sum !== total) throw new BizCore2Error("by_interest does not sum to total");
  if (!isRec(w.by_joined_day)) throw new BizCore2Error("by_joined_day must be a dict");
  let daySum = 0;
  for (const [day, count] of Object.entries(w.by_joined_day)) {
    if (!/^(0|[1-9][0-9]*)$/.test(day))
      throw new BizCore2Error("joined day keys must be day ints");
    daySum += int("joined day count", count, 1);
  }
  if (daySum !== total) throw new BizCore2Error("by_joined_day does not sum to total");
  if (w.max_size !== null && int("max_size", w.max_size, 1) < total)
    throw new BizCore2Error("waitlist total exceeds max_size");
  const rows: [string, string, string | number][] = [
    ["open_books", "sponsor_model", "flat_community_support_not_cpm"],
    ["open_books", "revenue_data_missing", String(b.revenue_data_missing)],
    ...BOOK_ROWS.map((k): [string, string, number] => ["open_books", k, v[k]]),
    ["waitlist", "total_joined", total],
    ...INTERESTS.map((k): [string, string, number] =>
      ["waitlist", `interest_${k}`, byInterest[k] as number]),
    ...Object.keys(w.by_joined_day).sort((a, c) => Number(a) - Number(c))
      .map((d): [string, string, number] =>
        ["waitlist", `joined_day_${d}`, (w.by_joined_day as Rec)[d] as number]),
    ["waitlist", "max_size", w.max_size === null ? "" : w.max_size as number],
  ];
  return "section,metric,value\n"
    + rows.map((r) => r.join(",")).join("\n") + "\n";
}
export function openBooksWaitlistReport(books: unknown, waitlist: unknown) {
  const csv = renderOpenBooksWaitlistCsv(books, waitlist);
  const rows = csv.trimEnd().split("\n").length - 1;
  const poolRemaining = (books as Rec).pool_remaining_cents as number;
  const totalJoined = (waitlist as Rec).total_joined as number;
  return { rows, open_books_rows: 25, waitlist_rows: rows - 25,
    pool_remaining_cents: poolRemaining, waitlist_total_joined: totalJoined,
    identities_included: false as const, outreach_authorized: false as const,
    spend_authorized: false as const, publish_authorized: false as const,
    external_send_authorized: false as const };
}
