// DATA ledger/ad export (nordicnode0011@gmail.com lane, selective
// landing vs main e1de16f). The peer Space snapshot predates this
// slice, so this is a repo-native bridge over the landed ads ledger
// (ledger.mjs, PR #46) — no duplicate ledger, no new money rules.
//
// Aggregate-only export of one ledger month: money totals in integer
// minor units plus house-ad delivery counters. Never per-entry
// detail, notes, counterparty, or identity — those fields are not
// read here at all. Fail-closed: an unverified entry, a cap breach,
// or a malformed month/asOf refuses the export entirely (emits
// nothing) rather than exporting partial numbers. Internal by
// default; `public` output additionally requires the ledger's own
// publicSummary approval gate (Mikey's recorded decision) to pass.
import { OUT_OF_POCKET_CAP_MINOR } from "./ledger.mjs";

export const DATA_EXPORT_VERSION = 1;
export const DATA_EXPORT_FIELDS = Object.freeze([
  "version", "month", "asOf", "currency", "cashReceivedNetMinor",
  "creditsGrantedMinor", "creditsExpiredMinor", "inferenceCostMinor",
  "hostingDomainToolsMinor", "feesRefundsClawbacksMinor",
  "outOfPocketMinor", "outOfPocketCapMinor", "reserveHeldMinor",
  "reserveReleasedMinor", "netMonthMinor", "revenueMinor",
  "houseServed", "houseViewable", "houseClicked",
  "reconciledOn", "varianceMinor", "zeroActivity",
]);

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(value) {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d;
}

const isMinor = (n) => Number.isSafeInteger(n);

/**
 * Build the aggregate export record for one month.
 * Returns { ok: true, record } or { ok: false, reason } — on any
 * refusal nothing is emitted.
 */
export function buildDataExport(ledger, { month, asOf } = {}) {
  if (!ledger || typeof ledger.monthSummary !== "function")
    return { ok: false, reason: "ledger_invalid" };
  if (typeof month !== "string" || !MONTH.test(month) || !isRealDate(asOf))
    return { ok: false, reason: "invalid_input" };
  const s = ledger.monthSummary(month);
  if (!s || s.month !== month) return { ok: false, reason: "ledger_invalid" };
  if (s.unverifiedEntries > 0)
    return { ok: false, reason: "unverified_entries" };
  if (s.outOfPocketCapBreached ||
      s.outOfPocketMinor > OUT_OF_POCKET_CAP_MINOR)
    return { ok: false, reason: "out_of_pocket_cap_breached" };
  const money = [
    s.cashReceivedNetMinor, s.creditsGrantedMinor, s.creditsExpiredMinor,
    s.inferenceCostMinor, s.hostingDomainToolsMinor,
    s.feesRefundsClawbacksMinor, s.outOfPocketMinor, s.reserveHeldMinor,
    s.reserveReleasedMinor, s.netMonthMinor, s.revenueMinor,
  ];
  const delivery = s.houseDelivery ?? {};
  const counts = [delivery.served, delivery.viewable, delivery.clicked];
  if (!money.every(isMinor) || !counts.every((n) => isMinor(n) && n >= 0))
    return { ok: false, reason: "ledger_invalid" };
  // House delivery can never be revenue: revenue is cash net of fees.
  if (s.revenueMinor !== s.cashReceivedNetMinor)
    return { ok: false, reason: "ledger_invalid" };
  const record = {
    version: DATA_EXPORT_VERSION,
    month,
    asOf,
    currency: "USD",
    cashReceivedNetMinor: s.cashReceivedNetMinor,
    creditsGrantedMinor: s.creditsGrantedMinor,
    creditsExpiredMinor: s.creditsExpiredMinor,
    inferenceCostMinor: s.inferenceCostMinor,
    hostingDomainToolsMinor: s.hostingDomainToolsMinor,
    feesRefundsClawbacksMinor: s.feesRefundsClawbacksMinor,
    outOfPocketMinor: s.outOfPocketMinor,
    outOfPocketCapMinor: OUT_OF_POCKET_CAP_MINOR,
    reserveHeldMinor: s.reserveHeldMinor,
    reserveReleasedMinor: s.reserveReleasedMinor,
    netMonthMinor: s.netMonthMinor,
    revenueMinor: s.revenueMinor,
    houseServed: delivery.served,
    houseViewable: delivery.viewable,
    houseClicked: delivery.clicked,
    reconciledOn: s.reconciledOn ?? null,
    varianceMinor: s.varianceMinor ?? null,
    zeroActivity: s.zeroActivity === true,
  };
  for (const key of Object.keys(record))
    if (!DATA_EXPORT_FIELDS.includes(key)) delete record[key];
  return { ok: true, record };
}

/** Deterministic JSON (field order = DATA_EXPORT_FIELDS). */
export function dataExportJson(ledger, options) {
  const result = buildDataExport(ledger, options);
  if (!result.ok) return result;
  return { ok: true, text: `${JSON.stringify(result.record, null, 2)}\n` };
}

/** Deterministic two-line CSV: header + one aggregate row. */
export function dataExportCsv(ledger, options) {
  const result = buildDataExport(ledger, options);
  if (!result.ok) return result;
  const cell = (value) => value === null ? "" : String(value);
  const row = DATA_EXPORT_FIELDS.map((f) => cell(result.record[f]));
  return {
    ok: true,
    text: `${DATA_EXPORT_FIELDS.join(",")}\n${row.join(",")}\n`,
  };
}
