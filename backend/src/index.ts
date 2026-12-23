import type { Env } from "./env.ts";
import { loadKillSwitchConfig } from "./kill-switch.ts";
import { loadDailyPaidPool } from "./pool.ts";
import {
  handleCompletions,
  handleUsage,
  type BudgetPort,
  type RouteDeps,
} from "./routes.ts";
import { createAdsNextHandler } from "./ads/next.mjs";
import { createD1HouseCounters } from "./ads/counters.mjs";
import { consumeAnalyticsBatch } from "./analytics.ts";
import { runNightlyPool } from "./nightly.ts";
import { handleTransparency } from "./transparency.ts";
import { parsePromoConfig, providerFromEnv, SessionRoutePins } from "./provider.ts";
import {
  authenticate,
  createD1RefreshStore,
  createD1UserStore,
  handleDevicePoll,
  handleDeviceStart,
  handleRefresh,
  type AuthDeps,
} from "./auth/index.ts";
import {
  createD1EntitlementStore,
  handleEntitlementStatus,
  handlePlusSignup,
  type EntitlementDeps,
} from "./entitlement.ts";

// House ads stay disabled until HAL flips this on approved
// destinations/approver (Mikey's call). Placeholder creatives are
// pending/.example and serve nothing either way; the kill switch
// overrides this flag. Query/body can never enable ads.
const HOUSE_ADS_ENABLED = false;
// Session route pins live for the isolate's life (cache stability).
const routePins = new SessionRoutePins();

export { UserBudget } from "./budget/user-budget.ts";
export { GlobalBudget } from "./budget/global-budget.ts";
export { GuestQuota } from "./guest-quota.ts";

// Backend Worker. Wired: /health, /v1/config, /v1/usage,
// /v1/transparency (public aggregates), nightly pool cron,
// validated analytics queue consumer,
// /v1/ads/next + POST /v1/ads/impression (house-only, disabled,
// placeholder serves nothing, D1 counters in migrations/0005),
// GitHub device-flow auth + session JWT (src/auth/index.ts; fails
// closed until GITHUB_OAUTH_CLIENT_ID + SESSION_JWT_SECRET are set),
// and POST /v1/agent/completions behind that auth middleware,
// enforcing the runtime kill-switch + daily paid pool reserve/settle
// (src/routes.ts). Provider/promo (src/provider.ts): mock only via
// BUSKER_MOCK_PROVIDER=1, promo $0 allowlist via PROMO_MODELS
// (empty = off, badge + opt-in), otherwise provider_not_configured
// at $0. Refresh tokens revocable via migration 0007.
// Entitlement (src/entitlement.ts, migration 0008): read-only
// mock/operator-comp Plus, fail-closed free, signup always 501, no
// spend authority. Guest quota DO (src/guest-quota.ts, exact 3/day,
// pool-first, spend_authorized false), alerts adapters
// (src/alerts.ts, pure/unwired, sink injected) and ledger events
// (src/ledger.ts, audit-only) landed inert/fail-closed.
// DATA lane modules landed, not yet traffic-wired: abuse rate
// limits (src/abuse/, HAL-SET env, params_unset denies all; needs
// DO serialisation before gating), telemetry rollup/retention
// (src/telemetry-rollup.ts, migration 0006), Open Books record +
// static generator (src/open-books*.ts, plan-only, no hosting).
// Do not expose to external users.
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function authDeps(env: Env): AuthDeps {
  return {
    githubClientId: env.GITHUB_OAUTH_CLIENT_ID || undefined,
    jwtSecret: env.SESSION_JWT_SECRET || undefined,
    fetchFn: fetch,
    loadKillSwitch: () => loadKillSwitchConfig(env),
    users: createD1UserStore(env.DB),
    refreshStore: createD1RefreshStore(env.DB),
    nowSeconds: () => Math.floor(Date.now() / 1000),
    newUserId: () => crypto.randomUUID(),
  };
}

function entitlementDeps(env: Env): EntitlementDeps {
  return {
    store: createD1EntitlementStore(env.DB),
    authenticate: (request) => authenticate(request, authDeps(env)),
    loadKillSwitch: () => loadKillSwitchConfig(env),
    nowSeconds: () => Math.floor(Date.now() / 1000),
  };
}

function routeDeps(env: Env): RouteDeps {
  const stub = env.GLOBAL_BUDGET.get(
    env.GLOBAL_BUDGET.idFromName("global"),
  ) as unknown as BudgetPort;
  return {
    loadKillSwitch: () => loadKillSwitchConfig(env),
    loadPool: () => loadDailyPaidPool(env),
    budget: stub,
    today: () => new Date().toISOString().slice(0, 10),
    newReservationId: () => crypto.randomUUID(),
    authenticate: (request) => authenticate(request, authDeps(env)),
    provider: providerFromEnv(env),
    promo: parsePromoConfig(env.PROMO_MODELS),
    routePins: routePins,
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, stub: true });
    }
    if (request.method === "GET" && url.pathname === "/v1/config") {
      // Live switch + today's revenue-pegged pool from KV (plan 9.5,
      // ADR-0007). Radical transparency: the pool and yesterday's
      // revenue are public figures, shown in /usage and Open Books.
      // Missing/garbled/stale pool record reads as $0, never invented.
      const [killSwitch, pool] = await Promise.all([
        loadKillSwitchConfig(env),
        loadDailyPaidPool(env),
      ]);
      return json({
        stub: true,
        min_cli_version: env.MIN_CLI_VERSION,
        signups_enabled: killSwitch.signupsEnabled,
        service_paused: killSwitch.paused,
        daily_paid_pool_usd_micros: pool.poolUsdMicros,
        yesterday_revenue_usd_micros: pool.yesterdayRevenueUsdMicros,
        paid_providers: pool.providers,
        models: [],
      });
    }
    if (request.method === "POST" && url.pathname === "/v1/auth/device/start") {
      return handleDeviceStart(request, authDeps(env));
    }
    if (request.method === "POST" && url.pathname === "/v1/auth/device/poll") {
      return handleDevicePoll(request, authDeps(env));
    }
    if (request.method === "POST" && url.pathname === "/v1/auth/refresh") {
      return handleRefresh(request, authDeps(env));
    }
    if (url.pathname === "/v1/entitlement/status") {
      // Read-only Plus entitlement (mock/operator-comp only, fail
      // closed to free, spend_authority false; migration 0008).
      return handleEntitlementStatus(request, entitlementDeps(env));
    }
    if (url.pathname === "/v1/entitlement/plus/signup") {
      // Always 501: no payment/signup path exists.
      return handlePlusSignup(request, entitlementDeps(env));
    }
    if (request.method === "POST" && url.pathname === "/v1/agent/completions") {
      return handleCompletions(request, routeDeps(env));
    }
    if (request.method === "GET" && url.pathname === "/v1/usage") {
      return handleUsage(request, routeDeps(env));
    }
    if (
      request.method === "GET" &&
      (url.pathname === "/v1/transparency" || url.pathname === "/v1/open-books")
    ) {
      // Open Books = same public aggregates (buyer/amount labels
      // only, null when unreadable); daily record generator is
      // src/open-books*.ts, no separate hosting yet.
      return handleTransparency({
        loadPool: () => loadDailyPaidPool(env),
        db: env.DB,
        today: () => new Date().toISOString().slice(0, 10),
      });
    }
    if (url.pathname === "/v1/ads/next") {
      // House-only ads (plan 8, B-021): disabled until HAL flips the
      // flag on approved destinations/approver; placeholder creatives
      // are pending/not_approved and serve nothing. Kill switch
      // overrides. No session/counter context yet, so plan/turn/cap
      // come from query only and can never enable ads or inject
      // creatives. Ad is a separate JSON field, outside model output.
      const killSwitch = await loadKillSwitchConfig(env);
      const handler = createAdsNextHandler({
        enabled: HOUSE_ADS_ENABLED,
        killSwitch: killSwitch.paused,
      });
      const result = handler({
        method: request.method,
        query: Object.fromEntries(url.searchParams),
      });
      return new Response(JSON.stringify(result.body), {
        status: result.status,
        headers: result.headers,
      });
    }
    if (url.pathname === "/v1/ads/impression") {
      // House impression counting (B-021): D1 counters enforce cap
      // 6 viewable/day/user total, dedupe, and allowlisted fields in
      // SQL (migrations/0005_house_ads.sql). Disabled by default and
      // kill-switch overrides; while disabled nothing is parsed or
      // stored, and the body can never enable ads or lift the kill
      // switch. Placeholder events grant no eligibility/revenue.
      const headers = {
        "content-type": "application/json",
        "cache-control": "no-store",
      };
      if (request.method !== "POST") {
        return new Response(
          JSON.stringify({ counted: false, errors: ["method_not_allowed"] }),
          { status: 405, headers: { ...headers, allow: "POST" } },
        );
      }
      const killSwitch = await loadKillSwitchConfig(env);
      if (killSwitch.paused) {
        return new Response(
          JSON.stringify({ counted: false, errors: ["kill_switch"] }),
          { status: 200, headers },
        );
      }
      if (!HOUSE_ADS_ENABLED) {
        return new Response(
          JSON.stringify({ counted: false, errors: ["ads_disabled"] }),
          { status: 200, headers },
        );
      }
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return new Response(
          JSON.stringify({ counted: false, errors: ["event_invalid"] }),
          { status: 422, headers },
        );
      }
      const counters = createD1HouseCounters(env.DB);
      const result = await counters.recordEvent(
        body as Record<string, unknown>,
        { now: Date.now() },
      );
      return new Response(JSON.stringify(result), {
        status: result.status,
        headers,
      });
    }
    return json({ error: "not_implemented", stub: true }, 501);
  },

  // Nightly pool job (cron in wrangler.toml): recognised revenue,
  // 20% holdback, one-shot credits, capped rollover, fail-closed $0.
  async scheduled(
    _controller: ScheduledController,
    env: Env,
  ): Promise<void> {
    await runNightlyPool(env);
  },

  // Validated analytics ingestion: aggregate counters only.
  // Malformed/prompt-bearing messages are ack-dropped; database
  // failures retry (src/analytics.ts).
  async queue(batch: MessageBatch, env: Env): Promise<void> {
    await consumeAnalyticsBatch(batch.messages, env.DB);
  },
} satisfies ExportedHandler<Env>;
