# Busker

Free, ad-funded AI coding CLI. A busker plays for free and is paid by the
crowd; Busker is a free coding agent paid for by sponsors.

**Status: Phase 0 skeleton (B-001/B-003/B-004, local only).** Nothing here
serves users yet. Stubs are labelled `stub` in code and docs. The plan of
record is `../plan.md` (outside this repo skeleton for now).

## Layout (plan section 6.1)

| Path | Lane | State |
|---|---|---|
| `cli/` | CLI | stub README only; OpenCode fork is B-002, not done |
| `backend/` | BACKEND | TypeScript Worker skeleton, D1 migration, kill-switch stub |
| `dashboard/` | DATA | stub README only |
| `infra/` | INFRA | stub README; wrangler config lives in `backend/wrangler.toml` |
| `biz/` | BIZ | stub README only |
| `legal/` | LEGAL | stub README only |
| `site/` | GROWTH | stub README only |
| `docs/` | all | ARCHITECTURE.md, HANDOFF.md, DECISIONS.md |

## Hard rules (plan section 0)

- Never expose an OpenAI-compatible endpoint third-party tools can use.
- Never let the model generate, recommend or mention sponsors; ads render
  outside model output.
- Never send user source code, prompts or file contents to an ad network.
- Never commit secrets. Use Wrangler secrets / env vars (names below).
- Never raise a free cap without `revenue_per_user_day > cost_per_user_day`.
- The global daily spend kill-switch (plan 9.5) must exist before any
  external user gets access.
- Pull requests open as drafts; Mikey merges. Never push to `main` directly.

## Local development (backend)

```sh
npm install
npm run lint
npm run typecheck
npm test
# D1 migration syntax check without Wrangler:
sqlite3 :memory: < backend/migrations/0001_init.sql
# With Wrangler installed and real binding IDs filled in (B-004):
cd backend && npx wrangler dev
cd backend && npx wrangler d1 migrations apply busker --local
```

## Secrets (names only; values via `wrangler secret put`, never committed)

| Name | Purpose | State |
|---|---|---|
| `GITHUB_OAUTH_CLIENT_SECRET` | GitHub device-flow auth (B-0xx, not built) | not set |
| `SESSION_JWT_SECRET` | Session JWT signing | not set |
| `DEVICE_HMAC_SECRET` | HMAC key for install/machine IDs | not set |
| `DEEPSEEK_API_KEY` | Model provider | not set |
| `FIREWORKS_API_KEY` | Model provider | not set |
| `ALERT_WEBHOOK_URL` | Kill-switch alerts (50/80/100%) | not set |

Binding IDs in `backend/wrangler.toml` are `REPLACE_ME_*` placeholders until
the Cloudflare resources are created (needs Mikey's account; not done).
