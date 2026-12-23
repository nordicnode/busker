import type { Env } from "./env.ts";
import { loadKillSwitchConfig } from "./kill-switch.ts";

export { UserBudget } from "./budget/user-budget.ts";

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
      // Live switch from KV, flippable without a redeploy (plan 9.5).
      const killSwitch = await loadKillSwitchConfig(env);
      return json({
        stub: true,
        min_cli_version: env.MIN_CLI_VERSION,
        signups_enabled: killSwitch.signupsEnabled,
        service_paused: killSwitch.paused,
        models: [],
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
