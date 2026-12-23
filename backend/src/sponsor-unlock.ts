// Sponsor-unlock config validator (BIZ lane, nordicnode0010@gmail.com).
// Selective TS port of exact paste busker-sponsor-unlock-config-
// validator-20261223-v1.py (11,488 B, sha256 a459f698…) + tests
// (7,456 B, 10000c55…) + locked example (897 B, c359547f…).
// Not wired, no serving: a config may request paid sponsor ads, but
// unlock requires flat pricing set, payment received_cleared, revenue
// covering the flat amount, >=20% clawback reserve, pool within
// received-reserve-liability, $10/mo cap, zero out-of-pocket pool
// contribution. Anything else stays locked (pool $0, fail closed).
// No duplicate of PR #36 sponsor schema (house-ad config shape).

const ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CATEGORIES = new Set(["godot", "game-dev", "dev-tools", "cli", "open-source"]);
const PLACEMENTS = new Set(["status_line", "wait_card"]);
const PAYMENT = new Set(["none", "pending", "received_cleared", "refunded", "chargeback"]);
const NON_FLAT = new Set(["cpm", "cpc", "cpa", "per_impression", "per_click"]);
const FORBIDDEN = new Set(["user_id", "email", "device_id", "ip", "location", "age",
  "gender", "race", "religion", "health", "income", "browsing_history",
  "code_content", "prompt", "repository", "file_path"]);
const TOP = ["id", "kind", "requested_enabled", "sponsor", "pricing", "funds", "separation"];
const SPONSOR = ["headline", "url", "placement", "label", "max_concurrent_sponsors",
  "opt_in_required", "frequency_cap_per_day", "ci_silent", "non_tty_silent",
  "targeting_mode", "categories"];
const PRICING = ["model", "price_status", "amount_cents", "currency", "period_days"];
const FUNDS = ["payment_status", "revenue_received_cents", "credits_received_cents",
  "clawback_reserve_cents", "undelivered_liability_cents", "pool_spent_cents",
  "paid_pool_cents", "monthly_out_of_pocket_cap_cents",
  "out_of_pocket_pool_contribution_cents", "balances_as_of"];
const SEPARATION = ["copy_in_code", "copy_in_output", "copy_in_diff", "copy_in_ai_answers"];
const MONEY = FUNDS.filter((k) => k.endsWith("_cents"));

export const SPONSOR_UNLOCK_LOCKED_EXAMPLE = {
  id: "sponsor-unlock-default-locked", kind: "sponsor_unlock",
  requested_enabled: false,
  sponsor: { categories: ["godot", "game-dev"], ci_silent: true,
    frequency_cap_per_day: 3,
    headline: "Sponsor slot: flat weekly support, metrics TBD",
    label: "Sponsored", max_concurrent_sponsors: 1, non_tty_silent: true,
    opt_in_required: true, placement: "status_line",
    targeting_mode: "contextual", url: null },
  pricing: { amount_cents: null, currency: "USD", model: "flat",
    period_days: 7, price_status: "TBD" },
  funds: { balances_as_of: null, clawback_reserve_cents: 0,
    credits_received_cents: 0, monthly_out_of_pocket_cap_cents: 1000,
    out_of_pocket_pool_contribution_cents: 0, paid_pool_cents: 0,
    payment_status: "none", pool_spent_cents: 0,
    revenue_received_cents: 0, undelivered_liability_cents: 0 },
  separation: { copy_in_ai_answers: false, copy_in_code: false,
    copy_in_diff: false, copy_in_output: false },
} as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v);

export interface UnlockResult { ok: boolean; errors: string[] }

function scanForbidden(v: unknown, errors: string[], path = "$"): void {
  if (isObj(v)) for (const [k, x] of Object.entries(v)) {
    if (FORBIDDEN.has(k)) errors.push(`forbidden_personal_field:${path}.${k}`);
    scanForbidden(x, errors, `${path}.${k}`);
  } else if (Array.isArray(v)) v.forEach((x, i) => scanForbidden(x, errors, `${path}[${i}]`));
}

function section(cfg: Obj, name: string, keys: string[], errors: string[]): Obj | null {
  const v = cfg[name];
  if (!isObj(v)) { errors.push(`${name}:must_be_object`); return null; }
  for (const k of Object.keys(v)) if (!keys.includes(k)) errors.push(`${name}:unknown_field:${k}`);
  for (const k of keys) if (!(k in v)) errors.push(`${name}:missing_field:${k}`);
  return v;
}

export function validateSponsorUnlock(cfg: unknown): UnlockResult {
  const errors: string[] = [];
  if (!isObj(cfg)) return { ok: false, errors: ["config:must_be_object"] };
  scanForbidden(cfg, errors);
  for (const k of Object.keys(cfg)) if (!TOP.includes(k)) errors.push(`unknown_field:${k}`);
  for (const k of TOP) if (!(k in cfg)) errors.push(`missing_field:${k}`);
  if (typeof cfg.id !== "string" || !ID_RE.test(cfg.id)) errors.push("id:slug");
  if (cfg.kind !== "sponsor_unlock") errors.push("kind:sponsor_unlock");
  const requested = cfg.requested_enabled === true;
  if (typeof cfg.requested_enabled !== "boolean") {
    errors.push("requested_enabled:must_be_bool");
  }

  const s = section(cfg, "sponsor", SPONSOR, errors);
  if (s) {
    if (typeof s.headline !== "string" || !s.headline.trim()) errors.push("sponsor:headline");
    if (s.url !== null && !(typeof s.url === "string" && s.url.startsWith("https://"))) {
      errors.push("sponsor:url_https_or_null");
    }
    if (!PLACEMENTS.has(s.placement as string)) {
      errors.push("sponsor:placement_status_line_or_wait_card");
    }
    if (s.label !== "Sponsored") errors.push("sponsor:label_must_be_Sponsored");
    if (s.max_concurrent_sponsors !== 1) errors.push("sponsor:max_1_concurrent_sponsor");
    if (s.opt_in_required !== true) errors.push("sponsor:opt_in_required");
    if (!isInt(s.frequency_cap_per_day) || s.frequency_cap_per_day < 1
      || s.frequency_cap_per_day > 10) errors.push("sponsor:frequency_cap_1_to_10");
    if (s.ci_silent !== true) errors.push("sponsor:ci_silent_required");
    if (s.non_tty_silent !== true) errors.push("sponsor:non_tty_silent_required");
    if (s.targeting_mode !== "contextual") errors.push("sponsor:contextual_only");
    const cats = s.categories;
    if (!Array.isArray(cats) || !cats.length
      || !cats.every((c) => typeof c === "string" && CATEGORIES.has(c))
      || new Set(cats).size !== cats.length) {
      errors.push("sponsor:categories_allowlist_unique_nonempty");
    }
  }

  const p = section(cfg, "pricing", PRICING, errors);
  let amount: number | null = null;
  if (p) {
    const model = p.model;
    if (typeof model === "string" && NON_FLAT.has(model.toLowerCase())) {
      errors.push("pricing:cpm_cpc_rejected_flat_only");
    } else if (model !== "flat") errors.push("pricing:model_must_be_flat");
    if (p.price_status === "TBD") {
      if (p.amount_cents !== null) errors.push("pricing:amount_must_be_null_while_TBD");
      if (requested) errors.push("unlock:price_TBD_cannot_unlock");
    } else if (p.price_status === "set") {
      if (isInt(p.amount_cents) && p.amount_cents > 0) amount = p.amount_cents;
      else errors.push("pricing:set_amount_positive_int_cents");
    } else errors.push("pricing:price_status_TBD_or_set");
    if (p.currency !== "USD") errors.push("pricing:currency_must_be_USD");
    if (p.period_days !== 7) errors.push("pricing:period_must_be_7_day_sponsor_week");
  }

  const f = section(cfg, "funds", FUNDS, errors);
  if (f) {
    if (!PAYMENT.has(f.payment_status as string)) errors.push("funds:payment_status_invalid");
    const asOf = f.balances_as_of;
    if (asOf !== null && !(typeof asOf === "string" && DATE_RE.test(asOf))) {
      errors.push("funds:balances_as_of_yyyy_mm_dd_or_null");
    }
    if (MONEY.every((k) => isInt(f[k]) && (f[k] as number) >= 0)) {
      const n = (k: string) => f[k] as number;
      const received = n("revenue_received_cents") + n("credits_received_cents");
      const available = received - n("clawback_reserve_cents")
        - n("undelivered_liability_cents");
      if (n("pool_spent_cents") + n("paid_pool_cents") > Math.max(available, 0)) {
        errors.push("zero_loss:pool_exceeds_received_minus_reserve_liability");
      }
      if (received === 0 && n("paid_pool_cents") !== 0) {
        errors.push("zero_loss:pool_must_be_0_when_nothing_received");
      }
      if (available < 0) errors.push("zero_loss:reserve_plus_liability_exceeds_received");
      if (n("monthly_out_of_pocket_cap_cents") > 1000) {
        errors.push("zero_loss:out_of_pocket_cap_over_10_usd_month");
      }
      if (n("out_of_pocket_pool_contribution_cents") !== 0) {
        errors.push("zero_loss:pool_paid_only_from_received_not_out_of_pocket");
      }
      if (requested) {
        if (f.payment_status !== "received_cleared") {
          errors.push("unlock:payment_must_be_received_cleared");
        }
        if (asOf === null) errors.push("unlock:balances_as_of_required_fail_closed");
        if (received === 0) errors.push("unlock:nothing_received_pool0_stays_locked");
        if (amount !== null && n("revenue_received_cents") < amount) {
          errors.push("unlock:revenue_received_below_flat_amount");
        }
        if (n("clawback_reserve_cents")
          < Math.ceil(n("revenue_received_cents") * 20 / 100)) {
          errors.push("unlock:clawback_reserve_below_20pct_revenue");
        }
        if (available <= 0) {
          errors.push("unlock:no_available_funds_after_reserve_liability");
        }
      }
    } else errors.push("funds:money_fields_nonnegative_int_cents");
  }

  const sep = section(cfg, "separation", SEPARATION, errors);
  if (sep) for (const k of SEPARATION) {
    if (sep[k] !== false) errors.push(`separation:${k}_must_be_false`);
  }
  return { ok: errors.length === 0, errors };
}

/** True only for a valid config requesting unlock; else locked. */
export function sponsorUnlocked(cfg: unknown): boolean {
  return isObj(cfg) && cfg.requested_enabled === true
    && validateSponsorUnlock(cfg).ok;
}
