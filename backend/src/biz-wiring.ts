// BIZ wiring (nordicnode0010@gmail.com): BYOK 39, Godot 26,
// promo 34 checks reported 2026-12-23. Selective repo-native
// landing: exact source not received HAL-side, so this wires
// the reported intent into the live paths against the rules
// already on main, not verbatim. The audits in
// biz-byok-godot-promo.ts were inert (nothing imported them);
// this module is what routes.ts and index.ts actually call.
//
// Zero-loss invariants, enforced at the wiring boundary:
// - BYOK is direct CLI-to-provider with the user's own key:
//   no ads, no pool, no Busker cap, key never reaches the
//   backend. A promo-shaped model is not BYOK (its
//   logging/training terms need the promo badge + opt-in),
//   and a provider outside the allowlist is not confirmed.
//   DeepSeek carries the may-train badge requirement and the
//   EEA/UK/CH exclusion as terms the CLI must honour; the
//   backend cannot see the badge or the region, so it states
//   them instead of pretending to have checked them.
// - Promo is $0-only, allowlisted, badged, explicit opt-in,
//   never pool-funded. Empty allowlist = promo off.
// - Godot readiness is a report with named blockers, never a
//   ship decision: licence/D1, assets and provider clearance
//   stay Mikey's, ship/publish stay unauthorised.
import {
  BYOK_PROVIDERS,
  DEEPSEEK_EXCLUDED_REGIONS,
  godotReadiness,
} from "./biz-byok-godot-promo.ts";
import {
  isPromoModel,
  isPromoShapedModel,
  PROMO_BADGE,
  PROMO_KILL_SURFACE,
  validPromoAllowlist,
  type PromoConfig,
} from "./provider.ts";

const BYOK_KEY_ENV: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  google: "GOOGLE_API_KEY",
  openai: "OPENAI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

export interface ByokWiring {
  provider: string | null;
  model: string | null;
  direct_allowed: boolean;
  violations: string[];
  route: "direct_cli_to_provider";
  ads_enabled: false;
  pool_funded: false;
  busker_cap_usd_micros: null;
  key_env_ref: string | null;
  badge_required: boolean;
  excluded_regions: string[];
}

/** Wiring decision for a BYOK completions request. A request
 * naming no model is the plain byok_direct confirmation; a
 * named model must be provider/model on the allowlist and
 * must not be promo-shaped. */
export function byokWiring(model: string | null): ByokWiring {
  const violations: string[] = [];
  let provider: string | null = null;
  if (model !== null) {
    const slash = model.indexOf("/");
    provider = slash > 0 ? model.slice(0, slash) : null;
    if (provider === null || slash === model.length - 1)
      violations.push("model_not_provider_qualified");
    else if (!(BYOK_PROVIDERS as readonly string[]).includes(provider))
      violations.push("provider_not_allowlisted");
    if (isPromoShapedModel(model))
      violations.push("promo_model_on_byok_route");
  }
  const deepseek = provider === "deepseek";
  return {
    provider,
    model,
    direct_allowed: violations.length === 0,
    violations: violations.sort(),
    route: "direct_cli_to_provider",
    ads_enabled: false,
    pool_funded: false,
    busker_cap_usd_micros: null,
    key_env_ref:
      provider !== null && violations.length === 0
        ? (BYOK_KEY_ENV[provider] ?? null)
        : null,
    badge_required: deepseek,
    excluded_regions: deepseek ? [...DEEPSEEK_EXCLUDED_REGIONS] : [],
  };
}

/** Public BYOK terms for /v1/config: what the CLI may offer. */
export function byokConfigView() {
  return {
    route: "direct_cli_to_provider" as const,
    ads_enabled: false as const,
    pool_funded: false as const,
    busker_cap_usd_micros: null,
    providers: BYOK_PROVIDERS.map((id) => ({
      id,
      key_env_ref: BYOK_KEY_ENV[id] as string,
      badge_required: id === "deepseek",
      excluded_regions:
        id === "deepseek" ? [...DEEPSEEK_EXCLUDED_REGIONS] : [],
    })),
  };
}

export interface PromoWiring {
  configured: boolean;
  offerable: boolean;
  violations: string[];
  model: string | null;
  badge: string;
  cost_usd_micros: 0;
  opt_in_required: true;
  pool_funded: false;
}

/** Wiring decision for one promo request against the live
 * config snapshot. `configured` mirrors the route's 501
 * branch: the allowlist snapshot must validate whole (every
 * entry a $0 promo id, badge carrying the log/train + opt-in
 * warning) — a hand-built config listing a paid model is not
 * configured, however good its badge. `offerable` additionally
 * needs the named model allowlisted and opt-in given. A junk
 * badge is never echoed; the canonical badge stands in. */
export function promoWiring(
  config: PromoConfig,
  model: string | null,
  optIn: boolean,
): PromoWiring {
  const valid = validPromoAllowlist(config);
  const configured = valid !== null;
  const violations: string[] = [];
  if (!configured) violations.push("promo_not_configured");
  if (model !== null && !isPromoShapedModel(model))
    violations.push("model_not_promo_shaped");
  if (configured && model !== null && !isPromoModel(valid, model))
    violations.push("model_not_allowlisted");
  if (!optIn) violations.push("opt_in_missing");
  return {
    configured,
    offerable: configured && violations.length === 0,
    violations: violations.sort(),
    model,
    badge: valid?.badge ?? PROMO_BADGE,
    cost_usd_micros: 0,
    opt_in_required: true,
    pool_funded: false,
  };
}

export interface PromoConfigGate {
  /** A provider port is actually wired (mock XOR real). */
  providerConfigured?: unknown;
  /** Live kill-switch pause state. */
  paused?: unknown;
  /** Live disabled routes (array or Set of route names). */
  disabledRoutes?: unknown;
}

/** Disabled-route snapshot: null = junk/unreadable (fail
 * closed), otherwise the route-name set. Absent = none. */
function disabledRouteSet(value: unknown): Set<string> | null {
  if (value === undefined) return new Set();
  try {
    const entries: unknown[] = Array.isArray(value)
      ? [...value]
      : value instanceof Set
        ? [...value]
        : (() => { throw new Error("junk"); })();
    if (entries.length > 128) return null;
    if (!entries.every((r) => typeof r === "string")) return null;
    return new Set(entries as string[]);
  } catch {
    return null;
  }
}

/** Public promo terms for /v1/config. Empty/junk allowlist =
 * off; models are only listed when promo can actually run —
 * valid allowlist AND (when the live gate is supplied) a
 * wired provider, not paused, and the promo_models kill
 * surface not disabled — so the CLI never offers a promo the
 * completions route would refuse. Junk gate values fail
 * closed. Without a gate this is the pure allowlist view. */
export function promoConfigView(
  config: PromoConfig,
  gate?: PromoConfigGate,
) {
  const valid = validPromoAllowlist(config);
  let reason: string | null = valid === null
    ? "promo_not_configured" : null;
  if (reason === null && gate !== undefined) {
    let providerConfigured: unknown;
    let paused: unknown;
    let disabledRaw: unknown;
    try {
      providerConfigured = gate?.providerConfigured;
      paused = gate?.paused;
      disabledRaw = gate?.disabledRoutes;
    } catch {
      providerConfigured = undefined;
      paused = undefined;
      disabledRaw = null;
    }
    const disabled = disabledRouteSet(disabledRaw);
    if (providerConfigured !== true) reason = "provider_not_configured";
    else if (paused !== false) reason = "paused";
    else if (disabled === null || disabled.has(PROMO_KILL_SURFACE)) {
      reason = "promo_models_disabled";
    }
  }
  const enabled = reason === null;
  return {
    enabled,
    offerable: enabled,
    disabled_reason: reason,
    models: enabled && valid !== null ? [...valid.models] : [],
    badge: valid?.badge ?? PROMO_BADGE,
    cost_usd_micros: 0 as const,
    opt_in_required: true as const,
    pool_funded: false as const,
  };
}

/** Godot wedge snapshot wired into /v1/config. Counts are the
 * verified consolidated v8 pack (59 templates, engine
 * 59/0/0, installer smoke ok; v8 repack fixes installed-layout
 * doctor/init/context, first-task e2e ok); licence/assets/
 * provider clearance are undecided, so
 * ready_for_beta is false and nothing here ships. */
export function godotConfigView() {
  const readiness = godotReadiness({
    templates: 59,
    engine_pass: 59,
    engine_fail: 0,
    engine_skip: 0,
    installer_smoke_ok: true,
    first_task_e2e_ok: true,
    licence_decided: false,
    assets_cleared: false,
    provider_cleared: false,
  });
  return {
    pack: "godot-consolidated-v8",
    ...readiness,
  };
}

// --- router / house / kill wiring (router31/house40/kill40) -----
// Selective repo-native landing of the BIZ checks reported
// 2026-12-23 (router 31, house 40, kill 40); exact source not
// received HAL-side, wires reported intent into /v1/config using
// modules already on main, not verbatim. house-ad-rotation.ts
// and the biz-core kill surfaces were inert (test-only imports);
// these views are what index.ts actually serves. Serving stays
// disabled, pool stays $0 fail-closed, and the live kill switch
// remains the single KV key "kill-switch" — the inert BIZ
// surface state's separate key is deliberately NOT adopted, so
// there is exactly one switch an operator flips.
import {
  DEFAULT_FREQ_CAP_PER_DAY,
  SPONSOR_WEEK_CENTS,
  SPONSOR_WEEK_DAYS,
} from "./house-ad-rotation.ts";
import { KILL_SURFACES } from "./biz-core-kill-sponsor-openbooks.ts";
import { KILL_SWITCH_KV_KEY } from "./kill-switch.ts";

const strictBool = (v: unknown): boolean => v === true;
const safeMicros = (v: unknown): number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : 0;

export interface RouterWiringInput {
  paused: unknown; poolEnabled: unknown; paidEnabled: unknown;
  poolUsdMicros: unknown; dailyCapUsdMicros: unknown;
  promoConfigured: unknown; disabledRoutes?: unknown;
}

/** Which completion modes the CLI may offer right now. BYOK is
 * always direct ($0 to Busker, pause-exempt for BYOK tier);
 * promo needs not-paused + configured allowlist + the
 * promo_models kill surface not disabled; paid needs
 * not-paused + pool flag + paid flag + a positive capped pool
 * (revenue already received — junk/missing money is $0). A
 * junk disabled-route list is an unreadable operator disable:
 * neither promo nor paid is offered. */
export function routerWiring(input: RouterWiringInput) {
  const paused = input?.paused !== false; // junk pause = paused
  const pool = Math.min(
    safeMicros(input?.poolUsdMicros),
    safeMicros(input?.dailyCapUsdMicros),
  );
  const disabledSet = disabledRouteSet(input?.disabledRoutes);
  const paidOfferable = !paused && disabledSet !== null
    && strictBool(input?.poolEnabled)
    && strictBool(input?.paidEnabled) && pool > 0;
  const promoOfferable = !paused && disabledSet !== null
    && !disabledSet.has(PROMO_KILL_SURFACE)
    && strictBool(input?.promoConfigured);
  const disabled = disabledSet === null
    ? [] : [...disabledSet].sort();
  return {
    modes: {
      byok: { offerable: true, route: "direct_cli_to_provider" as const,
        pool_funded: false as const, ads_enabled: false as const },
      promo: { offerable: promoOfferable, cost_usd_micros: 0 as const,
        pool_funded: false as const, opt_in_required: true as const },
      paid: { offerable: paidOfferable, pool_funded: true as const,
        capped_pool_usd_micros: paidOfferable ? pool : 0 },
    },
    // Empty pool / paused falls back to $0 modes, never to spend.
    fallback: paidOfferable ? ["paid", "promo", "byok"]
      : promoOfferable ? ["promo", "byok"] : ["byok"],
    disabled_routes: disabled,
    openai_compatible_endpoint: false as const,
  };
}

export interface HouseWiringInput {
  adsEnabled: unknown; paused: unknown;
}

/** House/sponsor slot terms for /v1/config. `enabled` is the
 * live flag AND not-paused; terms state the caps the rotation
 * module enforces (6 viewable/day/user total, <=3/ad/day,
 * first 3 turns hidden, Free/Guest only, flat sponsor week,
 * max 1 sponsor/week, opt-in, CI/non-TTY silent, ad outside
 * model output, coarse tags only — never code/prompts). */
export function houseWiring(input: HouseWiringInput) {
  const enabled = strictBool(input?.adsEnabled) && input?.paused === false;
  return {
    enabled,
    serving_enabled: enabled,
    tiers: ["free", "guest"] as const,
    plus_ads: false as const,
    byok_ads: false as const,
    viewable_cap_per_day: 6,
    per_ad_cap_per_day: DEFAULT_FREQ_CAP_PER_DAY,
    first_turns_suppressed: 3,
    opt_in_required: true as const,
    ci_silent: true as const,
    non_tty_silent: true as const,
    placement: "outside_model_output" as const,
    targeting: "coarse_local_tags_only" as const,
    sponsor: {
      pricing: "flat" as const,
      week_cents: SPONSOR_WEEK_CENTS,
      week_days: SPONSOR_WEEK_DAYS,
      max_concurrent: 1,
      requires_received_cleared: true as const,
    },
  };
}

export interface KillWiringInput {
  valid: unknown; paused: unknown; signupsEnabled: unknown;
  poolEnabled: unknown; paidEnabled: unknown; adsEnabled: unknown;
  disabledRoutes?: unknown;
}

/** Kill-surface view derived from the ONE live KV switch.
 * Junk/invalid config kills every surface; lab_data stays
 * killed (not launched); byok_direct is the only exemption.
 * The promo_models surface is also killed when the operator
 * disabled that route name — the same name completions
 * enforce server-side. */
export function killWiring(input: KillWiringInput) {
  const valid = strictBool(input?.valid);
  const paused = !valid || input?.paused !== false;
  const disabledSet = disabledRouteSet(input?.disabledRoutes);
  const killed: Record<(typeof KILL_SURFACES)[number], boolean> = {
    sponsor_line: paused || !strictBool(input?.adsEnabled),
    pool_inference: paused || !strictBool(input?.poolEnabled)
      || !strictBool(input?.paidEnabled),
    promo_models: paused || disabledSet === null
      || disabledSet.has(PROMO_KILL_SURFACE),
    lab_data: true,
    waitlist_join: paused || !strictBool(input?.signupsEnabled),
  };
  return {
    kv_key: KILL_SWITCH_KV_KEY,
    runtime_switch: true as const,
    fail_closed: true as const,
    paused,
    surface_killed: killed,
    byok_direct_exempt: true as const,
  };
}
