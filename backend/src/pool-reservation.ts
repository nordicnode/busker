// Pool reservation expiry/settle (BIZ nordicnode0010@gmail.com).
// Selective TS port of exact paste
// busker-pool-reservation-20261223-v1.py (8,781 B, sha256
// 4e75401e…) + tests (5,245 B, 2582810d…, 36 passed). Inert
// bookkeeping only: reserve pool cents before a paid call, settle
// actual <= reserved (overspend refused), release/expire returns
// the hold so crashed reservations leak back, never lock funds.
// Pool only from revenue received; missing = $0 fail closed.
// Complements budget/ DO reserve/settle (durable layer); this is
// the pure decision model. Authorises no spend/inference.
export class ReservationError extends Error {}
export const DEFAULT_TTL_DAYS = 1;
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
function checkId(name: string, v: unknown): string {
  if (typeof v !== "string" || !ID.test(v))
    throw new ReservationError(`${name} must be an opaque slug id`);
  return v;
}
function checkInt(name: string, v: unknown, lo = 0): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo)
    throw new ReservationError(`${name} must be an int >= ${lo}`);
  return v;
}
export interface Reservation {
  reservation_id: string; holder_ref: string;
  reserved_cents: number; created_day: number;
  expires_day: number;
  status: "active" | "settled" | "released" | "expired";
  settled_cents: number; closed_day: number | null;
  readonly released_cents: number;
}
export class PoolReservations {
  pool_cents: number;
  reservations = new Map<string, Reservation>();
  settled_total_cents = 0;
  expired_count = 0;
  expired_cents = 0;
  constructor(pool_cents = 0) {
    this.pool_cents = checkInt("pool_cents", pool_cents);
  }
  static from_received(received_cents: number | null,
    reserve_pct = 20, already_spent_cents = 0): PoolReservations {
    if (received_cents === null) return new PoolReservations(0);
    checkInt("received_cents", received_cents);
    checkInt("already_spent_cents", already_spent_cents);
    if (typeof reserve_pct !== "number" ||
        !Number.isSafeInteger(reserve_pct) ||
        reserve_pct < 0 || reserve_pct > 100)
      throw new ReservationError("reserve_pct must be int 0..100");
    const reserve = Math.ceil(received_cents * reserve_pct / 100);
    return new PoolReservations(Math.max(0,
      received_cents - reserve - already_spent_cents));
  }
  active_reserved_cents(): number {
    let n = 0;
    for (const r of this.reservations.values())
      if (r.status === "active") n += r.reserved_cents;
    return n;
  }
  available_cents(): number {
    return Math.max(0, this.pool_cents - this.settled_total_cents -
      this.active_reserved_cents());
  }
  reserve(reservation_id: unknown, holder_ref: unknown,
    amount_cents: unknown, day: unknown,
    ttl_days: unknown = DEFAULT_TTL_DAYS): Reservation {
    const rid = checkId("reservation_id", reservation_id);
    const holder = checkId("holder_ref", holder_ref);
    const amount = checkInt("amount_cents", amount_cents, 1);
    const d = checkInt("day", day);
    const ttl = checkInt("ttl_days", ttl_days, 1);
    this.expire_due(d);
    const existing = this.reservations.get(rid);
    if (existing) {
      if (existing.holder_ref === holder &&
          existing.reserved_cents === amount &&
          existing.status === "active") return existing;
      throw new ReservationError(
        "reservation_id already used; ids are single-use");
    }
    if (amount > this.available_cents())
      throw new ReservationError(
        "reservation exceeds available pool (zero-loss); " +
        `available=${this.available_cents()}`);
    const res: Reservation = {
      reservation_id: rid, holder_ref: holder,
      reserved_cents: amount, created_day: d,
      expires_day: d + ttl, status: "active",
      settled_cents: 0, closed_day: null,
      get released_cents() {
        if (this.status === "settled")
          return this.reserved_cents - this.settled_cents;
        if (this.status === "released" || this.status === "expired")
          return this.reserved_cents;
        return 0;
      },
    };
    this.reservations.set(rid, res);
    return res;
  }
  private get(reservation_id: unknown, day: unknown): Reservation {
    const rid = checkId("reservation_id", reservation_id);
    const d = checkInt("day", day);
    const res = this.reservations.get(rid);
    if (!res) throw new ReservationError("unknown reservation_id");
    if (res.status === "active" && d > res.expires_day)
      this.expire(res, d);
    return res;
  }
  private expire(res: Reservation, day: number): void {
    res.status = "expired";
    res.closed_day = day;
    this.expired_count += 1;
    this.expired_cents += res.reserved_cents;
  }
  expire_due(day: unknown): [number, number] {
    const d = checkInt("day", day);
    const due = [...this.reservations.values()].filter(
      (r) => r.status === "active" && d > r.expires_day);
    for (const r of due) this.expire(r, d);
    return [due.length,
      due.reduce((n, r) => n + r.reserved_cents, 0)];
  }
  settle(reservation_id: unknown, actual_cents: unknown,
    day: unknown): Reservation {
    const actual = checkInt("actual_cents", actual_cents);
    const d = checkInt("day", day);
    const res = this.get(reservation_id, d);
    if (res.status === "settled") {
      if (res.settled_cents === actual) return res;
      throw new ReservationError("already settled at another amount");
    }
    if (res.status !== "active")
      throw new ReservationError(
        `cannot settle a ${res.status} reservation`);
    if (actual > res.reserved_cents)
      throw new ReservationError(
        "actual exceeds reservation; overspend refused");
    res.status = "settled";
    res.settled_cents = actual;
    res.closed_day = d;
    this.settled_total_cents += actual;
    return res;
  }
  release(reservation_id: unknown, day: unknown): Reservation {
    const d = checkInt("day", day);
    const res = this.get(reservation_id, d);
    if (res.status === "released" || res.status === "expired")
      return res;
    if (res.status === "settled")
      throw new ReservationError("settled reservation cannot release");
    res.status = "released";
    res.closed_day = d;
    return res;
  }
  aggregate_report(day: unknown): Record<string, unknown> {
    this.expire_due(day);
    const by_status: Record<string, number> = {};
    for (const r of this.reservations.values())
      by_status[r.status] = (by_status[r.status] ?? 0) + 1;
    return {
      pool_cents: this.pool_cents,
      settled_total_cents: this.settled_total_cents,
      active_reserved_cents: this.active_reserved_cents(),
      available_cents: this.available_cents(),
      reservations: this.reservations.size,
      by_status,
      expired_count: this.expired_count,
      expired_cents: this.expired_cents,
      identities_included: false,
      spend_authorized: false,
    };
  }
}
