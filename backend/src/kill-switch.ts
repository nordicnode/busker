// Kill-switch (plan 9.5). The live switch lives in KV (binding CONFIG,
// key "kill-switch") so spend can be stopped instantly with one write,
// no redeploy:
//
//   wrangler kv key put --binding CONFIG kill-switch \
//     '{"paused":true}' --env prod
//
// KV propagates globally in about a minute; reads here ask for the
// shortest edge cache so a flip takes effect as fast as KV allows.
// The wrangler.toml [vars] are bootstrap defaults only, used until the
// KV key is seeded (local dev, first deploy). Once the key exists it
// wins over vars entirely.
//
// Enforcement in the request pipeline is still not built (no provider
// calls exist yet); evaluateCapacity is the decision the pipeline will
// call, and /v1/config already reads the live switch.
export interface KillSwitchConfig {
  /** Hard stop: every tier, every route. The emergency switch. */
  paused: boolean;
  globalDailySpendLimitUsd: number;
  signupsEnabled: boolean;
  disabledRoutes: ReadonlySet<string>;
}

export const KILL_SWITCH_KV_KEY = "kill-switch";

/** Bootstrap defaults from deploy-time vars. Not the live switch. */
export function parseKillSwitchConfig(vars: {
  GLOBAL_DAILY_SPEND_LIMIT_USD?: string;
  SIGNUPS_ENABLED?: string;
  MODEL_ROUTES_DISABLED?: string;
}): KillSwitchConfig {
  const limit = Number(vars.GLOBAL_DAILY_SPEND_LIMIT_USD ?? "15");
  return {
    paused: false,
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

const FAIL_CLOSED: KillSwitchConfig = {
  paused: true,
  globalDailySpendLimitUsd: 0,
  signupsEnabled: false,
  disabledRoutes: new Set(),
};

/**
 * Parse the KV override. Shape (all fields optional; a missing field
 * falls back to the bootstrap default, a present-but-invalid field
 * fails closed for that field):
 *   { "paused": true,
 *     "global_daily_spend_limit_usd": 15,
 *     "signups_enabled": false,
 *     "model_routes_disabled": ["fireworks-flex"] }
 * Anything that is not a plain object fails closed entirely: a
 * garbled switch must stop spend, never silently allow it.
 */
export function parseKillSwitchOverride(
  value: unknown,
  fallback: KillSwitchConfig,
): KillSwitchConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return FAIL_CLOSED;
  }
  const raw = value as Record<string, unknown>;

  let paused = fallback.paused;
  if ("paused" in raw) {
    // Only an explicit false unpauses; anything else present pauses.
    paused = raw.paused !== false;
  }

  let limit = fallback.globalDailySpendLimitUsd;
  if ("global_daily_spend_limit_usd" in raw) {
    const n = raw.global_daily_spend_limit_usd;
    limit = typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0;
  }

  let signupsEnabled = fallback.signupsEnabled;
  if ("signups_enabled" in raw) {
    signupsEnabled = raw.signups_enabled === true;
  }

  let disabledRoutes = fallback.disabledRoutes;
  if ("model_routes_disabled" in raw) {
    const routes = raw.model_routes_disabled;
    disabledRoutes = new Set(
      Array.isArray(routes)
        ? routes.filter((r): r is string => typeof r === "string" && r.length > 0)
        : [],
    );
  }

  return { paused, globalDailySpendLimitUsd: limit, signupsEnabled, disabledRoutes };
}

/**
 * Read the live switch. KV key absent -> bootstrap vars (pre-seed).
 * KV read error -> fail closed (paused). Never throws.
 */
export async function loadKillSwitchConfig(env: {
  CONFIG: KVNamespace;
  GLOBAL_DAILY_SPEND_LIMIT_USD?: string;
  SIGNUPS_ENABLED?: string;
  MODEL_ROUTES_DISABLED?: string;
}): Promise<KillSwitchConfig> {
  const fallback = parseKillSwitchConfig(env);
  let stored: unknown;
  try {
    stored = await env.CONFIG.get(KILL_SWITCH_KV_KEY, {
      type: "json",
      // Shortest edge cache KV allows, so a flip lands fast.
      cacheTtl: 30,
    });
  } catch {
    return FAIL_CLOSED;
  }
  if (stored === null) return fallback;
  return parseKillSwitchOverride(stored, fallback);
}

export type CapacityDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason: "kill_switch_paused" | "global_daily_spend_limit" | "route_disabled";
    };

/** Plus/BYOK bypass the global cap per plan 9.5, never the pause. */
export function evaluateCapacity(
  config: KillSwitchConfig,
  input: { tier: string; route: string; spentTodayUsd: number },
): CapacityDecision {
  if (config.paused) {
    return { allowed: false, reason: "kill_switch_paused" };
  }
  if (config.disabledRoutes.has(input.route)) {
    return { allowed: false, reason: "route_disabled" };
  }
  const capped = input.tier === "free" || input.tier === "guest";
  if (capped && input.spentTodayUsd >= config.globalDailySpendLimitUsd) {
    return { allowed: false, reason: "global_daily_spend_limit" };
  }
  return { allowed: true };
}
