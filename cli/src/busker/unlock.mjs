// Sponsor unlock gate, CLI snapshot form (Space93 selective landing,
// adapted to main). Aligned with backend evaluateSponsorUnlock:
// settled cash + credits already received (net of expiry) only;
// pledged/invoiced/forecast/signed-unpaid count $0; out-of-pocket
// $10/mo is a ceiling never a budget; reserve proposal not applied,
// only host-supplied reserve held net of releases subtracted.
// Fail-closed pool $0: missing/stale/unreconciled/variance/unverified/
// cap breach/malformed all lock. Pure, no network/storage/env/clock.
export const UNLOCK_POOL_DEFAULT_MINOR = 0;
export const OUT_OF_POCKET_CAP_MINOR = 1000;
export const UNLOCK_STALE_AFTER_DAYS = 7;
export const UNLOCK_CURRENCY = "USD";
export const UNLOCK_HELP = "usage: busker unlock [--json]\n\nShow sponsor unlock pool from settled cash / credits received only. Pool $0 by default, fail-closed. No network.\n";
const MAX_MINOR = 100_000_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isMinor = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_MINOR;
const parseDate = (v) => {
  if (typeof v !== "string" || !DATE.test(v)) return null;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt.getTime() : null;
};
const AMOUNT_FIELDS = ["settledCashMinor","cashReceivedNetMinor","creditsMinor","creditsGrantedMinor","creditsExpiredMinor","spentMinor","inferenceCostMinor","hostingToolsMinor","hostingDomainToolsMinor","committedMinor","reserveHeldMinor","reserveReleasedMinor","outOfPocketMinor","pendingMinor","pledgedMinor","invoicedMinor","forecastMinor","projectedMinor","signedUnpaidMinor"];
const NON_SETTLED = ["pendingMinor","pledgedMinor","invoicedMinor","forecastMinor","projectedMinor","signedUnpaidMinor"];

export function evaluateUnlock(snapshot, options = {}) {
  const { asOf = null, flightDaysRemaining = null, spentTodayMinor = 0 } =
    options && typeof options === "object" ? options : {};
  const reasons = [];
  const s = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot : null;
  if (!s) reasons.push("missing_snapshot");
  const snap = s ?? {};
  if (snap.currency !== undefined && snap.currency !== UNLOCK_CURRENCY) reasons.push("invalid_input");
  for (const f of AMOUNT_FIELDS) if (snap[f] !== undefined && !isMinor(snap[f])) reasons.push("invalid_input");
  if (snap.unverifiedEntries !== undefined && !(Number.isInteger(snap.unverifiedEntries) && snap.unverifiedEntries >= 0)) reasons.push("invalid_input");
  if (!isMinor(spentTodayMinor)) reasons.push("invalid_input");
  if (flightDaysRemaining !== null && !(Number.isInteger(flightDaysRemaining) && flightDaysRemaining > 0 && flightDaysRemaining <= 3660)) reasons.push("invalid_input");
  // Credits: exactly one representation, never double-counted.
  const reps = [snap.creditsMinor !== undefined, snap.credits !== undefined,
    snap.creditsGrantedMinor !== undefined || snap.creditsExpiredMinor !== undefined].filter(Boolean).length;
  if (reps > 1) reasons.push("invalid_input");
  const asOfMs = parseDate(asOf);
  let creditsMinor = 0, creditsExcludedMinor = 0;
  if (snap.creditsGrantedMinor !== undefined || snap.creditsExpiredMinor !== undefined) {
    creditsMinor = (snap.creditsGrantedMinor ?? 0) - (snap.creditsExpiredMinor ?? 0);
    creditsExcludedMinor = snap.creditsExpiredMinor ?? 0;
  } else if (snap.creditsMinor !== undefined) {
    const exp = parseDate(snap.creditExpiresOn);
    if (snap.creditsMinor > 0 && exp === null) reasons.push("invalid_input");
    else if (exp !== null && asOfMs !== null && exp < asOfMs) creditsExcludedMinor = snap.creditsMinor;
    else creditsMinor = snap.creditsMinor;
  } else if (snap.credits !== undefined) {
    if (!Array.isArray(snap.credits)) reasons.push("invalid_input");
    else for (const c of snap.credits) {
      if (!c || typeof c !== "object" || !isMinor(c.amountMinor) ||
          (c.status !== undefined && c.status !== "granted" && c.status !== "received")) { reasons.push("invalid_input"); continue; }
      const exp = parseDate(c.expiresOn);
      if (c.amountMinor > 0 && exp === null) reasons.push("invalid_input");
      else if (exp !== null && asOfMs !== null && exp < asOfMs) creditsExcludedMinor += c.amountMinor;
      else creditsMinor += c.amountMinor;
    }
  }
  if (!isMinor(creditsMinor)) creditsMinor = 0;
  if (!isMinor(creditsExcludedMinor)) creditsExcludedMinor = 0;
  const reconciledMs = parseDate(snap.reconciledOn);
  if (snap.reconciledOn === undefined || snap.reconciledOn === null) reasons.push("not_reconciled");
  else if (reconciledMs === null) reasons.push("invalid_input");
  if (snap.varianceMinor === undefined || snap.varianceMinor === null) reasons.push("not_reconciled");
  else if (!Number.isInteger(snap.varianceMinor)) reasons.push("invalid_input");
  else if (snap.varianceMinor !== 0) reasons.push("variance_nonzero");
  if ((snap.unverifiedEntries ?? 0) > 0) reasons.push("unverified_entries");
  if (asOfMs === null || reconciledMs === null || reconciledMs > asOfMs ||
      asOfMs - reconciledMs > UNLOCK_STALE_AFTER_DAYS * 86400000) reasons.push("stale_data");
  if ((snap.outOfPocketMinor ?? 0) > OUT_OF_POCKET_CAP_MINOR) reasons.push("out_of_pocket_cap_breached");
  if (snap.hostingToolsMinor !== undefined && snap.hostingDomainToolsMinor !== undefined &&
      snap.hostingToolsMinor !== snap.hostingDomainToolsMinor) reasons.push("invalid_input");
  // Echoed amounts are valid-or-0: junk input must never leak back
  // through the verdict (fuzz Space97).
  const minorOr0 = (v) => (isMinor(v) ? v : 0);
  const settledCashMinor = minorOr0(snap.settledCashMinor ?? snap.cashReceivedNetMinor ?? 0);
  const hostingMinor = minorOr0(snap.hostingDomainToolsMinor ?? snap.hostingToolsMinor ?? 0);
  const spentMinor = minorOr0(snap.spentMinor) + minorOr0(snap.inferenceCostMinor) + hostingMinor;
  const committedMinor = minorOr0(snap.committedMinor);
  const reserveHeldMinor = Math.max(0, minorOr0(snap.reserveHeldMinor) - minorOr0(snap.reserveReleasedMinor));
  const ignoredNonSettledMinor = NON_SETTLED.reduce((a, f) => a + (isMinor(snap[f]) ? snap[f] : 0), 0);
  const availableMinor = settledCashMinor + creditsMinor - spentMinor - committedMinor - reserveHeldMinor;
  if (availableMinor <= 0) reasons.push("no_settled_funds");
  const unique = [...new Set(reasons)];
  const poolMinor = unique.length === 0 ? availableMinor : 0;
  const dailySubCapMinor = poolMinor > 0 && flightDaysRemaining !== null
    ? Math.min(poolMinor, Math.ceil(poolMinor / flightDaysRemaining * 1.2)) : null;
  return Object.freeze({
    unlocked: poolMinor > 0, poolMinor, currency: UNLOCK_CURRENCY,
    reasons: Object.freeze(unique), settledCashMinor, creditsMinor,
    creditsNetMinor: creditsMinor, settledFundsMinor: settledCashMinor + creditsMinor,
    creditsExcludedMinor, spentMinor, committedMinor, reserveHeldMinor,
    ignoredNonSettledMinor, outOfPocketMinor: minorOr0(snap.outOfPocketMinor),
    outOfPocketCapMinor: OUT_OF_POCKET_CAP_MINOR, dailySubCapMinor,
    spentTodayMinor: isMinor(spentTodayMinor) ? spentTodayMinor : 0,
    reconciledOn: reconciledMs === null ? null : snap.reconciledOn,
    asOf: asOfMs === null ? null : asOf,
  });
}

export function canSpendUnlock(snapshot, amountMinor, options = {}) {
  const verdict = evaluateUnlock(snapshot, options);
  const no = (reason) => Object.freeze({ allowed: false, reason, poolMinor: verdict.poolMinor, remainingAfterMinor: null, verdict });
  if (!Number.isInteger(amountMinor) || amountMinor <= 0 || amountMinor > MAX_MINOR) return no("invalid_amount");
  if (!verdict.unlocked) return no(verdict.reasons[0] ?? "locked");
  if (amountMinor > verdict.poolMinor) return no("exceeds_pool");
  if (verdict.dailySubCapMinor !== null && verdict.spentTodayMinor + amountMinor > verdict.dailySubCapMinor) return no("daily_sub_cap_reached");
  return Object.freeze({ allowed: true, reason: null, poolMinor: verdict.poolMinor, remainingAfterMinor: verdict.poolMinor - amountMinor, verdict });
}

export function createUnlockGate({ getSnapshot = () => null, snapshot = null, asOf = null, flightDaysRemaining = null } = {}) {
  let spent = 0;
  const current = () => {
    const base = snapshot ?? getSnapshot();
    if (!base || typeof base !== "object") return base;
    return { ...base, committedMinor: (isMinor(base.committedMinor) ? base.committedMinor : 0) + spent };
  };
  const opts = () => ({ asOf, flightDaysRemaining, spentTodayMinor: spent });
  return Object.freeze({
    evaluate: () => evaluateUnlock(current(), opts()),
    canSpend: (a) => canSpendUnlock(current(), a, opts()),
    trySpend(a) { const r = canSpendUnlock(current(), a, opts()); if (r.allowed) spent += a; return r; },
    spentThisSessionMinor: () => spent,
  });
}

const dollars = (m) => `$${(m / 100).toFixed(2)}`;
export function formatUnlockReport(verdict) {
  const v = verdict ?? evaluateUnlock(null);
  return [
    "Sponsor unlock gate (settled cash + credits received)",
    `Paid Free/Guest inference: ${v.unlocked ? "unlocked" : "locked"}`,
    `Pool: ${dollars(v.poolMinor)} (settled cash ${dollars(v.settledCashMinor)}, credits ${dollars(v.creditsMinor)}, spent ${dollars(v.spentMinor)}, committed ${dollars(v.committedMinor)}, reserve held ${dollars(v.reserveHeldMinor)})`,
    `Ignored (not settled, counts $0): ${dollars(v.ignoredNonSettledMinor)}`,
    `Out-of-pocket: ${dollars(v.outOfPocketMinor)} of ${dollars(v.outOfPocketCapMinor)} cap (ceiling, not a budget)`,
    v.dailySubCapMinor === null ? "Daily sub-cap: none (no flight length supplied)" : `Daily sub-cap: ${dollars(v.dailySubCapMinor)} (spent today ${dollars(v.spentTodayMinor)})`,
    v.reasons.length ? `Locked reasons: ${v.reasons.join(", ")}` : "Locked reasons: none",
    "House ads only at launch; revenue $0 until settled cash or credits are received and reconciled.",
  ].join("\n") + "\n";
}

export function runUnlock(argv = [], { snapshot = null, asOf = null, flightDaysRemaining = null, stdout = () => {}, stderr = () => {} } = {}) {
  const args = [...argv];
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) { stdout(UNLOCK_HELP); return 0; }
  const json = args.includes("--json");
  if (args.filter((a) => a !== "--json").length) { stderr(`busker unlock: takes no arguments\n${UNLOCK_HELP}`); return 2; }
  const verdict = evaluateUnlock(snapshot, { asOf, flightDaysRemaining });
  stdout(json ? JSON.stringify(verdict, null, 2) + "\n" : formatUnlockReport(verdict));
  return 0;
}
