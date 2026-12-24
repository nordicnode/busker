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
  hasUnsafeControls,
  isPromoModel,
  isPromoShapedModel,
  PROMO_BADGE,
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
 * branch (allowlist + badge shape); `offerable` additionally
 * needs the named model allowlisted and opt-in given. The
 * badge must carry the log/train + opt-in warning; the
 * canonical PROMO_BADGE is what parsePromoConfig issues. */
export function promoWiring(
  config: PromoConfig,
  model: string | null,
  optIn: boolean,
): PromoWiring {
  const badge = typeof config?.badge === "string" ? config.badge : "";
  const models = Array.isArray(config?.models) ? config.models : [];
  const badgeOk =
    badge.length > 0 &&
    badge.length <= 512 &&
    !hasUnsafeControls(badge) &&
    /log\/train/i.test(badge) &&
    /opt-in/i.test(badge);
  const configured = models.length > 0 && models.length <= 64 && badgeOk;
  const violations: string[] = [];
  if (!configured) violations.push("promo_not_configured");
  if (model !== null && !isPromoShapedModel(model))
    violations.push("model_not_promo_shaped");
  if (configured && model !== null && !isPromoModel(config, model))
    violations.push("model_not_allowlisted");
  if (!optIn) violations.push("opt_in_missing");
  return {
    configured,
    offerable: configured && violations.length === 0,
    violations: violations.sort(),
    model,
    badge,
    cost_usd_micros: 0,
    opt_in_required: true,
    pool_funded: false,
  };
}

/** Public promo terms for /v1/config. Empty allowlist = off;
 * models are only listed when the badge carries the warning,
 * so the CLI never offers a promo it cannot badge. */
export function promoConfigView(config: PromoConfig) {
  const wiring = promoWiring(config, null, true);
  return {
    enabled: wiring.configured,
    models: wiring.configured ? [...config.models] : [],
    badge: wiring.configured ? config.badge : PROMO_BADGE,
    cost_usd_micros: 0 as const,
    opt_in_required: true as const,
    pool_funded: false as const,
  };
}

/** Godot wedge snapshot wired into /v1/config. Counts are the
 * verified consolidated v6 pack (59 templates, engine
 * 59/0/0, installer smoke ok); first-task e2e stays not-ok
 * until the v7 repack ships sample-save's save_system.gd,
 * and licence/assets/provider clearance are undecided, so
 * ready_for_beta is false and nothing here ships. */
export function godotConfigView() {
  const readiness = godotReadiness({
    templates: 59,
    engine_pass: 59,
    engine_fail: 0,
    engine_skip: 0,
    installer_smoke_ok: true,
    first_task_e2e_ok: false,
    licence_decided: false,
    assets_cleared: false,
    provider_cleared: false,
  });
  return {
    pack: "godot-consolidated-v6",
    ...readiness,
  };
}
