import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env.ts";

// UserBudget Durable Object shell (plan 7.2). Stub: state shape only.
// reserve/settle/status semantics, America/Los_Angeles reset, and nightly
// reconciliation are not implemented.
export interface UserBudgetState {
  day: string;
  budgetUsdMicros: number;
  spentUsdMicros: number;
  reservedUsdMicros: number;
}

export class UserBudget extends DurableObject<Env> {
  async status(): Promise<UserBudgetState | null> {
    return (await this.ctx.storage.get<UserBudgetState>("state")) ?? null;
  }
}
