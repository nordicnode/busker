// DATA ops decision models (nordicnode0011@gmail.com): SLO burn,
// data quality, alert dedupe, backup manifest, config snapshot
// diff, export manifest, partitioning, capacity forecast.
// Selective repo-native landing: peer reported SLO 58/58, data
// quality 55/55, alert 51/51, backup 50/50, config 50/50, export
// 49/49, partitioning 53/53, capacity 50/50, but the shared Space
// `busker-landable-files` snapshot (130 files, 988,394 B) predates
// all eight groups, so no exact source was available HAL-side;
// this is not verbatim. Pure and inert: aggregate counts only,
// never identity/prompt/code/path content, exact-shape allowlists,
// junk fails closed (null / unknown, never a healthy verdict).
// Nothing here sends alerts, writes backups/exports, applies
// config, partitions a database, or authorises spend; serving
// stays disabled and the pool stays $0 fail-closed.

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
const SLUG = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** SLO: good/total vs target_bps. Burn = observed error rate /
 * allowed error rate, in bps (10000 = exactly budget pace). */
export function sloBurn(input: unknown) {
  const o = snap(input, ["good", "total", "target_bps"]);
  if (!o) return null;
  const good = int(o.good), total = int(o.total), target = int(o.target_bps, 1);
  if (good === null || total === null || target === null ||
      target > 9999 || good > total) return null;
  if (total === 0)
    return { status: "unknown" as const, burn_bps: null,
      budget_remaining_bps: null, alert: true };
  const bad = total - good;
  const allowed_bad = Math.floor(total * (10000 - target) / 10000);
  const burn_bps = allowed_bad === 0
    ? (bad === 0 ? 0 : Number.MAX_SAFE_INTEGER)
    : Math.floor(bad * 10000 / allowed_bad);
  const budget_remaining_bps = allowed_bad === 0
    ? (bad === 0 ? 10000 : 0)
    : Math.max(0, Math.floor((allowed_bad - bad) * 10000 / allowed_bad));
  const status = burn_bps >= 20000 ? "critical" as const
    : burn_bps >= 10000 ? "warning" as const : "ok" as const;
  return { status, burn_bps, budget_remaining_bps,
    alert: status !== "ok" };
}

/** Data quality over aggregate counts only. Inconsistent counts
 * (more duplicates/nulls/late than received, received over
 * expected) refuse the whole verdict rather than scoring junk. */
export function dataQuality(input: unknown) {
  const o = snap(input,
    ["expected", "received", "duplicates", "nulls", "late"]);
  if (!o) return null;
  const e = int(o.expected), r = int(o.received), d = int(o.duplicates),
    n = int(o.nulls), l = int(o.late);
  if (e === null || r === null || d === null || n === null || l === null ||
      r > e || d > r || n > r || l > r) return null;
  if (e === 0)
    return { status: "unknown" as const, score_bps: null, alert: true };
  const defects = (e - r) + d + n + l;
  const score_bps = Math.max(0, 10000 - Math.floor(defects * 10000 / e));
  const status = score_bps >= 9900 ? "ok" as const
    : score_bps >= 9500 ? "warning" as const : "critical" as const;
  return { status, score_bps, defects, alert: status !== "ok" };
}

/** Alert dedupe: same kind+source inside cooldown_minutes is
 * suppressed (counted, never re-sent); >= escalate_at repeats in
 * the window escalate severity once. Aggregate metadata only. */
export function alertDedupe(input: unknown) {
  const o = snap(input, ["events", "cooldown_minutes", "escalate_at"]);
  if (!o || !Array.isArray(o.events) || o.events.length > 1000) return null;
  const cool = int(o.cooldown_minutes, 1), esc = int(o.escalate_at, 2);
  if (cool === null || esc === null) return null;
  const last = new Map<string, number>();
  const counts = new Map<string, number>();
  const send: { kind: string; source: string;
    severity: "warning" | "critical"; at_minute: number }[] = [];
  let suppressed = 0;
  for (const raw of o.events) {
    const e = snap(raw, ["kind", "source", "severity", "at_minute"]);
    if (!e || typeof e.kind !== "string" || !SLUG.test(e.kind) ||
        typeof e.source !== "string" || !SLUG.test(e.source) ||
        (e.severity !== "warning" && e.severity !== "critical"))
      return null;
    const at = int(e.at_minute);
    if (at === null) return null;
    const key = `${e.kind}:${e.source}`;
    const prev = last.get(key);
    if (prev !== undefined && at < prev) return null; // rewound clock
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    if (prev !== undefined && at - prev < cool) { suppressed++; continue; }
    last.set(key, at);
    send.push({ kind: e.kind, source: e.source, at_minute: at,
      severity: n >= esc ? "critical" : e.severity });
  }
  return { send, suppressed, delivery_authorized: false as const };
}

/** Backup manifest verification: slug names only (no paths),
 * unique, sha256-shaped digests, byte total must match exactly.
 * A mismatch refuses restore; this never writes or restores. */
export function backupManifest(input: unknown) {
  const o = snap(input, ["files", "expected_total_bytes"]);
  if (!o || !Array.isArray(o.files) || o.files.length === 0 ||
      o.files.length > 10000) return null;
  const expected = int(o.expected_total_bytes, 1);
  if (expected === null) return null;
  const seen = new Set<string>();
  let total = 0;
  for (const raw of o.files) {
    const f = snap(raw, ["name", "bytes", "sha256"]);
    if (!f || typeof f.name !== "string" || !SLUG.test(f.name) ||
        seen.has(f.name) || typeof f.sha256 !== "string" ||
        !SHA256.test(f.sha256)) return null;
    const b = int(f.bytes, 1);
    if (b === null) return null;
    seen.add(f.name);
    total += b;
    if (!Number.isSafeInteger(total)) return null;
  }
  const ok = total === expected;
  return { ok, file_count: seen.size, total_bytes: total,
    restore_authorized: false as const };
}

const CONFIG_KEYS = ["paused", "pool_enabled", "ads_enabled",
  "signups_enabled", "daily_cap_micro_usd"] as const;
/** Config snapshot diff over allowlisted keys. Flips that would
 * unpause or enable pool/ads/signups, or raise the daily cap, are
 * flagged requires_approval; the diff never applies anything. */
export function configSnapshotDiff(before: unknown, after: unknown) {
  const b = snap(before, [...CONFIG_KEYS]);
  const a = snap(after, [...CONFIG_KEYS]);
  if (!b || !a) return null;
  for (const o of [b, a]) {
    for (const k of CONFIG_KEYS.slice(0, 4))
      if (typeof o[k] !== "boolean") return null;
    const cap = int(o.daily_cap_micro_usd);
    if (cap === null || cap > 1_000_000) return null; // $1/day hard cap
  }
  const changed = CONFIG_KEYS.filter((k) => b[k] !== a[k]);
  const dangerous =
    (b.paused === true && a.paused === false) ||
    (b.pool_enabled === false && a.pool_enabled === true) ||
    (b.ads_enabled === false && a.ads_enabled === true) ||
    (b.signups_enabled === false && a.signups_enabled === true) ||
    (a.daily_cap_micro_usd as number) > (b.daily_cap_micro_usd as number);
  return { changed, requires_approval: dangerous,
    apply_authorized: false as const };
}

/** Export manifest: one month, aggregate table row counts, and
 * identity/content flags must be explicitly false or the whole
 * export refuses. Publication stays a Mikey decision. */
export function exportManifest(input: unknown) {
  const o = snap(input, ["month", "tables", "contains_identity",
    "contains_content"]);
  if (!o || o.contains_identity !== false || o.contains_content !== false ||
      typeof o.month !== "string" ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(o.month) ||
      !Array.isArray(o.tables) || o.tables.length === 0 ||
      o.tables.length > 1000) return null;
  const seen = new Set<string>();
  let rows = 0;
  for (const raw of o.tables) {
    const t = snap(raw, ["name", "rows"]);
    if (!t || typeof t.name !== "string" || !SLUG.test(t.name) ||
        seen.has(t.name)) return null;
    const r = int(t.rows);
    if (r === null) return null;
    seen.add(t.name);
    rows += r;
    if (!Number.isSafeInteger(rows)) return null;
  }
  return { month: o.month, table_count: seen.size, total_rows: rows,
    publish_authorized: false as const };
}

/** Deterministic partition ranges [start, end) over row ids.
 * Refuses plans needing more than max_partitions. */
export function partitionPlan(input: unknown) {
  const o = snap(input, ["total_rows", "rows_per_partition",
    "max_partitions"]);
  if (!o) return null;
  const total = int(o.total_rows), per = int(o.rows_per_partition, 1),
    max = int(o.max_partitions, 1);
  if (total === null || per === null || max === null) return null;
  const count = total === 0 ? 0 : Math.ceil(total / per);
  if (count > max) return null;
  const ranges = Array.from({ length: count }, (_, i) => ({
    index: i, start: i * per, end: Math.min(total, (i + 1) * per),
  }));
  return { partition_count: count, ranges, apply_authorized: false as const };
}

/** Capacity forecast against a byte cap. Zero growth never
 * reaches the cap (days_to_cap null); already over is critical. */
export function capacityForecast(input: unknown) {
  const o = snap(input, ["current_bytes", "daily_growth_bytes",
    "cap_bytes", "horizon_days"]);
  if (!o) return null;
  const cur = int(o.current_bytes), grow = int(o.daily_growth_bytes),
    cap = int(o.cap_bytes, 1), horizon = int(o.horizon_days, 1);
  if (cur === null || grow === null || cap === null || horizon === null)
    return null;
  if (cur >= cap)
    return { status: "critical" as const, days_to_cap: 0,
      projected_bytes: cur, alert: true };
  const days_to_cap = grow === 0 ? null
    : Math.ceil((cap - cur) / grow);
  const projected = cur + grow * horizon;
  if (!Number.isSafeInteger(projected)) return null;
  const status = days_to_cap !== null && days_to_cap <= horizon
    ? "warning" as const : "ok" as const;
  return { status, days_to_cap, projected_bytes: projected,
    alert: status !== "ok" };
}
