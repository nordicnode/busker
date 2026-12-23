// Monthly $10 cap guard (BIZ nordicnode0010@gmail.com). Selective
// TS port of exact paste busker-monthly-cap-guard-20261223-v1.py
// (8,229 B, sha256 61ed250f…) + tests (5,427 B, 09d66403…, 31
// passed). Inert decision only: net out-of-pocket (fixed+variable
// minus revenue actually received) <= 1000c/month, unknown/missing
// fails closed, auto-recharge/overage flags reject whole plan, no
// partial charge. Complements prepaid.ts (provider topup caps).
export class CapError extends Error {}
export const CAP_CENTS = 1000;
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const ITEM_KEYS = new Set(["item_id", "kind", "monthly_cents"]);
const KINDS = ["fixed", "variable"] as const;
const FORBIDDEN_FLAGS = ["auto_recharge", "overage_billing",
  "metered_overage", "auto_renew_paid"] as const;
const FORBIDDEN_KEYS = new Set(["user", "user_id", "username", "email",
  "phone", "full_name", "name", "address", "ip", "repo", "code",
  "prompt", "card", "card_number", "account_id", "api_key", "token",
  "password"]);
export interface CostItem { item_id: string;
  kind: typeof KINDS[number]; monthly_cents: number }
const rec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
function cents(n: string, v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
    throw new CapError(`${n} must be non-negative integer cents`);
  return v;
}
function month(v: unknown): string {
  if (typeof v !== "string" || !MONTH.test(v))
    throw new CapError("month must be YYYY-MM");
  return v;
}
export function validateItems(items: unknown): CostItem[] {
  if (!Array.isArray(items)) throw new CapError("items must be a list");
  const seen = new Set<string>(); const out: CostItem[] = [];
  for (const row of items) {
    if (!rec(row) || !Object.keys(row).length)
      throw new CapError("cost item must be a non-empty dict");
    const bad = Object.keys(row)
      .filter((k) => FORBIDDEN_KEYS.has(k.toLowerCase()));
    if (bad.length) throw new CapError(`forbidden keys: ${bad.sort()}`);
    for (const flag of FORBIDDEN_FLAGS)
      if (row[flag]) throw new CapError(`${flag} must be off`);
    const keys = Object.keys(row)
      .filter((k) => !(FORBIDDEN_FLAGS as readonly string[]).includes(k));
    if (keys.length !== ITEM_KEYS.size || keys.some((k) => !ITEM_KEYS.has(k)))
      throw new CapError("item keys must be exact");
    const itemId = row.item_id;
    if (typeof itemId !== "string" || !ID.test(itemId))
      throw new CapError("item_id must be an opaque slug id");
    if (seen.has(itemId)) throw new CapError(`duplicate item_id ${itemId}`);
    seen.add(itemId);
    if (!KINDS.includes(row.kind as typeof KINDS[number]))
      throw new CapError("bad kind");
    if (row.monthly_cents === null)
      throw new CapError(`${itemId}: unknown monthly cost fails closed`);
    out.push({ item_id: itemId, kind: row.kind as typeof KINDS[number],
      monthly_cents: cents("monthly_cents", row.monthly_cents) });
  }
  return out;
}
export function monthlyPosition(monthIn: string, items: unknown,
    receivedCents: number | null, spentVariableCents = 0) {
  const m = month(monthIn); const rows = validateItems(items);
  const received = receivedCents === null ? 0
    : cents("received_cents", receivedCents);
  cents("spent_variable_cents", spentVariableCents);
  const sum = (kind: string) => rows.filter((r) => r.kind === kind)
    .reduce((s, r) => s + r.monthly_cents, 0);
  const fixed = sum("fixed"), variable = sum("variable") + spentVariableCents;
  const total = fixed + variable, net = total - received;
  return { month: m, cap_cents: CAP_CENTS, fixed_cents: fixed,
    variable_cents: variable, total_costs_cents: total,
    received_cents: received, received_data_missing: receivedCents === null,
    net_out_of_pocket_cents: net, headroom_cents: CAP_CENTS - net,
    within_cap: net <= CAP_CENTS, auto_recharge: false,
    spend_authorized: false };
}
export function checkCharge(monthIn: string, items: unknown,
    receivedCents: number | null, proposedCents: number | null,
    spentVariableCents = 0) {
  if (proposedCents === null) return { allowed: false,
    reason: "unknown_amount_fail_closed", proposed_cents: null,
    headroom_cents: null, auto_recharge: false, spend_authorized: false };
  cents("proposed_cents", proposedCents);
  const pos = monthlyPosition(monthIn, items, receivedCents, spentVariableCents);
  const projected = pos.net_out_of_pocket_cents + proposedCents;
  const allowed = projected <= CAP_CENTS;
  return { allowed, reason: allowed ? "within_cap" : "would_breach_cap",
    month: pos.month, proposed_cents: proposedCents,
    projected_net_cents: projected, headroom_cents: CAP_CENTS - projected,
    headroom_before_cents: pos.headroom_cents,
    received_data_missing: pos.received_data_missing,
    auto_recharge: false, spend_authorized: false };
}
export function amortiseAnnualCents(annualCents: number): number {
  return Math.ceil(cents("annual_cents", annualCents) / 12);
}
export function monthOf(dayIso: string): string {
  const d = typeof dayIso === "string"
    ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayIso) : null;
  if (!d) throw new CapError("date must be ISO YYYY-MM-DD");
  const date = new Date(Date.UTC(+d[1]!, +d[2]! - 1, +d[3]!));
  if (date.getUTCFullYear() !== +d[1]! ||
      date.getUTCMonth() !== +d[2]! - 1 || date.getUTCDate() !== +d[3]!)
    throw new CapError("date must be ISO YYYY-MM-DD");
  return `${d[1]}-${d[2]}`;
}
type Position = ReturnType<typeof monthlyPosition>;
export function aggregateReport(positions: Position[]) {
  if (!Array.isArray(positions))
    throw new CapError("positions must be a list");
  const months = positions.map((p) => p.month);
  if (JSON.stringify(months) !== JSON.stringify([...new Set(months)].sort()))
    throw new CapError("months must be unique and chronological");
  return { months: positions.length, cap_cents: CAP_CENTS,
    months_within_cap: positions.filter((p) => p.within_cap).length,
    months_over_cap: positions.filter((p) => !p.within_cap).length,
    worst_net_cents: Math.max(0,
      ...positions.map((p) => p.net_out_of_pocket_cents)),
    total_received_cents: positions.reduce((s, p) => s + p.received_cents, 0),
    auto_recharge: false, identities_included: false,
    spend_authorized: false };
}
