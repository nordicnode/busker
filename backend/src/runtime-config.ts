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
// PASS 260: fields are read exactly once into locals (a getter
// that changes its answer cannot validate one value and ship
// another); waitlistView requires strict booleans.
// PASS 269 selective hardening (nordicnode0012@gmail.com Space 52
// files PASS 269 tar 7573cf8e vs d344f43, repo-native, not
// verbatim): route-list entries are snapshotted once before the
// size bound (entry getters cannot flip after sizing), and a KV
// read returning undefined is garbled/closed, agreeing with
// kill-switch.ts instead of falling back to bootstrap.
// PASS 272 selective hardening (Space PASS 272 tar df2eb319 vs
// 426cc23, repo-native): a throwing CONFIG getter / junk get
// fails closed instead of escaping loadRuntimeConfig.
// PASS 287 selective hardening (Space PASS 287 tar 074a35c1 vs
// 75aa311, repo-native): disabled-route entries must be sane
// route ids, agreeing with kill-switch.ts; an unmatchable
// entry (wildcard/punctuation/controls) fails closed in both.
// PASS 365 selective hardening (nordicnode0012@gmail.com Space59
// vs 467ac6e, boot 75cc2758 seam bounded, delta67 tar 94bb87e1;
// repo-native, not verbatim): the KV read is bounded in time
// like pool.ts/kill-switch.ts. routeDeps awaits it before
// completions/usage, so a hung CONFIG get wedged the boot
// seam; timeout/junk bound fails closed invalid/paused, never
// bootstrap, late rejection swallowed.
//
// code): exactly BETA_CONFIG_SEED below, daily_paid_pool absent
// ($0), sponsors off, enabling vars unset.

import { isValidPaidPauseReason, KILL_SWITCH_KV_KEY } from "./kill-switch.ts";
import { isSaneProviderId } from "./provider.ts";

export const RUNTIME_CONFIG_MAX_BYTES = 16_384;
/** PASS 365: hard ceiling for one runtime-config KV read. */
export const RUNTIME_CONFIG_KV_READ_TIMEOUT_MS = 2_000;
const KV_READ_TIMED_OUT = Symbol("runtime_config_kv_read_timed_out");

/** Lower-only KV bound: 1..ceiling, else null (fail closed). */
export function resolveRuntimeConfigKvReadTimeoutMs(
  value: unknown,
): number | null {
  if (value === undefined) return RUNTIME_CONFIG_KV_READ_TIMEOUT_MS;
  return Number.isSafeInteger(value) && (value as number) >= 1 &&
      (value as number) <= RUNTIME_CONFIG_KV_READ_TIMEOUT_MS
    ? (value as number)
    : null;
}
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
  /** KV paid_enabled (absent = true). False stops every paid
   * provider route for every tier, Plus included (over-cap pause);
   * BYOK and $0 promo are unaffected. Garbled config = false. */
  paidEnabled: boolean;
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
  paidEnabled: false,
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
  paidEnabled: true,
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
  "paid_pause_reason",
  "paid_enabled",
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
  const raw = value as Record<string, unknown>;
  // Unknown key = typo'd flag or foreign writer: garbled, closed.
  for (const key of Object.keys(raw)) {
    if (!RUNTIME_CONFIG_KEYS.includes(key)) return FAIL_CLOSED;
  }
  // Single-read snapshot: every field is read once, here.
  const paused = raw.paused;
  const signups = raw.signups_enabled;
  const poolFlag = raw.pool_enabled;
  const adsFlag = raw.ads_enabled;
  const capValue = raw.global_daily_cap_micro_usd;
  const disabledRaw = raw.disabled_routes;
  const legacyRaw = raw.model_routes_disabled;
  const pauseReason = raw.paid_pause_reason;
  const paidFlag = raw.paid_enabled;
  // Snapshot entries once: sizing and validation see the same list.
  const disabledValue = Array.isArray(disabledRaw)
    ? [...disabledRaw] : disabledRaw;
  const legacyRoutesValue = Array.isArray(legacyRaw)
    ? [...legacyRaw] : legacyRaw;
  // Size bound from the snapshot, never re-reading the source.
  let bytes: number;
  try {
    bytes = new TextEncoder().encode(
      JSON.stringify({
        paused, signups, poolFlag, adsFlag, capValue,
        disabledValue, legacyRoutesValue, pauseReason, paidFlag,
      }),
    ).length;
  } catch {
    return FAIL_CLOSED;
  }
  if (bytes === 0 || bytes > RUNTIME_CONFIG_MAX_BYTES) return FAIL_CLOSED;
  // Same rule as kill-switch.ts: a junk reason garbles the value.
  if (pauseReason !== undefined && !isValidPaidPauseReason(pauseReason)) {
    return FAIL_CLOSED;
  }
  if (!isBool(paused)) return FAIL_CLOSED;
  for (const flag of [signups, poolFlag, adsFlag, paidFlag]) {
    if (flag !== undefined && !isBool(flag)) return FAIL_CLOSED;
  }
  let dailyCap = DAILY_CAP_HARD_USD_MICROS;
  if (capValue !== undefined) {
    const cap = capValue;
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
    disabledRoutes = [...union];
  }
  return Object.freeze({
    valid: true,
    seeded: true,
    paused,
    signupsEnabled: signups === true,
    poolEnabled: poolFlag === true,
    // Only an explicit false pauses paid; absent keeps pre-flag KV
    // valid. Junk was refused above (whole value closed).
    paidEnabled: paidFlag !== false,
    adsEnabled: adsFlag === true,
    disabledRoutes: Object.freeze(disabledRoutes) as unknown as string[],
    dailyCapUsdMicros: dailyCap,
  });
}

/** Fresh-read the KV switch. Absent = bootstrap; error = closed. */
export async function loadRuntimeConfig(
  env: { CONFIG: KVNamespace },
  options?: { kvReadTimeoutMs?: number },
): Promise<RuntimeConfig> {
  let timeoutRaw: unknown;
  try {
    timeoutRaw = options?.kvReadTimeoutMs;
  } catch {
    return FAIL_CLOSED;
  }
  const timeoutMs = resolveRuntimeConfigKvReadTimeoutMs(timeoutRaw);
  if (timeoutMs === null) return FAIL_CLOSED;
  let stored: unknown;
  try {
    const config = env.CONFIG;
    const get = config?.get;
    if (typeof get !== "function") return FAIL_CLOSED;
    const tracked = Promise.resolve(
      (get as (key: string, options: { type: "json"; cacheTtl: number }) => Promise<unknown>).call(config, KILL_SWITCH_KV_KEY, {
        type: "json",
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
  if (stored === null) return BOOTSTRAP_RUNTIME_CONFIG;
  // KV absent is null; undefined is a garbled read, never bootstrap.
  if (stored === undefined) return FAIL_CLOSED;
  return parseRuntimeConfig(stored);
}

/** INTERIM waitlist descriptor: collects nothing; the join
 * route exists but is inert (src/waitlist-join.ts stores
 * nothing, joined always false), paused never promises
 * admission. */
export function waitlistView(config: RuntimeConfig): {
  state: "open" | "waitlist" | "paused";
  signups_available: boolean;
  collects: never[];
  join_route: "/v1/waitlist/join";
} {
  const pausedView = {
    state: "paused" as const,
    signups_available: false,
    collects: [] as never[],
    join_route: "/v1/waitlist/join" as const,
  };
  if (!config || typeof config !== "object") return pausedView;
  let valid: unknown, signupsEnabled: unknown, paused: unknown;
  try {
    valid = config.valid;
    signupsEnabled = config.signupsEnabled;
    paused = config.paused;
  } catch {
    return pausedView;
  }
  // Strict booleans only: truthy junk never opens signups.
  if (valid !== true || paused !== false) return pausedView;
  const signupsAvailable = signupsEnabled === true;
  return {
    state: signupsAvailable ? "open" : "waitlist",
    signups_available: signupsAvailable,
    collects: [],
    join_route: "/v1/waitlist/join" as const,
  };
}
