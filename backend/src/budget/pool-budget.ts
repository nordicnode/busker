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
// clear message). The only possible overshoot is the one reservation
// that crossed the line, bounded by that request's max cost.
//
// BYOK never touches the pool: those requests go straight from the CLI
// to the user's own provider. Plus is funded by its own subscription
// revenue (counted in yesterday's revenue) and likewise does not draw
// on the Free/Guest pool. The runtime kill-switch pause still stops
// every tier; that check lives in kill-switch.ts, before this one.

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
    return budget;
  }

  snapshot(): PoolBudgetState {
    return { ...this.state, reservations: { ...this.state.reservations } };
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
  }): ReserveDecision {
    if (!POOL_TIERS.has(input.tier)) {
      // BYOK (and Plus): unaffected by the pool, no reservation taken.
      return { allowed: true, reservationId: null };
    }
    if (this.state.poolUsdMicros <= 0) {
      return {
        allowed: false,
        reason: "paid_pool_empty",
        message: POOL_FALLBACK_MESSAGE,
      };
    }
    const committed = this.state.spentUsdMicros + this.reservedUsdMicros;
    if (committed >= this.state.poolUsdMicros) {
      return {
        allowed: false,
        reason: "paid_pool_exhausted",
        message: POOL_FALLBACK_MESSAGE,
      };
    }
    const maxCost = Math.max(0, Math.floor(input.maxCostUsdMicros) || 0);
    this.state.reservations[input.reservationId] = maxCost;
    return { allowed: true, reservationId: input.reservationId };
  }

  /** Settle a reservation at its actual cost, releasing the remainder. */
  settle(reservationId: string, actualCostUsdMicros: number): void {
    if (!(reservationId in this.state.reservations)) return;
    delete this.state.reservations[reservationId];
    this.state.spentUsdMicros += Math.max(
      0,
      Math.floor(actualCostUsdMicros) || 0,
    );
  }

  /** Release a reservation without spending (request failed pre-route). */
  release(reservationId: string): void {
    delete this.state.reservations[reservationId];
  }
}

