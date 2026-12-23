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
// - PASS 260 selective hardening (Space PASS 260 tar b67e8386 vs
//   ba8a9a2, repo-native, not verbatim): every injected dep is
//   validated before it can admit spend — authenticate/loadKill-
//   Switch/loadPool/reserve throws or junk fail closed, an
//   allowed decision without a reservation id never reaches a
//   provider, settle is attempted exactly once (a failed settle
//   is never retried as $0), unknown claim tiers never fall
//   through to the pool. Auth delta is PR #64, not duplicated.
// - PASS 266 selective hardening (Space PASS 266 tar b127a497 vs
//   31fcc91, repo-native): claims/kill-switch/promo/provider are
//   snapshotted once (getters cannot flip a validated value), a
//   pinned route that has since been disabled is refused, and a
//   junk poolEnabled flag fails closed like pool-off.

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
  try {
    return parseCompletionRequestInner(value);
  } catch {
    return null;
  }
}

function parseCompletionRequestInner(value: unknown): CompletionRequest | null {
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
  // Single-read snapshot: a getter that changes its answer cannot
  // validate one value and ship another.
  const sessionId = raw.session_id;
  const mode = raw.mode;
  const tierValue = raw.tier;
  const routeValue = raw.route;
  const maxCostValue = raw.max_cost_usd_micros;
  const modelValue = raw.model;
  const promoOptInValue = raw.promo_opt_in;
  const messagesValue = raw.messages;
  if (!isSaneProviderId(sessionId, 128)) return null;
  if (mode !== "byok" && mode !== "promo" && mode !== "paid") return null;
  const tier = tierValue === undefined ? "free" : tierValue;
  if (tier !== "free" && tier !== "guest") return null;
  const route = routeValue === undefined ? "default" : routeValue;
  if (!isSaneProviderId(route, 128)) return null;
  const maxCost = maxCostValue === undefined ? 0 : maxCostValue;
  if (
    !Number.isSafeInteger(maxCost) ||
    (maxCost as number) < 0 ||
    (maxCost as number) > 100_000_000
  ) {
    return null;
  }
  if (mode === "paid" && maxCost === 0) return null;
  if (promoOptInValue !== undefined && typeof promoOptInValue !== "boolean") {
    return null;
  }
  if (
    !Array.isArray(messagesValue) ||
    messagesValue.length === 0 ||
    messagesValue.length > 256
  ) {
    return null;
  }
  let totalContent = 0;
  const messages: { role: string; content: string }[] = [];
  for (const message of messagesValue) {
    if (typeof message !== "object" || message === null || Array.isArray(message)) {
      return null;
    }
    const m = message as Record<string, unknown>;
    for (const key of Object.keys(m)) {
      if (key !== "role" && key !== "content") return null;
    }
    const role = m.role;
    const content = m.content;
    if (
      role !== "system" &&
      role !== "user" &&
      role !== "assistant" &&
      role !== "tool"
    ) {
      return null;
    }
    if (typeof content !== "string" || content.length > 200_000) return null;
    totalContent += content.length;
    if (totalContent > 1_000_000) return null;
    messages.push({ role, content });
  }
  const model = modelValue === undefined ? null : modelValue;
  if (model !== null && !isSaneProviderId(model)) return null;
  return {
    sessionId,
    mode,
    tier,
    route,
    maxCostUsdMicros: maxCost as number,
    model,
    promoOptIn: promoOptInValue === true,
    messages,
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


/** Claims from the auth dep are re-validated before they can admit
 * spend: unknown/banned/byok tiers and refresh tokens fail closed,
 * never fall through to the sponsor pool. */
function validClaims(value: unknown): SessionClaims | null {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return null;
    }
    const c = value as Record<string, unknown>;
    const sub = c.sub;
    const tier = c.tier;
    const typ = c.typ;
    const iat = c.iat;
    const exp = c.exp;
    if (!isSaneProviderId(sub, 128)) return null;
    if (tier !== "free" && tier !== "guest" && tier !== "plus") return null;
    if (typ !== undefined && typ !== "session") return null;
    // Snapshot: later reads must not see a getter-flipped tier/sub.
    return {
      sub,
      tier,
      typ: "session",
      iat: Number.isSafeInteger(iat) ? (iat as number) : 0,
      exp: Number.isSafeInteger(exp) ? (exp as number) : 0,
    };
  } catch {
    return null;
  }
}

async function authenticateSafe(
  request: Request,
  deps: RouteDeps,
): Promise<SessionClaims | Response | null> {
  if (!deps.authenticate) return null;
  let auth: unknown;
  try {
    auth = await deps.authenticate(request);
  } catch {
    return json({ error: "auth_unavailable", fallback: ["byok"] }, 503);
  }
  if (auth instanceof Response) return auth;
  const claims = validClaims(auth);
  if (!claims) return json({ error: "auth_unavailable", fallback: ["byok"] }, 503);
  return claims;
}

function isValidDay(day: unknown): day is string {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}

/** Pool figures are re-validated before reserve/echo: junk money
 * (NaN/negative/fractional) or junk providers fail closed. */
function validPool(value: unknown): DailyPaidPool | null {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return null;
    }
    const pool = value as Record<string, unknown>;
    const day = pool.day;
    const poolUsdMicros = pool.poolUsdMicros;
    const yesterday = pool.yesterdayRevenueUsdMicros;
    const credits = pool.creditsAllottedUsdMicros;
    const infra = pool.fixedInfraUsdMicros;
    const providers = pool.providers;
    if (day !== "" && !isValidDay(day)) return null;
    for (const n of [poolUsdMicros]) {
      if (!Number.isSafeInteger(n) || (n as number) < 0) return null;
    }
    for (const n of [yesterday, credits, infra]) {
      if (n !== null && (!Number.isSafeInteger(n) || (n as number) < 0)) {
        return null;
      }
    }
    if (
      !Array.isArray(providers) ||
      providers.length > 64 ||
      providers.some((provider) => !isSaneProviderId(provider, 128))
    ) {
      return null;
    }
    return {
      day: day as string,
      poolUsdMicros: poolUsdMicros as number,
      yesterdayRevenueUsdMicros: yesterday as number | null,
      creditsAllottedUsdMicros: credits as number | null,
      fixedInfraUsdMicros: infra as number | null,
      providers: [...(providers as string[])],
    };
  } catch {
    return null;
  }
}

async function loadPoolSafe(deps: RouteDeps): Promise<DailyPaidPool | null> {
  try {
    return validPool(await deps.loadPool());
  } catch {
    return null;
  }
}

function todaySafe(deps: RouteDeps): string | null {
  try {
    const day = deps.today();
    return isValidDay(day) ? day : null;
  } catch {
    return null;
  }
}

/** A reserve decision is re-validated: allowed without a sane
 * reservation id is not an admission (no hold = unreserved spend). */
function validReserveDecision(value: unknown): ReserveDecision | null {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return null;
    }
    const d = value as Record<string, unknown>;
    if (d.allowed === true) {
      return isSaneProviderId(d.reservationId, 128)
        ? { allowed: true, reservationId: d.reservationId }
        : null;
    }
    if (d.allowed === false) {
      const reason =
        d.reason === "paid_pool_empty" || d.reason === "paid_pool_exhausted"
          ? d.reason
          : "paid_pool_exhausted";
      const message =
        typeof d.message === "string" &&
        d.message.length >= 1 &&
        d.message.length <= 512
          ? d.message
          : POOL_FALLBACK_MESSAGE;
      return { allowed: false, reason, message };
    }
    return null;
  } catch {
    return null;
  }
}

export async function handleCompletions(
  request: Request,
  deps: RouteDeps,
): Promise<Response> {
  const auth = await authenticateSafe(request, deps);
  if (auth instanceof Response) return auth;
  const claims: SessionClaims | null = auth;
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

  let killPaused: boolean;
  let killDisabledRoutes: ReadonlySet<string>;
  try {
    const killSwitch: KillSwitchConfig = await deps.loadKillSwitch();
    const paused: unknown = killSwitch?.paused;
    const disabledRoutes: unknown = killSwitch?.disabledRoutes;
    if (
      typeof paused !== "boolean" ||
      !disabledRoutes ||
      typeof (disabledRoutes as ReadonlySet<string>).has !== "function"
    ) {
      throw new Error("junk kill-switch");
    }
    killPaused = paused;
    killDisabledRoutes = disabledRoutes as ReadonlySet<string>;
  } catch {
    return json(
      {
        error: "kill_switch_unavailable",
        message: "Busker is paused by the operator kill-switch. Try again later.",
      },
      503,
    );
  }
  if (killPaused) {
    return json(
      {
        error: "kill_switch_paused",
        message: "Busker is paused by the operator kill-switch. Try again later.",
      },
      503,
    );
  }
  const isRouteDisabled = (route: string): boolean => {
    try {
      return killDisabledRoutes.has(route) !== false;
    } catch {
      return true;
    }
  };
  const routeDisabled = isRouteDisabled(parsed.route);
  if (routeDisabled) {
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

  let pinnedRoute = parsed.route;
  try {
    const pins = deps.routePins ?? new SessionRoutePins();
    const pinned = pins.pin(parsed.sessionId, parsed.route);
    if (isSaneProviderId(pinned, 128)) pinnedRoute = pinned;
  } catch {
    pinnedRoute = parsed.route;
  }
  if (deps.sessionTracker) {
    try {
      const pinned = deps.sessionTracker.pin({
        session_id: parsed.sessionId,
        route: pinnedRoute,
        now: Date.now(),
      });
      if (pinned?.ok && isSaneProviderId(pinned.pin?.route, 128)) {
        pinnedRoute = pinned.pin.route;
      }
    } catch {
      // Pin failure never admits or blocks spend by itself.
    }
  }
  // A route pinned earlier in the session may have been disabled
  // since: the pin never overrides the operator switch.
  if (pinnedRoute !== parsed.route && isRouteDisabled(pinnedRoute)) {
    return json({ error: "route_disabled", route: pinnedRoute }, 503);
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
    let promoModels: string[] = [];
    let promoBadge = "";
    let promoProvider: ProviderPort | null = null;
    try {
      const promo = deps.promo;
      if (promo && Array.isArray(promo.models)) promoModels = [...promo.models];
      if (typeof promo?.badge === "string") promoBadge = promo.badge;
      promoProvider = deps.provider ?? null;
    } catch {
      promoModels = [];
      promoBadge = "";
      promoProvider = null;
    }
    const promo = { models: promoModels, badge: promoBadge };
    if (
      promoModels.length === 0 ||
      promoBadge.length === 0 ||
      promoBadge.length > 512 ||
      [...promoBadge].some(
        (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
      ) ||
      !promoProvider ||
      typeof promoProvider.complete !== "function"
    ) {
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
        await promoProvider.complete({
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
    let plusProvider: ProviderPort | null = null;
    try {
      plusProvider = deps.provider ?? null;
    } catch {
      plusProvider = null;
    }
    if (!plusProvider || typeof plusProvider.complete !== "function") {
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
        await plusProvider.complete({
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

  let poolEnabledFlag: unknown;
  try {
    poolEnabledFlag = deps.poolEnabled;
  } catch {
    poolEnabledFlag = false;
  }
  if (poolEnabledFlag !== undefined && poolEnabledFlag !== true) {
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
  const pool = await loadPoolSafe(deps);
  const day = pool ? pool.day || todaySafe(deps) : null;
  if (!pool || !day) {
    return json(
      {
        error: "pool_unavailable",
        message: POOL_FALLBACK_MESSAGE,
        daily_paid_pool_usd_micros: 0,
        fallback: ["promo", "byok"],
      },
      503,
    );
  }
  // Unacked critical alert blocks paid Free/Guest (never BYOK/Plus/
  // promo, handled above). Broken alert store fails paid closed.
  if (deps.alerts) {
    let blocked: boolean;
    try {
      const verdict: unknown = await deps.alerts.paidGateBlocked();
      if (typeof verdict !== "boolean") throw new Error("junk alert gate");
      blocked = verdict;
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
  let reservationId: string;
  try {
    reservationId = deps.newReservationId();
  } catch {
    reservationId = "";
  }
  if (!isSaneProviderId(reservationId, 128)) {
    return json(
      { error: "budget_unavailable", fallback: ["promo", "byok"] },
      503,
    );
  }
  const decisionBox: { current: ReserveDecision | null } = { current: null };
  let guestRemaining: number | null = null;
  const reservePool = async (): Promise<ReserveDecision> => {
    const decision = validReserveDecision(
      await deps.budget.reserve({
        day,
        poolUsdMicros: pool.poolUsdMicros,
        reservationId,
        tier: effectiveTier,
        maxCostUsdMicros: parsed.maxCostUsdMicros,
      }),
    );
    if (!decision) throw new Error("junk reserve decision");
    decisionBox.current = decision;
    return decision;
  };
  // Settle is attempted exactly once per reservation: a failed
  // settle is never retried as $0 (that could release real spend).
  let settleAttempted = false;
  const settleOnce = async (amount: number): Promise<boolean> => {
    if (settleAttempted) return false;
    settleAttempted = true;
    try {
      await deps.budget.settle(reservationId, amount);
      return true;
    } catch {
      return false;
    }
  };
  if (effectiveTier === "guest") {
    // Pool-first (src/guest-quota.ts): pool $0/exhausted refuses
    // before guest quota is burned; guest refusal releases the
    // pool hold. No identity/port fails closed after release.
    let authz;
    try {
      authz = await authorizeGuestPoolRequest({
        poolUsdMicros: pool.poolUsdMicros,
        reservePool: async () => {
          const d = await reservePool();
          return {
            allowed: d.allowed,
            release: async () => {
              if (d.allowed && d.reservationId) await settleOnce(0);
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
    } catch {
      return json(
        { error: "budget_unavailable", fallback: ["promo", "byok"] },
        503,
      );
    }
    await observePoolAlerts(deps, pool, day);
    if (!authz || typeof authz.allowed !== "boolean") {
      return json(
        { error: "budget_unavailable", fallback: ["promo", "byok"] },
        503,
      );
    }
    if (!authz.allowed) {
      const poolDecision = decisionBox.current;
      return json(
        {
          error: isSaneProviderId(authz.reason, 128)
            ? authz.reason
            : "budget_unavailable",
          message:
            poolDecision && !poolDecision.allowed
              ? poolDecision.message || POOL_FALLBACK_MESSAGE
              : POOL_FALLBACK_MESSAGE,
          daily_paid_pool_usd_micros: pool.poolUsdMicros,
          fallback: ["promo", "byok"],
        },
        Number.isSafeInteger(authz.status) &&
          authz.status >= 400 &&
          authz.status <= 599
          ? authz.status
          : 503,
      );
    }
    guestRemaining =
      Number.isSafeInteger(authz.guest?.remaining) &&
      (authz.guest.remaining as number) >= 0
        ? authz.guest.remaining
        : null;
  } else {
    let freeDecision: ReserveDecision;
    try {
      freeDecision = await reservePool();
    } catch {
      return json(
        { error: "budget_unavailable", fallback: ["promo", "byok"] },
        503,
      );
    }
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

  let paidProvider: ProviderPort | null = null;
  try {
    paidProvider = deps.provider ?? null;
  } catch {
    paidProvider = null;
  }
  if (!paidProvider || typeof paidProvider.complete !== "function") {
    // Admitted by the pool, but no paid provider route configured.
    // Settle at $0 so the reservation is released, nothing spent.
    await settleOnce(0);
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
      await paidProvider.complete({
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
    if (!(await settleOnce(actual))) {
      // Settle failed: never retry as $0, never echo the completion
      // as paid-for. Reservation expiry reconciles the hold.
      await observePoolAlerts(deps, pool, day);
      return json(
        { ...guestField, error: "budget_unavailable", fallback: ["promo", "byok"] },
        502,
      );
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
    await settleOnce(0);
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
  const auth = await authenticateSafe(request, deps);
  if (auth instanceof Response) return auth;
  const claims: SessionClaims | null = auth;
  const pool = await loadPoolSafe(deps);
  const day = pool ? pool.day || todaySafe(deps) : null;
  if (!pool || !day) {
    return json({ error: "usage_unavailable" }, 503);
  }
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
    Number.isSafeInteger(serverActive) &&
    serverActive >= 0
      ? serverActive
      : null;
  // Capped equal split (src/active-free.ts): share * active <= pool,
  // pool above the $1 interim cap is refused (share null), never
  // clamped. Proven-empty active (0) shares 0.
  let share: number | null = null;
  if (active !== null) {
    try {
      const candidate: unknown =
        poolSharePerActiveUser(pool.poolUsdMicros, active).shareUsdMicros;
      share =
        Number.isSafeInteger(candidate) && (candidate as number) >= 0
          ? (candidate as number)
          : null;
    } catch {
      share = null;
    }
  }
  return json({
    day,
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
