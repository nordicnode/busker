// Open Books internal ledger (house-only launch, zero revenue).
//
// Adapted on landing (HAL): unused SIGN table dropped (backend
// eslint no-unused-vars); everything else verbatim from Space.
// Distinct from backend src/ledger.ts and open-books-ledger.ts.
//
// Append-only internal ledger for Busker money under the
// never-lose-money rule (Michael, 2026-12-23): $10/month
// out-of-pocket hard cap, paid Free/Guest inference only from
// revenue/credits already received, fail-closed at $0 when data
// is missing/stale/unreconciled, house ads only at launch.
//
//   - INTERNAL ONLY by default. Public Open Books publication is
//     a Mikey decision that has not been made: publicSummary()
//     refuses unless the host passes an explicit recorded
//     decision {publicApprovedBy, publicApprovedAt}. Even then it
//     emits only the allowlist projection from
//     open-books-public-privacy.md section 2 (monthly aggregates,
//     whole dollars, closed months, >=15 days after month end) —
//     never per-entry detail, counterparty, notes, or terms.
//   - Zero revenue at launch by construction: house delivery
//     entries carry amount 0 and cannot be recorded as revenue;
//     direct/affiliate/sponsor/network revenue kinds are refused
//     (suppressed tiers, aggregate cap Mikey #6, no outreach or
//     pricing authorised). Cash/credit entries exist so received
//     money can be recorded when Mikey/HAL authorise a source,
//     but nothing here invents a source or a price.
//   - Money is integer minor units (cents), USD only, no FX.
//     Contracted/invoiced/pending/forecast contribute 0 to
//     available received; only status "received" counts, minus
//     refund/chargeback/fee adjustments.
//   - Append-only: corrections are reversing entries referencing
//     the original; originals are never edited or deleted.
//     Duplicate entry ids / external refs are refused (counted
//     once). UNVERIFIED entries are excluded from budget and
//     block publication of their month.
//   - Never-collect scan: entries carrying user identity,
//     prompt/code/path/repo, install_day_hash, secrets, or
//     payment credentials in any field (including notes) are
//     refused outright — they must not enter the ledger at all.
//   - Paid-inference budget is fail-closed: $0 unless the month
//     is reconciled (variance 0), no UNVERIFIED entries, data
//     fresh (host-supplied asOf within the month close), and
//     available received + credits - spent - committed > 0.
//     Reserve arithmetic remains proposal-only, not adopted:
//     no reserve percentage is applied here.
//
// Pure/in-memory, no network/clock/storage/env; the host
// persists entries, supplies timestamps, and owns admin access
// (Mikey + HAL only for the private annex).

export const LEDGER_CURRENCY = "USD";
export const OUT_OF_POCKET_CAP_MINOR = 1000; // $10/month hard cap
export const PUBLIC_DELAY_DAYS = 15;

// Entry kinds. Revenue kinds for suppressed tiers are listed so
// they can be refused by name, never recorded.
export const ENTRY_KINDS = Object.freeze([
  "cash_received", "credit_granted", "credit_expired",
  "inference_cost", "hosting_tools_cost", "fee_refund_clawback",
  "out_of_pocket", "reserve_held", "reserve_released",
  "house_delivery", "reversal", "reconciliation",
]);
export const SUPPRESSED_REVENUE_KINDS = Object.freeze([
  "direct_revenue", "affiliate_revenue", "sponsor_revenue",
  "network_revenue", "gravity_revenue", "ethicalads_revenue",
  "carbon_revenue",
]);
export const ENTRY_STATUSES = Object.freeze([
  "received", "pending", "forecast", "unverified", "void",
]);

// Public allowlist (open-books-public-privacy.md section 2.1).
// Exhaustive: a field not listed here can never be published.
export const PUBLIC_MONTH_FIELDS = Object.freeze([
  "month", "cashReceivedNetUsd", "creditsGrantedUsd",
  "creditsExpiredUsd", "inferenceCostUsd", "hostingDomainToolsUsd",
  "feesRefundsClawbacksUsd", "outOfPocketUsd", "outOfPocketCapUsd",
  "reserveHeldUsd", "reserveReleasedUsd", "netMonthUsd",
  "cumulativeNetUsd", "paidInferenceBudgetNowUsd", "rung",
  "reconciledOn", "varianceUsd", "zeroCheck",
]);

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_MINOR = 100_000_000; // $1,000,000 sanity bound per entry

// Never-collect signals: keys or value shapes that must not
// enter the ledger in any field.
const NEVER_KEYS = new Set([
  "prompt", "code", "path", "filepath", "repo", "remote", "cwd",
  "email", "userid", "user_id", "accountid", "installid",
  "install_day_hash", "installdayhash", "ip", "ipaddress",
  "deviceid", "advertisingid", "password", "secret", "apikey",
  "api_key", "cardnumber", "bankaccount", "iban", "ssn", "taxid",
]);
const NEVER_VALUE = [
  /[^\s@]+@[^\s@]+\.[^\s@]+/,          // email-shaped
  /(^|\s)(\/home\/|\/Users\/|[A-Za-z]:\\)/, // filesystem path
  /\b(sk-|ghp_|AKIA)[A-Za-z0-9]/,       // secret-shaped
  /\b\d{13,19}\b/,                      // card-number-shaped
];

const isMinor = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_MINOR;
const isCount = (n) => Number.isInteger(n) && n >= 0 && n <= 10_000_000;

function isRealDate(value) {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d;
}

function scanNeverCollect(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return null;
  if (typeof value === "string")
    return NEVER_VALUE.some((re) => re.test(value)) ? "value" : null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = scanNeverCollect(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (NEVER_KEYS.has(key.toLowerCase().replace(/[^a-z_]/g, "")))
        return key;
      const hit = scanNeverCollect(item, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

// Validate one entry. Returns reasons[]; empty = recordable.
// Allowlist fields only: unknown fields are refused so a new
// field cannot silently enter (and later leak from) the ledger.
const ENTRY_FIELDS = new Set([
  "entryId", "month", "date", "kind", "status", "amountMinor",
  "currency", "counterparty", "externalRef", "reversesEntryId",
  "served", "viewable", "clicked", "notes", "recordedBy",
  "recordedAt",
]);

export function validateLedgerEntry(entry) {
  const reasons = [];
  if (!entry || typeof entry !== "object" || Array.isArray(entry))
    return ["entry_invalid"];
  for (const key of Object.keys(entry))
    if (!ENTRY_FIELDS.has(key)) reasons.push(`unknown_field:${key}`);
  if (typeof entry.entryId !== "string" || !SAFE_ID.test(entry.entryId))
    reasons.push("entry_id_invalid");
  if (typeof entry.month !== "string" || !MONTH.test(entry.month))
    reasons.push("month_invalid");
  if (!isRealDate(entry.date)) reasons.push("date_invalid");
  else if (typeof entry.month === "string" &&
      entry.date.slice(0, 7) !== entry.month)
    reasons.push("date_month_mismatch");
  if (SUPPRESSED_REVENUE_KINDS.includes(entry.kind))
    reasons.push("suppressed_revenue_kind");
  else if (!ENTRY_KINDS.includes(entry.kind))
    reasons.push("kind_invalid");
  const status = entry.status ?? "received";
  if (!ENTRY_STATUSES.includes(status)) reasons.push("status_invalid");
  if (!isMinor(entry.amountMinor)) reasons.push("amount_invalid");
  if ((entry.currency ?? LEDGER_CURRENCY) !== LEDGER_CURRENCY)
    reasons.push("currency_not_usd");
  if (entry.kind === "house_delivery") {
    // House delivery is zero-value by construction.
    if (entry.amountMinor !== 0) reasons.push("house_delivery_not_zero");
    for (const field of ["served", "viewable", "clicked"])
      if (entry[field] !== undefined && !isCount(entry[field]))
        reasons.push(`${field}_invalid`);
    if (isCount(entry.served) && isCount(entry.viewable) &&
        entry.viewable > entry.served)
      reasons.push("viewable_exceeds_served");
  }
  if (entry.kind === "reversal" &&
      (typeof entry.reversesEntryId !== "string" ||
       !SAFE_ID.test(entry.reversesEntryId)))
    reasons.push("reversal_target_invalid");
  if (typeof entry.recordedBy !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9 ._@-]{0,63}$/.test(entry.recordedBy))
    reasons.push("recorded_by_invalid");
  if (!isRealDate(String(entry.recordedAt ?? "").slice(0, 10)))
    reasons.push("recorded_at_invalid");
  if (entry.notes !== undefined &&
      (typeof entry.notes !== "string" || entry.notes.length > 500))
    reasons.push("notes_invalid");
  if (scanNeverCollect(entry)) reasons.push("never_collect_field");
  return reasons;
}

export function createLedger({ entries = [] } = {}) {
  const log = [];
  const ids = new Set();
  const externalRefs = new Set();

  function append(entry) {
    const reasons = validateLedgerEntry(entry);
    if (reasons.length) return { ok: false, reasons };
    if (ids.has(entry.entryId))
      return { ok: false, reasons: ["duplicate_entry_id"] };
    if (entry.externalRef !== undefined) {
      if (typeof entry.externalRef !== "string" ||
          !SAFE_ID.test(entry.externalRef))
        return { ok: false, reasons: ["external_ref_invalid"] };
      if (externalRefs.has(entry.externalRef))
        return { ok: false, reasons: ["duplicate_external_ref"] };
    }
    if (entry.kind === "reversal") {
      const target = log.find((e) => e.entryId === entry.reversesEntryId);
      if (!target) return { ok: false, reasons: ["reversal_target_missing"] };
      if (target.kind === "reversal")
        return { ok: false, reasons: ["cannot_reverse_reversal"] };
      if (entry.amountMinor !== target.amountMinor)
        return { ok: false, reasons: ["reversal_amount_mismatch"] };
    }
    const stored = Object.freeze({
      ...entry, status: entry.status ?? "received",
      currency: LEDGER_CURRENCY,
    });
    log.push(stored);
    ids.add(stored.entryId);
    if (stored.externalRef !== undefined)
      externalRefs.add(stored.externalRef);
    return { ok: true, entry: stored };
  }

  for (const entry of entries) {
    const result = append(entry);
    if (!result.ok)
      throw new Error(`invalid seed entry: ${result.reasons.join(",")}`);
  }

  // Effective entries: received only, reversals cancel targets.
  function effective(month = null) {
    const reversed = new Set(log.filter((e) => e.kind === "reversal" &&
      e.status === "received").map((e) => e.reversesEntryId));
    return log.filter((e) => e.status === "received" &&
      e.kind !== "reversal" && !reversed.has(e.entryId) &&
      (month === null || e.month === month));
  }

  function monthSummary(month) {
    const rows = effective(month);
    const sum = (kind) => rows.filter((e) => e.kind === kind)
      .reduce((total, e) => total + e.amountMinor, 0);
    const delivery = rows.filter((e) => e.kind === "house_delivery")
      .reduce((acc, e) => ({
        served: acc.served + (e.served ?? 0),
        viewable: acc.viewable + (e.viewable ?? 0),
        clicked: acc.clicked + (e.clicked ?? 0),
      }), { served: 0, viewable: 0, clicked: 0 });
    const cash = sum("cash_received");
    const fees = sum("fee_refund_clawback");
    const outOfPocket = sum("out_of_pocket");
    const netExcludingOutOfPocket =
      cash - fees + sum("credit_granted") - sum("credit_expired") -
      sum("inference_cost") - sum("hosting_tools_cost");
    const unverified = log.filter((e) => e.month === month &&
      e.status === "unverified").length;
    const reconciliation = [...log].reverse().find((e) =>
      e.month === month && e.kind === "reconciliation" &&
      e.status === "received");
    return {
      month,
      // Zero at house-only launch: no cash source is authorised,
      // house delivery contributes exactly 0.
      cashReceivedNetMinor: cash - fees,
      creditsGrantedMinor: sum("credit_granted"),
      creditsExpiredMinor: sum("credit_expired"),
      inferenceCostMinor: sum("inference_cost"),
      hostingDomainToolsMinor: sum("hosting_tools_cost"),
      feesRefundsClawbacksMinor: fees,
      outOfPocketMinor: outOfPocket,
      outOfPocketCapMinor: OUT_OF_POCKET_CAP_MINOR,
      outOfPocketCapBreached: outOfPocket > OUT_OF_POCKET_CAP_MINOR,
      reserveHeldMinor: sum("reserve_held"),
      reserveReleasedMinor: sum("reserve_released"),
      netMonthMinor: netExcludingOutOfPocket + outOfPocket,
      netExcludingOutOfPocketMinor: netExcludingOutOfPocket,
      houseDelivery: delivery,
      revenueMinor: cash - fees,
      unverifiedEntries: unverified,
      reconciledOn: reconciliation?.date ?? null,
      varianceMinor: reconciliation ? reconciliation.amountMinor : null,
      zeroActivity: rows.every((e) => e.kind === "reconciliation"),
    };
  }

  // Fail-closed paid-inference budget for a month. $0 unless
  // reconciled with zero variance, no unverified entries, no cap
  // breach, and received funds actually cover spend+commitments.
  function paidInferenceBudget(month, { committedMinor = 0 } = {}) {
    if (typeof month !== "string" || !MONTH.test(month) ||
        !isMinor(committedMinor))
      return { budgetMinor: 0, reason: "invalid_input" };
    const s = monthSummary(month);
    if (s.unverifiedEntries > 0)
      return { budgetMinor: 0, reason: "unverified_entries" };
    if (s.reconciledOn === null)
      return { budgetMinor: 0, reason: "not_reconciled" };
    if (s.varianceMinor !== 0)
      return { budgetMinor: 0, reason: "variance_nonzero" };
    if (s.outOfPocketCapBreached)
      return { budgetMinor: 0, reason: "out_of_pocket_cap_breached" };
    const available = s.cashReceivedNetMinor + s.creditsGrantedMinor -
      s.creditsExpiredMinor - s.inferenceCostMinor -
      s.hostingDomainToolsMinor - committedMinor;
    if (available <= 0)
      return { budgetMinor: 0, reason: "no_received_funds" };
    return { budgetMinor: available, reason: null };
  }

  // Public projection. BLOCKED until Mikey's recorded decision;
  // the decision fields are host-supplied and never inferred.
  function publicSummary(month, {
    publicApprovedBy = null, publicApprovedAt = null,
    asOf = null, rung = 0, cumulativeNetMinor = null,
  } = {}) {
    if (typeof publicApprovedBy !== "string" ||
        publicApprovedBy.length === 0 ||
        !isRealDate(String(publicApprovedAt ?? "").slice(0, 10)))
      return { ok: false, reason: "public_fields_mikey_decision_pending" };
    if (typeof month !== "string" || !MONTH.test(month) ||
        !isRealDate(asOf))
      return { ok: false, reason: "invalid_input" };
    // Closed months only, >=15 days after month end.
    const [y, m] = month.split("-").map(Number);
    const publishableFrom = Date.UTC(y, m, PUBLIC_DELAY_DAYS);
    if (Date.parse(`${asOf}T00:00:00Z`) < publishableFrom)
      return { ok: false, reason: "month_not_closed_or_delay" };
    const s = monthSummary(month);
    if (s.unverifiedEntries > 0 || s.reconciledOn === null ||
        s.varianceMinor !== 0)
      return { ok: false, reason: "not_reconciled_fail_closed" };
    const dollars = (minor) => {
      // Whole dollars, but never flip sign or hide a cap breach.
      const rounded = Math.round(minor / 100);
      if (minor !== 0 && (rounded === 0 ||
          Math.sign(rounded) !== Math.sign(minor)))
        return minor / 100;
      return rounded;
    };
    const budget = paidInferenceBudget(month);
    const summary = {
      month,
      cashReceivedNetUsd: dollars(s.cashReceivedNetMinor),
      creditsGrantedUsd: dollars(s.creditsGrantedMinor),
      creditsExpiredUsd: dollars(s.creditsExpiredMinor),
      inferenceCostUsd: dollars(s.inferenceCostMinor),
      hostingDomainToolsUsd: dollars(s.hostingDomainToolsMinor),
      feesRefundsClawbacksUsd: dollars(s.feesRefundsClawbacksMinor),
      outOfPocketUsd: s.outOfPocketCapBreached
        ? s.outOfPocketMinor / 100 : dollars(s.outOfPocketMinor),
      outOfPocketCapUsd: OUT_OF_POCKET_CAP_MINOR / 100,
      reserveHeldUsd: dollars(s.reserveHeldMinor),
      reserveReleasedUsd: dollars(s.reserveReleasedMinor),
      netMonthUsd: dollars(s.netMonthMinor),
      cumulativeNetUsd: cumulativeNetMinor === null
        ? dollars(s.netMonthMinor) : dollars(cumulativeNetMinor),
      paidInferenceBudgetNowUsd: dollars(budget.budgetMinor),
      rung: Number.isInteger(rung) && rung >= 0 && rung <= 4 ? rung : 0,
      reconciledOn: s.reconciledOn,
      varianceUsd: 0,
      zeroCheck: s.zeroActivity ? "checked, $0 activity" : null,
    };
    // Allowlist projection guard: exactly the public fields.
    for (const key of Object.keys(summary))
      if (!PUBLIC_MONTH_FIELDS.includes(key)) delete summary[key];
    return { ok: true, summary };
  }

  return {
    append,
    entries: () => [...log],
    monthSummary,
    paidInferenceBudget,
    publicSummary,
  };
}
