// Paid-pool legal gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported pool 11,388 B ok35 — exact paste
// never arrived HAL-side, selective repo-native landing, not
// verbatim). Zero-loss: paid Free/Guest is offered only from
// revenue/credits already received, never prospective sponsor
// money, never Mikey, fail-closed $0. Policy, not legal
// clearance; enables no provider, spend or serving.
export const POOL_DAILY_CAP_MICROS = 1_000_000; // $1/day hard cap
const DAY = /^\d{4}-\d{2}-\d{2}$/;
function get(o, k) { try { return { ok: true, v: o?.[k] }; } catch { return { ok: false }; } }
function rec(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function micros(v) { return Number.isSafeInteger(v) && v >= 0 ? v : null; }
function validDay(v) {
  if (typeof v !== "string" || !DAY.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
function deny(reason) {
  return Object.freeze({ allowed: false, poolUsdMicros: 0, reason,
    fallback: "promo_or_byok", spendAuthorized: false, claim: null });
}
export function evaluatePaidPool(state) {
  if (!rec(state)) return deny("junk_state");
  const f = {};
  for (const k of ["day","today","tier","paused","sponsorPaidReceived",
    "poolUsdMicros","revenueReceivedMicros","creditsReceivedMicros",
    "infraMicros","activeFreeUsersSource"]) {
    const r = get(state, k); if (!r.ok) return deny("junk_state"); f[k] = r.v;
  }
  if (f.paused !== false) return deny("paused_or_unknown");
  if (!["free","guest"].includes(f.tier)) return deny("tier_not_eligible");
  if (!validDay(f.day) || !validDay(f.today) || f.day !== f.today)
    return deny("stale_or_junk_day");
  const pool = micros(f.poolUsdMicros), rev = micros(f.revenueReceivedMicros),
    cred = micros(f.creditsReceivedMicros), infra = micros(f.infraMicros);
  if (pool === null || rev === null || cred === null || infra === null)
    return deny("junk_figures");
  if (pool === 0) return deny("pool_empty");
  if (pool > POOL_DAILY_CAP_MICROS) return deny("over_daily_cap");
  if (f.sponsorPaidReceived !== true) return deny("sponsor_not_received");
  if (f.activeFreeUsersSource !== "server") return deny("share_not_server_counted");
  // Received-only funding: pool may not exceed received revenue +
  // credits minus infra. BigInt so huge figures cannot overflow
  // into validity.
  if (BigInt(pool) > BigInt(rev) + BigInt(cred) - BigInt(infra))
    return deny("pool_exceeds_received");
  return Object.freeze({ allowed: true, poolUsdMicros: pool,
    reason: "funded_by_received", fallback: null, spendAuthorized: false,
    claim: "Paid pool funded only by sponsor revenue/credits already received." });
}
const BANNED = ["guaranteed","unlimited","free forever","always free",
  "sponsor will pay","coming soon: paid","debt","borrow"];
export function validatePoolClaimText(text) {
  if (typeof text !== "string" || text.length === 0 || text.length > 280)
    return Object.freeze({ ok: false, reason: "junk_text" });
  const low = text.toLowerCase();
  if (BANNED.some((b) => low.includes(b)))
    return Object.freeze({ ok: false, reason: "overclaim" });
  if (!low.includes("received"))
    return Object.freeze({ ok: false, reason: "missing_received_qualifier" });
  return Object.freeze({ ok: true, reason: "ok" });
}
