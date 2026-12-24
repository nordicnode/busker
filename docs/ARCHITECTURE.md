# Architecture

Source of truth: `../../plan.md` sections 6, 7, 9.5. This file is a
skeleton summary; where it disagrees with the plan, the plan wins.

## Shape (plan 6)

```
busker CLI (OpenCode fork, B-002, not done)
  | HTTPS, session JWT
Cloudflare Worker (backend/, TypeScript)
  |- auth/JWT verify        GitHub device flow + 15-min HS256 session JWT
                            (backend/src/auth/index.ts; fails closed until
                            GITHUB_OAUTH_CLIENT_ID + SESSION_JWT_SECRET set)
  |- kill-switch check      stub: backend/src/kill-switch.ts (config only)
  |- per-user budget        stub: UserBudget Durable Object shell
  |- model routing/proxy    stub: not implemented, no provider calls
  |- ad broker              stub: not implemented
  '- usage ledger           schema only (D1 migrations 0001/0002)
  |- daily paid pool        KV read + reserve logic; nightly cron job built
D1 (users, devices, usage_ledger, ad_events, campaigns, daily_rollup)
KV (config, kill-switch flags) - binding declared, no real namespace yet
Durable Objects (per-user live budget) - class shell only
Queues (async analytics) - validated aggregate-counter consumer built
```

## Endpoints (plan 6.4)

Wired: `/health`, `/v1/config`, `/v1/transparency`, house ads
(disabled), nightly pool cron, analytics queue consumer,
`POST /v1/auth/device/start|poll`, `POST /v1/auth/refresh`, and
`POST /v1/agent/completions` + `GET /v1/usage` behind session-JWT
auth middleware (kill-switch paused stops auth too, except a
BYOK-tier account, ADR-0004 amendment;
signups_enabled=false blocks new users; GitHub account must be
>= 30 days old). No provider route yet and refresh JWTs are
stateless (no revocation store), so nothing here may be exposed to
external users.

Sponsored completions (promo, paid) run a server-owned agent (plan
6.5 amendment): the Worker supplies the system prompt, the versioned
tool manifest and the model (`backend/src/agent/`); the client sends
a turn envelope (user message or tool results) plus the transcript
the server signed last turn (`history_mac`, HMAC bound to account,
session and manifest; nothing stored). Client-written
system/messages/tools/model/sampling are refused 400. BYOK keeps its
`byok_direct` shape. The CLI calls this endpoint as `busker agent`
(`cli/src/busker/server-agent.mjs`): explicit `--mode promo
--promo-opt-in` (badge shown) or `--mode paid
--max-cost-usd-micros <n>`, optional project-file `--attach`, and
`--tool-results <file.json>` to answer server-issued tool calls by
id. The signed transcript persists privately (0600) in the user's
state dir keyed by session (default: opaque project-path hash) and
only advances after a response that validates against the turn
sent. Server-issued tool calls execute locally in the overlay
(`cli/src/busker/agent-tools.mjs`, mirroring the fork's core tool
shapes): `--execute-tools` runs read-only calls (read/glob/grep/
todowrite) inside the project directory and continues the loop,
write/edit/patch/shell additionally need `--approve-tools` for that
invocation (a batch containing an unapproved call runs nothing),
and `--execute-pending` resumes a saved transcript's pending
calls. Paths are confined to the project (escapes, symlink exits,
`.git` and credential files refused), shell runs with a scrubbed
environment and bounded timeout/output, and executed results are
cached privately against the transcript MAC so a failed
results-send re-sends instead of re-executing. Without
`--execute-tools`, pending calls are printed for manual
`--tool-results` answering as before. A long transcript compacts
server-side: `busker agent --compact` (same promo opt-in / paid
ceiling and pool gates as any turn) sends the bare
`{type:"compact"}` input; eligibility (120 items or 700k chars,
no pending tool calls, proven gain) is settled at envelope parse
before any reserve, the provider prompt reuses the exact
system/tools/history prefix with only a fixed final summarise
instruction appended, and the reply replaces the transcript
(`history_replace`, never an append) with a signed summary epoch
retaining the most recent exchanges verbatim (tool ids re-issued
under the epoch). Junk/oversized/no-gain summaries refuse whole
and settle the real cost like an invalid tool call.

## Free model catalog (plan 6.3 item 10, ADR-0010)

BYOK only, no backend in the path:

```
GitHub Action (nightly + manual)                     user's machine
  cli/scripts/build-free-models.mjs                   busker CLI wrapper
   OpenRouter /api/v1/models  --+                       | cached 6 h in ~/.cache/busker
   NVIDIA /v1/models          --+-> free-models.json -> | (else last cache, else bundled
   models.dev (metadata)      --+   on `catalog` branch |  snapshot), injected as
   denylist, drop guard            (commit on change)   |  openrouter-free / nvidia-free
                                                        v
                                     fork -> openrouter.ai / integrate.api.nvidia.com
                                     (user's own key, direct; fetch shim handles
                                      404/410 fallback + stealth warning/block)
```

The Worker is not involved and Busker pays for no inference
(ADR-0007). The catalog host is the only non-configured CLI egress:
`raw.githubusercontent.com/nordicnode/busker/catalog/` (GET, no user
data). While the repo is private that URL 404s and clients use the
bundled snapshot. Code: `cli/src/busker/free-models.mjs` (catalog,
cache, config), `free-models-fetch.mjs` (fallback/stealth shim),
`free-models-cli.mjs` (wrapper preflight).

## Data (plan 7)

`backend/migrations/0001_init.sql` creates the section 7.1 tables verbatim.
Prompts/completions are never stored server-side (plan 7.3).

## Kill-switch and daily paid pool (plan 9.5, ADR-0007)

Busker never loses money: the old $15/day spend limit and $300-500
beta inference budget are cancelled; out-of-pocket cap is $10/month.
Paid Free/Guest inference is bounded by a revenue-pegged daily pool
(`backend/src/pool.ts`): yesterday's confirmed revenue + unspent
credits allotted today + rollover (<= 7 days) - fixed infra/day,
never negative, $0 until a sponsor/ad network has actually paid, and
$0 whenever revenue/credit/pool data is missing, garbled, or stale
(fail closed). A nightly cron job (backend/src/nightly.ts) computes it from
`revenue_ledger`/`credits` (migration 0002) and writes KV key
`daily-paid-pool`; the request path only reads it. Enforcement is
reserve-based (`backend/src/budget/pool-budget.ts`, `GlobalBudget`
Durable Object): reserve max cost before routing, settle actual
after, so concurrency overshoot is at most one request's max cost.
Empty pool = Free/Guest fall back to $0 promo models (badge + opt-in)
or BYOK with a clear message. BYOK goes CLI-direct and never touches
the pool. A signed-in BYOK-tier account is a valid session (it can
read `/v1/usage` and use $0 promo); a paid completion request from it
gets `409 byok_direct` (go direct with your own key) before any pool,
reservation or provider work, and Busker refuses (400
`byok_key_not_accepted`) any request carrying a provider key in a
header or body field. The kill-switch pause does not lock out a
BYOK-tier account (sign-in, `/v1/usage`, `byok_direct` keep working,
ADR-0004 amendment 2026-12-23); it still stops every spending path.

The emergency kill-switch is still runtime state in KV (binding
`CONFIG`, key `kill-switch`), read per request, flippable with no
redeploy: `wrangler kv key put --binding CONFIG kill-switch
'{"paused":true}' --env prod` (KV propagates in about a minute).
Fields: `paused` (hard stop, every tier), `signups_enabled` (defaults
false), `model_routes_disabled`. wrangler.toml `[vars]` are bootstrap
defaults only; garbled KV or a read error fails closed (paused).
Alerts are D1-backed (migration 0010/0011): pool/cache/provider-cap observes (provider-cap caller/source: with a configured real deepseek/fireworks provider, cap = min(monthly cap, usable prepaid net) vs month-to-date settled usage_ledger spend + live holds, observed alongside pool alerts; unsupported/unconfigured observes nothing, frozen/empty prepaid = cap $0 critical), an unacked critical blocks paid Free/Guest, and external delivery is the ALERT_WEBHOOK_URL sink (public https only, unset = inert, transition-only, allowlisted payload). Transparency: `/v1/config`, `/v1/usage`
and `/v1/transparency` (public aggregates) expose today's pool and
yesterday's revenue; see docs/TRANSPARENCY.md.

## Prompt caching (B-018)

Cache-hit rate is the #1 cost lever (plan 5.1). Prompt construction
rules, route pinning, measurement, and the raised acceptance gates
(>= 90% cumulative, >= 95% turns 5-20 on a scripted session) live in
docs/CACHING.md; helpers in backend/src/cache.ts. The Worker must
forward prompts unmutated or it becomes the cache breaker.
