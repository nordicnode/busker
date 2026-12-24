// Open Books daily record — closed allowlist, suppression,
// fail-closed (DATA lane). Ported selectively from Space
// busker-landable-files src/open-books.ts (sha256 99f221a7…) +
// open-books-generator. House aggregates only: no per-account /
// device / session / campaign / sponsor fields, no content, hashes
// of user data, handles, paths, or free text. Suppression inputs
// (distinctAccounts, largestPartyShareBps) never publish.

// Schema v2 (2026-12-23, ADR-0009 follow-up): paid inference is
// split into provider-reported and estimated (worst-case settles:
// reserved_unknown + provider_over_cap) lines. The totals
// (paid_inference_cash_micros + paid_inference_credit_micros) are
// unchanged and still include the estimates. v1 records stay
// readable (validateDailyRecord); any other version is rejected.
export const OPEN_BOOKS_SCHEMA_VERSION = 2;
export const OPEN_BOOKS_LEGACY_SCHEMA_VERSIONS: readonly number[] = [1];
export const OPEN_BOOKS_READABLE_SCHEMA_VERSIONS: readonly number[] = [
  ...OPEN_BOOKS_LEGACY_SCHEMA_VERSIONS, OPEN_BOOKS_SCHEMA_VERSION,
];
export const METHODOLOGY_VERSION = 1;
export const SMALL_CELL_K = 25;
export const DOMINANCE_BPS = 5_000;
export const HARD_CAP_MONTH_MICROS = 10_000_000;
export const KILL_SWITCH_STATES = [
  "normal", "watch", "throttled", "degraded", "killed", "unknown",
] as const;
export const BYOK_ATTESTED_BANDS = [
  "0", "1_24", "25_99", "100_999", "1000_9999", "10000_plus",
] as const;

export interface DailyInput {
  dayUtc: string; generation: number; publishedAt: string;
  reconciliationStatus: "closed" | "provisional" | "restated";
  received: { adCashMicros: number; sponsorCashMicros: number; creditsReceivedMicros: number };
  obligations: {
    paidInferenceCashMicros: number; paidInferenceCreditMicros: number;
    /** Part of cash + credit paid inference settled as a worst case
     * (cost_source reserved_unknown / provider_over_cap): ledger
     * reconcileLedger().paidEstimatedMicros. <= cash + credit. */
    paidInferenceEstimatedMicros: number;
    infraAccruedMicros: number; clawbackReserveMicros: number;
    refundsChargebacksMicros: number; feesTaxesReserveMicros: number;
  };
  pool: {
    spendableStartMicros: number; dailyPaidPoolMicros: number;
    spendableEndMicros: number; monthlySpentMicros: number;
  };
  volume: {
    paidCallsDispatched: number; byokCallsAttestedBand: string | null;
    promoZeroCallsDispatched: number; paidTokensIn: number; paidTokensOut: number;
    cachedTokens: number; warmDenominatorTokens: number;
    warmDenominatorFloorTokens: number; adImpressionsPaid: number;
    adImpressionsHouse: number; refusalsByReasonCode: Record<string, number>;
  };
  distinctAccounts: number; largestPartyShareBps: number;
  killSwitchStateAtClose: (typeof KILL_SWITCH_STATES)[number];
  poolFrozen: boolean;
}

const isInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const REASON_RE = /^[a-z][a-z0-9_]{0,63}$/;
const BYOK_BAND_ALIASES: Record<string, string> = { "25_to_99": "25_99" };

export function isValidUtcDay(day: unknown): day is string {
  if (typeof day !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day); if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return false;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  return d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]!;
}
export function moneyBand(micros: number): string {
  if (micros === 0) return "0";
  if (micros < 1_000_000) return "lt_1_usd";
  if (micros <= HARD_CAP_MONTH_MICROS) return "1_to_10_usd";
  return "gt_10_usd";
}
function normalizeByokBand(v: unknown): string | null | undefined {
  if (v === null) return null;
  if (typeof v !== "string") return undefined;
  if ((BYOK_ATTESTED_BANDS as readonly string[]).includes(v)) return v;
  return BYOK_BAND_ALIASES[v];
}

/** Publishable daily record, or null (publish nothing) on any doubt. */
export function buildDailyRecord(i: DailyInput): Record<string, unknown> | null {
  try {
    if (!i || !isValidUtcDay(i.dayUtc) || !isInt(i.generation) || i.generation < 1
      || typeof i.publishedAt !== "string" || Number.isNaN(Date.parse(i.publishedAt))
      || !["closed", "provisional", "restated"].includes(i.reconciliationStatus)
      || !(KILL_SWITCH_STATES as readonly string[]).includes(i.killSwitchStateAtClose)
      || !isInt(i.distinctAccounts) || !isInt(i.largestPartyShareBps)
      || i.largestPartyShareBps > 10_000 || typeof i.poolFrozen !== "boolean") return null;
    const money = [...Object.values(i.received ?? {}),
      ...Object.values(i.obligations ?? {}), ...Object.values(i.pool ?? {})];
    if (money.length !== 14 || !money.every(isInt)) return null;
    const paidInferenceTotal = i.obligations.paidInferenceCashMicros
      + i.obligations.paidInferenceCreditMicros;
    if (!Number.isSafeInteger(paidInferenceTotal)
      || i.obligations.paidInferenceEstimatedMicros > paidInferenceTotal) return null;
    if (i.pool.dailyPaidPoolMicros > HARD_CAP_MONTH_MICROS) return null;
    if (i.pool.monthlySpentMicros > HARD_CAP_MONTH_MICROS) return null;
    const v = i.volume;
    const volNums = [v?.paidCallsDispatched, v?.promoZeroCallsDispatched,
      v?.paidTokensIn, v?.paidTokensOut, v?.cachedTokens,
      v?.warmDenominatorTokens, v?.warmDenominatorFloorTokens,
      v?.adImpressionsPaid, v?.adImpressionsHouse];
    if (!volNums.every(isInt) || v.cachedTokens > v.warmDenominatorTokens) return null;
    const byokBand = normalizeByokBand(v.byokCallsAttestedBand);
    if (byokBand === undefined) return null;
    if (!v.refusalsByReasonCode || Object.entries(v.refusalsByReasonCode)
      .some(([k, n]) => !REASON_RE.test(k) || !isInt(n))) return null;

    const suppressed = i.distinctAccounts < SMALL_CELL_K
      || i.largestPartyShareBps > DOMINANCE_BPS;
    const capsState = {
      kill_switch_state_at_close: i.killSwitchStateAtClose,
      pool_frozen: i.poolFrozen,
    };
    if (suppressed) {
      return {
        schema_version: OPEN_BOOKS_SCHEMA_VERSION,
        methodology_version: METHODOLOGY_VERSION,
        day_utc: i.dayUtc, generation: i.generation,
        published_at: i.publishedAt,
        reconciliation_status: i.reconciliationStatus,
        suppressed_small_day: true,
        received_band: moneyBand(i.received.adCashMicros
          + i.received.sponsorCashMicros + i.received.creditsReceivedMicros),
        daily_paid_pool_band: moneyBand(i.pool.dailyPaidPoolMicros),
        monthly_cap_micros: HARD_CAP_MONTH_MICROS,
        volume: null, funding_mix: null, caps_state: capsState,
      };
    }
    const warmSuppressed = v.warmDenominatorTokens < v.warmDenominatorFloorTokens
      || v.warmDenominatorTokens === 0;
    const receivedTotal = i.received.adCashMicros + i.received.sponsorCashMicros
      + i.received.creditsReceivedMicros;
    return {
      schema_version: OPEN_BOOKS_SCHEMA_VERSION,
      methodology_version: METHODOLOGY_VERSION,
      day_utc: i.dayUtc, generation: i.generation,
      published_at: i.publishedAt,
      reconciliation_status: i.reconciliationStatus,
      suppressed_small_day: false,
      received: {
        ad_cash_micros: i.received.adCashMicros,
        sponsor_cash_micros: i.received.sponsorCashMicros,
        credits_received_micros: i.received.creditsReceivedMicros,
      },
      obligations: {
        paid_inference_cash_micros: i.obligations.paidInferenceCashMicros,
        paid_inference_credit_micros: i.obligations.paidInferenceCreditMicros,
        // v2: the same total, split by how the cost is known.
        paid_inference_reported_micros:
          paidInferenceTotal - i.obligations.paidInferenceEstimatedMicros,
        paid_inference_estimated_micros: i.obligations.paidInferenceEstimatedMicros,
        infra_accrued_micros: i.obligations.infraAccruedMicros,
        clawback_reserve_micros: i.obligations.clawbackReserveMicros,
        refunds_chargebacks_micros: i.obligations.refundsChargebacksMicros,
        fees_taxes_reserve_micros: i.obligations.feesTaxesReserveMicros,
      },
      pool: {
        spendable_start_micros: i.pool.spendableStartMicros,
        daily_paid_pool_micros: i.pool.dailyPaidPoolMicros,
        spendable_end_micros: i.pool.spendableEndMicros,
        monthly_cap_micros: HARD_CAP_MONTH_MICROS,
        monthly_spent_micros: i.pool.monthlySpentMicros,
        monthly_remaining_micros: HARD_CAP_MONTH_MICROS - i.pool.monthlySpentMicros,
      },
      volume: {
        paid_calls_dispatched: v.paidCallsDispatched,
        byok_calls_attested_band: byokBand,
        promo_zero_calls_dispatched: v.promoZeroCallsDispatched,
        paid_tokens_in: v.paidTokensIn, paid_tokens_out: v.paidTokensOut,
        cached_tokens: warmSuppressed ? null : v.cachedTokens,
        warm_denominator_tokens: warmSuppressed ? null : v.warmDenominatorTokens,
        warm_hit_rate_ppm: warmSuppressed ? null
          : Math.floor((v.cachedTokens * 1_000_000) / v.warmDenominatorTokens),
        ad_impressions_paid: v.adImpressionsPaid,
        ad_impressions_house: v.adImpressionsHouse,
        refusals_by_reason_code: { ...v.refusalsByReasonCode },
      },
      funding_mix: receivedTotal === 0 ? null : {
        ad_cash_bps: Math.floor((i.received.adCashMicros * 10_000) / receivedTotal),
        sponsor_cash_bps: Math.floor((i.received.sponsorCashMicros * 10_000) / receivedTotal),
        credits_bps: Math.floor((i.received.creditsReceivedMicros * 10_000) / receivedTotal),
      },
      caps_state: capsState,
    };
  } catch {
    return null;
  }
}

const OBLIGATION_KEYS_V1 = [
  "paid_inference_cash_micros", "paid_inference_credit_micros",
  "infra_accrued_micros", "clawback_reserve_micros",
  "refunds_chargebacks_micros", "fees_taxes_reserve_micros",
] as const;
const OBLIGATION_KEYS_V2 = [
  ...OBLIGATION_KEYS_V1,
  "paid_inference_reported_micros", "paid_inference_estimated_micros",
] as const;

/** Obligations block for a record version: exact keys, integer
 * micros, and (v2) reported + estimated == cash + credit. */
function validObligations(value: unknown, version: number): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const o = value as Record<string, unknown>;
  const keys: readonly string[] = version === 1 ? OBLIGATION_KEYS_V1 : OBLIGATION_KEYS_V2;
  const own = Object.keys(o);
  if (own.length !== keys.length || !keys.every((k) => own.includes(k))) return false;
  if (!keys.every((k) => isInt(o[k]))) return false;
  if (version === 1) return true;
  const total = (o.paid_inference_cash_micros as number)
    + (o.paid_inference_credit_micros as number);
  return (o.paid_inference_reported_micros as number)
    + (o.paid_inference_estimated_micros as number) === total;
}

/** Paid inference lines of a readable record (v1 or v2). A v1 record
 * predates the split: its estimate is unknown (null), never 0. */
export function paidInferenceLines(record: Record<string, unknown>): {
  schemaVersion: number;
  totalMicros: number;
  reportedMicros: number | null;
  estimatedMicros: number | null;
} | null {
  if (!validateDailyRecord(record) || record.suppressed_small_day === true) return null;
  const o = record.obligations as Record<string, number>;
  const total = o.paid_inference_cash_micros! + o.paid_inference_credit_micros!;
  if (record.schema_version === 1) {
    return { schemaVersion: 1, totalMicros: total, reportedMicros: null, estimatedMicros: null };
  }
  return {
    schemaVersion: record.schema_version as number,
    totalMicros: total,
    reportedMicros: o.paid_inference_reported_micros!,
    estimatedMicros: o.paid_inference_estimated_micros!,
  };
}

/** Ledger reconciliation (src/ledger.ts reconcileLedger): a v2 day's
 * paid inference total must equal the ledger's settled paid spend
 * and its estimated line the ledger's worst-case settles. Returns
 * discrepancy codes ([] = reconciled). A v1 record can only be
 * checked on the total; the split is reported as unknown. */
export function reconcileDailyRecordWithLedger(
  record: Record<string, unknown>,
  ledger: { paidSettledMicros: number; paidEstimatedMicros: number },
): string[] {
  const lines = paidInferenceLines(record);
  if (!lines) return ["record_unreadable_or_suppressed"];
  if (!isInt(ledger?.paidSettledMicros) || !isInt(ledger?.paidEstimatedMicros)
    || ledger.paidEstimatedMicros > ledger.paidSettledMicros) {
    return ["ledger_invalid"];
  }
  const out: string[] = [];
  if (lines.totalMicros !== ledger.paidSettledMicros) out.push("paid_inference_total_mismatch");
  if (lines.estimatedMicros === null) {
    out.push("estimated_split_unknown_v1");
  } else if (lines.estimatedMicros !== ledger.paidEstimatedMicros) {
    out.push("paid_inference_estimated_mismatch");
  }
  return out;
}

/** Lint a publishable record: closed top-level shape, no suppression
 * inputs. Reads the current schema and the legacy v1 schema; any
 * other version is rejected. */
export function validateDailyRecord(record: Record<string, unknown>): boolean {
  if (!record || typeof record !== "object" || Array.isArray(record)) return false;
  const allowed = new Set([
    "schema_version", "methodology_version", "day_utc", "generation",
    "published_at", "reconciliation_status", "suppressed_small_day",
    "received", "received_band", "obligations", "pool",
    "daily_paid_pool_band", "monthly_cap_micros", "volume",
    "funding_mix", "caps_state",
  ]);
  for (const key of Object.keys(record)) if (!allowed.has(key)) return false;
  const version = record.schema_version;
  if (typeof version !== "number"
    || !OPEN_BOOKS_READABLE_SCHEMA_VERSIONS.includes(version)) return false;
  if (!isValidUtcDay(record.day_utc)) return false;
  if (typeof record.suppressed_small_day !== "boolean") return false;
  if (record.suppressed_small_day
    && (record.volume !== null || record.funding_mix !== null)) return false;
  if (record.suppressed_small_day && "obligations" in record) return false;
  if (!record.suppressed_small_day
    && !validObligations(record.obligations, version)) return false;
  const text = canonicalJson(record);
  return !text.includes("distinctAccounts") && !text.includes("largestPartyShareBps");
}

/** Deterministic JSON: sorted keys, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

// Pure SHA-256 (sync, Worker-safe) for generator manifest hashes.
const SHA_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
export function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array((((bytes.length + 9 + 63) >> 6) << 6));
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, bitLen >>> 0);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 2 ** 32));
  let h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => ((x >>> n) | (x << (32 - n))) >>> 0;
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + SHA_K[i]! + w[i]!) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h = h.map((v, i) => (v + [a, b, c, d, e, f, g, hh][i]!) >>> 0);
  }
  return h.map((v) => v.toString(16).padStart(8, "0")).join("");
}
