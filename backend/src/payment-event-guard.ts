// Payment-event idempotency (BIZ nordicnode0010@gmail.com). Selective
// TS port of exact paste busker-payment-event-guard-20261223-v1.py
// (10,917 B, sha256 b6c1805c…) + tests (6,388 B, 98bf28de…, 33
// passed). Inert, not wired: duplicate/out-of-order/refund/chargeback
// never double-count; pool only received-cleared flat $50 minus
// reversals, ceil 20% reserve, spent, floor 0; conflict freezes $0.
// No duplicate sponsor-invoice/renewal/unlock (earned/renewal/gate).
export class PaymentError extends Error {}
export const PRICE_CENTS = 5000, CLAWBACK_PCT = 20;
export const EVENT_TYPES = ["payment_received", "payment_refunded",
  "payment_chargeback", "payment_failed"] as const;
type Kind = typeof EVENT_TYPES[number];
export interface PaymentEvent { event_id: string; payment_id: string;
  sponsor_ref: string; type: Kind; amount_cents: number; day: number;
  seq: number }
const KEYS = new Set(["event_id", "payment_id", "sponsor_ref", "type",
  "amount_cents", "day", "seq"]);
const FORBIDDEN = new Set(["user", "user_id", "username", "email",
  "phone", "full_name", "name", "address", "ip", "ip_address",
  "device_id", "repo", "repo_ref", "code", "source", "prompt",
  "trace", "session_id", "api_key", "token", "password", "secret",
  "cookie", "card", "card_number", "bank_account"]);
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const rec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
function id(n: string, v: unknown): string {
  if (typeof v !== "string" || !ID.test(v))
    throw new PaymentError(`${n} must be an opaque slug id`);
  return v;
}
function int(n: string, v: unknown, lo = 0): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo)
    throw new PaymentError(`${n} must be an int >= ${lo}`);
  return v;
}
export function validateEvent(event: unknown): PaymentEvent {
  if (!rec(event) || !Object.keys(event).length)
    throw new PaymentError("event must be a non-empty dict");
  const bad = Object.keys(event).filter((k) => FORBIDDEN.has(k.toLowerCase()));
  if (bad.length) throw new PaymentError(`forbidden keys: ${bad.sort()}`);
  if (Object.keys(event).length !== KEYS.size ||
      Object.keys(event).some((k) => !KEYS.has(k)))
    throw new PaymentError("event keys must be exact");
  const type = event.type as Kind;
  if (!EVENT_TYPES.includes(type)) throw new PaymentError("bad type");
  const amount = int("amount_cents", event.amount_cents, 1);
  if (type === "payment_received" && amount !== PRICE_CENTS)
    throw new PaymentError("sponsor payment is flat 5000 cents");
  if (amount > PRICE_CENTS)
    throw new PaymentError("amount exceeds flat sponsor price");
  return { event_id: id("event_id", event.event_id),
    payment_id: id("payment_id", event.payment_id),
    sponsor_ref: id("sponsor_ref", event.sponsor_ref), type,
    amount_cents: amount, day: int("day", event.day),
    seq: int("seq", event.seq) };
}
export class Payment {
  received_cents = 0; refunded_cents = 0; chargeback_cents = 0;
  pending_refund_cents = 0; pending_chargeback_cents = 0;
  failed = false; last_seq = -1;
  payment_id: string; sponsor_ref: string;
  constructor(payment_id: string, sponsor_ref: string) {
    this.payment_id = payment_id; this.sponsor_ref = sponsor_ref; }
  get reversed_cents() { return this.refunded_cents + this.chargeback_cents; }
  get net_cents() { return Math.max(0, this.received_cents - this.reversed_cents); }
  get status() {
    if (!this.received_cents) return this.failed ? "failed" : "pending";
    if (!this.net_cents) return "fully_reversed";
    return this.reversed_cents ? "partially_reversed" : "received_cleared";
  }
}
export interface ApplyResult { applied: boolean; status: string;
  reason: string; pool_cents: number }
export class PaymentGuard {
  payments = new Map<string, Payment>();
  seen_events = new Map<string, PaymentEvent>();
  frozen = false; freeze_reason: string | null = null;
  duplicates_ignored = 0; stale_rejected = 0;
  #freeze(reason: string): ApplyResult {
    this.frozen = true; this.freeze_reason = reason;
    return { applied: false, status: "conflict_frozen", reason, pool_cents: 0 };
  }
  #ok(pay: Payment): ApplyResult {
    return { applied: true, status: pay.status, reason: "applied",
      pool_cents: this.pool_cents() };
  }
  apply(event: unknown): ApplyResult {
    const ev = validateEvent(event);
    const prior = this.seen_events.get(ev.event_id);
    if (prior) {
      if (JSON.stringify(prior) === JSON.stringify(ev)) {
        this.duplicates_ignored++;
        return { applied: false, status: "duplicate",
          reason: "exact replay ignored", pool_cents: this.pool_cents() };
      }
      return this.#freeze("event_id reused with new payload");
    }
    if (this.frozen) return { applied: false, status: "conflict_frozen",
      reason: this.freeze_reason ?? "frozen", pool_cents: 0 };
    let pay = this.payments.get(ev.payment_id);
    if (pay && pay.sponsor_ref !== ev.sponsor_ref)
      return this.#freeze("payment_id sponsor mismatch");
    if (pay && ev.seq < pay.last_seq) {
      this.stale_rejected++; this.seen_events.set(ev.event_id, ev);
      return { applied: false, status: "stale_rejected",
        reason: "seq went backwards", pool_cents: this.pool_cents() };
    }
    if (!pay) { pay = new Payment(ev.payment_id, ev.sponsor_ref);
      this.payments.set(ev.payment_id, pay); }
    const result = this.#applyNew(pay, ev);
    if (result.applied || result.status === "duplicate") {
      this.seen_events.set(ev.event_id, ev);
      pay.last_seq = Math.max(pay.last_seq, ev.seq);
    }
    return result;
  }
  #applyNew(pay: Payment, ev: PaymentEvent): ApplyResult {
    const { type: kind, amount_cents: amount } = ev;
    if (kind === "payment_received") {
      if (pay.received_cents) {
        if (pay.received_cents === amount) { this.duplicates_ignored++;
          return { applied: false, status: "duplicate",
            reason: "payment already received", pool_cents: this.pool_cents() }; }
        return this.#freeze("payment amount changed");
      }
      pay.received_cents = amount;
      const held = pay.pending_refund_cents + pay.pending_chargeback_cents;
      if (held > amount) return this.#freeze("reversal exceeds received");
      pay.refunded_cents += pay.pending_refund_cents;
      pay.chargeback_cents += pay.pending_chargeback_cents;
      pay.pending_refund_cents = 0; pay.pending_chargeback_cents = 0;
      pay.failed = false;
      return this.#ok(pay);
    }
    if (kind === "payment_failed") {
      if (pay.received_cents) return { applied: false, status: "ignored",
        reason: "failed after receipt; money kept",
        pool_cents: this.pool_cents() };
      pay.failed = true; return this.#ok(pay);
    }
    if (!pay.received_cents) {
      if (kind === "payment_refunded") pay.pending_refund_cents += amount;
      else pay.pending_chargeback_cents += amount;
      if (pay.pending_refund_cents + pay.pending_chargeback_cents > PRICE_CENTS)
        return this.#freeze("pending reversal exceeds price");
      return { applied: true, status: "pending_reversal",
        reason: "reversal before payment; held", pool_cents: this.pool_cents() };
    }
    if (pay.reversed_cents + amount > pay.received_cents)
      return this.#freeze("reversal exceeds received");
    if (kind === "payment_refunded") pay.refunded_cents += amount;
    else pay.chargeback_cents += amount;
    return this.#ok(pay);
  }
  net_received_cents() {
    return [...this.payments.values()].reduce((s, p) => s + p.net_cents, 0);
  }
  pool_cents(alreadySpentCents = 0, known = true): number {
    int("already_spent_cents", alreadySpentCents);
    if (this.frozen || !known) return 0;
    const net = this.net_received_cents();
    const reserve = Math.ceil(net * CLAWBACK_PCT / 100);
    return Math.max(0, net - reserve - alreadySpentCents);
  }
  serving_allowed(paymentId: string): boolean {
    if (this.frozen) return false;
    return this.payments.get(paymentId)?.status === "received_cleared";
  }
  aggregate_report() {
    const statuses: Record<string, number> = {};
    for (const p of this.payments.values())
      statuses[p.status] = (statuses[p.status] ?? 0) + 1;
    return { payments: this.payments.size, statuses,
      net_received_cents: this.net_received_cents(),
      pool_cents: this.pool_cents(), frozen: this.frozen,
      duplicates_ignored: this.duplicates_ignored,
      stale_rejected: this.stale_rejected,
      identities_included: false, spend_authorized: false };
  }
}
