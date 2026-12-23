// Pool allocation fairness (BIZ nordicnode0010@gmail.com). Selective
// TS port of exact paste busker-pool-allocation-20261223-v1.py
// (7,784 B, sha256 e2a201eb…) + tests (5,732 B, 8759014f…, 32
// checks). Inert, not wired: pool only from received money after
// ceil 20% clawback reserve and spent, missing data pool $0, per-user
// cap, demand/used ceilings, weighted max-min fair shares. Opt-in 3x
// is a DRAFT sizing weight from the same pool, never promised and
// never creates money. No duplicate pool.ts/active-free.ts (daily
// pool record / server-counted equal split).
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
export const OPT_IN_MULTIPLIER = 3;
const USER_KEYS = new Set(["user_ref", "opted_in", "demand_cents",
  "used_cents"]);
const FORBIDDEN = new Set(["user", "user_id", "username", "email",
  "phone", "full_name", "name", "address", "ip", "ip_address",
  "device_id", "repo", "repo_ref", "code", "source", "prompt",
  "trace", "session_id", "api_key", "token", "password", "secret",
  "cookie"]);
export class AllocationError extends Error {}
const cents = (n: string, v: unknown): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
    throw new AllocationError(`${n} non-negative integer cents`);
  return v;
};
export function availablePoolCents(
  receivedCents: number | null, alreadySpentCents = 0): number {
  if (receivedCents === null) return 0; // missing data: pool $0
  cents("received_cents", receivedCents);
  cents("already_spent_cents", alreadySpentCents);
  const reserve = Math.ceil(receivedCents * 20 / 100);
  return Math.max(0, receivedCents - reserve - alreadySpentCents);
}
export interface PoolUser {
  user_ref: string; opted_in?: boolean;
  demand_cents?: number | null; used_cents?: number;
}
function validateUsers(users: unknown) {
  if (!Array.isArray(users))
    throw new AllocationError("users must be a list");
  const seen = new Set<string>(), out = [];
  for (const row of users) {
    if (typeof row !== "object" || row === null || Array.isArray(row)
        || !Object.keys(row).length)
      throw new AllocationError("user row non-empty object");
    const r = row as Record<string, unknown>;
    const bad = Object.keys(r).filter((k) => FORBIDDEN.has(k.toLowerCase()));
    if (bad.length) throw new AllocationError(`forbidden keys ${bad}`);
    if (!Object.keys(r).every((k) => USER_KEYS.has(k))
        || !("user_ref" in r))
      throw new AllocationError("user keys subset, user_ref required");
    if (typeof r.user_ref !== "string" || !ID.test(r.user_ref))
      throw new AllocationError("user_ref opaque slug id");
    if (seen.has(r.user_ref))
      throw new AllocationError(`duplicate user_ref ${r.user_ref}`);
    seen.add(r.user_ref);
    const opted = r.opted_in ?? false;
    if (typeof opted !== "boolean")
      throw new AllocationError("opted_in must be bool");
    const demand = r.demand_cents == null ? null
      : cents("demand_cents", r.demand_cents);
    const used = cents("used_cents", r.used_cents ?? 0);
    out.push({ user_ref: r.user_ref, opted_in: opted,
      demand_cents: demand, used_cents: used });
  }
  return out;
}
// Exact rational water-filling (BigInt fractions, no float drift).
type Frac = { n: bigint; d: bigint };
const frac = (n: bigint, d = 1n): Frac => {
  if (d < 0n) { n = -n; d = -d; }
  let a = n < 0n ? -n : n, b = d;
  while (b) { [a, b] = [b, a % b]; }
  const g = a || 1n;
  return { n: n / g, d: d / g };
};
const add = (x: Frac, y: Frac) => frac(x.n * y.d + y.n * x.d, x.d * y.d);
const mulInt = (x: Frac, k: number) => frac(x.n * BigInt(k), x.d);
const cmp = (x: Frac, y: Frac) => {
  const l = x.n * y.d, r = y.n * x.d;
  return l < r ? -1 : l > r ? 1 : 0;
};
function waterFill(pool: number, ceilings: Map<string, number>,
    weights: Map<string, number>) {
  const exact = new Map([...ceilings.keys()].map((r) => [r, frac(0n)]));
  let remaining = frac(BigInt(pool));
  let active = [...ceilings].filter(([, c]) => c > 0).map(([r]) => r);
  while (remaining.n > 0n && active.length) {
    const weightSum = active.reduce((s, r) => s + weights.get(r)!, 0);
    let rise = frac(remaining.n, remaining.d * BigInt(weightSum));
    for (const r of active) {
      const head = frac(BigInt(ceilings.get(r)!) * exact.get(r)!.d
        - exact.get(r)!.n, exact.get(r)!.d * BigInt(weights.get(r)!));
      if (cmp(head, rise) < 0) rise = head;
    }
    for (const r of active)
      exact.set(r, add(exact.get(r)!, mulInt(rise, weights.get(r)!)));
    remaining = add(remaining, mulInt(rise, -weightSum));
    active = active.filter((r) =>
      cmp(exact.get(r)!, frac(BigInt(ceilings.get(r)!))) < 0);
  }
  return exact;
}
function toIntegerCents(exact: Map<string, Frac>,
    ceilings: Map<string, number>, pool: number) {
  const allocations = new Map([...exact].map(([r, f]) =>
    [r, Number(f.n / f.d)]));
  const ceilingSum = [...ceilings.values()].reduce((s, c) => s + c, 0);
  let leftover = Math.min(pool, ceilingSum)
    - [...allocations.values()].reduce((s, c) => s + c, 0);
  const order = [...exact.keys()].sort((a, b) => {
    const fa = frac(exact.get(a)!.n % exact.get(a)!.d, exact.get(a)!.d);
    const fb = frac(exact.get(b)!.n % exact.get(b)!.d, exact.get(b)!.d);
    return cmp(fb, fa) || (a < b ? -1 : a > b ? 1 : 0);
  });
  for (const ref of order) {
    if (leftover <= 0) break;
    if (allocations.get(ref)! < ceilings.get(ref)!) {
      allocations.set(ref, allocations.get(ref)! + 1);
      leftover -= 1;
    }
  }
  return allocations;
}
export function allocatePool(receivedCents: number | null, users: unknown,
    perUserCapCents: number, alreadySpentCents = 0) {
  cents("per_user_cap_cents", perUserCapCents);
  const rows = validateUsers(users);
  const pool = availablePoolCents(receivedCents, alreadySpentCents);
  const ceilings = new Map<string, number>(),
    weights = new Map<string, number>();
  for (const r of rows) {
    const mult = r.opted_in ? OPT_IN_MULTIPLIER : 1;
    let capLeft = Math.max(0, perUserCapCents * mult - r.used_cents);
    if (r.demand_cents !== null) capLeft = Math.min(capLeft, r.demand_cents);
    ceilings.set(r.user_ref, capLeft);
    weights.set(r.user_ref, mult);
  }
  const alloc = toIntegerCents(waterFill(pool, ceilings, weights),
    ceilings, pool);
  const allocations = Object.fromEntries(alloc);
  const total = [...alloc.values()].reduce((s, c) => s + c, 0);
  return {
    pool_cents: pool, allocations, total_allocated_cents: total,
    unallocated_cents: pool - total, users: rows.length,
    opted_in_users: rows.filter((r) => r.opted_in).length,
    per_user_cap_cents: perUserCapCents,
    opt_in_cap_cents: perUserCapCents * OPT_IN_MULTIPLIER,
    received_only: true, debt_created: false,
  };
}
export type PoolAllocation = ReturnType<typeof allocatePool>;
export function poolAggregateReport(result: PoolAllocation) {
  if (typeof result !== "object" || result === null
      || !("allocations" in result))
    throw new AllocationError("result must be an allocation dict");
  const values = Object.values(result.allocations).sort((a, b) => a - b);
  return {
    pool_cents: result.pool_cents,
    total_allocated_cents: result.total_allocated_cents,
    unallocated_cents: result.unallocated_cents,
    users: result.users, opted_in_users: result.opted_in_users,
    users_funded: values.filter((v) => v > 0).length,
    min_allocation_cents: values[0] ?? 0,
    max_allocation_cents: values[values.length - 1] ?? 0,
    per_user_cap_cents: result.per_user_cap_cents,
    opt_in_cap_cents: result.opt_in_cap_cents,
    identities_included: false, debt_created: false,
  };
}
