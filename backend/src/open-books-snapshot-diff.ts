// OpenBooks daily snapshot diff (BIZ nordicnode0010@gmail.com).
// Selective TS port of exact paste
// busker-openbooks-snapshot-diff-20261223-v1.py (8,001 B, sha256
// 26822759…) + tests (6,794 B, 9c294018…, 38 checks). Inert,
// report-only, authorises no spend/publication: aggregate exact-shape
// snapshots only, derived balance never stored, zero-loss balance
// never negative, month net within $10 cap, cumulative totals
// append-only, head_hash moves exactly with entries. No duplicate
// open-books ledger/csv/generator.
export const MONTHLY_CAP_CENTS = 1000;
export const GENESIS_HASH = "0".repeat(64);
const CUMULATIVE = ["entries", "revenue_cents", "cost_cents",
  "pool_allocation_cents", "pool_spend_cents", "reserve_cents"] as const;
type CumulativeKey = typeof CUMULATIVE[number];
const SNAPSHOT_KEYS = new Set<string>(["date", "month_net_cents",
  "head_hash", ...CUMULATIVE]);
// Snapshot format v2 (2026-12-23, ADR-0009 follow-up): adds
// cumulative pool_spend_estimated_cents, the worst-case part of
// pool_spend_cents (which still includes it). A v1 snapshot (exact
// v1 keys) is still read; its estimate is unknown (null), never 0.
export const SNAPSHOT_FORMAT_VERSION = 2;
const ESTIMATED_KEY = "pool_spend_estimated_cents";
const SNAPSHOT_KEYS_V2 = new Set<string>([...SNAPSHOT_KEYS, ESTIMATED_KEY]);
const HASH = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export class SnapshotError extends Error {}
const checkInt = (n: string, v: unknown, lo = 0): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo)
    throw new SnapshotError(`${n} integer >= ${lo}`);
  return v;
};
export interface OpenBooksSnapshot {
  date: string; entries: number; revenue_cents: number;
  cost_cents: number; pool_allocation_cents: number;
  pool_spend_cents: number; reserve_cents: number;
  month_net_cents: number; head_hash: string;
  /** v2 only: worst-case part of pool_spend_cents. */
  pool_spend_estimated_cents?: number;
}
function parseDay(date: string, label: string): number {
  const [y = 0, m = 0, d = 0] = date.split("-").map(Number);
  const ms = Date.UTC(y, m - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1
      || back.getUTCDate() !== d)
    throw new SnapshotError(`${label} date is not a real date`);
  return ms / 86400000;
}
export function validateSnapshot(snap: unknown, label = "snapshot") {
  if (typeof snap !== "object" || snap === null || Array.isArray(snap))
    throw new SnapshotError(`${label} must be an object`);
  const s = snap as Record<string, unknown>;
  const keys = Object.keys(s);
  const version = keys.includes(ESTIMATED_KEY) ? 2 : 1;
  const expected = version === 2 ? SNAPSHOT_KEYS_V2 : SNAPSHOT_KEYS;
  if (keys.length !== expected.size
      || !keys.every((k) => expected.has(k))) {
    const extra = keys.filter((k) => !expected.has(k)).sort();
    const missing = [...expected].filter((k) => !(k in s)).sort();
    throw new SnapshotError(
      `${label} keys exact; extra=${extra} missing=${missing}`);
  }
  if (typeof s.date !== "string" || !DATE.test(s.date))
    throw new SnapshotError(`${label} date must be YYYY-MM-DD`);
  const day = parseDay(s.date, label);
  const out = { date: s.date, _day: day } as
    OpenBooksSnapshot & {
      _day: number; pool_balance_cents: number;
      format_version: 1 | 2; estimated_cents: number | null;
    };
  for (const key of CUMULATIVE)
    out[key] = checkInt(`${label} ${key}`, s[key]);
  out.format_version = version;
  out.estimated_cents = null;
  if (version === 2) {
    const est = checkInt(`${label} ${ESTIMATED_KEY}`, s[ESTIMATED_KEY]);
    if (est > out.pool_spend_cents)
      throw new SnapshotError(
        `${label}: estimated pool spend exceeds total pool spend`);
    out.pool_spend_estimated_cents = est;
    out.estimated_cents = est;
  }
  out.month_net_cents = checkInt(`${label} month_net_cents`,
    s.month_net_cents, -MONTHLY_CAP_CENTS);
  if (typeof s.head_hash !== "string" || !HASH.test(s.head_hash))
    throw new SnapshotError(`${label} head_hash must be 64 hex chars`);
  out.head_hash = s.head_hash;
  if (out.entries === 0 && out.head_hash !== GENESIS_HASH)
    throw new SnapshotError(`${label}: no entries but non-genesis head`);
  if (out.entries > 0 && out.head_hash === GENESIS_HASH)
    throw new SnapshotError(`${label}: entries but genesis head`);
  if (out.pool_spend_cents > out.pool_allocation_cents)
    throw new SnapshotError(
      `${label}: pool spend exceeds pool allocation (zero-loss)`);
  const balance = out.revenue_cents - out.cost_cents
    - out.reserve_cents - out.pool_spend_cents;
  if (balance < 0)
    throw new SnapshotError(`${label}: pool balance negative `
      + `(${balance}); spend only from revenue actually received`);
  out.pool_balance_cents = balance;
  return out;
}
export function diffSnapshots(before: unknown, after: unknown) {
  const b = validateSnapshot(before, "before");
  const a = validateSnapshot(after, "after");
  if (a._day < b._day)
    throw new SnapshotError("after date is before before date");
  const deltas = Object.fromEntries(CUMULATIVE.map((k) =>
    [k, a[k] - b[k]])) as Record<CumulativeKey, number>;
  if (a.format_version < b.format_version)
    throw new SnapshotError(
      "after snapshot is an older format than before: downgrade refused");
  // Estimated delta only when both sides carry it (v2 -> v2).
  const estimatedDelta = a.estimated_cents !== null && b.estimated_cents !== null
    ? a.estimated_cents - b.estimated_cents : null;
  if (a._day === b._day
      && (Object.values(deltas).some(Boolean)
        || (estimatedDelta !== null && estimatedDelta !== 0)
        || a.head_hash !== b.head_hash
        || a.month_net_cents !== b.month_net_cents))
    throw new SnapshotError(
      "same date, different totals: conflicting snapshots");
  if (estimatedDelta !== null && estimatedDelta < 0)
    throw new SnapshotError("cumulative totals decreased "
      + `${ESTIMATED_KEY}: append-only history rewritten, diff refused`);
  if (estimatedDelta !== null && estimatedDelta > deltas.pool_spend_cents)
    throw new SnapshotError(
      "estimated pool spend grew more than total pool spend");
  const decreased = CUMULATIVE.filter((k) => deltas[k] < 0);
  if (decreased.length)
    throw new SnapshotError(`cumulative totals decreased ${decreased}: `
      + "append-only history rewritten, diff refused");
  if (deltas.entries === 0 && a.head_hash !== b.head_hash)
    throw new SnapshotError("head_hash moved with no new entries");
  if (deltas.entries > 0 && a.head_hash === b.head_hash)
    throw new SnapshotError("new entries but head_hash unchanged");
  const windowAvailable = b.pool_balance_cents + deltas.revenue_cents
    - deltas.cost_cents - deltas.reserve_cents;
  if (deltas.pool_spend_cents > windowAvailable)
    throw new SnapshotError(
      "window pool spend exceeds received funds (zero-loss)");
  const gapDays = a._day - b._day;
  return {
    from_date: b.date, to_date: a.date, gap_days: gapDays,
    consecutive: gapDays === 1,
    no_change: gapDays > 0 && !Object.values(deltas).some(Boolean),
    deltas,
    /** v2: growth of the estimated (worst-case) part of pool spend;
     * null when either side is a v1 snapshot (unknown, never 0). */
    pool_spend_estimated_delta_cents: estimatedDelta,
    format_versions: [b.format_version, a.format_version] as [number, number],
    month_net_delta_cents: a.date.slice(0, 7) === b.date.slice(0, 7)
      ? a.month_net_cents - b.month_net_cents : null,
    pool_balance_before_cents: b.pool_balance_cents,
    pool_balance_after_cents: a.pool_balance_cents,
    pool_balance_delta_cents: a.pool_balance_cents - b.pool_balance_cents,
    head_hash_before: b.head_hash, head_hash_after: a.head_hash,
    identities_included: false, spend_authorized: false,
  };
}
export type SnapshotDiff = ReturnType<typeof diffSnapshots>;
export function diffSeries(snapshots: unknown): SnapshotDiff[] {
  if (!Array.isArray(snapshots))
    throw new SnapshotError("snapshots must be a list");
  return snapshots.slice(1).map((s, i) => diffSnapshots(snapshots[i], s));
}
export function renderSnapshotDiff(diff: SnapshotDiff): string {
  const d = diff.deltas;
  return [
    `OpenBooks snapshot diff ${diff.from_date} -> ${diff.to_date} `
      + `(${diff.gap_days} day(s)${diff.consecutive ? "" : ", GAP"})`,
    `Entries +${d.entries}, revenue +${d.revenue_cents}c, `
      + `costs +${d.cost_cents}c, reserve +${d.reserve_cents}c`,
    `Pool allocated +${d.pool_allocation_cents}c, pool spend `
      + `+${d.pool_spend_cents}c (estimated `
      + `${diff.pool_spend_estimated_delta_cents === null ? "unknown"
        : `+${diff.pool_spend_estimated_delta_cents}c`}), balance `
      + `${diff.pool_balance_before_cents}c -> `
      + `${diff.pool_balance_after_cents}c`,
    diff.no_change ? "No change." : "Changed.",
    "Aggregate only: no user identities or user code included.",
  ].join("\n") + "\n";
}
