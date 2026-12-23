// Sponsor renewal reminder planner (BIZ nordicnode0010@gmail.com).
// Selective TS port of exact paste
// busker-sponsor-renewal-reminder-20261223-v1.py (10,295 B, sha256
// e96c71dc…) + tests (6,693 B, 63f0ed83…, 32 passed). Inert, not
// wired: flat 5000c/7d max1, reminders T-3/T-1 (draft offsets),
// received_cleared only, auto-charge forbidden anywhere, sent offsets
// honoured, missed reported never rescheduled, manual renewal only,
// aggregate counts only. Sends nothing, authorises no outreach/spend.
export const PRICE_CENTS = 5000, TERM_DAYS = 7;
export const REMINDER_OFFSETS = [3, 1] as const;
const STATUSES = ["received_cleared", "unpaid", "refunded"];
const TERM_KEYS = new Set(["sponsor_ref", "term_start_day",
  "payment_status", "amount_cents", "auto_charge",
  "sent_reminder_offsets"]);
const PAY_KEYS = new Set(["payment_id", "sponsor_ref",
  "payment_status", "amount_cents", "received_day", "auto_charge"]);
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const FORBIDDEN = new Set(["user", "user_id", "username", "email",
  "phone", "full_name", "name", "address", "ip", "repo", "code",
  "prompt", "card", "card_number", "account_id", "api_key", "token",
  "password", "cpm", "cpc", "cpa", "per_impression", "per_click",
  "impressions_guaranteed", "contact", "copy"]);
export class ReminderError extends Error {}
type Rec = Record<string, unknown>;
const int = (n: string, v: unknown, lo = 0): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo)
    throw new ReminderError(`${n} must be an int >= ${lo}`);
  return v;
};
const id = (n: string, v: unknown): string => {
  if (typeof v !== "string" || !ID.test(v))
    throw new ReminderError(`${n} must be an opaque slug id`);
  return v;
};
function shape(r: unknown, keys: Set<string>, label: string): Rec {
  if (typeof r !== "object" || r === null || Array.isArray(r)
      || !Object.keys(r).length)
    throw new ReminderError(`${label} must be a non-empty dict`);
  const rec = r as Rec;
  const bad = Object.keys(rec).filter((k) => FORBIDDEN.has(k.toLowerCase()));
  if (bad.length) throw new ReminderError(`forbidden keys ${bad}`);
  if (Object.keys(rec).length !== keys.size
      || !Object.keys(rec).every((k) => keys.has(k)))
    throw new ReminderError(`${label} keys must be exactly ${[...keys].sort()}`);
  return rec;
}
export interface Term { sponsor_ref: string; term_start_day: number;
  payment_status: string; amount_cents: number; auto_charge: false;
  sent_reminder_offsets: number[] }
export function validateTerm(record: unknown): Term {
  const r = shape(record, TERM_KEYS, "term");
  id("sponsor_ref", r.sponsor_ref);
  int("term_start_day", r.term_start_day);
  if (!STATUSES.includes(r.payment_status as string))
    throw new ReminderError(`payment_status must be one of ${STATUSES}`);
  int("amount_cents", r.amount_cents);
  if (r.amount_cents !== PRICE_CENTS)
    throw new ReminderError("sponsor term is flat 5000 cents");
  if (typeof r.auto_charge !== "boolean")
    throw new ReminderError("auto_charge must be a bool");
  if (r.auto_charge)
    throw new ReminderError("auto_charge forbidden: manual renewal only");
  const sent = r.sent_reminder_offsets;
  if (!Array.isArray(sent))
    throw new ReminderError("sent_reminder_offsets must be a list");
  for (const o of sent) {
    int("sent_reminder_offset", o, 1);
    if (!(REMINDER_OFFSETS as readonly number[]).includes(o as number))
      throw new ReminderError(`sent offset must be one of ${REMINDER_OFFSETS}`);
  }
  if (new Set(sent).size !== sent.length)
    throw new ReminderError("duplicate sent reminder offset");
  return { ...(r as unknown as Term), sent_reminder_offsets: [...sent] };
}
const expiry = (t: Term) => t.term_start_day + TERM_DAYS;
export function planReminders(records: unknown, todayDay: unknown) {
  int("today_day", todayDay);
  const today = todayDay as number;
  if (!Array.isArray(records))
    throw new ReminderError("records must be a list");
  const terms = records.map(validateTerm);
  const paid = terms.filter((t) => t.payment_status === "received_cleared");
  for (let i = 0; i < paid.length; i++)
    for (const o of paid.slice(i + 1))
      if (paid[i]!.term_start_day < expiry(o)
          && o.term_start_day < expiry(paid[i]!))
        throw new ReminderError("overlapping paid terms: max 1 sponsor/week");
  const schedule = [], excluded = [];
  for (const t of [...terms].sort((a, b) =>
      expiry(a) - expiry(b) || a.sponsor_ref.localeCompare(b.sponsor_ref))) {
    if (t.payment_status !== "received_cleared") {
      excluded.push({ sponsor_ref: t.sponsor_ref,
        reason: `${t.payment_status}_no_reminder` });
      continue;
    }
    const exp = expiry(t);
    const reminders = REMINDER_OFFSETS.map((offset) => {
      const day = exp - offset;
      const state = t.sent_reminder_offsets.includes(offset) ? "sent"
        : today < day ? "upcoming" : today === day ? "due" : "missed";
      return { offset_days: offset, reminder_day: day, state };
    });
    const future = reminders.filter((r) =>
      r.state === "due" || r.state === "upcoming").map((r) => r.reminder_day);
    schedule.push({ sponsor_ref: t.sponsor_ref,
      term_start_day: t.term_start_day, expiry_day: exp,
      days_until_expiry: exp - today,
      term_state: today >= exp ? "expired"
        : today < t.term_start_day ? "upcoming" : "active",
      reminders, next_reminder_day: future.length ? Math.min(...future) : null,
      renewal_action: "manual_payment_required", auto_charge: false });
  }
  return { today_day: today, schedule, excluded,
    due_today: schedule.reduce((n, s) =>
      n + s.reminders.filter((r) => r.state === "due").length, 0),
    missed: schedule.reduce((n, s) =>
      n + s.reminders.filter((r) => r.state === "missed").length, 0),
    auto_charge: false, external_send_authorized: false,
    identities_included: false };
}
export function assessRenewal(termRecord: unknown, payment: unknown) {
  const term = validateTerm(termRecord);
  const p = shape(payment, PAY_KEYS, "payment");
  id("payment_id", p.payment_id); id("sponsor_ref", p.sponsor_ref);
  if (!STATUSES.includes(p.payment_status as string))
    throw new ReminderError(`payment_status must be one of ${STATUSES}`);
  int("amount_cents", p.amount_cents);
  int("received_day", p.received_day);
  if (typeof p.auto_charge !== "boolean")
    throw new ReminderError("auto_charge must be a bool");
  if (p.auto_charge)
    throw new ReminderError("auto_charge forbidden: manual renewal only");
  if (p.sponsor_ref !== term.sponsor_ref)
    throw new ReminderError("payment sponsor mismatch");
  const exp = expiry(term);
  const base = { sponsor_ref: term.sponsor_ref, old_expiry_day: exp,
    auto_charge: false, charge_attempted: false,
    external_send_authorized: false };
  if (p.payment_status !== "received_cleared")
    return { ...base, renewed: false, reason: "payment_not_received",
      new_term_start_day: null, new_expiry_day: null, gap_days: null };
  if (p.amount_cents !== PRICE_CENTS)
    throw new ReminderError("renewal payment is flat 5000 cents");
  const received = p.received_day as number;
  const start = received <= exp ? exp : received;
  return { ...base, renewed: true,
    reason: received <= exp ? "extended_no_gap" : "reactivated_after_gap",
    new_term_start_day: start, new_expiry_day: start + TERM_DAYS,
    gap_days: Math.max(0, received - exp) };
}
export function aggregateReport(plan: ReturnType<typeof planReminders>) {
  const states: Record<string, number> = {};
  for (const s of plan.schedule)
    for (const r of s.reminders) states[r.state] = (states[r.state] ?? 0) + 1;
  return { terms_scheduled: plan.schedule.length,
    terms_excluded: plan.excluded.length, reminder_states: states,
    due_today: plan.due_today, missed: plan.missed,
    price_cents: PRICE_CENTS,
    reminder_offsets_days: [...REMINDER_OFFSETS],
    auto_charge: false, manual_renewal_only: true,
    identities_included: false, external_send_authorized: false };
}
