import type { Env } from "./env.ts";
import { loadKillSwitchConfig } from "./kill-switch.ts";
import { loadDailyPaidPool } from "./pool.ts";

export { UserBudget } from "./budget/user-budget.ts";
export { GlobalBudget } from "./budget/global-budget.ts";

// Phase 0 stub Worker. Only /health and /v1/config respond; no auth, no
// provider calls, no budget enforcement. Do not expose to external users.
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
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
    if (request.method === "GET" && url.pathname === "/v1/usage") {
      // Transparency stub (docs/TRANSPARENCY.md). No auth exists yet, so
      // per-user fields are null rather than faked; the public pool
      // figures are real reads from KV ($0 until revenue exists).
      const pool = await loadDailyPaidPool(env);
      return json({
        stub: true,
        daily_paid_pool_usd_micros: pool.poolUsdMicros,
        yesterday_revenue_usd_micros: pool.yesterdayRevenueUsdMicros,
        paid_providers: pool.providers,
        your_share_usd_micros: null,
        model: null,
        provider: null,
        last_request_cost_usd_micros: null,
      });
    }
    return json({ error: "not_implemented", stub: true }, 501);
  },

  // Stub queue consumer: acknowledges without processing. Analytics
  // ingestion (plan 7.4) is not implemented.
  async queue(batch: MessageBatch): Promise<void> {
    for (const message of batch.messages) message.ack();
  },
} satisfies ExportedHandler<Env>;
