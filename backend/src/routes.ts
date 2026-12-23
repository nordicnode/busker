import type { SessionClaims } from "./auth/index.ts";
import type { KillSwitchConfig } from "./kill-switch.ts";
import { perUserShareUsdMicros, type DailyPaidPool } from "./pool.ts";
import {
  POOL_FALLBACK_MESSAGE,
  type ReserveDecision,
} from "./budget/pool-budget.ts";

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
// - no provider route is configured yet, so an admitted paid/promo
//   request settles at $0 and returns provider_not_configured rather
//   than inventing a completion or spending anything.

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
  return {
    sessionId: raw.session_id,
    mode: raw.mode,
    tier,
    route,
    maxCostUsdMicros: maxCost,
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

  if (parsed.mode === "promo") {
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

  if (claims?.tier === "plus") {
    // Plus pays its own way and never draws the sponsor pool; no
    // provider route exists yet, so nothing is spent.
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

  // Admitted by the pool, but no paid provider route exists yet.
  // Settle at $0 so the reservation is released and nothing is spent.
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
  const serverActive = deps.loadActiveFreeUsers
    ? await deps.loadActiveFreeUsers()
    : null;
  const active =
    typeof serverActive === "number" &&
    Number.isInteger(serverActive) &&
    serverActive > 0
      ? serverActive
      : null;
  return json({
    day: pool.day || deps.today(),
    daily_paid_pool_usd_micros: pool.poolUsdMicros,
    yesterday_revenue_usd_micros: pool.yesterdayRevenueUsdMicros,
    credits_allotted_usd_micros: pool.creditsAllottedUsdMicros,
    fixed_infra_usd_micros: pool.fixedInfraUsdMicros,
    paid_providers: pool.providers,
    active_free_users: active,
    your_share_usd_micros:
      active === null ? null : perUserShareUsdMicros(pool.poolUsdMicros, active),
    user_id: claims?.sub ?? null,
    tier: claims?.tier ?? null,
    // No per-user ledger yet: null, never faked.
    model: null,
    provider: null,
    last_request_cost_usd_micros: null,
  });
}
