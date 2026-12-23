// Sponsor unlock gate (Space93 selective landing, adapted to main).
// Pool $0 by default, fail-closed. Only settled cash received (net of
// clawbacks) plus credits already granted net of expiry count; pledges,
// invoices, forecasts, house delivery and out-of-pocket count $0.
// A host-supplied recorded decision with an allowance cap is required;
// no formula, pricing, outreach or spend is invented or authorised here.
// Pure: no network/clock/storage/env. Serving remains disabled.
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_MINOR = 100_000_000;
const isMinor = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_MINOR;
const isRealDate = (v) => {
  if (typeof v !== "string" || !DATE.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};
const locked = (reason, extra = {}) => Object.freeze({ unlocked: false, poolMinor: 0, reason, ...extra });
const FIELDS = new Set(["approvedBy", "approvedAt", "allowanceCapMinor", "validUntil"]);

export function validateUnlockDecision(decision, asOf) {
  if (!decision || typeof decision !== "object" || Array.isArray(decision))
    return "sponsor_unlock_decision_pending";
  for (const k of Object.keys(decision)) if (!FIELDS.has(k)) return `unknown_field:${k}`;
  if (typeof decision.approvedBy !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9 ._@-]{0,63}$/.test(decision.approvedBy) ||
      !isRealDate(String(decision.approvedAt ?? "").slice(0, 10)))
    return "sponsor_unlock_decision_pending";
  if (!isRealDate(asOf)) return "invalid_input";
  if (String(decision.approvedAt).slice(0, 10) > asOf) return "decision_not_yet_effective";
  if (decision.validUntil !== undefined) {
    if (!isRealDate(decision.validUntil)) return "invalid_input";
    if (asOf > decision.validUntil) return "decision_expired";
  }
  if (!isMinor(decision.allowanceCapMinor) || decision.allowanceCapMinor === 0)
    return "allowance_formula_undecided";
  return null;
}

export function evaluateSponsorUnlock({ ledger = null, month = null, decision = null, asOf = null, committedMinor = 0 } = {}) {
  if (typeof month !== "string" || !MONTH.test(month) || !isMinor(committedMinor) ||
      !ledger || typeof ledger.monthSummary !== "function") return locked("invalid_input");
  const dr = validateUnlockDecision(decision, asOf);
  if (dr) return locked(dr);
  let s;
  try { s = ledger.monthSummary(month); } catch { return locked("invalid_input"); }
  if (!s || typeof s !== "object") return locked("invalid_input");
  if (!Number.isInteger(s.cashReceivedNetMinor)) return locked("invalid_input");
  for (const f of ["creditsGrantedMinor", "creditsExpiredMinor", "inferenceCostMinor", "hostingDomainToolsMinor", "reserveHeldMinor", "reserveReleasedMinor"])
    if (s[f] !== undefined && !isMinor(s[f])) return locked("invalid_input");
  if ((s.unverifiedEntries ?? 0) > 0) return locked("unverified_entries");
  if (s.reconciledOn === null || s.reconciledOn === undefined) return locked("not_reconciled");
  if (s.varianceMinor !== 0) return locked("variance_nonzero");
  if (s.outOfPocketCapBreached) return locked("out_of_pocket_cap_breached");
  const settledCashNetMinor = s.cashReceivedNetMinor;
  const creditsNetMinor = (s.creditsGrantedMinor ?? 0) - (s.creditsExpiredMinor ?? 0);
  const settledFundsMinor = settledCashNetMinor + creditsNetMinor;
  const spentMinor = (s.inferenceCostMinor ?? 0) + (s.hostingDomainToolsMinor ?? 0);
  const reserveHeldNetMinor = Math.max(0, (s.reserveHeldMinor ?? 0) - (s.reserveReleasedMinor ?? 0));
  const detail = { settledCashNetMinor, creditsNetMinor, settledFundsMinor, spentMinor, reserveHeldNetMinor, allowanceCapMinor: decision.allowanceCapMinor };
  if (settledFundsMinor <= 0) return locked("no_settled_funds", detail);
  const availableMinor = settledFundsMinor - spentMinor - committedMinor - reserveHeldNetMinor;
  if (availableMinor <= 0) return locked("pool_exhausted", detail);
  return Object.freeze({ unlocked: true, poolMinor: Math.min(decision.allowanceCapMinor, availableMinor), reason: null, ...detail });
}

export function createUnlockGate({ ledger = null, decision = null } = {}) {
  let current = decision;
  return Object.freeze({
    evaluate: (month, options = {}) => evaluateSponsorUnlock({ ledger, month, decision: current, ...options }),
    setDecision(next) { current = next ?? null; },
    decision: () => current,
  });
}
