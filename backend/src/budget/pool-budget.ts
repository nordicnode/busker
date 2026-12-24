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
// PASS 307 selective hardening (Space 54 files PASS 307 tar
// da729e42 vs de2c0f5, repo-native): settle clamps to the
// reservation, so spent can never exceed the pool however the
// caller reports actuals; junk pool/state figures (Infinity
// pool, NaN spent, negative reservations) fail closed to an
// exhausted $0 pool instead of manufacturing headroom; a junk
// expiry clock expires nothing.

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

/** PASS 353: reservation ids are persisted in the DO state body;
 * an unbounded id bloats every snapshot. Ids are opaque tokens. */
export const MAX_RESERVATION_ID_LENGTH = 128;
export const MAX_RESERVATIONS = 100_000;
export function isBoundedReservationId(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 &&
    value.length <= MAX_RESERVATION_ID_LENGTH &&
    /^[\x21-\x7e]+$/.test(value);
}

/**
 * Where a settled amount came from (zero-loss settle policy):
 * - provider_reported: a validated provider cost, <= the reservation;
 * - reserved_unknown: the request left Busker (any response or error
 *   after dispatch) but no trustworthy cost came back, so the FULL
 *   reservation is charged as the worst case (the provider may have
 *   billed it), never $0;
 * - provider_over_cap: the provider reported more than the
 *   reservation; the full reservation is charged (zero overshoot,
 *   ADR-0008) and the completion is refused;
 * - not_dispatched: provably never left Busker (pre-dispatch
 *   validation, no provider configured, guest refusal): $0.
 */
export type CostSource =
  | "provider_reported"
  | "reserved_unknown"
  | "provider_over_cap"
  | "not_dispatched";

export const COST_SOURCES: readonly CostSource[] = [
  "provider_reported", "reserved_unknown", "provider_over_cap", "not_dispatched",
];

/** Worst-case (estimated, not provider-reported) cost sources. */
export const ESTIMATED_COST_SOURCES: ReadonlySet<CostSource> = new Set([
  "reserved_unknown", "provider_over_cap",
]);

export function isCostSource(value: unknown): value is CostSource {
  return typeof value === "string" &&
    (COST_SOURCES as readonly string[]).includes(value);
}

export interface PoolBudgetState {
  day: string;
  poolUsdMicros: number;
  spentUsdMicros: number;
  reservations: Record<string, number>;
  /** Epoch ms each reservation was last renewed (leak expiry). */
  reservedAt?: Record<string, number>;
  /** Epoch ms each reservation was first taken (max lifetime).
   * Absent on state persisted before heartbeats existed. */
  reservedSince?: Record<string, number>;
  /**
   * Portion of spentUsdMicros that is a worst-case estimate
   * (reserved_unknown / provider_over_cap settles), and how many
   * settles it came from, so Open Books/alerts can show it honestly.
   * Absent on state persisted before this field existed (= 0).
   */
  estimatedSpentUsdMicros?: number;
  estimatedSettles?: number;
}

/**
 * Hold heartbeat verdict (PASS 324 coordinator): ok = the hold
 * exists and its lease was renewed. A definitive loss
 * (404 hold_unknown / 409 expiry or max-lifetime) tells routes
 * to abort the paid attempt and settle the ceiling; anything
 * else (503 junk clock) is transient and never aborts.
 */
export type HoldHeartbeatVerdict =
  | { ok: true }
  | { ok: false; status: 404 | 409 | 503; code: string };

/** Finite, non-negative money or null: junk never becomes headroom. */
function saneMoney(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

export class PoolBudget {
  private state: PoolBudgetState;

  constructor(day: string, poolUsdMicros: number) {
    this.state = {
      day,
      // An Infinity/NaN pool is garbled, not unlimited: $0.
      poolUsdMicros: saneMoney(poolUsdMicros) ?? 0,
      spentUsdMicros: 0,
      reservations: {},
    };
  }

  static fromState(state: PoolBudgetState): PoolBudget {
    const budget = new PoolBudget(state.day, state.poolUsdMicros);
    // Persisted state is re-validated before it can admit spend.
    // Any junk figure (NaN spent, negative/Infinity reservation)
    // fails closed to an exhausted pool: corruption may under-use
    // the pool, never manufacture headroom beyond it.
    const spent = saneMoney(state.spentUsdMicros);
    const reservations: Record<string, number> = {};
    let valid = spent !== null;
    if (
      typeof state.reservations !== "object" ||
      state.reservations === null ||
      Array.isArray(state.reservations)
    ) {
      valid = false;
    } else {
      const entries = Object.entries(state.reservations);
      if (entries.length > MAX_RESERVATIONS) valid = false;
      for (const [id, amount] of entries) {
        const sane = saneMoney(amount);
        if (sane === null || !isBoundedReservationId(id)) {
          valid = false;
          break;
        }
        reservations[id] = sane;
      }
    }
    if (!valid) {
      budget.state.spentUsdMicros = budget.state.poolUsdMicros;
      return budget;
    }
    budget.state.spentUsdMicros = spent as number;
    budget.state.reservations = reservations;
    if (state.reservedAt) {
      const reservedAt: Record<string, number> = {};
      for (const [id, takenMs] of Object.entries(state.reservedAt)) {
        if (
          id in reservations &&
          Number.isSafeInteger(takenMs) &&
          takenMs >= 0
        ) {
          reservedAt[id] = takenMs;
        }
      }
      budget.state.reservedAt = reservedAt;
    }
    if (state.reservedSince) {
      const reservedSince: Record<string, number> = {};
      for (const [id, takenMs] of Object.entries(state.reservedSince)) {
        if (
          id in reservations &&
          Number.isSafeInteger(takenMs) &&
          takenMs >= 0
        ) {
          reservedSince[id] = takenMs;
        }
      }
      budget.state.reservedSince = reservedSince;
    }
    if (state.estimatedSpentUsdMicros !== undefined) {
      const est = saneMoney(state.estimatedSpentUsdMicros);
      if (est !== null) budget.state.estimatedSpentUsdMicros = est;
    }
    if (
      state.estimatedSettles !== undefined &&
      Number.isSafeInteger(state.estimatedSettles) &&
      state.estimatedSettles >= 0
    ) {
      budget.state.estimatedSettles = state.estimatedSettles;
    }
    return budget;
  }

  snapshot(): PoolBudgetState {
    const snap: PoolBudgetState = {
      ...this.state,
      reservations: { ...this.state.reservations },
    };
    if (this.state.reservedAt) snap.reservedAt = { ...this.state.reservedAt };
    if (this.state.reservedSince) {
      snap.reservedSince = { ...this.state.reservedSince };
    }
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
    if (!isBoundedReservationId(input.reservationId) ||
        Object.keys(this.state.reservations).length >= MAX_RESERVATIONS ||
        input.reservationId in this.state.reservations) {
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
    const maxCost = saneMoney(input.maxCostUsdMicros);
    const committed = this.state.spentUsdMicros + this.reservedUsdMicros;
    if (maxCost === null || committed + maxCost > this.state.poolUsdMicros) {
      return {
        allowed: false,
        reason: "paid_pool_exhausted",
        message: POOL_FALLBACK_MESSAGE,
      };
    }
    this.state.reservations[input.reservationId] = maxCost;
    if (input.nowMs !== undefined) {
      // A junk clock is charged as long-stale, never immortal.
      const takenMs =
        Number.isSafeInteger(input.nowMs) && input.nowMs >= 0
          ? input.nowMs
          : 0;
      this.state.reservedAt = {
        ...(this.state.reservedAt ?? {}),
        [input.reservationId]: takenMs,
      };
      this.state.reservedSince = {
        ...(this.state.reservedSince ?? {}),
        [input.reservationId]: takenMs,
      };
    }
    return { allowed: true, reservationId: input.reservationId };
  }

  /**
   * Settle a reservation at its actual cost, releasing the remainder.
   * `costSource` flags worst-case settles (see CostSource); an
   * estimated settle is recorded at the full reservation whatever
   * amount the caller passed, never less. Spend never exceeds the
   * reservation (zero overshoot, ADR-0008).
   */
  settle(
    reservationId: string,
    actualCostUsdMicros: number,
    costSource?: CostSource,
  ): void {
    if (!(reservationId in this.state.reservations)) return;
    const reserved = this.state.reservations[reservationId] as number;
    delete this.state.reservations[reservationId];
    if (this.state.reservedAt) delete this.state.reservedAt[reservationId];
    if (this.state.reservedSince) {
      delete this.state.reservedSince[reservationId];
    }
    const estimated =
      costSource !== undefined && ESTIMATED_COST_SOURCES.has(costSource);
    // Estimated settles (ADR-0009) charge the full hold; reported
    // actuals clamp to the hold and junk actuals charge the full
    // hold, the safe direction.
    const amount = estimated
      ? reserved
      : Math.min(saneMoney(actualCostUsdMicros) ?? reserved, reserved);
    this.state.spentUsdMicros += amount;
    if (estimated) {
      this.state.estimatedSpentUsdMicros =
        (this.state.estimatedSpentUsdMicros ?? 0) + amount;
      this.state.estimatedSettles = (this.state.estimatedSettles ?? 0) + 1;
    }
  }

  /** Release a reservation without spending (request failed pre-route). */
  release(reservationId: string): void {
    delete this.state.reservations[reservationId];
    if (this.state.reservedAt) delete this.state.reservedAt[reservationId];
    if (this.state.reservedSince) {
      delete this.state.reservedSince[reservationId];
    }
  }

  /**
   * Hold heartbeat (PASS 324 coordinator, production wiring):
   * renew a live reservation's lease so a long paid attempt is
   * not expired under itself by expireStale on another reserve.
   * Renewal never moves the lease backwards and never extends
   * past maxLifetimeMs from first taken: a hung attempt cannot
   * lock the pool forever. An expired / over-lifetime hold is
   * charged at full max (same worst case as expireStale) and
   * reported as definitive loss so routes abort the attempt;
   * an unknown id is definitive too (settled/released/never
   * held = no money held for this attempt). A junk clock is
   * transient (503): it renews nothing and kills nothing.
   */
  heartbeat(
    reservationId: unknown,
    nowMs: number,
    ttlMs: number,
    maxLifetimeMs: number,
  ): HoldHeartbeatVerdict {
    if (
      !Number.isSafeInteger(nowMs) || nowMs < 0 ||
      !Number.isSafeInteger(ttlMs) || ttlMs <= 0 ||
      !Number.isSafeInteger(maxLifetimeMs) || maxLifetimeMs <= 0
    ) {
      return { ok: false, status: 503, code: "hold_heartbeat_unavailable" };
    }
    if (
      typeof reservationId !== "string" ||
      !(reservationId in this.state.reservations)
    ) {
      return { ok: false, status: 404, code: "hold_unknown" };
    }
    const reserved = this.state.reservations[reservationId] as number;
    const lastRenewed = this.state.reservedAt?.[reservationId];
    const since = this.state.reservedSince?.[reservationId] ?? lastRenewed;
    const dropAndCharge = (code: string): HoldHeartbeatVerdict => {
      this.state.spentUsdMicros += reserved;
      delete this.state.reservations[reservationId];
      if (this.state.reservedAt) delete this.state.reservedAt[reservationId];
      if (this.state.reservedSince) {
        delete this.state.reservedSince[reservationId];
      }
      return { ok: false, status: 409, code };
    };
    if (since !== undefined && nowMs - since >= maxLifetimeMs) {
      return dropAndCharge("hold_max_lifetime");
    }
    if (lastRenewed !== undefined && nowMs - lastRenewed >= ttlMs) {
      return dropAndCharge("session_lease_expired");
    }
    this.state.reservedAt = {
      ...(this.state.reservedAt ?? {}),
      // Never backwards: a regressed clock keeps the later lease.
      [reservationId]: Math.max(lastRenewed ?? nowMs, nowMs),
    };
    if (this.state.reservedSince?.[reservationId] === undefined) {
      // Legacy state: adopt last renewal (or now) as first-taken
      // so max lifetime binds from a known point, never resets.
      this.state.reservedSince = {
        ...(this.state.reservedSince ?? {}),
        [reservationId]: since ?? nowMs,
      };
    }
    return { ok: true };
  }

  /**
   * Leaked reservations (a Worker died before settle/release) are
   * charged at their full max cost and dropped after `ttlMs`. Charging
   * the max is the safe direction: we may under-use the pool, but a
   * request that might have run is never treated as free. Returns the
   * number of reservations expired.
   */
  expireStale(nowMs: number, ttlMs: number): number {
    // A junk clock/TTL expires nothing: NaN comparisons would
    // otherwise charge every live reservation at full max.
    if (
      !Number.isSafeInteger(nowMs) ||
      nowMs < 0 ||
      !Number.isSafeInteger(ttlMs) ||
      ttlMs <= 0
    ) {
      return 0;
    }
    const at = this.state.reservedAt ?? {};
    let expired = 0;
    for (const [id, takenMs] of Object.entries(at)) {
      if (nowMs - takenMs < ttlMs) continue;
      const max = this.state.reservations[id];
      if (max !== undefined) this.state.spentUsdMicros += max;
      delete this.state.reservations[id];
      delete at[id];
      if (this.state.reservedSince) delete this.state.reservedSince[id];
      expired++;
    }
    return expired;
  }
}

