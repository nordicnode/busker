import type { SessionClaims } from "./auth/index.ts";
import type { KillSwitchConfig } from "./kill-switch.ts";
import type { DailyPaidPool } from "./pool.ts";
import { poolSharePerActiveUser } from "./active-free.ts";
import {
  POOL_FALLBACK_MESSAGE,
  type ReserveDecision,
} from "./budget/pool-budget.ts";
import {
  authorizeGuestPoolRequest,
  type GuestQuotaPort,
} from "./guest-quota.ts";
import {
  alertsFromPoolStatus,
  observeCacheAlerts,
  type AlertPort,
} from "./alerts.ts";
import type { SessionTracker } from "./session.ts";
import {
  isPromoModel,
  isSaneProviderId,
  SessionRoutePins,
  validateProviderResult,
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
// - PASS 255 selective hardening: strict bounded completion schema
//   (unknown/credential fields refused, never ignored), provider
//   results validated in every mode before settle/echo, provider
//   throws in promo/Plus are 502 not uncaught, paid settle is
//   never NaN/above reservation.

export interface BudgetPort {
  reserve(input: {
    day: string;
    poolUsdMicros: number;
    reservationId: string;
    tier: string;
    maxCostUsdMicros: number;
  }): Promise<ReserveDecision>;
  settle(reservationId: string, actualCostUsdMicros: number): Promise<void>;
  /** Real settled/reserved state for pool alerts; absent = unknown. */
  status?(): Promise<{
    day: string;
    poolUsdMicros: number;
    spentUsdMicros: number;
    reservations: Record<string, number>;
  } | null>;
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
  /**
   * Guest quota (src/guest-quota.ts). Index always sets it (absent
   * DO/secret fails closed inside the port); omitted only in unit
   * tests of the pool logic, where paid guest then fails closed.
   */
  guestQuota?: GuestQuotaPort;
  /**
   * Alert observe/gate (src/alerts.ts, migration 0010). Index
   * always sets the D1 store; omitted only in unit tests. A broken
   * store fails paid Free/Guest closed; BYOK/Plus/promo exempt.
   */
  alerts?: AlertPort;
  /** Runtime daily cap for pool-alert ceiling; absent = $1 hard cap. */
  dailyCapUsdMicros?: number;
  /** Session pin + cache turn stats (src/session.ts). Index sets
   * it; recordTurn stats feed observeCacheAlerts per-session
   * (never aggregate, verdict never changes admission/settle). */
  sessionTracker?: SessionTracker;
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
  // Strict schema: unknown fields (incl. any api_key a client must
  // never send Busker) refuse the request, never silently ignored.
  const allowed = [
    "session_id", "mode", "tier", "route", "max_cost_usd_micros",
    "model", "promo_opt_in", "messages",
  ];
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) return null;
  }
  if (!isSaneProviderId(raw.session_id, 128)) return null;
  if (raw.mode !== "byok" && raw.mode !== "promo" && raw.mode !== "paid") {
    return null;
  }
  const tier = "tier" in raw ? raw.tier : "free";
  if (tier !== "free" && tier !== "guest") return null;
  const route = "route" in raw ? raw.route : "default";
  if (!isSaneProviderId(route, 128)) return null;
  const maxCost = "max_cost_usd_micros" in raw ? raw.max_cost_usd_micros : 0;
  if (
    !Number.isSafeInteger(maxCost) ||
    (maxCost as number) < 0 ||
    (maxCost as number) > 100_000_000
  ) {
    return null;
  }
  if (raw.mode === "paid" && maxCost === 0) return null;
  if ("promo_opt_in" in raw && typeof raw.promo_opt_in !== "boolean") {
    return null;
  }
  if (
    !Array.isArray(raw.messages) ||
    raw.messages.length === 0 ||
    raw.messages.length > 256
  ) {
    return null;
  }
  let totalContent = 0;
  for (const message of raw.messages) {
    if (typeof message !== "object" || message === null || Array.isArray(message)) {
      return null;
    }
    const m = message as Record<string, unknown>;
    for (const key of Object.keys(m)) {
      if (key !== "role" && key !== "content") return null;
    }
    if (
      m.role !== "system" &&
      m.role !== "user" &&
      m.role !== "assistant" &&
      m.role !== "tool"
    ) {
      return null;
    }
    if (typeof m.content !== "string" || m.content.length > 200_000) {
      return null;
    }
    totalContent += m.content.length;
    if (totalContent > 1_000_000) return null;
  }
  const model = "model" in raw ? raw.model : null;
  if (model !== null && !isSaneProviderId(model)) return null;
  return {
    sessionId: raw.session_id,
    mode: raw.mode,
    tier,
    route,
    maxCostUsdMicros: maxCost as number,
    model,
    promoOptIn: raw.promo_opt_in === true,
    messages: (raw.messages as { role: string; content: string }[]).map(
      (m) => ({ role: m.role, content: m.content }),
    ),
  };
}

/** Observe pool alerts from real budget state only. Unknown state
 * observes null (reconciles nothing); a $0 pool is exhausted
 * regardless of settled/reserved. Observe failure never spends. */
async function observePoolAlerts(
  deps: RouteDeps,
  pool: DailyPaidPool,
  day: string,
): Promise<void> {
  if (!deps.alerts) return;
  try {
    const cap = deps.dailyCapUsdMicros ?? 1_000_000;
    const status = deps.budget.status ? await deps.budget.status() : null;
    const alerts =
      status && status.day === day
        ? alertsFromPoolStatus({
            daily_pool_micro_usd: pool.poolUsdMicros,
            daily_cap_micro_usd: cap,
            settled_micro_usd: status.spentUsdMicros,
            reserved_micro_usd: Object.values(status.reservations).reduce(
              (a, b) => a + b,
              0,
            ),
          })
        : pool.poolUsdMicros <= 0
          ? alertsFromPoolStatus({
              daily_pool_micro_usd: 0,
              daily_cap_micro_usd: cap,
              settled_micro_usd: 0,
              reserved_micro_usd: 0,
            })
          : null;
    await deps.alerts.observe("pool_status", alerts);
  } catch {
    // Alert observation is not admission authority; the critical
    // gate check below is the fail-closed path.
  }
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
  let pinnedRoute = pins.pin(parsed.sessionId, parsed.route);
  if (deps.sessionTracker) {
    const pinned = deps.sessionTracker.pin({
      session_id: parsed.sessionId,
      route: pinnedRoute,
      now: Date.now(),
    });
    if (pinned.ok) pinnedRoute = pinned.pin.route;
  }
  const recordCacheTurn = async (inputTokens: number, cachedTokens: number) => {
    if (!deps.sessionTracker || !deps.alerts) return;
    try {
      const rec = deps.sessionTracker.recordUsage(
        parsed.sessionId, inputTokens, cachedTokens,
      );
      if (rec.ok) {
        await observeCacheAlerts({ alerts: deps.alerts, stats: rec.stats });
      }
    } catch {
      // Cache alert verdict never changes admission/settle.
    }
  };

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
    let result;
    try {
      result = validateProviderResult(
        await deps.provider.complete({
          sessionId: parsed.sessionId,
          route: pinnedRoute,
          mode: "promo",
          messages: parsed.messages,
          maxCostUsdMicros: 0,
        }),
      );
    } catch {
      return json({ error: "provider_error", fallback: ["byok"] }, 502);
    }
    if (!result) {
      return json({ error: "provider_error", fallback: ["byok"] }, 502);
    }
    await recordCacheTurn(result.inputTokens, result.cachedTokens);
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
    let result;
    try {
      result = validateProviderResult(
        await deps.provider.complete({
          sessionId: parsed.sessionId,
          route: pinnedRoute,
          mode: "paid",
          messages: parsed.messages,
          maxCostUsdMicros: parsed.maxCostUsdMicros,
        }),
      );
    } catch {
      return json({ error: "provider_error", fallback: ["byok"] }, 502);
    }
    if (!result || result.costUsdMicros > parsed.maxCostUsdMicros) {
      return json({ error: "provider_error", fallback: ["byok"] }, 502);
    }
    await recordCacheTurn(result.inputTokens, result.cachedTokens);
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
  const day = pool.day || deps.today();
  // Unacked critical alert blocks paid Free/Guest (never BYOK/Plus/
  // promo, handled above). Broken alert store fails paid closed.
  if (deps.alerts) {
    let blocked: boolean;
    try {
      blocked = await deps.alerts.paidGateBlocked();
    } catch {
      return json(
        {
          error: "alert_gate_unavailable",
          message: "Paid models are paused; promo and BYOK still work.",
          fallback: ["promo", "byok"],
        },
        503,
      );
    }
    if (blocked) {
      return json(
        {
          error: "alert_gate_blocked",
          message: "Paid models are paused by an operator alert; promo and BYOK still work.",
          fallback: ["promo", "byok"],
        },
        503,
      );
    }
  }
  const reservationId = deps.newReservationId();
  const decisionBox: { current: ReserveDecision | null } = { current: null };
  let guestRemaining: number | null = null;
  const reservePool = async (): Promise<ReserveDecision> => {
    decisionBox.current = await deps.budget.reserve({
      day,
      poolUsdMicros: pool.poolUsdMicros,
      reservationId,
      tier: effectiveTier,
      maxCostUsdMicros: parsed.maxCostUsdMicros,
    });
    return decisionBox.current as ReserveDecision;
  };
  if (effectiveTier === "guest") {
    // Pool-first (src/guest-quota.ts): pool $0/exhausted refuses
    // before guest quota is burned; guest refusal releases the
    // pool hold. No identity/port fails closed after release.
    const authz = await authorizeGuestPoolRequest({
      poolUsdMicros: pool.poolUsdMicros,
      reservePool: async () => {
        const d = await reservePool();
        return {
          allowed: d.allowed,
          release: async () => {
            if (d.allowed && d.reservationId) {
              await deps.budget.settle(d.reservationId, 0);
            }
          },
        };
      },
      reserveGuest: async () =>
        deps.guestQuota && claims?.sub
          ? deps.guestQuota.reserve({
              subject: claims.sub,
              requestId: reservationId,
              day,
            })
          : { allowed: false as const, reason: "guest_quota_unavailable" as const },
    });
    await observePoolAlerts(deps, pool, day);
    if (!authz.allowed) {
      const poolDecision = decisionBox.current;
      return json(
        {
          error: authz.reason,
          message:
            poolDecision && !poolDecision.allowed
              ? poolDecision.message || POOL_FALLBACK_MESSAGE
              : POOL_FALLBACK_MESSAGE,
          daily_paid_pool_usd_micros: pool.poolUsdMicros,
          fallback: ["promo", "byok"],
        },
        authz.status,
      );
    }
    guestRemaining = authz.guest.remaining;
  } else {
    const freeDecision = await reservePool();
    await observePoolAlerts(deps, pool, day);
    if (!freeDecision.allowed) {
      return json(
        {
          error: freeDecision.reason,
          message: freeDecision.message || POOL_FALLBACK_MESSAGE,
          daily_paid_pool_usd_micros: pool.poolUsdMicros,
          fallback: ["promo", "byok"],
        },
        402,
      );
    }
  }
  const decision = decisionBox.current;
  if (!decision || !decision.allowed) {
    // Unreachable: both branches return on refusal. Fail closed.
    return json({ error: "paid_pool_exhausted", fallback: ["promo", "byok"] }, 402);
  }
  const guestField =
    guestRemaining === null ? {} : { guest_remaining: guestRemaining };

  if (!deps.provider) {
    // Admitted by the pool, but no paid provider route configured.
    // Settle at $0 so the reservation is released, nothing spent.
    if (decision.reservationId) {
      await deps.budget.settle(decision.reservationId, 0);
    }
    await observePoolAlerts(deps, pool, day);
    return json(
      {
        ...guestField,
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
    const result = validateProviderResult(
      await deps.provider.complete({
        sessionId: parsed.sessionId,
        route: pinnedRoute,
        mode: "paid",
        messages: parsed.messages,
        maxCostUsdMicros: parsed.maxCostUsdMicros,
      }),
    );
    if (!result) throw new Error("invalid provider result");
    // Never settle above the reservation (zero overshoot, ADR-0008);
    // validated safe-integer cost, so settle is never NaN.
    actual = Math.min(result.costUsdMicros, parsed.maxCostUsdMicros);
    if (decision.reservationId) {
      await deps.budget.settle(decision.reservationId, actual);
    }
    await observePoolAlerts(deps, pool, day);
    await recordCacheTurn(result.inputTokens, result.cachedTokens);
    return json({
      ...guestField,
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
    await observePoolAlerts(deps, pool, day);
    return json(
      { ...guestField, error: "provider_error", message: "Provider failed; nothing was spent.", fallback: ["promo", "byok"] },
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
