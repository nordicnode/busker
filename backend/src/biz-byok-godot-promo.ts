// BIZ refill (nordicnode0010@gmail.com): BYOK route audit,
// Godot wedge readiness, $0 promo offer audit. Selective
// repo-native landing of the items reported 2026-12-23
// (BYOK 49, Godot 24, promo 31 checks); exact source not
// received HAL-side, implements the reported intent against
// the rules already on main, not verbatim. Pure/inert audits
// only: routes nothing, spends nothing, serves no ads,
// publishes nothing; every authorization flag is false.
// Zero-loss invariants enforced here:
// - BYOK is direct CLI-to-provider with the user's own key:
//   the key never reaches Busker's backend, the pool is never
//   touched, no ads ride the route, and Busker sets no cap.
//   Subscription OAuth / resale is never BYOK. DeepSeek own
//   key needs the may-train badge and EEA/UK/CH exclusion.
// - Godot readiness never authorises shipping: licence/D1,
//   asset provenance and provider clearance stay Mikey's.
// - Promo is $0-only with the log/train badge shown and
//   explicit opt-in; an empty allowlist means promo is off,
//   and a promo offer can never draw on the paid pool.
import { isPromoShapedModel, PROMO_BADGE } from "./provider.ts";

export class BizRefillError extends Error {}
type Rec = Record<string, unknown>;
const FORBIDDEN = new Set(["user", "user_id", "username", "email",
  "phone", "full_name", "name", "address", "ip", "ip_address",
  "device_id", "repo", "code", "prompt", "trace", "session_id",
  "api_key", "key", "token", "password", "secret", "cookie",
  "card", "card_number", "account_id", "iban", "note", "notes"]);
const SLUG = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const MODEL = /^[a-z0-9][a-z0-9._\/:-]{1,127}$/;
const ENV_REF = /^[A-Z][A-Z0-9_]{2,63}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const BYOK_PROVIDERS = ["anthropic", "deepseek", "google",
  "openai", "openrouter"] as const;
export const DEEPSEEK_EXCLUDED_REGIONS = ["EEA", "UK", "CH"] as const;

function record(v: unknown, keys: string[], what: string): Rec {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    throw new BizRefillError(`${what} must be an object`);
  let names: string[];
  try { names = Object.keys(v); }
  catch { throw new BizRefillError(`${what} keys unreadable`); }
  const bad = names.filter((k) => FORBIDDEN.has(k.toLowerCase()));
  if (bad.length)
    throw new BizRefillError(`forbidden keys ${bad.sort()}`);
  const want = new Set(keys);
  if (names.length !== want.size || !names.every((k) => want.has(k)))
    throw new BizRefillError(
      `${what} keys must be exactly ${[...want].sort()}`);
  const out: Rec = {};
  for (const k of names) {
    try { out[k] = (v as Rec)[k]; }
    catch { throw new BizRefillError(`${what}.${k} unreadable`); }
  }
  return out;
}
function bool(name: string, v: unknown): boolean {
  if (typeof v !== "boolean")
    throw new BizRefillError(`${name} must be boolean`);
  return v;
}
function int(name: string, v: unknown, max: number): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v)
      || v < 0 || v > max)
    throw new BizRefillError(`${name} must be an int 0..${max}`);
  return v;
}
function slug(name: string, v: unknown): string {
  if (typeof v !== "string" || !SLUG.test(v))
    throw new BizRefillError(`${name} must be a slug`);
  return v;
}
function dayMs(name: string, v: unknown): number {
  if (typeof v !== "string" || !DATE.test(v))
    throw new BizRefillError(`${name} must be YYYY-MM-DD`);
  const ms = Date.parse(`${v}T00:00:00Z`);
  if (!Number.isFinite(ms)
      || new Date(ms).toISOString().slice(0, 10) !== v)
    throw new BizRefillError(`${name} is not a real date`);
  return ms;
}

/** Audit one BYOK route description. Violations are listed,
 * never silently repaired; a clean audit still authorises
 * nothing (routing stays with the CLI/provider). */
export function auditByokRoute(input: unknown) {
  const r = record(input, ["provider", "model", "key_source",
    "key_env_ref", "route", "ads_enabled", "pool_funded",
    "busker_cap_usd_micros", "badge_shown", "region"], "byok");
  const provider = slug("provider", r.provider);
  if (typeof r.model !== "string" || !MODEL.test(r.model))
    throw new BizRefillError("model must be a model id");
  const model = r.model;
  if (typeof r.key_env_ref !== "string"
      || !ENV_REF.test(r.key_env_ref))
    throw new BizRefillError(
      "key_env_ref must be an env var name, never a key value");
  if (typeof r.region !== "string" || !/^[A-Z]{2,3}$/.test(r.region))
    throw new BizRefillError("region must be a 2-3 letter code");
  const violations: string[] = [];
  if (!(BYOK_PROVIDERS as readonly string[]).includes(provider))
    violations.push("provider_not_allowlisted");
  if (r.key_source !== "user_own_key")
    violations.push("key_source_not_user_own_key");
  if (r.route !== "direct_cli_to_provider")
    violations.push("route_not_direct");
  if (bool("ads_enabled", r.ads_enabled))
    violations.push("ads_on_byok_route");
  if (bool("pool_funded", r.pool_funded))
    violations.push("pool_funds_byok");
  if (r.busker_cap_usd_micros !== null)
    violations.push("busker_cap_on_byok");
  const badge = bool("badge_shown", r.badge_shown);
  if (provider === "deepseek") {
    if (!badge) violations.push("deepseek_badge_missing");
    if ((DEEPSEEK_EXCLUDED_REGIONS as readonly string[])
        .includes(r.region))
      violations.push("deepseek_region_excluded");
  }
  if (isPromoShapedModel(model))
    violations.push("promo_model_on_byok_route");
  return {
    provider, model, violations: violations.sort(),
    clean: violations.length === 0,
    route_authorized: false, spend_authorized: false,
    serve_authorized: false,
  };
}

/** Godot wedge readiness snapshot. Counts must cohere
 * (passed + failed + skipped = templates); readiness is a
 * report, never a ship decision. */
export function godotReadiness(input: unknown) {
  const r = record(input, ["templates", "engine_pass",
    "engine_fail", "engine_skip", "installer_smoke_ok",
    "first_task_e2e_ok", "licence_decided", "assets_cleared",
    "provider_cleared"], "godot");
  const templates = int("templates", r.templates, 10000);
  const pass = int("engine_pass", r.engine_pass, 10000);
  const fail = int("engine_fail", r.engine_fail, 10000);
  const skip = int("engine_skip", r.engine_skip, 10000);
  if (pass + fail + skip !== templates)
    throw new BizRefillError(
      "engine pass+fail+skip must equal templates");
  const blockers: string[] = [];
  if (templates === 0) blockers.push("no_templates");
  if (fail > 0) blockers.push("engine_failures");
  if (!bool("installer_smoke_ok", r.installer_smoke_ok))
    blockers.push("installer_smoke_not_ok");
  if (!bool("first_task_e2e_ok", r.first_task_e2e_ok))
    blockers.push("first_task_e2e_not_ok");
  if (!bool("licence_decided", r.licence_decided))
    blockers.push("licence_d1_undecided");
  if (!bool("assets_cleared", r.assets_cleared))
    blockers.push("assets_not_cleared");
  if (!bool("provider_cleared", r.provider_cleared))
    blockers.push("provider_not_cleared");
  return {
    templates, engine_pass: pass, engine_fail: fail,
    engine_skip: skip, blockers: blockers.sort(),
    ready_for_beta: blockers.length === 0,
    ship_authorized: false, publish_authorized: false,
  };
}

/** Audit one $0 promo offer. Promo money is never pool money:
 * cost must be exactly $0, the badge must be the canonical
 * log/train + opt-in badge, opt-in must be explicit, and an
 * expired or unlisted model is off, not degraded to paid. */
export function auditPromoOffer(input: unknown) {
  const r = record(input, ["model", "allowlisted",
    "cost_usd_micros", "badge", "opt_in", "expires_on",
    "today", "pool_funded"], "promo");
  if (typeof r.model !== "string" || !MODEL.test(r.model))
    throw new BizRefillError("model must be a model id");
  const model = r.model;
  const cost = int("cost_usd_micros", r.cost_usd_micros, 100_000_000);
  const expires = dayMs("expires_on", r.expires_on);
  const today = dayMs("today", r.today);
  const violations: string[] = [];
  if (!isPromoShapedModel(model))
    violations.push("model_not_promo_shaped");
  if (!bool("allowlisted", r.allowlisted))
    violations.push("model_not_allowlisted");
  if (cost !== 0) violations.push("promo_cost_nonzero");
  if (r.badge !== PROMO_BADGE)
    violations.push("badge_not_canonical");
  if (!bool("opt_in", r.opt_in))
    violations.push("opt_in_missing");
  if (expires < today) violations.push("offer_expired");
  if (bool("pool_funded", r.pool_funded))
    violations.push("pool_funds_promo");
  return {
    model, violations: violations.sort(),
    offerable: violations.length === 0,
    serve_authorized: false, spend_authorized: false,
    pool_change_authorized: false,
  };
}
