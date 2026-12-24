// Open Books static generator: DailyInput[] -> static site plan.
// Pure, fail-closed, all-or-nothing (DATA lane; ported selectively
// from Space open-books-generator, file sha256 ba02ed7f…). One
// invalid/duplicate/unclosed day aborts the whole generation; a bad
// day can never silently drop out. Rendering reads only the
// validated record from buildDailyRecord, never the input, so
// suppression inputs cannot reach HTML. No scripts, no external
// resources, escaped values, deterministic byte-identical plan.
// Hosting the output is a separate decision; this only plans files.

import {
  buildDailyRecord, canonicalJson, sha256Hex, validateDailyRecord,
  OPEN_BOOKS_SCHEMA_VERSION, METHODOLOGY_VERSION, isValidUtcDay,
  type DailyInput,
} from "./open-books.ts";

// v2: emits Open Books schema v2 (estimated paid inference line).
export const GENERATOR_VERSION = 2;
export interface PlannedFile { path: string; contents: string }
export type GenerateFailure =
  | "empty_input" | "invalid_input" | "duplicate_day"
  | "day_not_closed" | "record_null" | "lint_failed"
  /** v1-shaped input (no paidInferenceEstimatedMicros): the v2
   * format cannot be produced honestly without the split. */
  | "legacy_input_missing_estimated";
export type GenerateResult =
  | { ok: true; files: PlannedFile[]; days: string[] }
  | { ok: false; reasonCode: GenerateFailure; dayUtc: string | null };

const INPUT_KEYS = [
  "dayUtc", "generation", "publishedAt", "reconciliationStatus", "received",
  "obligations", "pool", "volume", "distinctAccounts",
  "largestPartyShareBps", "killSwitchStateAtClose", "poolFrozen",
] as const;
const NESTED_INPUT_KEYS: Record<string, readonly string[]> = {
  received: ["adCashMicros", "sponsorCashMicros", "creditsReceivedMicros"],
  obligations: ["paidInferenceCashMicros", "paidInferenceCreditMicros",
    "paidInferenceEstimatedMicros", "infraAccruedMicros", "clawbackReserveMicros", "refundsChargebacksMicros",
    "feesTaxesReserveMicros"],
  pool: ["spendableStartMicros", "dailyPaidPoolMicros", "spendableEndMicros", "monthlySpentMicros"],
  volume: ["paidCallsDispatched", "byokCallsAttestedBand", "promoZeroCallsDispatched",
    "paidTokensIn", "paidTokensOut", "cachedTokens", "warmDenominatorTokens",
    "warmDenominatorFloorTokens", "adImpressionsPaid", "adImpressionsHouse",
    "refusalsByReasonCode"],
};
type Rec = Record<string, unknown>;
const isObject = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function snapshotSection(obj: Rec, keys: readonly string[]): { snap: Rec; exact: boolean } {
  const own = Reflect.ownKeys(obj);
  const exact = own.length === keys.length
    && own.every((k) => typeof k === "string" && keys.includes(k));
  const snap: Rec = {};
  for (const k of keys) if (own.includes(k)) snap[k] = obj[k];
  return { snap, exact };
}
function snapshotInput(raw: Rec): { input: DailyInput; topExact: boolean; nestedExact: boolean } {
  const top = snapshotSection(raw, INPUT_KEYS);
  let nestedExact = true;
  for (const [section, keys] of Object.entries(NESTED_INPUT_KEYS)) {
    const v = top.snap[section];
    if (!isObject(v)) { nestedExact = false; continue; }
    const s = snapshotSection(v, keys);
    if (!s.exact) nestedExact = false;
    if (section === "volume") {
      const r = s.snap.refusalsByReasonCode;
      if (!isObject(r) || !Reflect.ownKeys(r).every((k) =>
        typeof k === "string" && Object.prototype.propertyIsEnumerable.call(r, k))) {
        nestedExact = false;
      } else {
        const snap: Rec = Object.create(null);
        for (const k of Object.keys(r)) snap[k] = r[k];
        s.snap.refusalsByReasonCode = snap;
      }
    }
    top.snap[section] = s.snap;
  }
  return { input: top.snap as unknown as DailyInput, topExact: top.exact, nestedExact };
}

const PUBLISHED_AT_RE = /^([+-]\d{6}|\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?Z$/;
function isCanonicalPublishedAt(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const m = PUBLISHED_AT_RE.exec(v); if (!m) return false;
  const year = Number(m[1]);
  if (m[1]!.length > 4 && year >= 0 && year <= 9999) return false;
  const month = Number(m[2]), day = Number(m[3]);
  const hour = Number(m[4]), minute = Number(m[5]), second = Number(m[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
  return day >= 1 && day <= daysInMonth;
}
const fail = (reasonCode: GenerateFailure, dayUtc: string | null = null): GenerateResult =>
  ({ ok: false, reasonCode, dayUtc });

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}
export function formatMicros(micros: number): string {
  if (!Number.isSafeInteger(micros)) throw new RangeError(`formatMicros: not a safe integer: ${String(micros)}`);
  const neg = micros < 0, abs = Math.abs(micros);
  const dollars = Math.floor(abs / 1_000_000);
  const frac = String(abs % 1_000_000).padStart(6, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}$${dollars}${frac ? `.${frac}` : ""}`;
}

function renderDay(record: Rec): string {
  const day = escapeHtml(String(record.day_utc));
  const suppressed = record.suppressed_small_day === true;
  const caps = record.caps_state as Rec;
  const rows: string[] = [
    `<tr><th>Day (UTC)</th><td>${day}</td></tr>`,
    `<tr><th>Reconciliation</th><td>${escapeHtml(String(record.reconciliation_status))}</td></tr>`,
    `<tr><th>Kill-switch at close</th><td>${escapeHtml(String(caps.kill_switch_state_at_close))}</td></tr>`,
    `<tr><th>Pool frozen</th><td>${caps.pool_frozen === true ? "yes" : "no"}</td></tr>`,
  ];
  if (suppressed) {
    rows.push(`<tr><th>Received</th><td>band: ${escapeHtml(String(record.received_band))}</td></tr>`);
    rows.push(`<tr><th>Daily paid pool</th><td>band: ${escapeHtml(String(record.daily_paid_pool_band))}</td></tr>`);
    rows.push(`<tr><th>Detail</th><td>suppressed (small day)</td></tr>`);
  } else {
    const received = record.received as Rec;
    const pool = record.pool as Rec;
    rows.push(`<tr><th>Ad cash received</th><td>${formatMicros(received.ad_cash_micros as number)}</td></tr>`);
    rows.push(`<tr><th>Sponsor cash received</th><td>${formatMicros(received.sponsor_cash_micros as number)}</td></tr>`);
    rows.push(`<tr><th>Credits received</th><td>${formatMicros(received.credits_received_micros as number)}</td></tr>`);
    rows.push(`<tr><th>Daily paid pool</th><td>${formatMicros(pool.daily_paid_pool_micros as number)}</td></tr>`);
    const ob = record.obligations as Rec;
    const paidTotal = (ob.paid_inference_cash_micros as number)
      + (ob.paid_inference_credit_micros as number);
    rows.push(`<tr><th>Paid inference (total)</th><td>${formatMicros(paidTotal)}</td></tr>`);
    if (ob.paid_inference_estimated_micros !== undefined) {
      rows.push(`<tr><th>of which provider-reported</th><td>${formatMicros(ob.paid_inference_reported_micros as number)}</td></tr>`);
      rows.push(`<tr><th>of which estimated (worst case, cost unknown or over cap)</th><td>${formatMicros(ob.paid_inference_estimated_micros as number)}</td></tr>`);
    }
    rows.push(`<tr><th>Monthly spent / cap</th><td>${formatMicros(pool.monthly_spent_micros as number)} / ${formatMicros(pool.monthly_cap_micros as number)}</td></tr>`);
    const mix = record.funding_mix as Rec | null;
    if (mix) {
      rows.push(`<tr><th>Funding mix (bps)</th><td>ads ${String(mix.ad_cash_bps)}, sponsors ${String(mix.sponsor_cash_bps)}, credits ${String(mix.credits_bps)}</td></tr>`);
    }
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">`
    + `<title>Busker Open Books — ${day}</title></head><body>`
    + `<h1>Busker Open Books — ${day}</h1><table>${rows.join("")}</table>`
    + `<p><a href="../index.html">All days</a></p></body></html>\n`;
}

export function planStaticSite(inputs: unknown): GenerateResult {
  try {
    if (!Array.isArray(inputs)) return fail("invalid_input");
    if (inputs.length === 0) return fail("empty_input");
    const seen = new Set<string>();
    const records: Rec[] = [];
    for (const raw of inputs) {
      if (!isObject(raw)) return fail("invalid_input");
      const { input, topExact, nestedExact } = snapshotInput(raw);
      const dayUtc = typeof input.dayUtc === "string" ? input.dayUtc : null;
      if (!topExact) return fail("invalid_input", dayUtc);
      if (!isValidUtcDay(input.dayUtc)) return fail("invalid_input", dayUtc);
      if (seen.has(input.dayUtc)) return fail("duplicate_day", input.dayUtc);
      seen.add(input.dayUtc);
      if (!isCanonicalPublishedAt(input.publishedAt)) return fail("invalid_input", input.dayUtc);
      // Day must be closed: publishedAt at/after next UTC midnight.
      const publishedDay = input.publishedAt.slice(0, 10);
      if (publishedDay <= input.dayUtc && !input.publishedAt.startsWith("+")) {
        return fail("day_not_closed", input.dayUtc);
      }
      if (!nestedExact) {
        const ob = (raw as Rec).obligations;
        if (isObject(ob) && !("paidInferenceEstimatedMicros" in ob)) {
          return fail("legacy_input_missing_estimated", input.dayUtc);
        }
        return fail("record_null", input.dayUtc);
      }
      const record = buildDailyRecord(input);
      if (!record) return fail("record_null", input.dayUtc);
      if (!validateDailyRecord(record)) return fail("lint_failed", input.dayUtc);
      records.push(record);
    }
    records.sort((a, b) => String(b.day_utc).localeCompare(String(a.day_utc)));
    const files: PlannedFile[] = [];
    const manifestDays: Rec[] = [];
    let generatedAt = "";
    for (const record of records) {
      const day = String(record.day_utc);
      const generation = record.generation as number;
      const dataPath = `data/${day}.g${generation}.json`;
      const dataContents = `${canonicalJson(record)}\n`;
      files.push({ path: dataPath, contents: dataContents });
      files.push({ path: `days/${day}.html`, contents: renderDay(record) });
      manifestDays.push({
        day_utc: day, generation, data_file: dataPath,
        data_sha256: sha256Hex(dataContents),
        suppressed_small_day: record.suppressed_small_day,
      });
      const publishedAt = String(record.published_at);
      if (publishedAt > generatedAt) generatedAt = publishedAt;
    }
    const indexRows = records.map((r) => {
      const day = escapeHtml(String(r.day_utc));
      const note = r.suppressed_small_day === true ? " (suppressed)" : "";
      return `<li><a href="days/${day}.html">${day}</a>${note}</li>`;
    }).join("");
    files.push({
      path: "index.html",
      contents: `<!doctype html><html lang="en"><head><meta charset="utf-8">`
        + `<title>Busker Open Books</title></head><body><h1>Busker Open Books</h1>`
        + `<p>Revenue, pool, and spend, published daily. Small days are banded.</p>`
        + `<ul>${indexRows}</ul></body></html>\n`,
    });
    files.push({
      path: "manifest.json",
      contents: `${canonicalJson({
        schema_version: OPEN_BOOKS_SCHEMA_VERSION,
        methodology_version: METHODOLOGY_VERSION,
        generator_version: GENERATOR_VERSION,
        generated_at: generatedAt,
        days: manifestDays,
      })}\n`,
    });
    return { ok: true, files, days: records.map((r) => String(r.day_utc)) };
  } catch {
    return fail("invalid_input");
  }
}
