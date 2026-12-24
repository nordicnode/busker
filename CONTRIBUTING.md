# Contributing to Busker


## Repository layout

| Path | Lane | State |
|---|---|---|
| `cli/` | CLI | Busker overlay + OpenCode fork (`cli/upstream`), see cli/README.md |
| `backend/` | BACKEND | TypeScript Worker skeleton, D1 migration, runtime kill-switch |
| `dashboard/` | DATA | stub |
| `infra/` | INFRA | stub; wrangler config lives in `backend/wrangler.toml` |
| `biz/` | BIZ | stub |
| `legal/` | LEGAL | stub |
| `site/` | GROWTH | stub |
| `docs/` | all | ARCHITECTURE.md, HANDOFF.md, DECISIONS.md |

## Hard rules

- Never spend more than we earn. Paid-model inference for Free/Guest
  users is funded only by actual revenue and credits already received,
  never by Mikey. Hard out-of-pocket cap: **$10/month total**
  (Cloudflare Workers Paid $5 + domain); nothing may be provisioned
  that can exceed it without Mikey's written approval. No
  auto-recharge, auto-scaling paid plan, or pay-as-you-go service that
  can exceed the cap.
- Fail closed: if spend or revenue data is missing or unreadable, the
  daily paid pool is $0 for that day.
- Radical transparency: users can always see today's pool, yesterday's
  revenue, our costs, and which providers serve them (`/usage`, Open
  Books).
- Never expose an OpenAI-compatible endpoint third-party tools can use.
- Never let the model generate, recommend or mention sponsors; ads render
  outside model output.
- Never send user source code, prompts or file contents to an ad network.
- Never commit secrets. Use Wrangler secrets / env vars (names below).
- Never raise a free cap without `revenue_per_user_day > cost_per_user_day`.
- The runtime kill-switch and the revenue-pegged daily paid pool must
  exist before any external user gets access. Paid models for Free
  users stay off until a sponsor or ad network has actually paid.
- Pull requests open as drafts; HAL reviews and merges them (Mikey
  delegated merging 2026-12-23, superseding plan.md). Never push to
  `main` directly.

## Local development (backend)

```sh
npm install
npm run lint
npm run typecheck
npm test
# D1 migration syntax check without Wrangler:
cat backend/migrations/*.sql | sqlite3 :memory:
# With Wrangler installed and real binding IDs filled in:
cd backend && npx wrangler dev
cd backend && npx wrangler d1 migrations apply busker --local
```

## Secrets (names only; values via `wrangler secret put`, never committed)

| Name | Purpose | State |
|---|---|---|
| `GITHUB_OAUTH_CLIENT_SECRET` | GitHub device-flow auth (client id is the `GITHUB_OAUTH_CLIENT_ID` var in wrangler.toml, empty = auth off) | not set |
| `SESSION_JWT_SECRET` | Session JWT signing | not set |
| `DEVICE_HMAC_SECRET` | HMAC key for install/machine IDs | not set |
| `DEEPSEEK_API_KEY` | Model provider | not set |
| `FIREWORKS_API_KEY` | Model provider | not set |
| `ALERT_WEBHOOK_URL` | Alert webhook (public https only, unset = inert): pool/cache/provider-cap alert transitions and the provider over-cap critical (ADR-0009 amendment); URL never echoed in /v1/config | not set |

Binding IDs in `backend/wrangler.toml` are `REPLACE_ME_*` placeholders until
the Cloudflare resources are created.

## Brand

Assets live in `.github/assets/`. The mark is a lowercase **b** built from
two shapes: a text cursor and a coin dropping in.

| Token | Hex |
|---|---|
| Ink | `#111114` |
| Coin (accent) | `#F2A93B` |
| Cream | `#FAF7F0` |

Wordmark typeface: a geometric sans (URW Gothic Demi in the current
artwork); outline the lettering before shipping print or merch.
