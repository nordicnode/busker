import {
  agentCompactionConfigView,
  createTranscriptSigner,
  type TranscriptSigner,
} from "./agent/envelope.ts";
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
import { httpProviderFromEnv } from "./provider-http.ts";
import {
  byokConfigView,
  godotConfigView,
  houseWiring,
  killWiring,
  promoConfigView,
  routerWiring,
} from "./biz-wiring.ts";
import {
  cachePrefixConfigView,
  godotToolsConfigView,
  sessionStartConfigView,
} from "./biz-session-cache-godot.ts";
import {
  editApprovalConfigView,
  toolLoopConfigView,
  usageAccountingConfigView,
} from "./biz-tool-edit-usage.ts";
import {
  compactionConfigView,
  firstRunConfigView,
  providerRetryConfigView,
} from "./biz-first-retry-compaction.ts";
import {
  configPersistenceConfigView,
  headlessCheckConfigView,
  sessionResumeConfigView,
} from "./biz-config-resume-headless.ts";
import {
  creditsRolloverConfigView,
  openBooksExportConfigView,
  sponsorConfigConfigView,
} from "./biz-sponsor-credits-export.ts";
import {
  godotSettingsWriteConfigView,
  promoBadgeSurfaceConfigView,
  sponsorLineRenderConfigView,
} from "./biz-settings-sponsor-promo.ts";
import {
  byokErrorConfigView,
  godotSceneWriteConfigView,
  usageCapConfigView,
} from "./biz-byok-godot-usage.ts";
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
import {
  createD1EntitlementGrantWriter,
  entitlementGrantConfigView,
  handleEntitlementGrant,
} from "./entitlement-grant.ts";
import { createD1ActiveFreeCounter } from "./active-free.ts";
import { loadRuntimeConfig, waitlistView } from "./runtime-config.ts";
import { handleWaitlistJoin } from "./waitlist-join.ts";
import { createGuestQuotaPort } from "./guest-quota.ts";
import { readBoundedJson } from "./bounded-body.ts";
import {
  alertSinkConfigView,
  createD1AlertStore,
  createWebhookAlertSink,
} from "./alerts.ts";
import { createKvPaidPauseWriter, OverCapGuard } from "./over-cap-guard.ts";
import { SessionTracker } from "./session.ts";
import { abuseParamsStatus } from "./abuse/rate-limit.ts";
import { createD1UsageLedger } from "./usage-ledger.ts";
import { createD1LedgerEvents } from "./ledger.ts";
import { sponsorPoolConfigView } from "./sponsor-pool-usage.ts";
import { createAbuseLimiterPort } from "./abuse-limiter.ts";
import {
  rateLimitConfigFromEnv,
  rateLimitConfigValid,
} from "./abuse/rate-limit.ts";
import {
  createD1PrepaidStore,
  createPrepaidAdmission,
  parsePrepaidCaps,
} from "./prepaid.ts";
import {
  createD1PrepaidTopupWriter,
  handlePrepaidTopup,
  prepaidTopupConfigView,
} from "./prepaid-topup.ts";
import {
  createProviderCapObserver,
  providerCapConfigView,
} from "./provider-cap-source.ts";

// House ads stay disabled until HAL flips this on approved
// destinations/approver (Mikey's call). Placeholder creatives are
// pending/.example and serve nothing either way; the kill switch
// overrides this flag. Query/body can never enable ads.
const HOUSE_ADS_ENABLED = false;
// Session route pins live for the isolate's life (cache stability).
const routePins = new SessionRoutePins();
const sessionTracker = new SessionTracker();
// Over-cap guard lives for the isolate (per-request idempotency memo
// and the fail-closed latch); built on first use from env.
let overCapGuard: OverCapGuard | null = null;
function overCapGuardFor(env: Env): OverCapGuard {
  if (!overCapGuard) {
    overCapGuard = new OverCapGuard({
      alerts: createD1AlertStore(env.DB),
      pause: createKvPaidPauseWriter(env.CONFIG),
      notify: createWebhookAlertSink(env.ALERT_WEBHOOK_URL),
    });
  }
  return overCapGuard;
}

export { UserBudget } from "./budget/user-budget.ts";
export { GlobalBudget } from "./budget/global-budget.ts";
export { GuestQuota } from "./guest-quota.ts";
export { AbuseLimiter } from "./abuse-limiter.ts";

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
// (empty/junk entry = off, badge + opt-in; /v1/config advertises
// promo only with a wired provider, not paused, promo_models
// surface live — the gates completions enforce), otherwise
// provider_not_configured at $0. Refresh tokens revocable via
// migration 0007.
// Entitlement (src/entitlement.ts, migration 0008): read-only
// mock/operator-comp Plus, fail-closed free, signup always 501, no
// spend authority. Grant writer (src/entitlement-grant.ts) is
// wired inert: POST /v1/entitlement/grant validates + previews
// only, writer hard-disabled, nothing stored, status stays free. Guest quota DO (src/guest-quota.ts, exact 3/day,
// pool-first, spend_authorized false) is wired into paid guest
// completions (HMAC-hashed JWT subject; absent DO/secret fails
// closed), alerts (src/alerts.ts + migration 0010 D1 state) observe
// real pool status and an unacked critical blocks paid Free/Guest,
// and ledger events (src/ledger.ts, audit-only) record every
// reserve/settle for cost-ledger reconciliation. A
// provider_over_cap settle raises a critical alert and pauses paid
// via KV pool_enabled:false + paid_enabled:false, which also stops
// Plus paid (src/over-cap-guard.ts); external alert
// delivery is ALERT_WEBHOOK_URL (public https only, unset =
// inert): over-cap via the guard, pool/cache/provider-cap
// alert transitions via the D1 store sink in routeDeps.
// Provider-cap caller/source (src/provider-cap-source.ts):
// with a configured real deepseek/fireworks provider, routes
// observe cap=min(monthly cap, usable prepaid net) vs
// month-to-date settled usage_ledger spend + live holds
// alongside pool alerts; unsupported/unconfigured observes
// nothing. Frozen/empty prepaid = cap $0 critical, visible
// and ackable instead of silent.
// Prepaid/active/config (src/prepaid.ts, src/active-free.ts,
// src/runtime-config.ts, migration 0009): prepaid manual-only
// caps ($1/day, $10/mo, auto-recharge unstoreable, frozen on
// auto/bad rows; topup writer (src/prepaid-topup.ts) is wired
// inert: POST /v1/prepaid/topup validates + previews only,
// writer hard-disabled, nothing stored. Completions admission is
// wired — paid Free/Guest spendable pool shrinks to the prepaid
// ceiling and Plus paid is bounded per request, so an empty
// prepaid table admits no paid dispatch), server-counted active
// Free denominator for /v1/usage share, KV pool/ads flags
// fail-closed (absent/garbled = off) gating paid Free/Guest and
// house ads, /v1/config waitlist descriptor + POST
// /v1/waitlist/join collecting/storing nothing (inert:
// joined always false, identity fields refused, state
// server-derived from kill-switch + runtime, both signup
// switches required for the open preview).
// Abuse rate limits (src/abuse/ + src/abuse-limiter.ts) gate
// paid Free/Guest completions through a singleton DO: HAL-SET
// ABUSE_* env, no defaults, params_unset (or absent binding/
// secret) denies paid traffic fail-closed; BYOK/promo/Plus
// exempt. Telemetry rollup/retention (src/telemetry-rollup.ts,
// migration 0006) is landed, not yet traffic-wired. Open Books daily
// aggregate (src/open-books-daily.ts) is wired inert into
// transparency as a provisional preview (published/hosting hard
// false, record null with blockers when unprovable); the static
// generator (src/open-books-generator.ts) stays plan-only.
// Hold heartbeat coordinator is production-wired: routeDeps
// injects GlobalBudget.heartbeat as holdHeartbeat (lease
// renewal every TTL/3, max lifetime 3xTTL, definitive loss
// aborts + settles ceiling).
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

/** The one provider construction both completions and
 * /v1/config read, so config can never advertise a promo (or
 * paid) route completions would refuse as unconfigured.
 * Mock XOR real adapter; both flags set = ambiguous, fail
 * closed to no provider (httpProviderFromEnv refuses, and
 * the mock must not silently win over a real config). */
function providerForEnv(env: Env) {
  return env.BUSKER_MOCK_PROVIDER === "1" &&
      env.BUSKER_REAL_PROVIDER === "1"
    ? null
    : providerFromEnv(env) ?? httpProviderFromEnv(env);
}

// One derived signer per secret value per isolate.
let cachedSigner: { secret: string; signer: TranscriptSigner | null } | null = null;
async function transcriptSignerFor(
  secret: string | undefined,
): Promise<TranscriptSigner | null> {
  const value = secret || "";
  if (cachedSigner && cachedSigner.secret === value) return cachedSigner.signer;
  let signer: TranscriptSigner | null = null;
  try {
    signer = await createTranscriptSigner(value || undefined);
  } catch {
    signer = null;
  }
  cachedSigner = { secret: value, signer };
  return signer;
}

async function routeDeps(env: Env): Promise<RouteDeps> {
  const stub = env.GLOBAL_BUDGET.get(
    env.GLOBAL_BUDGET.idFromName("global"),
  ) as unknown as BudgetPort;
  const runtime = await loadRuntimeConfig(env);
  const activeFree = createD1ActiveFreeCounter(env.DB);
  const transcriptSigner = await transcriptSignerFor(env.SESSION_JWT_SECRET);
  const alertStore = createD1AlertStore(env.DB, () => Date.now(), {
    sink: createWebhookAlertSink(env.ALERT_WEBHOOK_URL),
  });
  const prepaidStore = createD1PrepaidStore(env.DB);
  const prepaidCaps = parsePrepaidCaps(env);
  const provider = providerForEnv(env);
  // Provider-cap caller/source: only with a configured real
  // provider whose id has an alert source. Mock/unconfigured/
  // unsupported observes nothing, standing alerts untouched.
  const providerCap = provider !== null &&
      env.BUSKER_REAL_PROVIDER === "1" &&
      (env.BUSKER_PROVIDER_ID === "deepseek" ||
        env.BUSKER_PROVIDER_ID === "fireworks")
    ? createProviderCapObserver({
        alerts: alertStore,
        db: env.DB,
        prepaidStore,
        caps: prepaidCaps,
        providerId: env.BUSKER_PROVIDER_ID,
      })
    : null;
  return {
    loadKillSwitch: () => loadKillSwitchConfig(env),
    loadPool: () => loadDailyPaidPool(env),
    budget: stub,
    today: () => new Date().toISOString().slice(0, 10),
    newReservationId: () => crypto.randomUUID(),
    authenticate: (request) => authenticate(request, authDeps(env)),
    provider: providerForEnv(env),
    promo: parsePromoConfig(env.PROMO_MODELS),
    routePins: routePins,
    sessionTracker: sessionTracker,
    // KV pool flag, fail closed: absent/garbled KV = pool off.
    poolEnabled: runtime.valid && runtime.poolEnabled,
    // KV paid flag, fail closed: garbled KV = every paid route off
    // (Plus included); absent key / absent field = not paused.
    paidEnabled: runtime.valid && runtime.paidEnabled,
    loadActiveFreeUsers: () =>
      activeFree.countActiveFreeUsers(new Date().toISOString().slice(0, 10)),
    guestQuota: createGuestQuotaPort({
      namespace: env.GUEST_QUOTA,
      hmacSecret: env.SESSION_JWT_SECRET || undefined,
    }),
    // External alert sink: ALERT_WEBHOOK_URL unset/invalid =
    // inert (null sink, nothing sent); when set, pool/cache/
    // provider-cap transitions deliver after the D1 row.
    // Over-cap keeps its own notify (guard above) so it is
    // never double-sent through this store.
    alerts: alertStore,
    dailyCapUsdMicros: runtime.valid ? runtime.dailyCapUsdMicros : 0,
    overCapGuard: overCapGuardFor(env),
    // usage_ledger writer feeding transparency cache metrics.
    usageLedger: createD1UsageLedger(env.DB),
    // Abuse limiter DO port; absent binding/secret or unset
    // HAL-SET limits deny paid Free/Guest fail-closed.
    abuseLimiter: createAbuseLimiterPort({
      namespace: env.ABUSE_LIMITER,
      hmacSecret: env.SESSION_JWT_SECRET || undefined,
    }),
    // Hold heartbeat coordinator (PASS 324 production wiring):
    // the GlobalBudget DO renews this request's reservation
    // lease while its paid attempt runs; definitive loss
    // (unknown/expired/max-lifetime) aborts the attempt and
    // settles the ceiling instead of spending unreserved.
    holdHeartbeat: (reservationId) =>
      stub.heartbeat
        ? stub.heartbeat(reservationId)
        : Promise.resolve({
            ok: false, status: 404, code: "hold_unknown",
          }),
    // ledger_events reserve/settle audit writer feeding the
    // cost-ledger reconciliation + Open Books estimated split.
    ledgerEvents: createD1LedgerEvents(env.DB),
    // Prepaid admission: D1 topup rows (migration 0009) + lower-
    // only env caps. Empty table = $0 usable = no paid dispatch.
    prepaid: createPrepaidAdmission(prepaidStore, prepaidCaps),
    providerCap,
    // Server-owned agent transcript MAC, derived from the session
    // secret (domain-separated). Absent secret = per-isolate random
    // key in routes.ts: multi-turn fails closed, nothing forgeable.
    ...(transcriptSigner ? { transcriptSigner } : {}),
  };
}

// PASS 365 selective hardening (nordicnode0012@gmail.com Space
// delta 67 vs main 467ac6e, boot 75cc2758 seam bounded;
// repo-native, not verbatim): the boot seam fails closed. A
// throwing env/binding getter or missing binding in routeDeps
// previously escaped fetch as an unhandled throw; dispatch is
// wrapped so any boot-seam failure is a bounded 503
// service_unavailable (never an admission, pool stays $0),
// and the house-impression body is read bounded instead of
// request.json() buffering without a cap. Kill-switch/runtime
// KV reads are time-bounded in their loaders.
async function dispatchFetch(
  request: Request,
  env: Env,
): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, stub: true });
    }
    if (request.method === "GET" && url.pathname === "/v1/config") {
      // Live switch + today's revenue-pegged pool from KV (plan 9.5,
      // ADR-0007). Deliberately not CONFIG-paused: clients must be
      // able to read paused:true. Public aggregate only, strict
      // no-query, disabled-route patterns never exposed. Reported
      // pool is capped at the runtime daily cap; the raw snapshot
      // is separate. Garbled config: pool $0, caps_valid false,
      // signups/pool/ads off, never clamped.
      if (url.search !== "") {
        return json({ error: "invalid_request", detail: "no query" }, 400);
      }
      const [killSwitch, pool, runtime] = await Promise.all([
        loadKillSwitchConfig(env),
        loadDailyPaidPool(env),
        loadRuntimeConfig(env),
      ]);
      const paused = killSwitch.paused || !runtime.valid || runtime.paused;
      const waitlist = waitlistView({ ...runtime, paused });
      // Promo advertised only when it can actually run: valid
      // $0 allowlist AND a wired provider AND not paused AND
      // the promo_models kill surface not disabled — the same
      // gates completions enforce, from the same snapshots.
      const promo = promoConfigView(parsePromoConfig(env.PROMO_MODELS), {
        providerConfigured: providerForEnv(env) !== null,
        paused,
        disabledRoutes: [...killSwitch.disabledRoutes],
      });
      return new Response(
        JSON.stringify({
          stub: true,
          min_cli_version: env.MIN_CLI_VERSION,
          signups_enabled: killSwitch.signupsEnabled,
          signups_available: waitlist.signups_available,
          signup_disabled: !waitlist.signups_available,
          service_paused: paused,
          pool_enabled: runtime.valid && runtime.poolEnabled,
          ads_enabled:
            HOUSE_ADS_ENABLED && runtime.valid && runtime.adsEnabled,
          caps_valid: runtime.valid,
          daily_paid_pool_usd_micros: runtime.valid
            ? Math.min(pool.poolUsdMicros, runtime.dailyCapUsdMicros)
            : 0,
          snapshot_pool_usd_micros: pool.poolUsdMicros,
          yesterday_revenue_usd_micros: pool.yesterdayRevenueUsdMicros,
          paid_providers: pool.providers,
          completions_disabled: paused,
          waitlist,
          // BIZ wiring (nordicnode0010@gmail.com): the terms
          // the CLI offers from — BYOK direct/no-ads/no-pool/
          // no-cap with per-provider badge+region terms, promo
          // $0 allowlist (empty = off) with badge + opt-in,
          // Godot pack readiness with named blockers (never a
          // ship decision). Public aggregates/terms only.
          byok: byokConfigView(),
          promo,
          godot: godotConfigView(),
          // BIZ router/house/kill wiring (router31/house40/
          // kill40 selective): modes the CLI may offer, house
          // slot terms, and kill surfaces from the one live KV
          // switch. Serving disabled, pool $0 fail-closed.
          router: routerWiring({
            paused,
            poolEnabled: runtime.valid && runtime.poolEnabled,
            paidEnabled: runtime.valid && runtime.paidEnabled,
            poolUsdMicros: pool.poolUsdMicros,
            dailyCapUsdMicros: runtime.valid
              ? runtime.dailyCapUsdMicros : 0,
            promoConfigured: promo.enabled,
            disabledRoutes: [...killSwitch.disabledRoutes],
          }),
          house: houseWiring({
            adsEnabled:
              HOUSE_ADS_ENABLED && runtime.valid && runtime.adsEnabled,
            paused,
          }),
          kill: killWiring({
            valid: runtime.valid,
            paused,
            signupsEnabled: killSwitch.signupsEnabled,
            poolEnabled: runtime.valid && runtime.poolEnabled,
            paidEnabled: runtime.valid && runtime.paidEnabled,
            adsEnabled:
              HOUSE_ADS_ENABLED && runtime.valid && runtime.adsEnabled,
            disabledRoutes: [...killSwitch.disabledRoutes],
          }),
          // BIZ session/cache/Godot (session29/cache31/
          // godot31 selective): start-plan terms, cache-prefix
          // pinning, Godot tools read-only default manifest.
          session_start: sessionStartConfigView(),
          cache_prefix: cachePrefixConfigView(),
          godot_tools: godotToolsConfigView(),
          // Abuse params (HAL-SET, no defaults): names/reasons
          // only, values never echoed; anything missing or
          // garbled is params_unset and admission denies.
          abuse_params: abuseParamsStatus(
            env as unknown as Record<string, unknown>),
          // BIZ tool/edit/usage (tool34/edit30/usage35
          // selective): bounded tool loop, hash-scoped edit
          // approval, aggregate usage accounting terms.
          tool_loop: toolLoopConfigView(),
          edit_approval: editApprovalConfigView(),
          usage_accounting: usageAccountingConfigView(),
          // Sponsor -> pool -> usage terms: received-and-
          // cleared only, house never revenue, $1/day hard
          // cap, over-cap unspendable. No sponsor claimed.
          sponsor_pool: sponsorPoolConfigView(),
          // Abuse limiter terms: wired into paid Free/Guest,
          // HAL-SET limits only. params_set false = paid
          // denied abuse_params_unset until HAL sets ABUSE_*.
          abuse: {
            wired: true,
            params_set: rateLimitConfigValid(
              rateLimitConfigFromEnv(env as unknown as Record<string, string | undefined>),
            ),
            network_layer_enabled:
              env.ABUSE_NETWORK_LAYER_ENABLED === "true",
            applies_to: ["free", "guest"],
            exempt: ["byok", "promo", "plus"],
          },
          // BIZ first-run/retry/compaction (first25/
          // retry41/compaction41 selective): no-account
          // route choice, coarse same-route retry with
          // capped backoff, cache compaction thresholds.
          first_run: firstRunConfigView(),
          provider_retry: providerRetryConfigView(),
          compaction: compactionConfigView(),
          // Server compaction turn on the agent envelope: bare
          // {type:"compact"} input, server retain policy, signed
          // summary epoch. Promo $0 badge/opt-in or paid ceiling
          // and pool gates apply exactly as an ordinary turn.
          agent_compaction: agentCompactionConfigView(),
          // BIZ config/resume/headless (config36/
          // resume30/headless37 selective): persisted
          // choices only, hash-chain resume, coarse
          // Godot headless-check result terms.
          config_persistence: configPersistenceConfigView(),
          session_resume: sessionResumeConfigView(),
          godot_headless_check: headlessCheckConfigView(),
          // BIZ sponsor/credits/export (sponsor47/credits46/
          // export35 selective): flat received-only sponsor
          // config, vendor-locked credits tranches with
          // 7-day rollover, deterministic OpenBooks series
          // export. Decision only, serving disabled, pool $0.
          sponsor_config: sponsorConfigConfigView(),
          credits_rollover: creditsRolloverConfigView(),
          open_books_export: openBooksExportConfigView(),
          // BIZ settings/sponsor/promo (settings46/sponsor56/
          // promo41 selective): Godot settings write plan,
          // sponsor line render decision, promo badge surface.
          // Decision only, executes/renders nothing, pool $0.
          godot_settings_write: godotSettingsWriteConfigView(),
          sponsor_line_render: sponsorLineRenderConfigView(),
          promo_badge_surface: promoBadgeSurfaceConfigView(),
          // BIZ BYOK-error/Godot-write/usage-cap
          // (byok35/godot46/usage34 selective): coarse
          // BYOK error surface, approval-gated Godot
          // scene/script write plan with headless check
          // after, usage-cap/pool-empty message terms.
          // Decision only, executes/spends nothing.
          byok_error: byokErrorConfigView(),
          godot_scene_write: godotSceneWriteConfigView(),
          usage_cap: usageCapConfigView(),
          // Entitlement grant writer terms: mock/operator-comp
          // only, writer hard-disabled, no payment/spend.
          entitlement_grant: entitlementGrantConfigView(),
          // Prepaid topup writer terms: manual-only, writer
          // hard-disabled, no auto-recharge/payment/spend.
          prepaid_topup: prepaidTopupConfigView(),
          // External alert sink terms: wired, inert unless
          // ALERT_WEBHOOK_URL is a public https URL; the URL
          // itself is a secret and never echoed here.
          alerts: alertSinkConfigView(env.ALERT_WEBHOOK_URL),
          // Provider-cap caller/source terms: wired only with a
          // configured real deepseek/fireworks provider; cap =
          // min(monthly cap, usable prepaid net), spent =
          // month-to-date settled usage_ledger cost.
          provider_cap: providerCapConfigView(
            env,
            providerForEnv(env) !== null,
          ),
          models: [],
        }),
        {
          headers: {
            "content-type": "application/json",
            "cache-control": "no-store",
          },
        },
      );
    }
    if (url.pathname === "/v1/waitlist/join") {
      // Inert join (src/waitlist-join.ts): collects/stores
      // nothing on any path; view is server-derived, never
      // client-claimed, and the open preview needs BOTH the
      // kill-switch and runtime signup flags on.
      return handleWaitlistJoin(request, {
        loadView: async () => {
          const [killSwitch, runtime] = await Promise.all([
            loadKillSwitchConfig(env),
            loadRuntimeConfig(env),
          ]);
          const paused = killSwitch.paused || !runtime.valid
            || runtime.paused;
          return waitlistView({
            ...runtime,
            paused,
            signupsEnabled: runtime.signupsEnabled
              && killSwitch.signupsEnabled,
          });
        },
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
    if (url.pathname === "/v1/entitlement/grant") {
      // Inert grant preview (src/entitlement-grant.ts): writer
      // hard-disabled, validates + previews, stores nothing.
      return handleEntitlementGrant(request, {
        writer: createD1EntitlementGrantWriter(env.DB),
        authenticate: (req) => authenticate(req, authDeps(env)),
        loadKillSwitch: () => loadKillSwitchConfig(env),
        nowSeconds: () => Math.floor(Date.now() / 1000),
      });
    }
    if (url.pathname === "/v1/prepaid/topup") {
      // Inert topup preview (src/prepaid-topup.ts): writer
      // hard-disabled, validates + previews, stores nothing.
      return handlePrepaidTopup(request, {
        writer: createD1PrepaidTopupWriter(env.DB),
        authenticate: (req) => authenticate(req, authDeps(env)),
        loadKillSwitch: () => loadKillSwitchConfig(env),
        nowMs: () => Date.now(),
      });
    }
    if (url.pathname === "/v1/entitlement/plus/signup") {
      // Always 501: no payment/signup path exists.
      return handlePlusSignup(request, entitlementDeps(env));
    }
    if (request.method === "POST" && url.pathname === "/v1/agent/completions") {
      return handleCompletions(request, await routeDeps(env));
    }
    if (request.method === "GET" && url.pathname === "/v1/usage") {
      return handleUsage(request, await routeDeps(env));
    }
    if (
      request.method === "GET" &&
      (url.pathname === "/v1/transparency" || url.pathname === "/v1/open-books")
    ) {
      // Open Books = same public aggregates plus the inert
      // open_books_daily preview (yesterday's D1 aggregates as
      // a validated record, or null + blockers; published and
      // hosting_enabled hard false, no separate hosting).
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
      const [killSwitch, runtime] = await Promise.all([
        loadKillSwitchConfig(env),
        loadRuntimeConfig(env),
      ]);
      const handler = createAdsNextHandler({
        enabled: HOUSE_ADS_ENABLED && runtime.valid && runtime.adsEnabled,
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
      const runtime = await loadRuntimeConfig(env);
      if (!(HOUSE_ADS_ENABLED && runtime.valid && runtime.adsEnabled)) {
        return new Response(
          JSON.stringify({ counted: false, errors: ["ads_disabled"] }),
          { status: 200, headers },
        );
      }
      let body: unknown;
      try {
        body = await readBoundedJson(
          request.body, request.headers, 8_192, 2_000,
          "ads_impression_body_unavailable",
        );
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
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await dispatchFetch(request, env);
    } catch {
      return json({ error: "service_unavailable", stub: true }, 503);
    }
  },

  // Nightly pool job (cron in wrangler.toml): recognised revenue,
  // 20% holdback, one-shot credits, capped rollover, fail-closed $0.
  // PASS 370 selective (index ab583d2f handler fail-closed vs
  // main deaf605; repo-native, not verbatim): every exported
  // handler fails closed, not just fetch. A throwing binding
  // getter escaping scheduled/queue wedged the cron/consumer
  // slot; now scheduled swallows (yesterday's pool record is
  // stale-dated and reads $0) and queue ack-drops a batch it
  // cannot even read bindings for, storing nothing. Database
  // failures inside consumeAnalyticsBatch still retry per
  // message exactly as before.
  async scheduled(
    _controller: ScheduledController,
    env: Env,
  ): Promise<void> {
    try {
      await runNightlyPool(env);
    } catch {
      // Fail closed: no fresh record, stale record reads $0.
    }
  },

  // Validated analytics ingestion: aggregate counters only.
  // Malformed/prompt-bearing messages are ack-dropped; database
  // failures retry (src/analytics.ts).
  async queue(batch: MessageBatch, env: Env): Promise<void> {
    let messages: MessageBatch["messages"];
    let db: Env["DB"];
    try {
      messages = batch.messages;
      db = env.DB;
    } catch {
      return;
    }
    if (!Array.isArray(messages) || !db) return;
    await consumeAnalyticsBatch(messages, db);
  },
} satisfies ExportedHandler<Env>;
