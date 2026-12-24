# Decisions (ADRs)

## ADR-0001: Local skeleton before any remote (2026-12-23)

Phase 0 B-001/B-003/B-004 start as a local-only skeleton. GitHub repo,
branch protection, and Cloudflare resources wait for Mikey (accounts,
spend, and public exposure are his calls). Binding IDs in wrangler.toml
are explicit `REPLACE_ME_*` placeholders, never fake-real values.

## ADR-0002: Signups default off

`SIGNUPS_ENABLED` defaults to `false` in every environment until the
kill-switch enforcement and abuse gating exist (plan 9.1, 9.5).

## ADR-0003: Minimal-diff OpenCode fork (plan 6.2, not started)

Recorded from the plan so the CLI lane does not re-litigate it: fork
OpenCode (MIT), keep LICENSE/attribution, Busker changes in
`cli/src/busker/*`, rebase upstream monthly. B-002 has not begun.

## ADR-0004: Kill-switch is runtime KV state, not deploy-time vars (2026-12-23)

Mikey: stopping spend must be a switch you flip instantly, not a
redeploy. The live kill-switch is the KV key `kill-switch` in the
`CONFIG` namespace (plan 6 already put config/kill-switch in KV),
read per request with the shortest KV edge cache. `{"paused":true}`
hard-stops every tier; the daily cap, signups flag, and disabled
routes live in the same object. wrangler.toml `[vars]` are bootstrap
defaults until the key is seeded. Garbled KV or a KV read error fails
closed. KV propagation is about a minute; if that ever proves too
slow at scale, move the switch into the Global Durable Object behind
admin auth, keeping KV as the bootstrap.

**Amendment (2026-12-23): BYOK is exempt from the pause.** BYOK goes
CLI -> provider with the user's own key and costs Busker $0, so the
pause no longer locks a BYOK-tier account out of Busker. While paused,
a BYOK-tier account can still sign in (device flow start/poll and
refresh), authenticate, read `/v1/usage`, and get its `byok_direct`
answers (`mode:"byok"` 200; `mode:"paid"` 409 `byok_direct`, before
any pool, reservation, guest quota or provider work). Everything else
is unchanged: the pause still refuses every pool- or provider-spending
path (paid, promo, Plus) for every tier, BYOK included; Free, Guest
and Plus sessions, new signups and non-BYOK device-flow polls still get
`kill_switch_paused`; banned is never admitted; a kill-switch dep that
throws is `auth_unavailable` for everyone. The tier is read from the
signed JWT (or the stored user row in device poll), never from the
request body. "`{"paused":true}` hard-stops every tier" above now reads
"hard-stops every tier's spend".

## ADR-0005: Caching is a first-class cost discipline (2026-12-23)

Mikey: DeepSeek Harness and OpenChamber have really great caching;
Busker must have equally great caching. The prompt is an append-only
log with a byte-stable, session-frozen head (system, tools, project
instructions), volatile content only at the tail, compaction as a
rare cache-aware epoch change, one pinned provider route per session,
and a backend that forwards prompts unmutated. B-018 gates raised:
scripted 20-turn session >= 90% cumulative hit rate including the
cold turn and >= 95% on turns 5-20; the plan's 85% becomes the alert
floor. Full rules and measurement: docs/CACHING.md.

## ADR-0006: HAL merges pull requests (2026-12-23)

Mikey: the plan said he should be responsible for merging PRs, but
he would rather leave that in HAL's hands. Supersedes plan.md's
"draft PRs, Mikey merges" rule. PRs still open as drafts and never
push `main` directly; HAL reviews, checks CI is green, merges, and
reports what landed. Spending, signups, deletions, new computer
access, and outreach still need Mikey separately.

## ADR-0007: Zero-loss funding model (2026-12-23)

Mikey: Busker must never lose money. The plan's $300-500 beta
inference budget and $15/day global spend limit are cancelled.
Out-of-pocket cap is $10/month total (Workers Paid $5 + domain);
nothing may be provisioned that can exceed it without Mikey's
written approval, and no auto-recharge/auto-scaling/pay-as-you-go
service may be enabled.

Launch is zero-cost: BYOK direct from CLI to the user's provider
(uncapped by us), $0 promo models only (visible logging/training
badge + opt-in), house ads only. Paid Free/Guest inference is funded
solely by a revenue-pegged daily pool:
`daily_paid_pool = yesterday's confirmed revenue + unspent credits
allotted today + rollover (<= 7 days) - fixed infra/day`, never
negative, no debt carry-forward, split across active Free users.
Sponsor-first: the pool stays $0 until a direct sponsor or ad network
has actually paid. Fail closed: missing/unreadable revenue, credits,
or pool record means $0 that day; empty pool falls back to promo
models or BYOK with a clear message, never a bare hard stop.

Implementation: `backend/src/pool.ts` (computation + KV read, key
`daily-paid-pool`, written nightly from `revenue_ledger`/`credits`,
migration 0002), reserve-based enforcement in
`backend/src/budget/pool-budget.ts` + `GlobalBudget` Durable Object
(see ADR-0008: zero overshoot), runtime KV
kill-switch kept for the emergency pause. Radical transparency:
`/usage` and a public Open Books page (docs/TRANSPARENCY.md). LLC
formation is deferred until revenue covers it. Provider-side prepaid
balances/spend limits at the current pool, never auto-recharge
(infra/README.md).

## ADR-0008: Close the remaining loss paths in the paid pool (2026-12-23)

Review of ADR-0007 found three ways the pool could still cost Mikey money:

1. **Overshoot.** `reserve()` admitted a request whenever spend was below
   the pool, then reserved its full max cost, so one request could push
   spend past the pool. Now a request is admitted only if
   `spent + reserved + maxCost <= pool`. Spend can never exceed the pool.
2. **Lumpy revenue.** "Yesterday's revenue" treated a prepaid month-long
   sponsorship as one day's income, so it was spent within about a week
   (7-day rollover) and a later refund would be real cash out. Revenue is
   now *recognised*: each payment is spread evenly over the period it
   covers (`period_start`/`period_end`, migration 0003), never before the
   money arrived, net of `refunded_usd_micros`
   (`recognisedRevenueUsdMicros` in `pool.ts`). The nightly job must feed
   recognised revenue, not received revenue, into the pool.
3. **Clawbacks.** Refunds, chargebacks and ad-network clawbacks can land
   after the money is spent. A default 20% revenue holdback
   (`DEFAULT_REVENUE_HOLDBACK_BPS = 2000`) is kept out of the pool. Credits
   are not held back. An invalid holdback fails closed to 100%.

Also: `GlobalBudget` gains a `release()` RPC, and reservations not settled
or released within 10 minutes (`RESERVATION_TTL_MS`) are charged at their
full max cost and dropped, so a crashed Worker can't leak pool or make a
request look free.

## ADR-0009: Unknown paid cost settles the full reservation (2026-12-23)

PASS255 settled a paid Free/Guest request at $0 when the provider
returned a junk/unparseable result or threw. But by then the request
had reached the provider and may have been billed, so a $0 settle
released pool money that might already be spent. That is fail-open
for money and breaks ADR-0007 ("never spend more than earned; fail
closed").

Policy (backend/src/routes.ts paid dispatch):

- **Pre-dispatch** (validation, kill-switch, pool $0/disabled, alert
  gate, no provider configured, guest refusal, or a provider adapter
  throwing `ProviderNotDispatchedError` because it provably sent
  nothing): settle/release at **$0**, `cost_source=not_dispatched`.
- **Post-dispatch, cost unknown** (junk or unparseable result, any
  throw, timeout, network error or abort after `complete()` was
  called): settle the **full reservation**,
  `cost_source=reserved_unknown`. The response shows only our
  reservation figure, never the junk numbers.
- **Provider-reported cost above the reservation:** the completion is
  refused (PASS278) and the **full reservation** is settled,
  `cost_source=provider_over_cap`. The excess beyond the reservation
  is outside the pool and must be capped by the provider's prepaid
  limit (infra/README.md).
- **Valid result:** settle the actual cost (never above the
  reservation), `cost_source=provider_reported`. This includes a
  model mismatch (#91), which is refused but charged its real cost.

The worst-case settles are tracked separately:
- `PoolBudget` state keeps `estimatedSpentUsdMicros` and
  `estimatedSettles`.
- Ledger settle events carry `reason="cost_source:<source>"`;
  validation requires estimated settles to equal the ceiling.
- `reconcileLedger` reports `paidEstimatedMicros`.

Alerts see worst-case spend as used. Open Books' paid-inference
totals include it, which is the conservative direction. Since
Open Books format v2 (2026-12-23, docs/TRANSPARENCY.md) it is also
published as its own estimated line; totals are unchanged.
This mirrors ADR-0008's leaked-reservation rule: a request that might
have run is never treated as free.

**Amendment (2026-12-23): over-cap spend is a critical alert that
pauses paid models.** A `provider_over_cap` settle means real spend
above the reservation, outside the pool, so it is an incident, not
routine (`backend/src/over-cap-guard.ts`, called from the over-cap
branch in routes.ts whether or not the settle landed):

- **Auto-pause, every paid tier (Plus included):** the KV kill-switch
  value gets `pool_enabled:false` and `paid_enabled:false` plus
  `paid_pause_reason` = `provider_over_cap request_id=<reservation id>
  overage_usd_micros=<n> at=<iso>`: ids and money only, never user
  content. `paused` is NOT set, so BYOK (`byok_direct`) and the $0
  promo route keep working for every tier.
  - `paid_enabled` (optional, Mikey-approved 2026-12-23): `false`
    stops every paid provider route regardless of tier, Free, Guest
    **and Plus**, with `503 paid_paused` before any reservation or
    provider call. Absent = not separately paused (pre-flag KV stays
    valid). Any non-boolean fails the whole KV value closed in both
    parsers (kill-switch.ts and runtime-config.ts), i.e. the global
    pause. index.ts passes `runtime.valid && runtime.paidEnabled` to
    routes.ts, so a garbled value is paid-off too.
  - `paid_pause_reason`: printable ASCII, 1..256 chars; junk fails
    the whole value closed in both parsers.
  - A garbled KV value is already closed and is left untouched; both
    flags already off is a no-op (first reason kept); pool off but
    paid on (e.g. an operator turned the pool off while Plus is live)
    writes `paid_enabled:false` too. An **absent** key (bootstrap)
    cannot be paused without seeding a value that would drop the
    bootstrap vars, so the writer refuses and the isolate latches
    paid closed (the critical alert still blocks Free/Guest
    everywhere).
- **Critical alert:** source `provider` (the legacy source no
  observer reconciles, already allowed by migration 0011, so no new
  migration), kind `provider_over_cap`, scope per request, payload
  with request id, reserved, provider-reported, overage and the pause
  outcome. An unacked critical already blocks the paid gate in every
  isolate at once (KV takes about a minute). Delivered to
  `ALERT_WEBHOOK_URL` when set (https only).
- **Idempotent per request:** an in-isolate memo, an
  `ON CONFLICT DO NOTHING` alert insert (a replay never clears an
  ack; the webhook fires only for a new row), and no KV write when
  the pool is already off (the first reason is kept).
- **Fail closed:** if the pause write or the alert write fails, or a
  port is missing, the isolate latches paid closed for every tier,
  Plus included (`503 paid_paused_over_cap`), and the alert records
  `paid_pause=write_failed`.
- **Manual resume only:** nothing automatic un-pauses. An operator
  writes `paid_enabled:true` (or removes it) and `pool_enabled:true`,
  and removes `paid_pause_reason`, in KV; Plus resumes on that write.
  Free/Guest additionally need the alert acked (hal|mikey + reason),
  as before.
- **Known window:** the unacked critical blocks Free/Guest in every
  isolate at once, but Plus is stopped by the KV flag, which takes
  up to about a minute to reach other isolates (KV propagation,
  30 s edge cache). Plus is comp-only at launch, so this window is
  accepted; the in-isolate latch covers failed writes.

## ADR-0010: Auto-updating free + stealth model catalog, BYOK only (2026-12-23)

Mikey asked for the free (and "stealth") models on OpenRouter and
NVIDIA NIM to show up in Busker automatically and stay current, and
explicitly authorized plan/docs updates for it (overrides the docs
freeze for this feature only).

**Funding stays zero (ADR-0007).** These are the user's own
OpenRouter / NVIDIA keys, called direct from their machine like any
BYOK provider. Busker never holds a provider key for them, never
pools or proxies the calls, and exposes no OpenAI-compatible
endpoint (plan 0.3). The catalog is a list of model ids, nothing more.

**Build (CI, nightly + manual).** `.github/workflows/free-models.yml`
runs `cli/scripts/build-free-models.mjs`:
- OpenRouter `GET /api/v1/models` (public): keep models whose every
  pricing field (prompt, completion, request, image, overrides, ...)
  is 0 or absent, that list `tools` in `supported_parameters`, and
  that output text only. Expired `expiration_date` is dropped, a
  future one is flagged `leaving-soon`. Stealth = id under
  `openrouter/` (not the `openrouter/free` / `openrouter/auto`
  routers) or a description saying stealth/cloaked. `~` rolling
  aliases are kept and flagged `alias`.
- NVIDIA `GET /v1/models` (public, no pricing, mixes chat with
  embedding/safety/vision models): keep ids models.dev lists as
  text-output tool-calling models, or that NVIDIA's own listing
  declares `supports_tools` with a context window. Other new ids get
  a 1-token tool-call probe only if the optional `NVIDIA_API_KEY`
  repo secret exists; otherwise they are listed as `unverified` and
  excluded. The job succeeds without the secret.
- `cli/catalog/denylist.json` is applied last (each entry with a reason).
- Drop protection: if a provider's fetch fails, or its count falls by
  more than half against the previous file, that provider keeps its
  previous entries (minus anything expired).
- Output is sorted with no wall-clock fields, so an unchanged night
  produces a byte-identical file and nothing is committed.

**Publish: the `catalog` branch.** The workflow commits
`free-models.json` to a `catalog` branch (never `main`) only when it
changed, using the built-in `GITHUB_TOKEN`; no new secret, service or
spend. Chosen over GitHub Pages (Pages on a private repo needs a
paid plan) and over a Worker route (it would need a Cloudflare token
as a repo secret, a deploy, and would put Busker's Worker in the path
of a client feature for no gain). The CLI reads
`https://raw.githubusercontent.com/nordicnode/busker/catalog/free-models.json`.
**While the repo is private that URL returns 404**, so clients use
their cache and then the snapshot bundled in the CLI
(`cli/src/busker/free-models.snapshot.json`) until the repo is
public, or `BUSKER_FREE_MODELS_URL` points at another https host.
Refresh the snapshot at release time with the same script.

**CLI.** `cli/src/busker/free-models.mjs` keeps the catalog in the
user's cache dir for 6 hours (refreshed with a 2.5 s timeout only when
the user has an OpenRouter or NVIDIA key), falling back to the last
good cache, then the bundled snapshot. The remote file is untrusted:
only `openrouter-free` and `nvidia-free` are read, base URLs and key
env names are pinned in code, ids/names/numbers are validated. The
two providers are injected through the overlay's fork config
(`buskerConfigContent`, OpenCode v1 provider shape with
`@ai-sdk/openai-compatible`), capped at 30 models each, with picker
labels `Free` / `Stealth` / `Leaving soon (date)`; no upstream core
patch. If the free-provider config ever fails the fork config gate,
the plain BYOK config is injected without it.
`cli/src/busker/free-models-fetch.mjs` (installed by fork-entry.mjs
before upstream loads) handles, for catalog models only: a 404/410
retries with the next free model on the same provider (at most twice,
user told, swap remembered for the session) and marks the catalog for
refresh; the first stealth use prints a one-time warning that prompts
may be logged and used for training; `busker config block-stealth on`
or `BUSKER_BLOCK_STEALTH=1` hides stealth models and refuses them
locally. `BUSKER_FREE_MODELS=0` turns the feature off.

**Egress.** `integrate.api.nvidia.com` joins the BYOK hosts
(explicit-only, exact host). The catalog file is the one
non-configured destination: `raw.githubusercontent.com` under
`/nordicnode/busker/catalog/` only, GET, no query, no credentials, no
user data. models.dev stays denied for the CLI (only CI reads it).

**Caveats, said plainly in user docs.** Free models can disappear or
change without notice; providers apply per-minute and daily request
limits (OpenRouter documents them per account); stealth models may
log prompts for training; NVIDIA's hosted free API is meant for
prototyping and evaluation, so check NVIDIA's terms before relying
on it.
