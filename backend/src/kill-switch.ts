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
//
// PASS 266 selective hardening (Space 52 files PASS 266 tar
// b127a497 vs 31fcc91, repo-native, not verbatim): junk bootstrap
// route vars fail closed instead of silently enabling routes,
// evaluateCapacity requires a strict-boolean has(), and the KV
// size snapshot is byte-identical to runtime-config.ts so the
// two parsers cannot disagree at the 16 KiB boundary.
// PASS 260 selective hardening (nordicnode0012@gmail.com Space 52
// files PASS 260 tar b67e8386 vs ba8a9a2; Space publishes no
// read/download actions, so repo-native port, not verbatim): a
// present KV value wins over bootstrap vars entirely (absent
// signups/routes in a seeded value mean off/none, agreeing with
// runtime-config.ts, never resurrecting deploy-time vars),
// fields are read once, bootstrap vars and evaluateCapacity are
// junk-safe. Auth hardening from the same delta is PR #64.
// PASS 269 selective hardening (Space PASS 269 tar 7573cf8e vs
// d344f43, repo-native): route-list entries snapshotted once
// before sizing, agreeing with runtime-config.ts.
// PASS 272 selective hardening (Space PASS 272 tar df2eb319 vs
// 426cc23, repo-native): a junk entry in the bootstrap route
// var fails closed instead of being silently dropped (an
// operator disable that cannot be read must not re-enable a
// route), and a throwing CONFIG getter fails closed.
// PASS 287 selective hardening (Space PASS 287 tar 074a35c1 vs
// 75aa311, repo-native): a disabled-route entry that can never
// match a parsed completion route (wildcard, punctuation or
// C1/bidi controls outside the sane-id charset) is an operator
// disable that would silently do nothing: both parsers and the
// bootstrap var fail closed instead of reporting it disabled.
// PASS 322 selective hardening (nordicnode0012@gmail.com Space59
// vs main d805ca5, repo-native): a missing/non-boolean "paused"
// garbles the whole KV value in this parser too — it previously
// paused but still reported signups_enabled/disabled routes
// from the garbled value, disagreeing with runtime-config.ts
// (fail-closed, signups off) on the same switch.
// PASS 365 selective hardening (nordicnode0012@gmail.com Space59
// vs 467ac6e, boot 75cc2758 seam bounded, delta67 tar 94bb87e1;
// repo-native, not verbatim): the KV read itself is bounded in
// time like pool.ts. It is the boot seam for /v1/config, ads
// and routeDeps; a hung CONFIG get previously wedged those
// requests forever. Timeout/junk bound fails closed paused,
// never bootstrap-rescued, late rejection swallowed.
import { isSaneProviderId } from "./provider.ts";

export interface KillSwitchConfig {
  /** Hard stop: every tier, every route. The emergency switch. */
  paused: boolean;
  signupsEnabled: boolean;
  disabledRoutes: ReadonlySet<string>;
}

export const KILL_SWITCH_KV_KEY = "kill-switch";
/** PASS 365: hard ceiling for one kill-switch KV read. */
export const KILL_SWITCH_KV_READ_TIMEOUT_MS = 2_000;
const KV_READ_TIMED_OUT = Symbol("kill_switch_kv_read_timed_out");

/** Lower-only KV bound: 1..ceiling, else null (fail closed,
 * never an unbounded read). */
export function resolveKillSwitchKvReadTimeoutMs(
  value: unknown,
): number | null {
  if (value === undefined) return KILL_SWITCH_KV_READ_TIMEOUT_MS;
  return Number.isSafeInteger(value) && (value as number) >= 1 &&
      (value as number) <= KILL_SWITCH_KV_READ_TIMEOUT_MS
    ? (value as number)
    : null;
}

/** Optional `paid_pause_reason` in the KV value: why paid models were
 * paused (written by the over-cap guard, src/over-cap-guard.ts, with
 * pool_enabled:false). Ids and money figures only, never user
 * content. Printable ASCII, 1..256 chars; anything else is garbled
 * and fails the whole value closed in both parsers. It never
 * enables anything: resuming is an operator write of
 * pool_enabled:true (and removing the reason). */
export const PAID_PAUSE_REASON_MAX = 256;

/** Optional `paid_enabled` in the KV value (ADR-0009 amendment,
 * 2026-12-23): `false` stops EVERY paid provider route regardless
 * of tier (Free, Guest AND Plus), while `paused` stays false so BYOK
 * (byok_direct) and the $0 promo route keep working. Absent = paid
 * not separately paused (pre-flag KV stays valid). Any non-boolean
 * is garbled and fails the whole value closed in both parsers.
 * Written by the over-cap guard together with pool_enabled:false;
 * resume is an operator write of paid_enabled:true (or removing
 * it), nothing in code ever sets it back. Enforced in routes.ts
 * through RouteDeps.paidEnabled (runtime-config.ts paidEnabled). */
export const PAID_ENABLED_KV_FIELD = "paid_enabled";
export function isValidPaidPauseReason(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= PAID_PAUSE_REASON_MAX &&
    /^[\x20-\x7e]+$/.test(value)
  );
}

/** Bootstrap defaults from deploy-time vars. Not the live switch. */
export function parseKillSwitchConfig(vars: {
  SIGNUPS_ENABLED?: string;
  MODEL_ROUTES_DISABLED?: string;
}): KillSwitchConfig {
  let signups: unknown;
  let routesRaw: unknown;
  try {
    signups = vars?.SIGNUPS_ENABLED;
    routesRaw = vars?.MODEL_ROUTES_DISABLED;
  } catch {
    return { paused: true, signupsEnabled: false, disabledRoutes: new Set() };
  }
  const routes = new Set<string>();
  if (routesRaw !== undefined) {
    // A present-but-junk route var is an operator disable that
    // cannot be read: fail closed, never silently enable routes.
    if (typeof routesRaw !== "string" || routesRaw.length > 16_384) {
      return FAIL_CLOSED;
    }
    const parts = routesRaw.split(",");
    if (parts.length > 128) return FAIL_CLOSED;
    for (const part of parts) {
      const route = part.trim();
      // Empty var = no disables; any other junk entry is an
      // unreadable operator disable: fail closed, never drop it.
      if (route.length === 0 && parts.length === 1) continue;
      if (!isSaneProviderId(route, 128)) {
        return FAIL_CLOSED;
      }
      routes.add(route);
    }
  }
  return {
    paused: false,
    signupsEnabled: signups === "true",
    disabledRoutes: routes,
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
    "paid_pause_reason",
    "paid_enabled",
  ];
  for (const key of Object.keys(raw)) {
    if (!known.includes(key)) return FAIL_CLOSED;
  }
  // Single-read snapshot: every field is read once, here.
  const pausedValue = raw.paused;
  const signupsValue = raw.signups_enabled;
  const poolValue = raw.pool_enabled;
  const adsValue = raw.ads_enabled;
  const cap = raw.global_daily_cap_micro_usd;
  const disabledRaw = raw.disabled_routes;
  const legacyRaw = raw.model_routes_disabled;
  const pauseReason = raw.paid_pause_reason;
  const paidFlag = raw.paid_enabled;
  const disabledValue = Array.isArray(disabledRaw)
    ? [...disabledRaw] : disabledRaw;
  const legacyRoutesValue = Array.isArray(legacyRaw)
    ? [...legacyRaw] : legacyRaw;
  // Byte bound agrees with runtime-config.ts, from the snapshot.
  let bytes: number;
  try {
    bytes = new TextEncoder().encode(
      JSON.stringify({
        paused: pausedValue, signups: signupsValue, poolFlag: poolValue,
        adsFlag: adsValue, capValue: cap,
        disabledValue, legacyRoutesValue, pauseReason, paidFlag,
      }),
    ).length;
  } catch {
    return FAIL_CLOSED;
  }
  if (bytes === 0 || bytes > 16_384) return FAIL_CLOSED;
  if (pauseReason !== undefined && !isValidPaidPauseReason(pauseReason)) {
    return FAIL_CLOSED;
  }
  for (const flag of [signupsValue, poolValue, adsValue, paidFlag]) {
    if (flag !== undefined && typeof flag !== "boolean") return FAIL_CLOSED;
  }
  if (cap !== undefined) {
    if (!Number.isSafeInteger(cap) || (cap as number) < 0 || (cap as number) > 1_000_000) {
      return FAIL_CLOSED;
    }
  }

  // Only an explicit false unpauses. A present KV value without a
  // boolean paused is garbled and fails closed ENTIRELY
  // (runtime-config agrees): signups/routes from a garbled value
  // must not be reported as live operator intent.
  if (typeof pausedValue !== "boolean") return FAIL_CLOSED;
  const paused = pausedValue;

  // Present KV wins over bootstrap entirely (header contract):
  // absent signups/routes mean off/none, as runtime-config reads
  // the same value. `fallback` applies only when the key is
  // absent, handled by loadKillSwitchConfig.
  void fallback;
  const signupsEnabled = signupsValue === true;

  let disabledRoutes: ReadonlySet<string> = new Set();
  const routeFields = [disabledValue, legacyRoutesValue].filter(
    (v) => v !== undefined,
  );
  if (routeFields.length > 0) {
    const union = new Set<string>();
    for (const routes of routeFields) {
      if (!Array.isArray(routes) || routes.length > 128) return FAIL_CLOSED;
      for (const entry of routes) {
        if (typeof entry !== "string") return FAIL_CLOSED;
        const route = entry.trim();
        if (!isSaneProviderId(route, 128)) {
          return FAIL_CLOSED;
        }
        union.add(route);
      }
    }
    disabledRoutes = union;
  }

  return { paused, signupsEnabled, disabledRoutes };
}

/**
 * Read the live switch. KV key absent -> bootstrap vars (pre-seed).
 * KV read error -> fail closed (paused). Never throws.
 */
export async function loadKillSwitchConfig(
  env: {
    CONFIG: KVNamespace;
    SIGNUPS_ENABLED?: string;
    MODEL_ROUTES_DISABLED?: string;
  },
  options?: { kvReadTimeoutMs?: number },
): Promise<KillSwitchConfig> {
  const fallback = parseKillSwitchConfig(env);
  let timeoutRaw: unknown;
  try {
    timeoutRaw = options?.kvReadTimeoutMs;
  } catch {
    return FAIL_CLOSED;
  }
  const timeoutMs = resolveKillSwitchKvReadTimeoutMs(timeoutRaw);
  if (timeoutMs === null) return FAIL_CLOSED;
  let stored: unknown;
  try {
    const config = env.CONFIG;
    const get = config?.get;
    if (typeof get !== "function") return FAIL_CLOSED;
    const tracked = Promise.resolve(
      (get as (key: string, options: { type: "json"; cacheTtl: number }) => Promise<unknown>).call(config, KILL_SWITCH_KV_KEY, {
        type: "json",
        // Shortest edge cache KV allows, so a flip lands fast.
        cacheTtl: 30,
      }),
    );
    tracked.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      stored = await Promise.race([
        tracked,
        new Promise<typeof KV_READ_TIMED_OUT>((resolve) => {
          timer = setTimeout(() => resolve(KV_READ_TIMED_OUT), timeoutMs);
          (timer as { unref?: () => void }).unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (stored === KV_READ_TIMED_OUT) return FAIL_CLOSED;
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

/** Plus/BYOK bypass the paid pool per plan 9.5, never the pause.
 * (This gates spend through Busker. The $0 BYOK-direct answers and
 * BYOK sign-in are exempt from the pause in auth/routes, ADR-0004
 * amendment 2026-12-23; they never call this.) */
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
  let paused: unknown;
  let disabledRoutes: unknown;
  let tier: unknown, route: unknown, pool: unknown, committed: unknown;
  try {
    paused = config?.paused;
    disabledRoutes = config?.disabledRoutes;
    tier = input?.tier;
    route = input?.route;
    pool = input?.poolUsdMicros;
    committed = input?.committedTodayUsdMicros;
  } catch {
    return { allowed: false, reason: "capacity_unknown" };
  }
  if (paused === true) {
    return { allowed: false, reason: "kill_switch_paused" };
  }
  // Unknown tier, junk config, or garbled money figures must never
  // fall through to the Plus/BYOK pool bypass: fail closed.
  if (
    paused !== false ||
    !["free", "guest", "plus", "byok"].includes(tier as string) ||
    !isSaneProviderId(route, 128) ||
    !Number.isSafeInteger(pool) ||
    (pool as number) < 0 ||
    (pool as number) > 1_000_000 ||
    !Number.isSafeInteger(committed) ||
    (committed as number) < 0 ||
    !disabledRoutes ||
    typeof (disabledRoutes as Set<string>).has !== "function"
  ) {
    return { allowed: false, reason: "capacity_unknown" };
  }
  let routeDisabled: unknown;
  try {
    routeDisabled = (disabledRoutes as Set<string>).has(route);
  } catch {
    return { allowed: false, reason: "capacity_unknown" };
  }
  if (typeof routeDisabled !== "boolean") {
    return { allowed: false, reason: "capacity_unknown" };
  }
  if (routeDisabled) {
    return { allowed: false, reason: "route_disabled" };
  }
  input = {
    tier: tier as string,
    route,
    poolUsdMicros: pool as number,
    committedTodayUsdMicros: committed as number,
  };
  const pooled = input.tier === "free" || input.tier === "guest";
  if (pooled && input.poolUsdMicros <= 0) {
    return { allowed: false, reason: "paid_pool_empty" };
  }
  if (pooled && input.committedTodayUsdMicros >= input.poolUsdMicros) {
    return { allowed: false, reason: "paid_pool_exhausted" };
  }
  return { allowed: true };
}
