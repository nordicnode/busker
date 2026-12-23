// Reserve-based enforcement (pure logic; the Durable Object shell
// is global-budget.ts so this file stays unit-testable under Node).
// of the daily paid pool (ADR-0007, plan 9.5).
//
// The pool is a hard ceiling on paid Free/Guest inference, so requests
// reserve their maximum possible cost before routing and settle the
// actual cost afterwards. Reservation is a single synchronous step
// inside one Durable Object, so concurrent requests are serialised:
// once spent + reserved reaches the pool, every further paid Free/Guest
// request is refused (and falls back to $0 promo models or BYOK with a
// clear message). A request is admitted only if its maximum possible
// cost fits in what is left, so spend can never exceed the pool.
//
// BYOK never touches the pool: those requests go straight from the CLI
// to the user's own provider. Plus is funded by its own subscription
// revenue (counted in yesterday's revenue) and likewise does not draw
// on the Free/Guest pool. The runtime kill-switch pause still stops
// every tier; that check lives in kill-switch.ts, before this one.

// PASS 296 selective hardening (Space PASS 296 tar 3ba64153 vs
// e1b3402, repo-native): a duplicate active reservation id
// refuses instead of overwriting the existing hold — one hold
// can never fund two completions or settle twice.

export type ReserveDecision =
  | { allowed: true; reservationId: string | null }
  | {
      allowed: false;
      reason: "paid_pool_empty" | "paid_pool_exhausted";
      /** User-facing fallback guidance; never a bare hard stop. */
      message: string;
    };

export const POOL_FALLBACK_MESSAGE =
  "Today's sponsor-funded pool is empty, so paid models are paused " +
  "for Free accounts. You can keep going on a free promo model or " +
  "with your own API key (BYOK). See /usage for today's pool.";

const POOL_TIERS = new Set(["free", "guest"]);

export interface PoolBudgetState {
  day: string;
  poolUsdMicros: number;
  spentUsdMicros: number;
  reservations: Record<string, number>;
  /** Epoch ms each reservation was taken (for leak expiry). */
  reservedAt?: Record<string, number>;
}

export class PoolBudget {
  private state: PoolBudgetState;

  constructor(day: string, poolUsdMicros: number) {
    this.state = {
      day,
      poolUsdMicros: Math.max(0, Math.floor(poolUsdMicros) || 0),
      spentUsdMicros: 0,
      reservations: {},
    };
  }

  static fromState(state: PoolBudgetState): PoolBudget {
    const budget = new PoolBudget(state.day, state.poolUsdMicros);
    budget.state.spentUsdMicros = state.spentUsdMicros;
    budget.state.reservations = { ...state.reservations };
    if (state.reservedAt) budget.state.reservedAt = { ...state.reservedAt };
    return budget;
  }

  snapshot(): PoolBudgetState {
    const snap: PoolBudgetState = {
      ...this.state,
      reservations: { ...this.state.reservations },
    };
    if (this.state.reservedAt) snap.reservedAt = { ...this.state.reservedAt };
    return snap;
  }

  get reservedUsdMicros(): number {
    return Object.values(this.state.reservations).reduce((a, b) => a + b, 0);
  }

  get spentUsdMicros(): number {
    return this.state.spentUsdMicros;
  }

  /**
   * Reserve up to `maxCostUsdMicros` for one paid request. Synchronous
   * on purpose: callers must not await between checking and reserving,
   * which is what makes the concurrency bound hold.
   */
  reserve(input: {
    reservationId: string;
    tier: string;
    maxCostUsdMicros: number;
    /** Epoch ms the reservation was taken; enables expireStale(). */
    nowMs?: number;
  }): ReserveDecision {
    if (!POOL_TIERS.has(input.tier)) {
      // BYOK (and Plus): unaffected by the pool, no reservation taken.
      return { allowed: true, reservationId: null };
    }
    if (input.reservationId in this.state.reservations) {
      return {
        allowed: false,
        reason: "paid_pool_exhausted",
        message: POOL_FALLBACK_MESSAGE,
      };
    }
    if (this.state.poolUsdMicros <= 0) {
      return {
        allowed: false,
        reason: "paid_pool_empty",
        message: POOL_FALLBACK_MESSAGE,
      };
    }
    // Zero overshoot: a request is admitted only if its *maximum*
    // possible cost still fits inside the pool. Spend can therefore
    // never exceed the pool, not even by one request.
    const maxCost = Math.max(0, Math.floor(input.maxCostUsdMicros) || 0);
    const committed = this.state.spentUsdMicros + this.reservedUsdMicros;
    if (committed + maxCost > this.state.poolUsdMicros) {
      return {
        allowed: false,
        reason: "paid_pool_exhausted",
        message: POOL_FALLBACK_MESSAGE,
      };
    }
    this.state.reservations[input.reservationId] = maxCost;
    if (input.nowMs !== undefined) {
      this.state.reservedAt = {
        ...(this.state.reservedAt ?? {}),
        [input.reservationId]: input.nowMs,
      };
    }
    return { allowed: true, reservationId: input.reservationId };
  }

  /** Settle a reservation at its actual cost, releasing the remainder. */
  settle(reservationId: string, actualCostUsdMicros: number): void {
    if (!(reservationId in this.state.reservations)) return;
    delete this.state.reservations[reservationId];
    if (this.state.reservedAt) delete this.state.reservedAt[reservationId];
    this.state.spentUsdMicros += Math.max(
      0,
      Math.floor(actualCostUsdMicros) || 0,
    );
  }

  /** Release a reservation without spending (request failed pre-route). */
  release(reservationId: string): void {
    delete this.state.reservations[reservationId];
    if (this.state.reservedAt) delete this.state.reservedAt[reservationId];
  }

  /**
   * Leaked reservations (a Worker died before settle/release) are
   * charged at their full max cost and dropped after `ttlMs`. Charging
   * the max is the safe direction: we may under-use the pool, but a
   * request that might have run is never treated as free. Returns the
   * number of reservations expired.
   */
  expireStale(nowMs: number, ttlMs: number): number {
    const at = this.state.reservedAt ?? {};
    let expired = 0;
    for (const [id, takenMs] of Object.entries(at)) {
      if (nowMs - takenMs < ttlMs) continue;
      const max = this.state.reservations[id];
      if (max !== undefined) this.state.spentUsdMicros += max;
      delete this.state.reservations[id];
      delete at[id];
      expired++;
    }
    return expired;
  }
}

