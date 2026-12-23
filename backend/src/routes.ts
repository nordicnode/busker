import type { SessionClaims } from "./auth/index.ts";
import type { KillSwitchConfig } from "./kill-switch.ts";
import type { DailyPaidPool } from "./pool.ts";
import { poolSharePerActiveUser } from "./active-free.ts";
import {
  POOL_FALLBACK_MESSAGE,
  type ReserveDecision,
} from "./budget/pool-budget.ts";
import {
  isPromoModel,
  SessionRoutePins,
  type PromoConfig,
  type ProviderPort,
} from "./provider.ts";

// Request handlers for the first wired backend slice. Kept free of
// Cloudflare imports so they unit-test under Node; index.ts injects the
// real KV reads and the GlobalBudget Durable Object stub.
//
// Zero-loss rules enforced here (ADR-0007/0008):
// - runtime kill-switch paused stops every mode, BYOK included;
// - paid Free/Guest reserves max cost against today's revenue-pegged
//   pool before any provider work, pool $0 => promo/BYOK fallback;
// - BYOK never touches the pool (it goes CLI -> provider directly, so
//   this endpoint only confirms that routing, it never sees a key);
// - provider/promo (src/provider.ts, selective port of the backend
//   Space delta): no provider configured => admitted paid/promo
//   settles at $0 with provider_not_configured; promo is $0-only,
//   allowlisted models, badge + explicit opt-in required; paid
//   settles actual cost capped at the reservation.

export interface BudgetPort {
  reserve(input: {
    day: string;
    poolUsdMicros: number;
    reservationId: string;
    tier: string;
    maxCostUsdMicros: number;
  }): Promise<ReserveDecision>;
  settle(reservationId: string, actualCostUsdMicros: number): Promise<void>;
}

export interface RouteDeps {
  loadKillSwitch(): Promise<KillSwitchConfig>;
  loadPool(): Promise<DailyPaidPool>;
  budget: BudgetPort;
  /** Server-side active Free user count (D1/DO). Never client-supplied. */
  loadActiveFreeUsers?(): Promise<number | null>;
  today(): string;
  newReservationId(): string;
  /**
   * Auth middleware (src/auth/index.ts). Wired in index.ts so the
   * deployed Worker always requires a session JWT on completions and
   * usage; omitted only in unit tests of the pool logic. Returns
   * claims, or a Response to send as-is.
   */
  authenticate?(request: Request): Promise<SessionClaims | Response>;
  /** Mock/real provider; null/absent = provider_not_configured. */
  provider?: ProviderPort | null;
  /** $0 promo allowlist; absent/empty = promo off. */
  promo?: PromoConfig;
  /** Session route pins for cache stability. */
  routePins?: SessionRoutePins;
  /**
   * Runtime pool flag (src/runtime-config.ts). Index always sets
   * it from KV (absent/garbled = false, fail closed); omitted only
   * in unit tests of the pool logic. Pool-off stops paid
   * Free/Guest with 503 pool_disabled; BYOK/Plus/promo unaffected.
   */
  poolEnabled?: boolean;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type Mode = "byok" | "promo" | "paid";

interface CompletionRequest {
  sessionId: string;
  mode: Mode;
  tier: "free" | "guest";
  route: string;
  maxCostUsdMicros: number;
  model: string | null;
  promoOptIn: boolean;
  messages: { role: string; content: string }[];
}

/**
 * Busker's own completion schema (plan 6.4/6.5), deliberately not
 * OpenAI-compatible: { session_id, mode, tier?, route?,
 * max_cost_usd_micros?, messages: [{ role, content }] }.
 * Returns null for anything malformed; message contents are validated
 * for shape only and never stored or logged.
 */
export function parseCompletionRequest(value: unknown): CompletionRequest | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.session_id !== "string" || raw.session_id.length === 0) {
    return null;
  }
  if (raw.mode !== "byok" && raw.mode !== "promo" && raw.mode !== "paid") {
    return null;
  }
  const tier = raw.tier ?? "free";
  if (tier !== "free" && tier !== "guest") return null;
  const route = raw.route ?? "default";
  if (typeof route !== "string" || route.length === 0) return null;
  const maxCost = raw.max_cost_usd_micros ?? 0;
  if (
    typeof maxCost !== "number" ||
    !Number.isInteger(maxCost) ||
    maxCost < 0 ||
    maxCost > 100_000_000
  ) {
    return null;
  }
  if (raw.mode === "paid" && maxCost === 0) return null;
  if (!Array.isArray(raw.messages) || raw.messages.length === 0) return null;
  for (const message of raw.messages) {
    if (typeof message !== "object" || message === null) return null;
    const m = message as Record<string, unknown>;
    if (typeof m.role !== "string" || typeof m.content !== "string") {
      return null;
    }
  }
  const model = raw.model ?? null;
  if (model !== null && (typeof model !== "string" || model.length === 0)) {
    return null;
  }
  return {
    sessionId: raw.session_id,
    mode: raw.mode,
    tier,
    route,
    maxCostUsdMicros: maxCost,
    model,
    promoOptIn: raw.promo_opt_in === true,
    messages: (raw.messages as { role: string; content: string }[]).map(
      (m) => ({ role: m.role, content: m.content }),
    ),
  };
}

export async function handleCompletions(
  request: Request,
  deps: RouteDeps,
): Promise<Response> {
  let claims: SessionClaims | null = null;
  if (deps.authenticate) {
    const auth = await deps.authenticate(request);
    if (auth instanceof Response) return auth;
    claims = auth;
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_request", detail: "body must be JSON" }, 400);
  }
  const parsed = parseCompletionRequest(body);
  if (!parsed) {
    return json(
      {
        error: "invalid_request",
        detail:
          "expected {session_id, mode: byok|promo|paid, messages:[{role,content}]}; paid also needs max_cost_usd_micros",
      },
      400,
    );
  }

  // JWT tier is authoritative; a client-claimed tier in the body is
  // ignored. Plus bypasses the sponsor pool (plan 9.5) but never the
  // kill-switch; guest/free reserve against it below.
  const effectiveTier =
    claims && (claims.tier === "free" || claims.tier === "guest")
      ? claims.tier
      : parsed.tier;

  const killSwitch = await deps.loadKillSwitch();
  if (killSwitch.paused) {
    return json(
      {
        error: "kill_switch_paused",
        message: "Busker is paused by the operator kill-switch. Try again later.",
      },
      503,
    );
  }
  if (killSwitch.disabledRoutes.has(parsed.route)) {
    return json({ error: "route_disabled", route: parsed.route }, 503);
  }

  if (parsed.mode === "byok") {
    // BYOK bypasses the pool entirely and never sends the user's key
    // to Busker: the CLI talks to their provider directly.
    return json({
      status: "byok_direct",
      session_id: parsed.sessionId,
      message:
        "BYOK requests go straight from the CLI to your provider; Busker does not proxy them or see your key.",
    });
  }

  const pins = deps.routePins ?? new SessionRoutePins();
  const pinnedRoute = pins.pin(parsed.sessionId, parsed.route);

  if (parsed.mode === "promo") {
    const promo = deps.promo;
    if (!promo || promo.models.length === 0 || !deps.provider) {
      return json(
        {
          error: "provider_not_configured",
          mode: "promo",
          message: "No $0 promo route is configured yet.",
          fallback: ["byok"],
        },
        501,
      );
    }
    if (!parsed.promoOptIn) {
      return json(
        {
          error: "promo_opt_in_required",
          mode: "promo",
          badge: promo.badge,
          message: "Promo models need explicit opt-in: " + promo.badge,
          fallback: ["byok"],
        },
        403,
      );
    }
    const model = parsed.model ?? promo.models[0] as string;
    if (!isPromoModel(promo, model)) {
      return json(
        { error: "promo_model_not_allowed", model, fallback: ["byok"] },
        403,
      );
    }
    const result = await deps.provider.complete({
      sessionId: parsed.sessionId,
      route: pinnedRoute,
      mode: "promo",
      messages: parsed.messages,
      maxCostUsdMicros: 0,
    });
    if (result.costUsdMicros !== 0) {
      // A promo route that reports cost is a bug/config error: refuse
      // rather than spend outside the pool.
      return json({ error: "promo_cost_nonzero", fallback: ["byok"] }, 502);
    }
    return json({
      status: "ok",
      mode: "promo",
      session_id: parsed.sessionId,
      route: pinnedRoute,
      model: result.model,
      provider: result.provider,
      badge: promo.badge,
      cost_usd_micros: 0,
      usage: {
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
        cached_tokens: result.cachedTokens,
      },
      completion: { role: "assistant", content: result.text },
    });
  }

  if (claims?.tier === "plus") {
    // Plus pays its own way and never draws the sponsor pool.
    if (!deps.provider) {
      return json(
        {
          error: "provider_not_configured",
          mode: "paid",
          tier: "plus",
          message: "No paid provider route is configured yet. Nothing was spent.",
          fallback: ["byok"],
        },
        501,
      );
    }
    const result = await deps.provider.complete({
      sessionId: parsed.sessionId,
      route: pinnedRoute,
      mode: "paid",
      messages: parsed.messages,
      maxCostUsdMicros: parsed.maxCostUsdMicros,
    });
    return json({
      status: "ok",
      mode: "paid",
      tier: "plus",
      session_id: parsed.sessionId,
      route: pinnedRoute,
      model: result.model,
      provider: result.provider,
      cost_usd_micros: result.costUsdMicros,
      usage: {
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
        cached_tokens: result.cachedTokens,
      },
      completion: { role: "assistant", content: result.text },
    });
  }

  if (deps.poolEnabled === false) {
    return json(
      {
        error: "pool_disabled",
        message:
          "The sponsor-funded paid pool is not enabled yet. Promo and BYOK still work.",
        fallback: ["promo", "byok"],
      },
      503,
    );
  }
  const pool = await deps.loadPool();
  const reservationId = deps.newReservationId();
  const decision = await deps.budget.reserve({
    day: pool.day || deps.today(),
    poolUsdMicros: pool.poolUsdMicros,
    reservationId,
    tier: effectiveTier,
    maxCostUsdMicros: parsed.maxCostUsdMicros,
  });
  if (!decision.allowed) {
    return json(
      {
        error: decision.reason,
        message: decision.message || POOL_FALLBACK_MESSAGE,
        daily_paid_pool_usd_micros: pool.poolUsdMicros,
        fallback: ["promo", "byok"],
      },
      402,
    );
  }

  if (!deps.provider) {
    // Admitted by the pool, but no paid provider route configured.
    // Settle at $0 so the reservation is released, nothing spent.
    if (decision.reservationId) {
      await deps.budget.settle(decision.reservationId, 0);
    }
    return json(
      {
        error: "provider_not_configured",
        mode: "paid",
        message:
          "Your request fits today's sponsor-funded pool, but no paid provider route is configured yet. Nothing was spent.",
        daily_paid_pool_usd_micros: pool.poolUsdMicros,
        fallback: ["promo", "byok"],
      },
      501,
    );
  }
  let actual = 0;
  try {
    const result = await deps.provider.complete({
      sessionId: parsed.sessionId,
      route: pinnedRoute,
      mode: "paid",
      messages: parsed.messages,
      maxCostUsdMicros: parsed.maxCostUsdMicros,
    });
    // Never settle above the reservation (zero overshoot, ADR-0008).
    actual = Math.min(
      Math.max(0, Math.floor(result.costUsdMicros)),
      parsed.maxCostUsdMicros,
    );
    if (decision.reservationId) {
      await deps.budget.settle(decision.reservationId, actual);
    }
    return json({
      status: "ok",
      mode: "paid",
      session_id: parsed.sessionId,
      route: pinnedRoute,
      model: result.model,
      provider: result.provider,
      cost_usd_micros: actual,
      daily_paid_pool_usd_micros: pool.poolUsdMicros,
      usage: {
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
        cached_tokens: result.cachedTokens,
      },
      completion: { role: "assistant", content: result.text },
    });
  } catch {
    if (decision.reservationId) {
      await deps.budget.settle(decision.reservationId, 0);
    }
    return json(
      { error: "provider_error", message: "Provider failed; nothing was spent.", fallback: ["promo", "byok"] },
      502,
    );
  }
}

export async function handleUsage(
  request: Request,
  deps: RouteDeps,
): Promise<Response> {
  let claims: SessionClaims | null = null;
  if (deps.authenticate) {
    const auth = await deps.authenticate(request);
    if (auth instanceof Response) return auth;
    claims = auth;
  }
  const pool = await deps.loadPool();
  // Share comes from server counts only. A client-supplied
  // ?active_free_users= must never inflate/deflate a share, so the
  // query string is ignored entirely; until server counts exist the
  // share is null (unknown), never faked.
  let serverActive: number | null = null;
  if (deps.loadActiveFreeUsers) {
    try {
      serverActive = await deps.loadActiveFreeUsers();
    } catch {
      // Broken server count: unknown (null), never fabricated 0.
      serverActive = null;
    }
  }
  const active =
    typeof serverActive === "number" &&
    Number.isInteger(serverActive) &&
    serverActive >= 0
      ? serverActive
      : null;
  // Capped equal split (src/active-free.ts): share * active <= pool,
  // pool above the $1 interim cap is refused (share null), never
  // clamped. Proven-empty active (0) shares 0.
  let share: number | null = null;
  if (active !== null) {
    try {
      share = poolSharePerActiveUser(pool.poolUsdMicros, active).shareUsdMicros;
    } catch {
      share = null;
    }
  }
  return json({
    day: pool.day || deps.today(),
    daily_paid_pool_usd_micros: pool.poolUsdMicros,
    yesterday_revenue_usd_micros: pool.yesterdayRevenueUsdMicros,
    credits_allotted_usd_micros: pool.creditsAllottedUsdMicros,
    fixed_infra_usd_micros: pool.fixedInfraUsdMicros,
    paid_providers: pool.providers,
    active_free_users: active,
    your_share_usd_micros: share,
    user_id: claims?.sub ?? null,
    tier: claims?.tier ?? null,
    // No per-user ledger yet: null, never faked.
    model: null,
    provider: null,
    last_request_cost_usd_micros: null,
  });
}
