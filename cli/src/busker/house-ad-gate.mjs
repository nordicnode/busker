// House-ad legal gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported house 6,455 B sha256 588e556e… ok19
// — exact paste never arrived HAL-side, selective repo-native
// landing, not verbatim). House ads are never revenue, never a
// sponsor, placeholders serve nothing, serving stays disabled
// (destinations/approver are Mikey's undecided call). Policy,
// not legal clearance.
import { HOUSE_AD_DAILY_CAP, HOUSE_AD_FIRST_TURNS_SUPPRESSED }
  from "./overlay.mjs";
import { extractContextTags } from "./context-tags.mjs";
function get(o, k) { try { return { ok: true, v: o?.[k] }; } catch { return { ok: false }; } }
function rec(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function deny(reason, tags = Object.freeze({})) {
  return Object.freeze({ eligible: false, servable: false, reason,
    revenueMicros: 0, isSponsor: false, tags });
}
export function evaluateHouseAd(creative, context) {
  if (!rec(creative) || !rec(context)) return deny("junk_input");
  const c = {}, x = {};
  for (const k of ["kind","label","revenueMicros","sponsorPaid",
    "destination","headline"]) {
    const r = get(creative, k); if (!r.ok) return deny("junk_input"); c[k] = r.v;
  }
  for (const k of ["tier","turn","shownToday","signals","paused"]) {
    const r = get(context, k); if (!r.ok) return deny("junk_input"); x[k] = r.v;
  }
  if (x.paused !== false) return deny("paused_or_unknown");
  if (c.kind !== "house") return deny("not_house");
  if (c.label !== "House ad") return deny("unlabelled");
  if (c.revenueMicros !== 0) return deny("house_is_not_revenue");
  if (c.sponsorPaid !== false) return deny("house_is_not_sponsor");
  if (typeof c.headline !== "string" || !c.headline ||
      c.headline.length > 120 || /[\u0000-\u001f\u007f]/.test(c.headline))
    return deny("junk_headline");
  if (!["free","guest"].includes(x.tier)) return deny("tier_not_eligible");
  if (!Number.isSafeInteger(x.turn) || x.turn <= HOUSE_AD_FIRST_TURNS_SUPPRESSED)
    return deny("first_turns_suppressed");
  if (!Number.isSafeInteger(x.shownToday) || x.shownToday < 0 ||
      x.shownToday >= HOUSE_AD_DAILY_CAP) return deny("daily_cap");
  let tags;
  try { tags = Object.freeze(extractContextTags(rec(x.signals) ? x.signals : {})); }
  catch { return deny("junk_signals"); }
  // Eligible for house rotation, but never servable from here:
  // placeholder destinations serve nothing and real destinations
  // await Mikey's decision with serving disabled.
  const placeholder = c.destination === null ||
    (typeof c.destination === "string" &&
     /^https:\/\/[^/]+\.example(\/|$)/.test(c.destination));
  return Object.freeze({ eligible: true, servable: false,
    reason: placeholder ? "placeholder_serves_nothing" : "serving_disabled",
    revenueMicros: 0, isSponsor: false, tags });
}
export function validateHouseClaimText(text) {
  if (typeof text !== "string" || !text || text.length > 280)
    return Object.freeze({ ok: false, reason: "junk_text" });
  const low = text.toLowerCase();
  if (["sponsor revenue","advertiser paid","ad revenue","sponsored by"]
      .some((b) => low.includes(b)))
    return Object.freeze({ ok: false, reason: "house_overclaim" });
  if (!low.includes("house ad"))
    return Object.freeze({ ok: false, reason: "missing_house_label" });
  return Object.freeze({ ok: true, reason: "ok" });
}
