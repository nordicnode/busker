// DATA usage manifest (nordicnode0011@gmail.com, Space465,
// usage 59/59 reported; exact source not available HAL-side,
// selective repo-native landing, not verbatim). A manifest binds
// declared metadata to aggregate usage rows: totals must equal the
// row sums exactly, the period must be real and already ended by
// the generated day, and per-user/prompt content flags must be
// strictly false. The sha256 is format-checked and carried as
// declared, never claimed verified; `canonical` is the exact
// deterministic string a caller hashes to verify it. Pure and
// inert: junk fails closed (null), nothing here writes rollups,
// spends, serves, or authorises publication; serving stays
// disabled and the pool stays $0 fail-closed.

import { validateUsageRows, type UsageRow } from "./data-core.ts";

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
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
function dayMs(v: unknown): number | null {
  if (typeof v !== "string" || !DAY.test(v)) return null;
  const ms = Date.parse(v + "T00:00:00Z");
  if (!Number.isFinite(ms)) return null;
  // Reject impossible dates (2026-02-31 rolls over in Date.parse).
  if (new Date(ms).toISOString().slice(0, 10) !== v) return null;
  return ms;
}
function dayStr(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

const DATASET = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_PERIOD_DAYS = 366;
const MAX_MANIFESTS = 366;

export interface UsageManifestTotals {
  requests: number;
  input_tokens: number;
  cached_tokens: number;
  output_tokens: number;
  cost_usd_micros: number;
}

export interface UsageManifest {
  dataset: string;
  schema_version: number;
  period_start: string;
  period_end: string;
  period_days: number;
  generated_day: string;
  sha256: string;
  /** Declared by the producer; format-checked only, not recomputed. */
  checksum_verified: false;
  row_count: number;
  routes: string[];
  totals: UsageManifestTotals;
  /** Deterministic string a caller hashes (sha256) to verify. */
  canonical: string;
  publish_authorized: false;
  spend_authorized: false;
}

function totalsOf(rows: UsageRow[]): UsageManifestTotals | null {
  const t: UsageManifestTotals = {
    requests: 0, input_tokens: 0, cached_tokens: 0,
    output_tokens: 0, cost_usd_micros: 0,
  };
  for (const r of rows) {
    t.requests += r.requests;
    t.input_tokens += r.inputTokens;
    t.cached_tokens += r.cachedTokens;
    t.output_tokens += r.outputTokens;
    t.cost_usd_micros += r.costUsdMicros;
    if (!Object.values(t).every(Number.isSafeInteger)) return null;
  }
  return t;
}

/** One usage manifest over aggregate rows. Declared totals that
 * disagree with the rows by even 1 refuse the whole manifest:
 * a transparency export whose headline numbers do not reconcile
 * with its rows is corrupt, not approximately right. */
export function usageManifest(input: unknown): UsageManifest | null {
  const o = snap(input, [
    "dataset", "schema_version", "period_start", "period_end",
    "generated_day", "sha256", "contains_per_user_data",
    "contains_prompt_content", "rows", "totals",
  ]);
  if (!o) return null;
  if (typeof o.dataset !== "string" || !DATASET.test(o.dataset)) return null;
  const schema = int(o.schema_version, 1);
  if (schema === null || schema > 99) return null;
  const start = dayMs(o.period_start);
  const end = dayMs(o.period_end);
  const generated = dayMs(o.generated_day);
  if (start === null || end === null || generated === null) return null;
  if (end < start) return null;
  const periodDays = (end - start) / DAY_MS + 1;
  if (periodDays > MAX_PERIOD_DAYS) return null;
  // A manifest cannot cover usage from after it was generated.
  if (end > generated) return null;
  if (typeof o.sha256 !== "string" || !SHA256.test(o.sha256)) return null;
  // Aggregate-only is a hard gate, strictly boolean false: a
  // string "false" or a missing flag is not a privacy promise.
  if (o.contains_per_user_data !== false) return null;
  if (o.contains_prompt_content !== false) return null;
  const rows = validateUsageRows(o.rows);
  if (!rows) return null;
  const declared = snap(o.totals, [
    "requests", "input_tokens", "cached_tokens",
    "output_tokens", "cost_usd_micros",
  ]);
  if (!declared) return null;
  const actual = totalsOf(rows);
  if (!actual) return null;
  for (const k of Object.keys(actual) as (keyof UsageManifestTotals)[]) {
    if (int(declared[k]) !== actual[k]) return null;
  }
  const canonical = [
    o.dataset, schema, o.period_start, o.period_end, o.generated_day,
    rows.length, actual.requests, actual.input_tokens,
    actual.cached_tokens, actual.output_tokens, actual.cost_usd_micros,
    ...rows.map((r) => [
      r.route, r.requests, r.inputTokens, r.cachedTokens,
      r.outputTokens, r.costUsdMicros,
    ].join(":")),
  ].join("|");
  return {
    dataset: o.dataset,
    schema_version: schema,
    period_start: o.period_start as string,
    period_end: o.period_end as string,
    period_days: periodDays,
    generated_day: o.generated_day as string,
    sha256: o.sha256,
    checksum_verified: false,
    row_count: rows.length,
    routes: rows.map((r) => r.route),
    totals: actual,
    canonical,
    publish_authorized: false,
    spend_authorized: false,
  };
}

export interface UsageManifestChain {
  dataset: string;
  schema_version: number;
  manifest_count: number;
  period_start: string;
  period_end: string;
  covered_days: number;
  /** True only when periods tile the range with no gaps. */
  complete: boolean;
  gaps: { from: string; to: string; days: number }[];
  totals: UsageManifestTotals;
  publish_authorized: false;
  spend_authorized: false;
}

/** A chain of manifests for one dataset/schema, in period order.
 * Overlaps refuse outright (the same usage counted twice);
 * gaps are reported, not hidden, and make the chain incomplete.
 * A repeated sha256 across different periods is corrupt. */
export function usageManifestChain(
  input: unknown,
): UsageManifestChain | null {
  const o = snap(input, ["manifests"]);
  if (!o || !Array.isArray(o.manifests) || o.manifests.length === 0 ||
      o.manifests.length > MAX_MANIFESTS) return null;
  const manifests: UsageManifest[] = [];
  for (const raw of o.manifests) {
    const m = usageManifest(raw);
    if (!m) return null;
    manifests.push(m);
  }
  const first = manifests[0] as UsageManifest;
  const seenSha = new Set<string>();
  const gaps: UsageManifestChain["gaps"] = [];
  const totals: UsageManifestTotals = {
    requests: 0, input_tokens: 0, cached_tokens: 0,
    output_tokens: 0, cost_usd_micros: 0,
  };
  let covered = 0;
  let prevEnd: number | null = null;
  let prevGenerated: number | null = null;
  for (const m of manifests) {
    if (m.dataset !== first.dataset ||
        m.schema_version !== first.schema_version) return null;
    if (seenSha.has(m.sha256)) return null;
    seenSha.add(m.sha256);
    const start = dayMs(m.period_start) as number;
    const end = dayMs(m.period_end) as number;
    const generated = dayMs(m.generated_day) as number;
    if (prevEnd !== null) {
      if (start <= prevEnd) return null; // overlap / out of order
      if (start > prevEnd + DAY_MS) {
        gaps.push({
          from: dayStr(prevEnd + DAY_MS),
          to: dayStr(start - DAY_MS),
          days: (start - prevEnd) / DAY_MS - 1,
        });
      }
    }
    if (prevGenerated !== null && generated < prevGenerated) return null;
    prevEnd = end;
    prevGenerated = generated;
    covered += m.period_days;
    for (const k of Object.keys(totals) as (keyof UsageManifestTotals)[]) {
      totals[k] += m.totals[k];
      if (!Number.isSafeInteger(totals[k])) return null;
    }
  }
  const last = manifests[manifests.length - 1] as UsageManifest;
  return {
    dataset: first.dataset,
    schema_version: first.schema_version,
    manifest_count: manifests.length,
    period_start: first.period_start,
    period_end: last.period_end,
    covered_days: covered,
    complete: gaps.length === 0,
    gaps,
    totals,
    publish_authorized: false,
    spend_authorized: false,
  };
}
