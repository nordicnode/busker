// Sponsor slot calendar / queue (BIZ nordicnode0010@gmail.com).
// Selective TS port of exact paste
// busker-sponsor-slot-calendar-20261223-v1.py (9,997 B, sha256
// 8c54d101…) + tests (5,827 B, 0fb45f90…, 36 checks). Inert, not
// wired: flat $50/week, max 1 sponsor at a time by overlap, only
// received_cleared full payment confirms, unpaid never blocks a
// later paid request, FIFO waitlist promotion, past slots expire,
// roll-forward only on sponsor choice, nobody displaced. No
// duplicate sponsor-invoice/renewal/report/rotation.
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
export const CALENDAR_PRICE_CENTS = 5000;
export const SLOT_DAYS = 7;
export class CalendarError extends Error {}
const checkId = (n: string, v: unknown): string => {
  if (typeof v !== "string" || !ID.test(v))
    throw new CalendarError(`${n} must be an opaque slug id`);
  return v;
};
const checkInt = (n: string, v: unknown, lo = 0, hi = Infinity): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo || v > hi)
    throw new CalendarError(`${n} integer in range`);
  return v;
};
export interface SponsorSlot {
  request_id: string; sponsor_ref: string; start_day: number;
  days: number; status: "waitlisted" | "confirmed" | "cancelled"
    | "expired";
  payment_status: string; received_cents: number; seq: number;
  roll_forward_of: string | null;
}
const endDay = (s: SponsorSlot) => s.start_day + s.days;
const paid = (s: SponsorSlot) => s.payment_status === "received_cleared"
  && s.received_cents >= CALENDAR_PRICE_CENTS;
const overlaps = (s: SponsorSlot, start: number, days: number) =>
  start < endDay(s) && s.start_day < start + days;

export class SponsorCalendar {
  slots: SponsorSlot[] = [];
  private seq = 0;
  private byId(id: string) {
    return this.slots.find((s) => s.request_id === id) ?? null;
  }
  confirmed() {
    return this.slots.filter((s) => s.status === "confirmed")
      .sort((a, b) => a.start_day - b.start_day || a.seq - b.seq);
  }
  waitlist() {
    return this.slots.filter((s) => s.status === "waitlisted")
      .sort((a, b) => a.seq - b.seq);
  }
  conflict(startDay: number, days = SLOT_DAYS, ignoreId?: string) {
    return this.confirmed().find((s) => s.request_id !== ignoreId
      && overlaps(s, startDay, days)) ?? null;
  }
  request(requestId: string, sponsorRef: string, startDay: number,
      today: number, opts: { payment_status?: string;
        received_cents?: number; pricing_model?: string;
        amount_cents?: number } = {}): SponsorSlot {
    checkId("request_id", requestId);
    checkId("sponsor_ref", sponsorRef);
    checkInt("start_day", startDay);
    checkInt("today", today);
    const received = checkInt("received_cents", opts.received_cents ?? 0);
    if ((opts.pricing_model ?? "flat") !== "flat")
      throw new CalendarError("flat only; CPM/CPC/CPA rejected");
    if ((opts.amount_cents ?? CALENDAR_PRICE_CENTS)
        !== CALENDAR_PRICE_CENTS)
      throw new CalendarError("founding slot is flat 5000 cents");
    const existing = this.byId(requestId);
    if (existing) {
      if (existing.sponsor_ref !== sponsorRef
          || existing.start_day !== startDay)
        throw new CalendarError("request_id reused differently");
      return existing; // idempotent replay
    }
    this.seq += 1;
    const slot: SponsorSlot = {
      request_id: requestId, sponsor_ref: sponsorRef,
      start_day: startDay, days: SLOT_DAYS, status: "waitlisted",
      payment_status: opts.payment_status ?? "unpaid",
      received_cents: received, seq: this.seq, roll_forward_of: null,
    };
    this.slots.push(slot);
    this.promote(today);
    return slot;
  }
  markPaid(requestId: string, receivedCents: number, today: number,
      paymentStatus = "received_cleared") {
    const slot = this.byId(requestId);
    if (!slot) throw new CalendarError("unknown request_id");
    checkInt("received_cents", receivedCents);
    checkInt("today", today);
    slot.payment_status = paymentStatus;
    slot.received_cents = receivedCents;
    this.promote(today);
    return slot;
  }
  promote(today: number): string[] {
    checkInt("today", today);
    for (const slot of this.waitlist())
      if (slot.start_day < today) slot.status = "expired";
    const newly: string[] = [];
    for (const slot of this.waitlist()) { // FIFO by seq
      if (!paid(slot)) continue; // unpaid never confirms
      if (this.conflict(slot.start_day, slot.days)) continue;
      slot.status = "confirmed";
      newly.push(slot.request_id);
    }
    return newly;
  }
  cancel(requestId: string, today: number): string[] {
    const slot = this.byId(requestId);
    if (!slot) throw new CalendarError("unknown request_id");
    checkInt("today", today);
    const was = slot.status;
    if (was === "cancelled" || was === "expired") return [];
    slot.status = "cancelled";
    return was === "confirmed" ? this.promote(today) : [];
  }
  nextAvailable(earliestDay: number, days = SLOT_DAYS): number {
    checkInt("earliest_day", earliestDay);
    checkInt("days", days, 1, SLOT_DAYS);
    let start = earliestDay;
    for (;;) {
      const hit = this.conflict(start, days);
      if (!hit) return start;
      start = endDay(hit); // jump past the blocker
    }
  }
  queuePosition(requestId: string): number | null {
    const i = this.waitlist().findIndex((s) => s.request_id === requestId);
    return i < 0 ? null : i + 1;
  }
  rollForward(requestId: string, shortfallDays: number,
      remedyChoice: string | null) {
    const slot = this.byId(requestId);
    if (!slot) throw new CalendarError("unknown request_id");
    checkInt("shortfall_days", shortfallDays, 1, SLOT_DAYS);
    if (remedyChoice !== "roll_forward")
      throw new CalendarError("roll-forward needs sponsor choice");
    if (slot.status !== "confirmed" || !paid(slot))
      throw new CalendarError("only a paid confirmed slot rolls");
    const extStart = endDay(slot);
    if (!this.conflict(extStart, shortfallDays)) {
      slot.days += shortfallDays;
      return ["extended", extStart, endDay(slot)] as const;
    }
    const start = this.nextAvailable(extStart, shortfallDays);
    this.seq += 1;
    const segment: SponsorSlot = {
      request_id: `${requestId}-roll${this.seq}`,
      sponsor_ref: slot.sponsor_ref, start_day: start,
      days: shortfallDays, status: "confirmed",
      payment_status: slot.payment_status,
      received_cents: slot.received_cents, seq: this.seq,
      roll_forward_of: requestId,
    };
    this.slots.push(segment);
    return ["segment", start, endDay(segment)] as const;
  }
  calendar() {
    return this.confirmed().map((s) => ({
      request_id: s.request_id, sponsor_ref: s.sponsor_ref,
      start_day: s.start_day, end_day: endDay(s), days: s.days,
      pricing_model: "flat", price_cents: CALENDAR_PRICE_CENTS,
      max_sponsors_at_once: 1, impressions_promised: false,
    }));
  }
}
