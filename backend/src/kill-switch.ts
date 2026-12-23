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
// The old GLOBAL_DAILY_SPEND_LIMIT_USD ($15/day, funded by Mikey) is
// cancelled (ADR-0007). Paid Free/Guest inference is now bounded by the
// revenue-pegged daily paid pool (src/pool.ts), enforced reserve-based
// in src/budget/pool-budget.ts. This switch keeps only the emergency
// pause, signups flag, and disabled routes.
//
// Enforcement in the request pipeline is still not built (no provider
// calls exist yet); evaluateCapacity is the decision the pipeline will
// call, and /v1/config already reads the live switch.
export interface KillSwitchConfig {
  /** Hard stop: every tier, every route. The emergency switch. */
  paused: boolean;
  signupsEnabled: boolean;
  disabledRoutes: ReadonlySet<string>;
}

export const KILL_SWITCH_KV_KEY = "kill-switch";

/** Bootstrap defaults from deploy-time vars. Not the live switch. */
export function parseKillSwitchConfig(vars: {
  SIGNUPS_ENABLED?: string;
  MODEL_ROUTES_DISABLED?: string;
}): KillSwitchConfig {
  return {
    paused: false,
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
  signupsEnabled: false,
  disabledRoutes: new Set(),
};

/**
 * Parse the KV override. This is the same KV value runtime-config.ts
 * reads, so both parsers must agree: "paused" is required in a
 * present value (missing/non-boolean pauses, never bootstrap-rescued),
 * and disabled routes may be spelled "disabled_routes" (beta seed /
 * runtime-config) or the legacy "model_routes_disabled" — both are
 * honoured and unioned, so an operator disabling a route under either
 * spelling actually disables it in routes.ts. A present-but-invalid
 * route list fails closed entirely rather than silently re-enabling
 * routes. Shape:
 *   { "paused": true,
 *     "signups_enabled": false,
 *     "disabled_routes": ["fireworks-flex"] }
 * Anything that is not a plain object fails closed entirely: a
 * garbled switch must stop spend, never silently allow it.
 */
export function parseKillSwitchOverride(
  value: unknown,
  fallback: KillSwitchConfig,
): KillSwitchConfig {
  try {
    return parseKillSwitchOverrideInner(value, fallback);
  } catch {
    return FAIL_CLOSED;
  }
}

function parseKillSwitchOverrideInner(
  value: unknown,
  fallback: KillSwitchConfig,
): KillSwitchConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return FAIL_CLOSED;
  }
  const raw = value as Record<string, unknown>;
  // Same strict key set as runtime-config.ts (PASS 255): an unknown
  // key is garbled in both parsers, never unpaused in one of them.
  const known = [
    "paused",
    "signups_enabled",
    "pool_enabled",
    "ads_enabled",
    "global_daily_cap_micro_usd",
    "disabled_routes",
    "model_routes_disabled",
  ];
  for (const key of Object.keys(raw)) {
    if (!known.includes(key)) return FAIL_CLOSED;
  }
  for (const key of ["signups_enabled", "pool_enabled", "ads_enabled"]) {
    if (key in raw && typeof raw[key] !== "boolean") return FAIL_CLOSED;
  }
  if ("global_daily_cap_micro_usd" in raw) {
    const cap = raw.global_daily_cap_micro_usd;
    if (!Number.isSafeInteger(cap) || (cap as number) < 0 || (cap as number) > 1_000_000) {
      return FAIL_CLOSED;
    }
  }

  // Only an explicit false unpauses. A present KV value without a
  // boolean paused is garbled (runtime-config agrees) and pauses.
  const paused = raw.paused !== false;

  let signupsEnabled = fallback.signupsEnabled;
  if ("signups_enabled" in raw) {
    signupsEnabled = raw.signups_enabled === true;
  }

  let disabledRoutes = fallback.disabledRoutes;
  const routeFields = ["disabled_routes", "model_routes_disabled"].filter(
    (key) => key in raw,
  );
  if (routeFields.length > 0) {
    const union = new Set<string>();
    for (const key of routeFields) {
      const routes = raw[key];
      if (
        !Array.isArray(routes) ||
        routes.length > 128 ||
        routes.some(
          (r) =>
            typeof r !== "string" ||
            r.trim().length === 0 ||
            r.trim().length > 128 ||
            [...r.trim()].some((c) => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127),
        )
      ) {
        return FAIL_CLOSED;
      }
      for (const route of routes as string[]) union.add(route.trim());
    }
    disabledRoutes = union;
  }

  return { paused, signupsEnabled, disabledRoutes };
}

/**
 * Read the live switch. KV key absent -> bootstrap vars (pre-seed).
 * KV read error -> fail closed (paused). Never throws.
 */
export async function loadKillSwitchConfig(env: {
  CONFIG: KVNamespace;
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
      reason:
        | "kill_switch_paused"
        | "paid_pool_empty"
        | "paid_pool_exhausted"
        | "route_disabled"
        | "capacity_unknown";
    };

/** Plus/BYOK bypass the paid pool per plan 9.5, never the pause. */
export function evaluateCapacity(
  config: KillSwitchConfig,
  input: {
    tier: string;
    route: string;
    /** Today's revenue-pegged pool (src/pool.ts); 0 = sponsor gate shut. */
    poolUsdMicros: number;
    /** Settled + reserved pool spend so far today. */
    committedTodayUsdMicros: number;
  },
): CapacityDecision {
  if (config.paused) {
    return { allowed: false, reason: "kill_switch_paused" };
  }
  if (config.disabledRoutes.has(input.route)) {
    return { allowed: false, reason: "route_disabled" };
  }
  // Unknown tier or garbled money figures must never fall through to
  // the Plus/BYOK pool bypass: fail closed.
  if (
    !["free", "guest", "plus", "byok"].includes(input.tier) ||
    typeof input.route !== "string" ||
    input.route.length === 0 ||
    !Number.isSafeInteger(input.poolUsdMicros) ||
    !Number.isSafeInteger(input.committedTodayUsdMicros) ||
    input.committedTodayUsdMicros < 0
  ) {
    return { allowed: false, reason: "capacity_unknown" };
  }
  const pooled = input.tier === "free" || input.tier === "guest";
  if (pooled && input.poolUsdMicros <= 0) {
    return { allowed: false, reason: "paid_pool_empty" };
  }
  if (pooled && input.committedTodayUsdMicros >= input.poolUsdMicros) {
    return { allowed: false, reason: "paid_pool_exhausted" };
  }
  return { allowed: true };
}
