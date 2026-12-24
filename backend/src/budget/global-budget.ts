import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env.ts";
import {
  isCostSource,
  PoolBudget,
  type PoolBudgetState,
  type ReserveDecision,
} from "./pool-budget.ts";

// GlobalBudget Durable Object: the single serialisation point for pool
// reservations. State is persisted per day; a new day (or a pool figure
// that shrank, e.g. a corrected nightly computation) is adopted on the
// next reserve call, never widened mid-day beyond what KV says.
/** A reservation not settled/released within this window is charged at max. */
export const RESERVATION_TTL_MS = 10 * 60 * 1000;

export class GlobalBudget extends DurableObject<Env> {
  private async load(day: string, poolUsdMicros: number): Promise<PoolBudget> {
    const stored = await this.ctx.storage.get<PoolBudgetState>("state");
    if (!stored || stored.day !== day) {
      return new PoolBudget(day, poolUsdMicros);
    }
    const budget = PoolBudget.fromState(stored);
    if (poolUsdMicros !== stored.poolUsdMicros) {
      const state = budget.snapshot();
      state.poolUsdMicros = Math.max(0, Math.floor(poolUsdMicros) || 0);
      return PoolBudget.fromState(state);
    }
    return budget;
  }

  async reserve(input: {
    day: string;
    poolUsdMicros: number;
    reservationId: string;
    tier: string;
    maxCostUsdMicros: number;
  }): Promise<ReserveDecision> {
    const budget = await this.load(input.day, input.poolUsdMicros);
    const nowMs = Date.now();
    budget.expireStale(nowMs, RESERVATION_TTL_MS);
    const decision = budget.reserve({ ...input, nowMs });
    await this.ctx.storage.put("state", budget.snapshot());
    return decision;
  }

  async settle(
    reservationId: string,
    actualCostUsdMicros: number,
    meta?: { costSource?: unknown },
  ): Promise<void> {
    const stored = await this.ctx.storage.get<PoolBudgetState>("state");
    if (!stored) return;
    const budget = PoolBudget.fromState(stored);
    // Junk cost_source is ignored (treated as a plain settle), never
    // a reason to under-record: amounts are still capped at the
    // reservation.
    let costSource: unknown;
    try { costSource = meta?.costSource; } catch { costSource = undefined; }
    budget.settle(
      reservationId,
      actualCostUsdMicros,
      isCostSource(costSource) ? costSource : undefined,
    );
    await this.ctx.storage.put("state", budget.snapshot());
  }

  /** Release a reservation without spending (request failed pre-route). */
  async release(reservationId: string): Promise<void> {
    const stored = await this.ctx.storage.get<PoolBudgetState>("state");
    if (!stored) return;
    const budget = PoolBudget.fromState(stored);
    budget.release(reservationId);
    await this.ctx.storage.put("state", budget.snapshot());
  }

  async status(): Promise<PoolBudgetState | null> {
    return (await this.ctx.storage.get<PoolBudgetState>("state")) ?? null;
  }
}
