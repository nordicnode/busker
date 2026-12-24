// Credits legal gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported credits 6,286 B ok24 — exact paste
// never arrived HAL-side, selective repo-native landing, not
// verbatim). Provider credits are never cash, never prospective
// spend, unknown expiry spends $0. Policy, not legal clearance;
// spendAuthorized is always false here.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
function get(o, k) { try { return { ok: true, v: o?.[k] }; } catch { return { ok: false }; } }
function rec(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function validDay(v) {
  if (typeof v !== "string" || !DAY.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
function deny(reason) {
  return Object.freeze({ spendableMicros: 0, reason,
    spendAuthorized: false, cashValue: false, disclosure: null });
}
export function evaluateCreditsGrant(grant, today) {
  if (!rec(grant) || !validDay(today)) return deny("junk_grant");
  const f = {};
  for (const k of ["provider","amountMicros","received","expiresDay",
    "cashValue","transferable","termsReviewed","overagePossible",
    "hardCap","spendAuthorized"]) {
    const r = get(grant, k); if (!r.ok) return deny("junk_grant"); f[k] = r.v;
  }
  if (typeof f.provider !== "string" || !TOKEN.test(f.provider))
    return deny("junk_provider");
  if (!Number.isSafeInteger(f.amountMicros) || f.amountMicros <= 0)
    return deny("junk_amount");
  if (f.cashValue !== false) return deny("credits_are_not_cash");
  if (f.transferable !== false) return deny("credits_not_transferable");
  if (f.termsReviewed !== true) return deny("terms_unreviewed");
  if (f.received !== true) return deny("prospective_credits");
  if (!validDay(f.expiresDay)) return deny("unknown_expiry");
  if (f.expiresDay < today) return deny("expired");
  if (f.overagePossible === true && f.hardCap !== true)
    return deny("uncapped_overage");
  if (f.spendAuthorized === true) return deny("spend_not_authorized_here");
  return Object.freeze({ spendableMicros: f.amountMicros, reason: "received",
    spendAuthorized: false, cashValue: false,
    disclosure: `Provider credits (${f.provider}), no cash value, ` +
      `non-transferable, expire ${f.expiresDay}.` });
}
export function validateCreditsClaimText(text) {
  if (typeof text !== "string" || !text || text.length > 280)
    return Object.freeze({ ok: false, reason: "junk_text" });
  const low = text.toLowerCase();
  if (["cash","refund","withdraw","sell your credits","guaranteed"]
      .some((b) => low.includes(b)) && !low.includes("no cash"))
    return Object.freeze({ ok: false, reason: "overclaim" });
  if (!low.includes("no cash") || !low.includes("expire"))
    return Object.freeze({ ok: false, reason: "missing_disclosure" });
  return Object.freeze({ ok: true, reason: "ok" });
}
