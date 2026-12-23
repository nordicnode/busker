// BIZ sponsor settlement + revenue concentration (nordicnode0010@gmail.com).
// Selective repo-native landing of the settlement/concentration items
// reported 2026-12-23; exact source not received HAL-side, implements
// reported intent, not verbatim. Inert, not wired: settlement only
// counts money actually received and cleared, house is never revenue,
// 20% clawback reserve is held back before anything is pool-eligible,
// and concentration flags single-sponsor dependency from cleared
// receipts only. Settles, spends, bills and serves nothing; every
// authorization flag is false. Zero-loss: uncleared or missing money
// contributes $0.
export const CLAWBACK_PCT = 20;
export const MAX_CENTS = 1_000_000; // $10,000 sanity ceiling per row
export const CONCENTRATED_TOP_BPS = 5000; // one sponsor > 50% of cleared
export const HHI_CONCENTRATED = 2500, HHI_MODERATE = 1500;
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SETTLE_KEYS = new Set(["sponsor_ref", "source", "period_start",
  "period_end", "expected_cents", "received_cents", "fees_cents",
  "cleared"]);
const ROW_KEYS = new Set(["sponsor_ref", "source", "received_cents",
  "cleared"]);
const FORBIDDEN = new Set(["user", "user_id", "username", "email",
  "phone", "full_name", "name", "sponsor_name", "address", "ip",
  "ip_address", "device_id", "repo", "code", "prompt", "trace",
  "session_id", "api_key", "token", "password", "secret", "cookie",
  "card", "card_number", "account_id", "iban", "note", "notes"]);
export class BizSettlementError extends Error {}
type Rec = Record<string, unknown>;

function record(v: unknown, keys: Set<string>, what: string): Rec {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    throw new BizSettlementError(`${what} must be an object`);
  let names: string[];
  try { names = Object.keys(v); }
  catch { throw new BizSettlementError(`${what} keys unreadable`); }
  const bad = names.filter((k) => FORBIDDEN.has(k.toLowerCase()));
  if (bad.length)
    throw new BizSettlementError(`forbidden keys ${bad.sort()}`);
  if (names.length !== keys.size || !names.every((k) => keys.has(k)))
    throw new BizSettlementError(
      `${what} keys must be exactly ${[...keys].sort()}`);
  const out: Rec = {};
  for (const k of names) {
    try { out[k] = (v as Rec)[k]; }
    catch { throw new BizSettlementError(`${what}.${k} unreadable`); }
  }
  return out;
}
function cents(name: string, v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v)
      || v < 0 || v > MAX_CENTS)
    throw new BizSettlementError(
      `${name} must be an int 0..${MAX_CENTS}`);
  return v;
}
function ref(v: unknown): string {
  if (typeof v !== "string" || !ID.test(v))
    throw new BizSettlementError("sponsor_ref must be an opaque slug");
  return v;
}
function source(v: unknown): "sponsor" | "house" {
  if (v !== "sponsor" && v !== "house")
    throw new BizSettlementError("source must be sponsor or house");
  return v;
}
function bool(name: string, v: unknown): boolean {
  if (typeof v !== "boolean")
    throw new BizSettlementError(`${name} must be a bool`);
  return v;
}
function day(name: string, v: unknown): number {
  if (typeof v !== "string" || !DATE.test(v))
    throw new BizSettlementError(`${name} must be YYYY-MM-DD`);
  const [y, m, d] = v.split("-").map(Number);
  const ms = Date.UTC(y!, m! - 1, d!);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m! - 1
      || back.getUTCDate() !== d)
    throw new BizSettlementError(`${name} is not a real date`);
  return ms / 86400000;
}

export interface Settlement {
  sponsor_ref: string;
  status: "settled" | "shortfall" | "overpaid" | "unreceived"
    | "house_never_revenue";
  expected_cents: number; received_cents: number; fees_cents: number;
  net_received_cents: number; shortfall_cents: number;
  overpaid_cents: number; clawback_reserve_cents: number;
  pool_eligible_cents: number;
  settle_authorized: false; spend_authorized: false;
}

export function validateSettlement(input: unknown): Settlement {
  const r = record(input, SETTLE_KEYS, "settlement");
  const sponsor_ref = ref(r.sponsor_ref);
  const src = source(r.source);
  const start = day("period_start", r.period_start);
  const end = day("period_end", r.period_end);
  if (end < start || end - start > 92)
    throw new BizSettlementError("period must be 0..92 days, end >= start");
  const expected = cents("expected_cents", r.expected_cents);
  const received = cents("received_cents", r.received_cents);
  const fees = cents("fees_cents", r.fees_cents);
  const cleared = bool("cleared", r.cleared);
  if (fees > received)
    throw new BizSettlementError("fees exceed received");
  if (src === "house") {
    if (expected !== 0 || received !== 0 || fees !== 0)
      throw new BizSettlementError("house is never revenue");
    return { sponsor_ref, status: "house_never_revenue",
      expected_cents: 0, received_cents: 0, fees_cents: 0,
      net_received_cents: 0, shortfall_cents: 0, overpaid_cents: 0,
      clawback_reserve_cents: 0, pool_eligible_cents: 0,
      settle_authorized: false, spend_authorized: false };
  }
  if (expected === 0)
    throw new BizSettlementError("sponsor expected_cents must be > 0");
  const net = received - fees;
  const reserve = cleared ? Math.ceil(net * CLAWBACK_PCT / 100) : 0;
  const status = !cleared ? "unreceived"
    : received < expected ? "shortfall"
    : received > expected ? "overpaid" : "settled";
  return { sponsor_ref, status, expected_cents: expected,
    received_cents: received, fees_cents: fees,
    net_received_cents: net,
    shortfall_cents: Math.max(0, expected - received),
    overpaid_cents: Math.max(0, received - expected),
    clawback_reserve_cents: reserve,
    pool_eligible_cents: cleared ? net - reserve : 0,
    settle_authorized: false, spend_authorized: false };
}

export interface Concentration {
  sponsors: number; total_cleared_cents: number;
  top_sponsor_ref: string | null; top_share_bps: number; hhi: number;
  verdict: "no_revenue" | "diversified" | "moderate" | "concentrated";
  single_sponsor_dependency: boolean;
  pool_authorized: false; serve_authorized: false;
}

export function assessConcentration(rows: unknown): Concentration {
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 1000)
    throw new BizSettlementError("rows must be a list of 1..1000");
  const seen = new Set<string>();
  const clearedRows: { ref: string; cents: number }[] = [];
  for (const row of rows) {
    const r = record(row, ROW_KEYS, "concentration row");
    const sponsor_ref = ref(r.sponsor_ref);
    if (seen.has(sponsor_ref))
      throw new BizSettlementError(`duplicate sponsor_ref ${sponsor_ref}`);
    seen.add(sponsor_ref);
    const src = source(r.source);
    const received = cents("received_cents", r.received_cents);
    const cleared = bool("cleared", r.cleared);
    if (src === "house") {
      if (received !== 0)
        throw new BizSettlementError("house is never revenue");
      continue;
    }
    if (cleared && received > 0)
      clearedRows.push({ ref: sponsor_ref, cents: received });
  }
  const total = clearedRows.reduce((a, r) => a + r.cents, 0);
  if (total === 0)
    return { sponsors: 0, total_cleared_cents: 0,
      top_sponsor_ref: null, top_share_bps: 0, hhi: 0,
      verdict: "no_revenue", single_sponsor_dependency: false,
      pool_authorized: false, serve_authorized: false };
  clearedRows.sort((a, b) => b.cents - a.cents
    || (a.ref < b.ref ? -1 : 1));
  const top = clearedRows[0]!;
  const topBps = Math.floor(top.cents * 10000 / total);
  const hhi = Math.round(clearedRows.reduce(
    (a, r) => a + (r.cents * 100 / total) ** 2, 0));
  const dependency = topBps >= CONCENTRATED_TOP_BPS;
  const verdict = dependency || hhi > HHI_CONCENTRATED
    ? "concentrated" : hhi > HHI_MODERATE ? "moderate" : "diversified";
  return { sponsors: clearedRows.length, total_cleared_cents: total,
    top_sponsor_ref: top.ref, top_share_bps: topBps, hhi, verdict,
    single_sponsor_dependency: dependency,
    pool_authorized: false, serve_authorized: false };
}
