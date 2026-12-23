# Architecture

Source of truth: `../../plan.md` sections 6, 7, 9.5. This file is a
skeleton summary; where it disagrees with the plan, the plan wins.

## Shape (plan 6)

```
busker CLI (OpenCode fork, B-002, not done)
  | HTTPS, session JWT
Cloudflare Worker (backend/, TypeScript)
  |- auth/JWT verify        stub: not implemented
  |- kill-switch check      stub: backend/src/kill-switch.ts (config only)
  |- per-user budget        stub: UserBudget Durable Object shell
  |- model routing/proxy    stub: not implemented, no provider calls
  |- ad broker              stub: not implemented
  '- usage ledger           schema only (D1 migration 0001)
D1 (users, devices, usage_ledger, ad_events, campaigns, daily_rollup)
KV (config, kill-switch flags) - binding declared, no real namespace yet
Durable Objects (per-user live budget) - class shell only
Queues (async analytics) - binding declared, no consumer logic yet
```

## Endpoints (plan 6.4)

Only `GET /health` and `GET /v1/config` respond, and both are stubs.
Everything else returns `501 not_implemented`. No auth exists yet, so
nothing here may be exposed to external users.

## Data (plan 7)

`backend/migrations/0001_init.sql` creates the section 7.1 tables verbatim.
Prompts/completions are never stored server-side (plan 7.3).

## Kill-switches (plan 9.5, must exist before beta)

The live switch is runtime state in KV (binding `CONFIG`, key
`kill-switch`), read per request, so stopping spend never needs a
redeploy: `wrangler kv key put --binding CONFIG kill-switch
'{"paused":true}' --env prod` (KV propagates in about a minute).
Fields: `paused` (hard stop, every tier), `global_daily_spend_limit_usd`
(beta $15/day), `signups_enabled` (defaults false),
`model_routes_disabled`. The wrangler.toml `[vars]` of the same names
are bootstrap defaults only, used until the KV key is seeded; a garbled
KV value or a KV read error fails closed (paused, $0). Enforcement in
the request pipeline and 50/80/100% alerts are NOT built yet; seed the
KV key before beta so vars stop mattering.

## Prompt caching (B-018)

Cache-hit rate is the #1 cost lever (plan 5.1). Prompt construction
rules, route pinning, measurement, and the raised acceptance gates
(>= 90% cumulative, >= 95% turns 5-20 on a scripted session) live in
docs/CACHING.md; helpers in backend/src/cache.ts. The Worker must
forward prompts unmutated or it becomes the cache breaker.
