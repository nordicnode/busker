// Kill-switch config stub (plan 9.5). Pure parsing/evaluation only:
// nothing here is wired into a request pipeline yet, and no spend is
// tracked. Enforcement + 50/80/100% alerts must exist before beta.
export interface KillSwitchConfig {
  globalDailySpendLimitUsd: number;
  signupsEnabled: boolean;
  disabledRoutes: ReadonlySet<string>;
}

export function parseKillSwitchConfig(vars: {
  GLOBAL_DAILY_SPEND_LIMIT_USD?: string;
  SIGNUPS_ENABLED?: string;
  MODEL_ROUTES_DISABLED?: string;
}): KillSwitchConfig {
  const limit = Number(vars.GLOBAL_DAILY_SPEND_LIMIT_USD ?? "15");
  return {
    // Fail closed: an unparseable limit means $0, not unlimited.
    globalDailySpendLimitUsd: Number.isFinite(limit) && limit >= 0 ? limit : 0,
    signupsEnabled: vars.SIGNUPS_ENABLED === "true",
    disabledRoutes: new Set(
      (vars.MODEL_ROUTES_DISABLED ?? "")
        .split(",")
        .map((r) => r.trim())
        .filter((r) => r.length > 0),
    ),
  };
}

export type CapacityDecision =
  | { allowed: true }
  | { allowed: false; reason: "global_daily_spend_limit" | "route_disabled" };

/** Stub evaluation. Plus/BYOK bypass the global cap per plan 9.5. */
export function evaluateCapacity(
  config: KillSwitchConfig,
  input: { tier: string; route: string; spentTodayUsd: number },
): CapacityDecision {
  if (config.disabledRoutes.has(input.route)) {
    return { allowed: false, reason: "route_disabled" };
  }
  const capped = input.tier === "free" || input.tier === "guest";
  if (capped && input.spentTodayUsd >= config.globalDailySpendLimitUsd) {
    return { allowed: false, reason: "global_daily_spend_limit" };
  }
  return { allowed: true };
}
