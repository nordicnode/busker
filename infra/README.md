# infra/ (lane INFRA)

Stub. Wrangler config currently lives in `backend/wrangler.toml`. Terraform/Pulumi only if adopted later.

## Zero-loss guardrails (ADR-0007, hard rules)

- Hard out-of-pocket cap: **$10/month total** (Cloudflare Workers Paid
  $5 + domain). Currently provisioned: **$0** — no Cloudflare
  resources, no provider keys, nothing billing.
- Nothing may be provisioned that can exceed the cap without Mikey's
  written approval.
- Never enable auto-recharge, an auto-scaling paid plan, or any
  pay-as-you-go service that can exceed the cap.
- Provider-side hard caps are the second line of defence: at every
  paid provider (DeepSeek, Fireworks, any other), use a prepaid
  balance or provider spend limit set to the current daily paid pool,
  topped up only from revenue/credits already received. Never
  auto-recharge. No paid provider key is configured before the
  revenue-pegged pool exists and a sponsor/ad network has paid.
- The in-code ceiling is the daily paid pool (KV key
  `daily-paid-pool`, default/fallback $0, reserve-based enforcement in
  `backend/src/budget/pool-budget.ts`) plus the runtime KV kill-switch
  (`{"paused":true}` stops every tier within about a minute).
