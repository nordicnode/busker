// Runtime config flags + beta seed (selective TS port of backend
// Space delta 48 files PASS 233 tar 2b731aef, config-endpoint
// 6603093c). The live switch is KV key "kill-switch" in CONFIG,
// fresh-read per request; bootstrap vars apply only when the key
// is absent. A present-but-garbled value (non-object, missing
// paused, non-boolean flags, cap above $1/day) is invalid and
// fails closed: paused, pool/ads/signups off, never rescued by
// bootstrap, caps never clamped. CONFIG never admits spend alone:
// pool $0 stays fail-closed in src/pool.ts / src/routes.ts.
//
// Beta seed before traffic (HAL/Mikey provisioning, not done in
// PASS 255 selective hardening: unknown keys, unbounded/control
// routes and throwing getters fail closed (kill-switch.ts agrees
// on the same KV value); returned route lists are frozen.
//
// code): exactly BETA_CONFIG_SEED below, daily_paid_pool absent
// ($0), sponsors off, enabling vars unset.

import { KILL_SWITCH_KV_KEY } from "./kill-switch.ts";

export const RUNTIME_CONFIG_MAX_BYTES = 16_384;
export const DAILY_CAP_HARD_USD_MICROS = 1_000_000; // $1/day
export const MONTHLY_CAP_HARD_USD_MICROS = 10_000_000; // $10/month

export const BETA_CONFIG_SEED = Object.freeze({
  paused: true,
  global_daily_cap_micro_usd: 1_000_000,
  signups_enabled: false,
  disabled_routes: Object.freeze([]) as readonly string[],
  pool_enabled: false,
  ads_enabled: false,
});

export interface RuntimeConfig {
  valid: boolean;
  /** True when the KV key was present (seeded). */
  seeded: boolean;
  paused: boolean;
  signupsEnabled: boolean;
  poolEnabled: boolean;
  adsEnabled: boolean;
  disabledRoutes: string[];
  dailyCapUsdMicros: number;
}

const FAIL_CLOSED: RuntimeConfig = Object.freeze({
  valid: false,
  seeded: true,
  paused: true,
  signupsEnabled: false,
  poolEnabled: false,
  adsEnabled: false,
  disabledRoutes: Object.freeze([]) as unknown as string[],
  dailyCapUsdMicros: 0,
});

/** Absent key: bootstrap, everything spend-related off. */
export const BOOTSTRAP_RUNTIME_CONFIG: RuntimeConfig = Object.freeze({
  valid: true,
  seeded: false,
  paused: false,
  signupsEnabled: false,
  poolEnabled: false,
  adsEnabled: false,
  disabledRoutes: Object.freeze([]) as unknown as string[],
  dailyCapUsdMicros: DAILY_CAP_HARD_USD_MICROS,
});

export const RUNTIME_CONFIG_KEYS = Object.freeze([
  "paused",
  "signups_enabled",
  "pool_enabled",
  "ads_enabled",
  "global_daily_cap_micro_usd",
  "disabled_routes",
  "model_routes_disabled",
]);

function isBool(v: unknown): v is boolean {
  return typeof v === "boolean";
}

/**
 * Validate a present KV value. pool_enabled/ads_enabled are
 * optional (absent = false, pre-flag KV stays valid); paused is
 * required; any non-boolean flag or above-hard cap is garbled.
 * Returns a frozen single-read copy.
 */
export function parseRuntimeConfig(value: unknown): RuntimeConfig {
  try {
    return parseRuntimeConfigInner(value);
  } catch {
    return FAIL_CLOSED;
  }
}

function parseRuntimeConfigInner(value: unknown): RuntimeConfig {
  if (value === null || value === undefined) {
    return BOOTSTRAP_RUNTIME_CONFIG;
  }
  if (typeof value !== "object" || Array.isArray(value)) return FAIL_CLOSED;
  let bytes: number;
  try {
    bytes = new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return FAIL_CLOSED;
  }
  if (bytes === 0 || bytes > RUNTIME_CONFIG_MAX_BYTES) return FAIL_CLOSED;
  const raw = value as Record<string, unknown>;
  // Unknown key = typo'd flag or foreign writer: garbled, closed.
  for (const key of Object.keys(raw)) {
    if (!RUNTIME_CONFIG_KEYS.includes(key)) return FAIL_CLOSED;
  }
  if (!isBool(raw.paused)) return FAIL_CLOSED;
  for (const key of ["signups_enabled", "pool_enabled", "ads_enabled"]) {
    if (key in raw && !isBool(raw[key])) return FAIL_CLOSED;
  }
  let dailyCap = DAILY_CAP_HARD_USD_MICROS;
  if ("global_daily_cap_micro_usd" in raw) {
    const cap = raw.global_daily_cap_micro_usd;
    if (
      !Number.isInteger(cap) ||
      (cap as number) < 0 ||
      (cap as number) > DAILY_CAP_HARD_USD_MICROS
    ) {
      return FAIL_CLOSED;
    }
    dailyCap = cap as number;
  }
  // Same KV value kill-switch.ts reads: honour both route spellings
  // ("disabled_routes" seed/runtime, legacy "model_routes_disabled")
  // and union them, so /v1/config never reports a route enabled that
  // routes.ts has disabled, or vice versa.
  let disabledRoutes: string[] = [];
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
    disabledRoutes = [...union];
  }
  return Object.freeze({
    valid: true,
    seeded: true,
    paused: raw.paused,
    signupsEnabled: raw.signups_enabled === true,
    poolEnabled: raw.pool_enabled === true,
    adsEnabled: raw.ads_enabled === true,
    disabledRoutes: Object.freeze(disabledRoutes) as unknown as string[],
    dailyCapUsdMicros: dailyCap,
  });
}

/** Fresh-read the KV switch. Absent = bootstrap; error = closed. */
export async function loadRuntimeConfig(env: {
  CONFIG: KVNamespace;
}): Promise<RuntimeConfig> {
  let stored: unknown;
  try {
    stored = await env.CONFIG.get(KILL_SWITCH_KV_KEY, {
      type: "json",
      cacheTtl: 30,
    });
  } catch {
    return FAIL_CLOSED;
  }
  if (stored === null) return BOOTSTRAP_RUNTIME_CONFIG;
  return parseRuntimeConfig(stored);
}

/** INTERIM waitlist descriptor: collects nothing, no join route,
 * paused never promises admission. */
export function waitlistView(config: RuntimeConfig): {
  state: "open" | "waitlist" | "paused";
  signups_available: boolean;
  collects: never[];
  join_route: null;
} {
  if (!config || typeof config !== "object") {
    return {
      state: "paused",
      signups_available: false,
      collects: [],
      join_route: null,
    };
  }
  const signupsAvailable =
    config.valid && config.signupsEnabled && !config.paused;
  return {
    state: config.paused || !config.valid
      ? "paused"
      : signupsAvailable
        ? "open"
        : "waitlist",
    signups_available: signupsAvailable,
    collects: [],
    join_route: null,
  };
}
