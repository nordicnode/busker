// Credits rollover-7 / no-debt / fail-closed pool (BIZ lane,
// nordicnode0010@gmail.com). Ported from exact paste delivery
// busker-credits-rollover7-pool0-20261223-v1.py (3,455 bytes,
// SHA-256 d74245872bd059e85716c07efc82be3a220fd4bcca3a7fdc34916856547c444e).
//
// All money is integer cents. Rules:
// - Paid pool is funded ONLY by revenue/credits actually received.
// - Missing/unknown received data => pool 0 (fail closed).
// - Undelivered sponsor liability and a 20% clawback reserve are
//   deducted before anything is spendable.
// - Unspent daily allocation rolls forward FIFO for at most 7 days,
//   then expires back to reserve; it never creates debt.
// - A spend larger than the available pool is refused in full;
//   caller falls back to BYOK/$0 promo/house ads.
// - Out-of-pocket cap is $10/month = 1000 cents, separate from pool.
//
// Reference logic only: not wired into the request path, moves no
// money. pool.ts remains the daily-pool computation of record.

export const CREDITS_ROLLOVER_DAYS = 7;
export const CREDITS_CLAWBACK_BPS = 2000; // 20% reserve
export const OUT_OF_POCKET_CAP_CENTS = 1000;

const isNonNegInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isDay = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v);

export interface RolloverBucket {
  issuedDay: number;
  cents: number;
}

export function bucketLive(bucket: RolloverBucket, day: number): boolean {
  return bucket.cents > 0 && day - bucket.issuedDay >= 0
    && day - bucket.issuedDay <= CREDITS_ROLLOVER_DAYS;
}

export class CreditsPool {
  /** null = data missing => fail closed at 0. */
  receivedCents: number | null;
  undeliveredCents: number;
  spentCents = 0;
  buckets: RolloverBucket[] = [];

  constructor(receivedCents: number | null = null, undeliveredCents = 0) {
    this.receivedCents = isNonNegInt(receivedCents) ? receivedCents : null;
    // Invalid liability fails closed: treat as consuming everything.
    this.undeliveredCents = isNonNegInt(undeliveredCents)
      ? undeliveredCents
      : Number.MAX_SAFE_INTEGER;
  }

  clawbackReserveCents(): number {
    if (!this.receivedCents) return 0;
    return Math.floor((this.receivedCents * CREDITS_CLAWBACK_BPS) / 10_000);
  }

  spendableCents(): number {
    if (this.receivedCents === null) return 0;
    return Math.max(
      0,
      this.receivedCents - this.undeliveredCents
        - this.clawbackReserveCents() - this.spentCents,
    );
  }

  /** Move up to `cents` of spendable pool into a rollover bucket. */
  allocate(day: number, cents: number): number {
    if (!isDay(day) || !isNonNegInt(cents)) return 0;
    const live = this.buckets
      .filter((b) => bucketLive(b, day))
      .reduce((sum, b) => sum + b.cents, 0);
    const take = Math.max(0, Math.min(cents, this.spendableCents() - live));
    if (take > 0) this.buckets.push({ issuedDay: day, cents: take });
    return take;
  }

  availableCents(day: number): number {
    if (!isDay(day)) return 0;
    return this.buckets
      .filter((b) => bucketLive(b, day))
      .reduce((sum, b) => sum + b.cents, 0);
  }

  /** Drop buckets older than the rollover window; returns expired cents. */
  expire(day: number): number {
    if (!isDay(day)) return 0;
    const expired = this.buckets
      .filter((b) => !bucketLive(b, day))
      .reduce((sum, b) => sum + b.cents, 0);
    this.buckets = this.buckets.filter((b) => bucketLive(b, day));
    return expired;
  }

  /**
   * FIFO spend. Refuses in full if it would exceed the live pool:
   * no debt, no negative balance, no borrowing against future revenue.
   */
  spend(day: number, cents: number): boolean {
    if (!isDay(day) || !isNonNegInt(cents) || cents === 0) return false;
    if (cents > this.availableCents(day)) return false;
    let left = cents;
    for (const bucket of [...this.buckets].sort(
      (a, b) => a.issuedDay - b.issuedDay,
    )) {
      if (!bucketLive(bucket, day)) continue;
      const use = Math.min(bucket.cents, left);
      bucket.cents -= use;
      left -= use;
      if (left === 0) break;
    }
    this.spentCents += cents;
    return true;
  }
}
