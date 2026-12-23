// Pool daily allocation snapshot validator (BIZ nordicnode0010@gmail.com).
// Selective TS port of exact paste
// busker-pool-daily-snapshot-20261223-v1.py (11,654 B, sha256
// b6337b9a…) + tests (8,012 B, f7cc0e6f…, 44 passed). Inert, not
// wired: pool only from received money after ceil 20% reserve minus
// spent, missing data $0, claimed totals must match derived exactly,
// per-user cap (opt-in 3x draft), rollover subset aged 1..7 expiring
// at day 7, series chains consecutive days. Allocates/spends nothing.
export const CLAWBACK_PCT = 20, MAX_ROLLOVER_DAYS = 7;
export const OPT_IN_MULTIPLIER = 3; // draft: opt-in cap 3x
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SNAP_KEYS = new Set(["date", "received_cents",
  "already_spent_cents", "rollover_in_cents", "rollover_age_days",
  "per_user_cap_cents", "daily_pool_cents", "rollover_out_cents",
  "expired_cents", "allocations"]);
const ROW_KEYS = new Set(["user_ref", "opted_in", "allocated_cents",
  "used_cents"]);
const FORBIDDEN = new Set(["user", "user_id", "username", "email",
  "phone", "full_name", "name", "address", "ip", "ip_address",
  "device_id", "repo", "repo_ref", "code", "source", "prompt",
  "trace", "session_id", "api_key", "token", "password", "secret",
  "cookie", "card", "card_number", "account_id", "note", "notes"]);
export class SnapshotError extends Error {}
type Rec = Record<string, unknown>;
const int = (n: string, v: unknown, lo = 0): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo)
    throw new SnapshotError(`${n} must be an int >= ${lo}`);
  return v;
};
function checkDate(v: unknown): number {
  if (typeof v !== "string" || !DATE.test(v))
    throw new SnapshotError("date must be YYYY-MM-DD");
  const [y, m, d] = v.split("-").map(Number);
  const ms = Date.UTC(y!, m! - 1, d!);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m! - 1
      || back.getUTCDate() !== d)
    throw new SnapshotError("date is not a real date");
  return ms / 86400000;
}
export function derivedPoolCents(received: unknown, spent: unknown): number {
  if (received === null) return 0;
  int("received_cents", received);
  int("already_spent_cents", spent);
  const reserve = Math.ceil((received as number) * CLAWBACK_PCT / 100);
  return Math.max(0, (received as number) - reserve - (spent as number));
}
function allocations(rows: unknown, capCents: number) {
  if (!Array.isArray(rows))
    throw new SnapshotError("allocations must be a list");
  const seen = new Set<string>();
  let totalAlloc = 0, totalUsed = 0;
  for (const row of rows) {
    if (typeof row !== "object" || row === null || Array.isArray(row)
        || !Object.keys(row).length)
      throw new SnapshotError("allocation row must be a dict");
    const r = row as Rec;
    const bad = Object.keys(r).filter((k) => FORBIDDEN.has(k.toLowerCase()));
    if (bad.length) throw new SnapshotError(`forbidden keys ${bad}`);
    if (Object.keys(r).length !== ROW_KEYS.size
        || !Object.keys(r).every((k) => ROW_KEYS.has(k)))
      throw new SnapshotError(`row keys must be exactly ${[...ROW_KEYS].sort()}`);
    if (typeof r.user_ref !== "string" || !ID.test(r.user_ref))
      throw new SnapshotError("user_ref must be an opaque slug id");
    if (seen.has(r.user_ref))
      throw new SnapshotError(`duplicate user_ref ${r.user_ref}`);
    seen.add(r.user_ref);
    if (typeof r.opted_in !== "boolean")
      throw new SnapshotError("opted_in must be a bool");
    const allocated = int("allocated_cents", r.allocated_cents);
    const used = int("used_cents", r.used_cents);
    const cap = capCents * (r.opted_in ? OPT_IN_MULTIPLIER : 1);
    if (allocated > cap)
      throw new SnapshotError("allocation exceeds per-user daily cap");
    if (used > allocated)
      throw new SnapshotError("used exceeds allocated for a user");
    totalAlloc += allocated; totalUsed += used;
  }
  return { users: rows.length, totalAlloc, totalUsed };
}
export function validateSnapshot(raw: unknown) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)
      || !Object.keys(raw).length)
    throw new SnapshotError("snapshot must be a non-empty dict");
  const r = raw as Rec;
  const bad = Object.keys(r).filter((k) => FORBIDDEN.has(k.toLowerCase()));
  if (bad.length) throw new SnapshotError(`forbidden keys ${bad}`);
  if (Object.keys(r).length !== SNAP_KEYS.size
      || !Object.keys(r).every((k) => SNAP_KEYS.has(k)))
    throw new SnapshotError("snapshot keys must be exact");
  const day = checkDate(r.date);
  const missing = r.received_cents === null;
  const spent = int("already_spent_cents", r.already_spent_cents);
  const rolloverIn = int("rollover_in_cents", r.rollover_in_cents);
  const age = int("rollover_age_days", r.rollover_age_days);
  const cap = int("per_user_cap_cents", r.per_user_cap_cents);
  const claimedPool = int("daily_pool_cents", r.daily_pool_cents);
  const claimedOut = int("rollover_out_cents", r.rollover_out_cents);
  const claimedExpired = int("expired_cents", r.expired_cents);
  const pool = derivedPoolCents(r.received_cents, spent);
  if (missing && (rolloverIn || claimedPool))
    throw new SnapshotError(
      "missing received data: pool and rollover fail closed");
  if (age > MAX_ROLLOVER_DAYS)
    throw new SnapshotError("rollover older than 7 days must expire");
  if (rolloverIn && age === 0)
    throw new SnapshotError("positive rollover needs an age 1..7");
  if (!rolloverIn && age)
    throw new SnapshotError("rollover age without rollover cents");
  if (rolloverIn > pool)
    throw new SnapshotError("rollover exceeds daily pool (double-counted?)");
  const { users, totalAlloc, totalUsed } =
    allocations(r.allocations, cap);
  if (totalAlloc > pool)
    throw new SnapshotError("allocations exceed daily pool (zero-loss)");
  const unusedRollover = Math.max(0, rolloverIn - totalUsed);
  const expired = age === MAX_ROLLOVER_DAYS ? unusedRollover : 0;
  const rolloverOut = pool - totalUsed - expired;
  if (claimedPool !== pool)
    throw new SnapshotError("claimed daily pool does not match derived");
  if (claimedExpired !== expired)
    throw new SnapshotError("claimed expired does not match derived");
  if (claimedOut !== rolloverOut)
    throw new SnapshotError("claimed rollover out does not match derived");
  const outAge = rolloverOut === 0 ? 0
    : unusedRollover && age < MAX_ROLLOVER_DAYS ? age + 1 : 1;
  return { date: r.date as string, _day: day,
    received_cents: r.received_cents as number | null,
    received_data_missing: missing, already_spent_cents: spent,
    daily_pool_cents: pool, rollover_in_cents: rolloverIn,
    rollover_age_days: age, per_user_cap_cents: cap, users,
    allocated_cents: totalAlloc, used_cents: totalUsed,
    expired_cents: expired, rollover_out_cents: rolloverOut,
    rollover_out_age_days: outAge, identities_included: false,
    spend_authorized: false };
}
export function validateSeries(snapshots: unknown) {
  if (!Array.isArray(snapshots))
    throw new SnapshotError("snapshots must be a list");
  const days = snapshots.map(validateSnapshot);
  for (let i = 1; i < days.length; i++) {
    const prev = days[i - 1]!, cur = days[i]!;
    if (cur._day !== prev._day + 1)
      throw new SnapshotError("snapshot dates must be consecutive");
    if (cur.rollover_in_cents !== prev.rollover_out_cents)
      throw new SnapshotError("rollover chain broken between days");
    if (cur.rollover_age_days !== prev.rollover_out_age_days)
      throw new SnapshotError("rollover age chain broken");
    if (prev.received_cents !== null && cur.received_cents !== null
        && cur.received_cents < prev.received_cents)
      throw new SnapshotError("cumulative received decreased");
    const accounted = prev.already_spent_cents + prev.used_cents
      + prev.expired_cents;
    if (cur.already_spent_cents < accounted)
      throw new SnapshotError(
        "already_spent does not account for prior used plus expired cents");
  }
  return days;
}
export function aggregateReport(snapshots: unknown) {
  const days = validateSeries(snapshots);
  return { days: days.length,
    received_data_missing_days:
      days.filter((d) => d.received_data_missing).length,
    allocated_cents_total: days.reduce((n, d) => n + d.allocated_cents, 0),
    used_cents_total: days.reduce((n, d) => n + d.used_cents, 0),
    expired_cents_total: days.reduce((n, d) => n + d.expired_cents, 0),
    final_rollover_out_cents: days.length
      ? days.at(-1)!.rollover_out_cents : 0,
    max_rollover_days: MAX_ROLLOVER_DAYS,
    identities_included: false, spend_authorized: false };
}
