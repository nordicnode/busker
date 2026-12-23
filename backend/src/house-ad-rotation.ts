// House-ad rotation fairness (BIZ nordicnode0010@gmail.com). Selective
// TS port of exact paste busker-house-ad-rotation-20261223-v1.py
// (7,595 B, sha256 4d3b1b33…) + tests (6,513 B, 76635810…, 34 checks).
// Inert, not wired to serving (ads/next + waterfall stay authoritative,
// cap6/day/user total, serving disabled): least-shown deterministic,
// sponsor one equal-weight entry only when flat $50 received_cleared
// in its week, max1/week, cap <=3/ad/day lower-only, opt-in off
// default, CI/non-TTY silent, no CPM, aggregate counts only.
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
export const SPONSOR_WEEK_CENTS = 5000, SPONSOR_WEEK_DAYS = 7;
export const DEFAULT_FREQ_CAP_PER_DAY = 3;
export class RotationError extends Error {}
const int = (n: string, v: unknown, min = 0): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min)
    throw new RotationError(`${n} int >= ${min}`);
  return v;
};
export interface RotationAd {
  ad_id: string; kind?: "house" | "sponsor"; enabled?: boolean;
  pricing_model?: string; amount_cents?: number | null;
  payment_status?: string; paid_received_cents?: number;
  week_start_day?: number | null; frequency_cap_per_day?: number;
}
export interface RotationContext {
  day: number; opt_in?: boolean; is_ci?: boolean; is_tty?: boolean;
  shown_today?: Record<string, number>;
  shown_total?: Record<string, number>;
}
const cap = (a: RotationAd) => a.frequency_cap_per_day ?? DEFAULT_FREQ_CAP_PER_DAY;
function validateAd(a: RotationAd): void {
  if (!ID.test(a.ad_id ?? "")) throw new RotationError("ad_id slug");
  const kind = a.kind ?? "house";
  if (!["house", "sponsor"].includes(kind)) throw new RotationError("kind");
  if (a.enabled !== undefined && typeof a.enabled !== "boolean")
    throw new RotationError("enabled bool");
  if ((a.pricing_model ?? "flat") !== "flat")
    throw new RotationError("flat only; CPM/CPC rejected");
  int("frequency_cap_per_day", cap(a), 1);
  if (cap(a) > DEFAULT_FREQ_CAP_PER_DAY)
    throw new RotationError("frequency cap may only be lowered");
  int("paid_received_cents", a.paid_received_cents ?? 0);
  if (kind === "house") {
    if (![null, undefined, 0].includes(a.amount_cents))
      throw new RotationError("house ads carry no price");
    if (a.week_start_day != null)
      throw new RotationError("house ads have no sponsor week");
  } else {
    if (a.amount_cents !== SPONSOR_WEEK_CENTS)
      throw new RotationError("sponsor week flat 5000 cents");
    int("week_start_day", a.week_start_day);
  }
}
const inWeek = (a: RotationAd, day: number) =>
  (a.week_start_day ?? -Infinity) <= day
  && day < (a.week_start_day ?? -Infinity) + SPONSOR_WEEK_DAYS;
const sponsorPaid = (a: RotationAd) =>
  a.payment_status === "received_cleared"
  && (a.paid_received_cents ?? 0) >= SPONSOR_WEEK_CENTS;
export function eligibleRotationAds(
  ads: readonly RotationAd[], ctx: RotationContext,
): RotationAd[] {
  int("day", ctx.day);
  for (const [n, counts] of [["shown_today", ctx.shown_today],
    ["shown_total", ctx.shown_total]] as const)
    for (const [id, v] of Object.entries(counts ?? {})) int(`${n}[${id}]`, v);
  const seen = new Set<string>();
  for (const a of ads) {
    validateAd(a);
    if (seen.has(a.ad_id)) throw new RotationError(`duplicate ${a.ad_id}`);
    seen.add(a.ad_id);
  }
  if (ads.filter((a) => a.kind === "sponsor" && inWeek(a, ctx.day)).length > 1)
    throw new RotationError("max 1 sponsor per week");
  if (ctx.is_ci || ctx.is_tty === false || !ctx.opt_in) return [];
  return ads.filter((a) => a.enabled !== false
    && (a.kind !== "sponsor" || (inWeek(a, ctx.day) && sponsorPaid(a)))
    && (ctx.shown_today?.[a.ad_id] ?? 0) < cap(a));
}
export function chooseRotationAd(
  ads: readonly RotationAd[], ctx: RotationContext,
): string | null {
  const eligible = eligibleRotationAds(ads, ctx);
  if (!eligible.length) return null;
  return [...eligible].sort((x, y) =>
    (ctx.shown_total?.[x.ad_id] ?? 0) - (ctx.shown_total?.[y.ad_id] ?? 0)
    || (ctx.shown_today?.[x.ad_id] ?? 0) - (ctx.shown_today?.[y.ad_id] ?? 0)
    || x.ad_id.localeCompare(y.ad_id))[0]!.ad_id;
}
export function recordRotation(
  ctx: RotationContext, adId: string,
): Required<RotationContext> {
  const today = { ...ctx.shown_today }, total = { ...ctx.shown_total };
  today[adId] = (today[adId] ?? 0) + 1;
  total[adId] = (total[adId] ?? 0) + 1;
  return { day: ctx.day, opt_in: ctx.opt_in ?? false,
    is_ci: ctx.is_ci ?? false, is_tty: ctx.is_tty ?? true,
    shown_today: today, shown_total: total };
}
export function rotationFairnessReport(
  ads: readonly RotationAd[], ctx: RotationContext,
) {
  const eligible = eligibleRotationAds(ads, ctx);
  const counts: Record<string, number> = {};
  for (const a of eligible) counts[a.ad_id] = ctx.shown_total?.[a.ad_id] ?? 0;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const share: Record<string, number> = {};
  for (const [k, v] of Object.entries(counts))
    share[k] = total ? Math.floor(v * 10000 / total) : 0;
  return { eligible: Object.keys(counts).sort(), counts, total_shown: total,
    spread: Object.keys(counts).length
      ? Math.max(...Object.values(counts)) - Math.min(...Object.values(counts))
      : 0,
    share_bps: share,
    sponsor_eligible: eligible.some((a) => a.kind === "sponsor"),
    pricing: "flat" as const, impressions_guaranteed: false };
}
