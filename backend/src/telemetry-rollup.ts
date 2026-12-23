// Telemetry daily rollup + retention planner (no-content, DATA lane).
// Ported selectively from Space busker-landable-files
// telemetry-rollup (file sha256 2791b030…) — same contract, compact.
// Complements PR #20 analytics queue ingestion (aggregate counters);
// this is the detail-row end of life: daily aggregation with small
// cells suppressed at rollup time, then aggregate-first deletion.
//
// - Closed allowlist in/out: enumerated codes + band codes only.
//   Unknown fields (event_id, timestamps, identity/content) reject
//   the whole run with a reason code only, never the offending
//   key/value. Band codes counted as codes, never summed/midpointed.
// - Per-type shape: dimension meaningless for the type rejects.
// - Cell < k stored as marker (null count, no dimensions); exact
//   small count never reaches the aggregate table.
// - Params HAL-SET, no defaults; ceilings only tighten (detail
//   <=30d, aggregate <=13 months, k >=25), loosening is invalid.
// - Complete UTC days only: today skipped, future rejects.
// - Detail deletion only for attested-persisted days past retention.

export const EVENT_TYPES = [
  "cli_session_started", "cli_session_ended", "turn_completed",
  "turn_failed", "ad_impression", "ad_click", "pool_refusal_seen",
  "fallback_chosen", "byok_attested_summary",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const ROUTES = ["house_pool", "sponsor_pool", "promo_zero", "free_model", "byok"] as const;
export const FAILURE_REASONS = ["auth", "rate_limit", "provider_error", "network", "model_unavailable", "other"] as const;
export const AD_PLACEMENTS = ["footer", "idle", "status", "between_turns"] as const;
export const FALLBACKS = ["byok", "free_model", "wait", "none"] as const;
export const REFUSAL_REASONS = ["pool_empty", "pool_exhausted_today", "kill_switch", "rate_limited", "other"] as const;
export const CLI_VERSION_BANDS = ["pre_1_0", "1_x", "2_x", "3_x_plus", "unknown"] as const;
export const OS_CODES = ["linux", "macos", "windows", "other"] as const;
export const ARCH_CODES = ["x64", "arm64", "other"] as const;
export const COUNT_BANDS = ["0", "1_9", "10_99", "100_999", "1000_9999", "10000_plus"] as const;
export const TOKEN_BANDS = ["0", "1_99", "100_9999", "10000_999999", "1000000_plus"] as const;
export const DURATION_BANDS = ["lt_1s", "1s_10s", "10s_60s", "60s_300s", "300s_plus"] as const;

export const MAX_DETAIL_RETENTION_DAYS = 30;
export const MAX_AGGREGATE_RETENTION_MONTHS = 13;
export const MIN_SUPPRESSION_K = 25;
export const MAX_CLOCK_MS = 253402300799999;

export const DIMENSION_FIELDS = [
  "route", "failure_reason", "placement", "fallback", "refusal_reason",
  "cli_version_band", "os", "arch", "duration_band", "attempts_band",
  "succeeded_band", "failed_band", "input_tokens_band",
  "output_tokens_band", "house_ads_shown_band", "byok_configured",
] as const;
export type DimensionField = (typeof DIMENSION_FIELDS)[number];

const ENUM_FIELDS: Record<string, ReadonlySet<string>> = {
  route: new Set(ROUTES), failure_reason: new Set(FAILURE_REASONS),
  placement: new Set(AD_PLACEMENTS), fallback: new Set(FALLBACKS),
  refusal_reason: new Set(REFUSAL_REASONS),
  cli_version_band: new Set(CLI_VERSION_BANDS), os: new Set(OS_CODES),
  arch: new Set(ARCH_CODES), duration_band: new Set(DURATION_BANDS),
  attempts_band: new Set(COUNT_BANDS), succeeded_band: new Set(COUNT_BANDS),
  failed_band: new Set(COUNT_BANDS), input_tokens_band: new Set(TOKEN_BANDS),
  output_tokens_band: new Set(TOKEN_BANDS),
  house_ads_shown_band: new Set(COUNT_BANDS),
};
const TYPE_DIMENSIONS: Record<EventType, readonly DimensionField[]> = {
  cli_session_started: ["cli_version_band", "os", "arch"],
  cli_session_ended: ["cli_version_band", "duration_band"],
  turn_completed: ["route", "duration_band", "input_tokens_band", "output_tokens_band"],
  turn_failed: ["route", "failure_reason", "duration_band"],
  ad_impression: ["placement"], ad_click: ["placement"],
  pool_refusal_seen: ["refusal_reason"], fallback_chosen: ["fallback"],
  byok_attested_summary: ["cli_version_band", "byok_configured", "attempts_band",
    "succeeded_band", "failed_band", "input_tokens_band", "output_tokens_band"],
};
const OPTIONAL_DIMENSIONS: Partial<Record<EventType, DimensionField[]>> = {
  byok_attested_summary: ["house_ads_shown_band"],
};
const ROW_FIELDS: ReadonlySet<string> = new Set(["day", "event_type", ...DIMENSION_FIELDS]);

export interface RollupParams {
  detailRetentionDays: number;
  aggregateRetentionMonths: number;
  suppressionK: number;
}
export interface DetailRow {
  day: string; event_type: EventType;
  [field: string]: string | boolean | null;
}
export interface AggregateRow {
  day: string; event_type: EventType; dimension_key: string;
  suppressed: boolean; event_count: number | null;
  dimensions: Record<DimensionField, string | boolean | null>;
}
export type RollupReason = "params_unset" | "invalid_input" | "unknown_field" | "future_day";
export type RollupResult =
  | { ok: true; aggregates: AggregateRow[]; rolledThroughDay: string | null;
      skippedTodayRows: number; suppressedCells: number }
  | { ok: false; reason: RollupReason };

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
export function paramsValid(p: RollupParams): boolean {
  return !!p && typeof p === "object"
    && isInt(p.detailRetentionDays) && p.detailRetentionDays >= 0
    && p.detailRetentionDays <= MAX_DETAIL_RETENTION_DAYS
    && isInt(p.aggregateRetentionMonths) && p.aggregateRetentionMonths >= 0
    && p.aggregateRetentionMonths <= MAX_AGGREGATE_RETENTION_MONTHS
    && isInt(p.suppressionK) && p.suppressionK >= MIN_SUPPRESSION_K;
}
export function isValidDay(day: unknown): day is string {
  if (typeof day !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day); if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return false;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  return d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]!;
}
function dayToSerial(day: string): number {
  // Days since 0001-01-01 (serial 0), proleptic Gregorian.
  const y = Number(day.slice(0, 4)), mo = Number(day.slice(5, 7)), d = Number(day.slice(8, 10));
  const yy = y - 1;
  let serial = yy * 365 + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  for (let i = 0; i < mo - 1; i++) serial += monthDays[i]!;
  return serial + d - 1;
}
function serialToDay(serial: number): string {
  let y = Math.floor(serial / 365.2425) + 1;
  while (dayToSerial(`${String(y + 1).padStart(4, "0")}-01-01`) <= serial) y++;
  while (dayToSerial(`${String(y).padStart(4, "0")}-01-01`) > serial) y--;
  let rest = serial - dayToSerial(`${String(y).padStart(4, "0")}-01-01`);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let mo = 1;
  while (rest >= monthDays[mo - 1]!) { rest -= monthDays[mo - 1]!; mo++; }
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(rest + 1).padStart(2, "0")}`;
}
export function addDays(day: string, delta: number): string {
  return serialToDay(dayToSerial(day) + delta);
}
function subtractMonths(day: string, months: number): string {
  let y = Number(day.slice(0, 4)), mo = Number(day.slice(5, 7));
  const d = Number(day.slice(8, 10));
  mo -= months;
  while (mo <= 0) { mo += 12; y--; }
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const last = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]!;
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}
function todayUtc(nowMs: number): string | null {
  if (!isInt(nowMs) || nowMs < 0 || nowMs > MAX_CLOCK_MS) return null;
  return new Date(nowMs).toISOString().slice(0, 10);
}
function emptyDimensions(): Record<DimensionField, string | boolean | null> {
  const out = {} as Record<DimensionField, string | boolean | null>;
  for (const f of DIMENSION_FIELDS) out[f] = null;
  return out;
}

export function rollupDaily(
  rows: readonly DetailRow[], params: RollupParams, nowMs: number,
): RollupResult {
  try {
    if (!paramsValid(params)) return { ok: false, reason: "params_unset" };
    const today = todayUtc(nowMs);
    if (!today || !Array.isArray(rows)) return { ok: false, reason: "invalid_input" };
    // Snapshot each row once; validate closed shape + per-type dims.
    const cells = new Map<string, { row: AggregateRow; count: number }>();
    let skippedTodayRows = 0;
    let rolledThroughDay: string | null = null;
    for (const raw of rows) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "invalid_input" };
      for (const key of Reflect.ownKeys(raw)) {
        if (typeof key !== "string" || !ROW_FIELDS.has(key)) return { ok: false, reason: "unknown_field" };
      }
      const day = raw.day, type = raw.event_type;
      if (!isValidDay(day) || !(EVENT_TYPES as readonly string[]).includes(type as string)) {
        return { ok: false, reason: "invalid_input" };
      }
      const required = TYPE_DIMENSIONS[type as EventType];
      const optional = OPTIONAL_DIMENSIONS[type as EventType] ?? [];
      const dimensions = emptyDimensions();
      for (const field of DIMENSION_FIELDS) {
        const value = raw[field] ?? null;
        if (required.includes(field)) {
          if (field === "byok_configured") {
            if (typeof value !== "boolean") return { ok: false, reason: "invalid_input" };
          } else if (typeof value !== "string" || !ENUM_FIELDS[field]!.has(value)) {
            return { ok: false, reason: "invalid_input" };
          }
          dimensions[field] = value;
        } else if (optional.includes(field)) {
          if (value !== null && (typeof value !== "string" || !ENUM_FIELDS[field]!.has(value))) {
            return { ok: false, reason: "invalid_input" };
          }
          dimensions[field] = value;
        } else if (value !== null) {
          return { ok: false, reason: "invalid_input" };
        }
      }
      if (day > today) return { ok: false, reason: "future_day" };
      if (day === today) { skippedTodayRows++; continue; }
      if (!rolledThroughDay || day > rolledThroughDay) rolledThroughDay = day;
      const dimensionKey = DIMENSION_FIELDS
        .map((f) => `${f}=${dimensions[f] === null ? "-" : String(dimensions[f])}`).join(";");
      const key = `${day}|${type}|${dimensionKey}`;
      const cell = cells.get(key);
      if (cell) cell.count++;
      else cells.set(key, { count: 1, row: { day, event_type: type as EventType, dimension_key: dimensionKey, suppressed: false, event_count: null, dimensions } });
    }
    const aggregates: AggregateRow[] = [];
    const suppressedMarkers = new Set<string>();
    let suppressedCells = 0;
    for (const { row, count } of cells.values()) {
      if (count >= params.suppressionK) {
        aggregates.push({ ...row, event_count: count });
      } else {
        suppressedCells++;
        const markerKey = `${row.day}|${row.event_type}`;
        if (!suppressedMarkers.has(markerKey)) {
          suppressedMarkers.add(markerKey);
          aggregates.push({
            day: row.day, event_type: row.event_type, dimension_key: "suppressed",
            suppressed: true, event_count: null, dimensions: emptyDimensions(),
          });
        }
      }
    }
    aggregates.sort((a, b) =>
      a.day.localeCompare(b.day) || a.event_type.localeCompare(b.event_type)
      || a.dimension_key.localeCompare(b.dimension_key));
    return { ok: true, aggregates, rolledThroughDay, skippedTodayRows, suppressedCells };
  } catch {
    return { ok: false, reason: "invalid_input" };
  }
}

export type RetentionResult =
  | { ok: true; rollupThroughDay: string; detailDeleteThroughDay: string | null;
      aggregateDeleteBeforeDay: string }
  | { ok: false; reason: RollupReason };

export function planRetention(
  params: RollupParams, nowMs: number, persistedThroughDay: string | null,
): RetentionResult {
  try {
    if (!paramsValid(params)) return { ok: false, reason: "params_unset" };
    const today = todayUtc(nowMs);
    if (!today) return { ok: false, reason: "invalid_input" };
    if (persistedThroughDay !== null && !isValidDay(persistedThroughDay)) {
      return { ok: false, reason: "invalid_input" };
    }
    const rollupThroughDay = addDays(today, -1);
    // Detail kept through retention window: day 30 kept, day 31 deleted
    // (detailRetentionDays=30). Only attested-persisted days delete.
    let detailDeleteThroughDay: string | null = null;
    if (persistedThroughDay) {
      const cutoff = addDays(today, -(params.detailRetentionDays + 1));
      const through = persistedThroughDay < cutoff ? persistedThroughDay : cutoff;
      // Never authorise deleting today/future or un-persisted days.
      if (through < today) detailDeleteThroughDay = through;
    }
    return {
      ok: true, rollupThroughDay, detailDeleteThroughDay,
      aggregateDeleteBeforeDay: subtractMonths(today, params.aggregateRetentionMonths),
    };
  } catch {
    return { ok: false, reason: "invalid_input" };
  }
}
