// Sponsor weekly report (BIZ nordicnode0010@gmail.com). Selective TS
// port of exact paste busker-sponsor-report-20261223-v1.py (9,750 B,
// sha256 91558f0e…) + tests (5,916 B, 4df0e75a…, 39 checks). Inert,
// not wired/sent: flat $50/week founding, max1/week, aggregate-only,
// metrics TBD never invented, remedy sponsor choice, unpaid fails
// closed, refund <= received. No duplicate sponsor-invoice/renewal.
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const WEEK = /^W(?:[1-9]|10)$/;
export const SPONSOR_PRICE_CENTS = 5000;
const TERM = 7, DAILY = [715, 715, 714, 714, 714, 714, 714];
const FORBIDDEN = new Set(["user","user_id","username","email","phone",
  "full_name","name","address","ip","ip_address","device_id","repo",
  "repo_ref","code","source","prompt","trace","session_id","api_key",
  "token","password","secret","cookie"]);
export class ReportError extends Error {}
const int = (n: string, v: unknown, lo = 0, hi = Infinity): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi)
    throw new ReportError(`${n} integer ${lo}..${hi}`);
  return v;
};
export interface DailyRow { day: number; impressions: number; clicks: number }
export function validateDaily(daily: unknown): DailyRow[] {
  if (!Array.isArray(daily)) throw new ReportError("daily must be a list");
  const seen = new Set<number>(), out: DailyRow[] = [];
  for (const row of daily) {
    if (typeof row !== "object" || row === null || Array.isArray(row))
      throw new ReportError("daily row object");
    const r = row as Record<string, unknown>;
    const bad = Object.keys(r).filter((k) => FORBIDDEN.has(k.toLowerCase()));
    if (bad.length) throw new ReportError(`forbidden keys ${bad}`);
    if (Object.keys(r).sort().join() !== "clicks,day,impressions")
      throw new ReportError("daily keys exactly day/impressions/clicks");
    const day = int("day", r.day, 0, TERM - 1);
    if (seen.has(day)) throw new ReportError(`duplicate day ${day}`);
    seen.add(day);
    const impressions = int("impressions", r.impressions);
    const clicks = int("clicks", r.clicks);
    if (clicks > impressions) throw new ReportError("clicks > impressions");
    out.push({ day, impressions, clicks });
  }
  return out.sort((a, b) => a.day - b.day);
}
export interface SponsorReportInput {
  sponsor_ref: string; week_label: string;
  received_cents: number | null; served_days: number; daily: unknown;
  pricing_model?: string; price_cents?: number;
  active_sponsor_count?: number;
  metrics_threshold_impressions?: number | null;
  remedy_choice?: "roll_forward" | "refund" | null;
}
export function generateSponsorReport(i: SponsorReportInput) {
  if (!ID.test(i.sponsor_ref ?? "")) throw new ReportError("sponsor_ref slug");
  if (!WEEK.test(i.week_label ?? "")) throw new ReportError("week_label W1-W10");
  const pricing = i.pricing_model ?? "flat", price = i.price_cents ?? SPONSOR_PRICE_CENTS;
  if (pricing !== "flat") throw new ReportError("flat only; no CPM/CPC/CPA");
  if (price !== SPONSOR_PRICE_CENTS) throw new ReportError("founding flat 5000");
  const active = int("active_sponsor_count", i.active_sponsor_count ?? 1);
  if (active > 1) throw new ReportError("max 1 sponsor per week");
  if (active === 0) throw new ReportError("no active sponsor");
  const served = int("served_days", i.served_days, 0, TERM);
  const choice = i.remedy_choice ?? null;
  if (![null, "roll_forward", "refund"].includes(choice))
    throw new ReportError("remedy_choice");
  const threshold = i.metrics_threshold_impressions ?? null;
  if (threshold !== null) int("metrics_threshold_impressions", threshold, 1);
  const rows = validateDaily(i.daily);
  if (rows.length > served) throw new ReportError("rows exceed served_days");
  const received = i.received_cents === null ? 0
    : int("received_cents", i.received_cents);
  const paid = received >= price;
  const impressions = rows.reduce((a, r) => a + r.impressions, 0);
  const clicks = rows.reduce((a, r) => a + r.clicks, 0);
  const shortfall = paid ? TERM - served : 0;
  const metricsUnder = threshold === null ? null : impressions < threshold;
  const under = Boolean(paid && (shortfall > 0 || metricsUnder));
  const earned = paid ? DAILY.slice(0, served).reduce((a, b) => a + b, 0) : 0;
  let roll = 0, refund = 0;
  if (under && shortfall) { roll = shortfall; refund = price - earned; }
  else if (under) { roll = TERM; refund = price; }
  refund = Math.min(refund, received);
  return {
    sponsor_ref: i.sponsor_ref, week_label: i.week_label,
    pricing_model: "flat" as const, price_cents: price,
    received_cents: received, paid, serving_allowed: paid,
    max_sponsors_per_week: 1, active_sponsor_count: active,
    contracted_days: TERM, served_days: served, shortfall_days: shortfall,
    impressions, clicks,
    ctr_bps: impressions ? Math.floor(clicks * 10000 / impressions) : null,
    metrics_status: threshold === null ? "TBD" : "threshold_set",
    metrics_threshold_impressions: threshold,
    under_delivered_by_metrics: metricsUnder, under_delivered: under,
    remedy_status: !under ? "none_owed"
      : choice === null ? "sponsor_choice_pending" : `applied_${choice}`,
    remedy_options: { roll_forward_days: roll, refund_cents: refund },
    applied_roll_forward_days: under && choice === "roll_forward" ? roll : 0,
    applied_refund_cents: under && choice === "refund" ? refund : 0,
    earned_cents: earned,
    clawback_reserve_cents: Math.floor(earned * 2000 / 10000),
    cpm_promised: false, impressions_verified: false,
    identities_included: false, user_code_included: false,
  };
}
export type SponsorReport = ReturnType<typeof generateSponsorReport>;
export function renderSponsorReport(r: SponsorReport): string {
  const bad = Object.keys(r).filter((k) => FORBIDDEN.has(k.toLowerCase()));
  if (bad.length) throw new ReportError(`forbidden keys ${bad}`);
  const ctr = r.ctr_bps === null ? "TBD" : `${(r.ctr_bps / 100).toFixed(2)}%`;
  return [
    `Busker sponsor report ${r.week_label} (${r.sponsor_ref})`,
    `Flat community support: $${(r.price_cents / 100).toFixed(2)}/week, ` +
      `max ${r.max_sponsors_per_week} sponsor/week, no CPM promised, ` +
      "impressions not verified",
    `Paid: ${r.paid} (received ${r.received_cents} cents)`,
    `Served ${r.served_days}/${r.contracted_days} days, ` +
      `shortfall ${r.shortfall_days} days`,
    `Aggregate impressions ${r.impressions}, clicks ${r.clicks}, CTR ${ctr}`,
    `Metrics threshold: ${r.metrics_threshold_impressions ?? "TBD"}`,
    `Under-delivered: ${r.under_delivered} ` +
      `(by metrics: ${r.under_delivered_by_metrics})`,
    `Remedy: ${r.remedy_status}; options roll-forward ` +
      `${r.remedy_options.roll_forward_days} days or refund ` +
      `${r.remedy_options.refund_cents} cents, sponsor choice`,
    "No user identities or user code included.",
  ].join("\n") + "\n";
}
