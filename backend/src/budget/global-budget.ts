import { DurableObject } from "cloudflare:workers";
import { boundedOp } from "../bounded-body.ts";
import type { Env } from "../env.ts";
import {
  isCostSource,
  PoolBudget,
  type HoldHeartbeatVerdict,
  type PoolBudgetState,
  type ReserveDecision,
} from "./pool-budget.ts";

// GlobalBudget Durable Object: the single serialisation point for pool
// reservations. State is persisted per day; a new day (or a pool figure
// that shrank, e.g. a corrected nightly computation) is adopted on the
// next reserve call, never widened mid-day beyond what KV says.
/** A reservation not settled/released within this window is charged at max. */
export const RESERVATION_TTL_MS = 10 * 60 * 1000;
/** A hold renewed by heartbeats still dies at this age: a hung
 * paid attempt cannot lock the pool forever (3 lease windows). */
export const HOLD_MAX_LIFETIME_MS = 3 * RESERVATION_TTL_MS;

/** PASS 353 selective (nordicnode0012@gmail.com Space59 PASS 353
 * tar bc6168f2 vs 5fd87e2, budget-do 1648a77e body bounded,
 * repo-native, not verbatim): DO storage get/put previously
 * awaited unbounded, so a hung storage op wedged every reserve/
 * settle/heartbeat behind it. Each races this bound (lower-only
 * constructor override; junk fails closed before any storage
 * call). A reserve whose put times out throws instead of
 * returning an unpersisted allowed decision; a late put may
 * still land, which only keeps the hold counting. */
export const BUDGET_DO_STORAGE_TIMEOUT_MS = 2_000;
export function resolveBudgetDoStorageTimeoutMs(
  value: unknown,
): number | null {
  if (value === undefined) return BUDGET_DO_STORAGE_TIMEOUT_MS;
  return Number.isSafeInteger(value) && (value as number) >= 1 &&
      (value as number) <= BUDGET_DO_STORAGE_TIMEOUT_MS
    ? (value as number)
    : null;
}

export class GlobalBudget extends DurableObject<Env> {
  private storageTimeoutMs: number | null;

  constructor(
    ctx: DurableObjectState,
    env: Env,
    options: { storageTimeoutMs?: number } = {},
  ) {
    super(ctx, env);
    this.storageTimeoutMs = resolveBudgetDoStorageTimeoutMs(
      (options as { storageTimeoutMs?: unknown } | null)?.storageTimeoutMs,
    );
  }

  private async storageGet(): Promise<PoolBudgetState | undefined> {
    if (this.storageTimeoutMs === null) {
      throw new Error("budget_do_bad_storage_timeout");
    }
    return boundedOp(
      this.ctx.storage.get<PoolBudgetState>("state"),
      this.storageTimeoutMs,
      "budget_do_storage_timed_out",
    );
  }

  private async storagePut(state: PoolBudgetState): Promise<void> {
    if (this.storageTimeoutMs === null) {
      throw new Error("budget_do_bad_storage_timeout");
    }
    await boundedOp(
      this.ctx.storage.put("state", state),
      this.storageTimeoutMs,
      "budget_do_storage_timed_out",
    );
  }

  private async load(day: string, poolUsdMicros: number): Promise<PoolBudget> {
    const stored = await this.storageGet();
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
    await this.storagePut(budget.snapshot());
    return decision;
  }

  async settle(
    reservationId: string,
    actualCostUsdMicros: number,
    meta?: { costSource?: unknown },
  ): Promise<void> {
    const stored = await this.storageGet();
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
    await this.storagePut(budget.snapshot());
  }

  /** Release a reservation without spending (request failed pre-route). */
  async release(reservationId: string): Promise<void> {
    const stored = await this.storageGet();
    if (!stored) return;
    const budget = PoolBudget.fromState(stored);
    budget.release(reservationId);
    await this.storagePut(budget.snapshot());
  }

  /**
   * Hold heartbeat coordinator (PASS 324 production wiring):
   * routes poke this every HEARTBEAT_MS (TTL/3) while a paid
   * attempt is in flight. Renewal/expiry-charge is persisted
   * before the verdict returns, so a definitive loss verdict
   * and the full-max charge land together. No stored state =
   * no hold was ever taken here: definitive hold_unknown.
   */
  async heartbeat(reservationId: unknown): Promise<HoldHeartbeatVerdict> {
    const stored = await this.storageGet();
    if (!stored) return { ok: false, status: 404, code: "hold_unknown" };
    const budget = PoolBudget.fromState(stored);
    const verdict = budget.heartbeat(
      reservationId,
      Date.now(),
      RESERVATION_TTL_MS,
      HOLD_MAX_LIFETIME_MS,
    );
    await this.storagePut(budget.snapshot());
    return verdict;
  }

  async status(): Promise<PoolBudgetState | null> {
    return (await this.storageGet()) ?? null;
  }
}
