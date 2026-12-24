# plan.md — Busker: Free, Ad-Funded AI Coding CLI

> Product name: **Busker** — a busker plays for free and is paid by the crowd; Busker is a free coding agent paid for by sponsors.
> Owner: Mikey Bailey (GitHub: nordicnode), Chico, California
> Version: 1.4 — 2026-12-23 (adds the auto-updating free + stealth model catalog for OpenRouter and NVIDIA NIM, user keys only, ADR-0010; 1.3: zero-loss ADR-0007, flat community sponsorship, Godot tooling at launch, docs freeze, data opt-in to labs never sponsors; overrides earlier versions wherever they conflict)
> Audience: an autonomous agent team. Read Sections 0–2 fully before picking up any task. Every task in Section 13 has an ID, an owner lane, dependencies and acceptance criteria.

---

## 0. How agents should use this document

1. **Two tracks run in parallel:**
   - **Track B (Build):** ship the CLI, the backend proxy, metering, abuse control, and ad delivery.
   - **Track M (Market/Model):** flesh out the business model: validate ad rates, recruit sponsors, refine financial model, legal setup.
2. **Lanes** (assign one agent per lane): `CLI`, `BACKEND`, `ADS`, `ABUSE`, `INFRA`, `DATA`, `BIZ`, `LEGAL`, `GROWTH`. A lane owns its directory/files (Section 6.1) and its tasks (Section 13). Do not edit another lane's files without leaving a note in `docs/HANDOFF.md`.
3. **Hard rules (never violate):**
   - Never expose an OpenAI-compatible endpoint that third-party tools can use. Tokens are bound to our client.
   - Never let the model generate, recommend or mention sponsors. Ads render **outside** model output.
   - Never send user source code, prompts or file contents to an ad network. Ads use coarse context tags only (Section 8.4).
   - Never commit secrets. Use Wrangler secrets / env vars.
   - Never raise a user's free cap without a passing check of `revenue_per_user_day > cost_per_user_day` from the dashboard (Section 10).
   - **Never spend more than we earn.** Paid-model inference for Free/Guest users is funded only by actual revenue and credits already received, never by Mikey. Hard out-of-pocket cap: **$10/month total** (Cloudflare Workers Paid $5 + domain); nothing may be provisioned that can exceed it without Mikey's written approval. Never enable auto-recharge, auto-scaling paid plans, or pay-as-you-go services that can exceed the cap. The $300–500 beta inference budget and $15/day global spend limit in v1.0 are **cancelled**.
   - **Fail closed.** If spend or revenue data is missing or unreadable, the daily paid pool is $0 for that day.
   - **Radical transparency.** Users can always see why their budget is what it is: today's pool, yesterday's revenue, our costs, and which providers serve them (`/usage`, public Open Books page).
   - The runtime kill-switch and revenue-pegged daily paid pool (Section 9.5) must exist before any external user gets access. Paid models for Free users stay off until a direct sponsor or ad network has actually paid (money received, not just signed).
   - Pull requests open as drafts; HAL reviews and merges (Mikey delegated merging 2026-12-23, ADR-0006, confirmed 2026-12-23). Never push to `main` directly.
   - **Docs/ADR freeze:** no new docs or ADRs except launch-blocking ones. Code outranks paperwork until a usable BYOK CLI + Godot pack is in Godot devs' hands; the riskiest unknown is whether people use it. (Exception authorized by Mikey 2026-12-23: the free model catalog, ADR-0010.)
4. **Unknowns are flagged `⚠ UNVERIFIED`.** Treat those numbers as hypotheses to test, not facts.
5. **Definition of done** for any task: code merged behind a passing CI, docs updated, acceptance criteria demonstrably met (test, log, or screenshot noted in the PR).

---

## 1. Executive summary

We build a free AI coding agent for the terminal. Users get strong, cheap open-weight models (DeepSeek V4.1 Flash class) at no cost, capped per day. Revenue comes from clearly labeled, privacy-respecting ads shown in the terminal, direct sponsorships from developer-tool companies, affiliate referrals, and a small paid tier that lifts the cap and removes ads.

**Why it can work:** Freebuff (Codebuff team, YC, $15M raised) proved the model: ~53K daily users, $591K revenue in November 2026, 92% from ads ≈ **$0.34 ad revenue per daily user per day**.

**Why it can fail:** A median coding-agent user burns ~8.6M tokens/day ≈ **$0.11–0.22/day** even on the cheapest strong models. Network-only ads earn **$0.01–0.06/day**. Costs scale linearly with users, so growth does not fix a bad margin. Only two levers matter: **tokens given away per user** and **revenue per user**.

**Our wedge (do not compete head-on with Freebuff):**
1. **Privacy-first:** contextual-only ads from coarse tags; no code, prompts or repo metadata ever sent to ad partners; no selling of coding sessions (freecode.sh does; Freebuff sends conversation context to its ad provider).
2. **Niche-first:** launch for **game developers (Godot/GDScript first)**, where Mikey has deep expertise (OSDF, Urist), then expand. Niche audiences are reachable through specific communities and suit flat community sponsorship (4.4).

**Phase-1 targets (first 90 days):** private beta of 100–300 devs → public launch; measure real tokens/user, sponsor revenue and retention; reach break-even per user before scaling caps. Inference budget: **$0 from Mikey** — zero-loss model (ADR-0007); paid Free inference is funded only by revenue/credits already received, out-of-pocket cap $10/month total.

---

## 2. Market and competitors

| Product | Free models | Limits | Monetization | Known numbers |
|---|---|---|---|---|
| **Freebuff** (freebuff.com) | DeepSeek V4.1 Flash (default), Solar Pro 4, Solar Mini 4.5, Beam 1.0, Nemotron 3.5 Lightning, Glyph Cluster. Paid ($8/$25/$60/mo) adds GPT‑6 Luna/Terra, Claude Haiku 5.5, Muse Spark/Ember | Advertised unlimited in 16 countries; ≥5 h/day elsewhere; daily pools (30 h US, 4 h on VPN) ⚠ from search excerpts | Banner above input + inline; sponsored cards; "agentic ads" (agent offers to integrate a sponsor's product, user clicks Accept). Own self-serve PPC + Gravity ad network. Advertisers incl. Greptile, CodeRabbit, Infisical ⚠ | 1M users, 53K DAU, 301K MAU, $591K Nov 2026 revenue (92% ads), ~$7M/yr run rate, 2T+ tokens/day, $13.3M Series A ($15M total) |
| **freecode.sh** | DeepSeek 4.1 Flash, Muse Ember 1.1, Gemini Helium promo | Guests: 3 prompts; signed-in: daily renewing allowance, 8 h cloud time/day | Labeled sponsor cards; ad partners receive "selected conversation or task context"; asks users to disable ad blockers; sells de-identified coding sessions; some models train on prompts. Terminal version now "(paused)" | None public |
| **DeepAI Code** | 14 unlimited models (Claude Haiku 5.5, GPT‑6 Luna, DeepSeek Flash…); 22 premium on 250 credits/day | — | "Funded by ads"; sponsored blocks inside answers (web) | None public |
| **OpenCode Zen** | ~12 limited-time free models, OpenCode-only | Promo-based | Labs subsidize; stealth models retain/train on data | — |
| **Kilo Code** (Anaconda) | "Auto Free" routing | — | Routes to logging providers (e.g. NVIDIA) | — |
| **Cline** | Rotating free promos | Free models **end Jan 15, 2027**; sign-ups closed | Acquired by Replit Dec 16, 2026 (~$110M reported) | — |
| **ChatGPT ads** | — | — | Ads under answers since Feb 9, 2026 | $1B run rate within 200 days; 1B+ WAU (≈$0.003/WAU/day); CPM fell $60 → $25–45 |
| **Perplexity** | — | — | Exited ads Feb 2026 (ads <0.1% revenue) | Cautionary tale on trust |

**Implications for us:**
- Free promo models from labs (Muse Ember, Nemotron, stealth models on OpenRouter) appear across many tools simultaneously. They are a **cost windfall, not a foundation**: they come and go, and most require prompt logging/training rights.
- Cline's free-model shutdown (Jan 15, 2027) frees up an audience looking for a new free agent. **Time-sensitive acquisition window.**
- A dozen small startups sell ads in Claude Code/Codex status lines ⚠ (search excerpts only). Potential partners or competitors for ad inventory.

---

## 3. Product definition

### 3.1 Positioning
> "A free coding agent in your terminal that never sends your code to advertisers."
> Launch tagline for niche: "The free AI pair-programmer for Godot and indie game devs."

### 3.2 Personas
1. **Hobbyist / indie game dev** (primary): uses Godot/GDScript, budget-sensitive, works evenings/weekends, active on r/godot, Godot Discord, itch.io.
2. **Student / early-career dev:** no budget, high volume, highest abuse risk.
3. **Professional dev trying a side tool:** might convert to paid tier.

### 3.3 Tiers
| Tier | Price | Cap | Models | Ads |
|---|---|---|---|---|
| Guest | $0, no account | 3 prompts total | $0 promo models only (badge + opt-in if logging/training) | House ads |
| Free | $0, GitHub sign-in | $0 promo models; paid models only from the revenue-pegged daily pool (5.6), split across active Free users — pool is $0 until a sponsor/ad network has actually paid | Promo models at launch; DeepSeek V4.1 Flash class from the pool once funded | House ads first |
| Plus | $5–8/mo (test both) | ~5–10× Free | + one stronger model (e.g. DeepSeek V4 Pro, GLM 5.3) | No |
| BYOK | $0 or $2/mo | User's own key, direct CLI→provider, no cap from us | Any, plus the free model catalog (6.3 item 10): free OpenRouter/NVIDIA NIM models on the user's own free key, subject to those providers' own limits | Optional/house ads only |

Launch is zero-cost to us: BYOK + $0 promo models + house ads (waitlist, GitHub star, Plus waitlist, sponsor-us page) **plus the Godot pack (3.5)**. Empty pool → Free/Guest fall back to promo models or BYOK with a clear message, never a bare hard stop.

**Thin free tier, stated plainly:** mid revenue ($0.055/user/day, 4.2) funds ~2.2M paid tokens/day vs a median agent day of ~8.6M — roughly a quarter of a real day once the pool is funded, and $0 of paid models before the first sponsor pays. That is the zero-loss deal, not a marketing claim: BYOK is the full-power path, promo models are the free path, and the pool share grows only with received revenue. Never promise a full median day on Free until revenue funds it.

### 3.4 MVP feature list (must-have)
- Agentic coding loop inherited from fork (read/edit files, run shell commands with approval, multi-step tasks).
- Sign-in via GitHub OAuth device flow from the terminal.
- Usage meter visible in UI (e.g. `62% of today's free budget left · resets 00:00 PT`).
- Ad slot (Section 8) with "Ad" label, rotation, idle pause.
- `/upgrade`, `/usage`, `/privacy`, `/feedback` commands.
- Graceful cap-hit UX: explain, show reset time, offer Plus/BYOK.
- Telemetry (opt-out, anonymous): tokens, cache hit rate, sessions, ad impressions/clicks. Never content.

### 3.5 Godot niche features (**launch, pulled forward from Phase 2**)
Day one is otherwise promo models + BYOK, which plain OpenCode already gives people — and paid models stay off until a sponsor pays, while sponsors want users first. The Godot tooling is the reason to switch, so it ships at launch, not Phase 2:
- Built-in system prompt pack for GDScript 4.x idioms and Godot project structure (`project.godot`, scenes `.tscn`, resources `.tres`).
- Awareness of headless Godot for running tests (`godot --headless --script`).
- Optional integration with an existing `godot-mcp` server (Mikey maintains a related repo).
- Templates: "make a player controller", "set up save/load", "add an inventory".

### 3.6 Explicit non-goals (v1)
- No IDE plugin, no web chat, no mobile.
- No "agentic ads" that modify user code on a sponsor's behalf (trust risk; revisit only with explicit opt-in research).
- No EU launch until GDPR consent is handled (geo-block or BYOK-only in EU at first).

---

## 4. Business model

### 4.1 Revenue streams (priority order)
1. **Direct-sold flat sponsorships** to dev-tool companies, priced as community support / sponsor-of-the-week (4.4) — **not CPM and not verified impressions** until signed ad-render receipts exist. Highest yield.
2. **AI-native ad network (Gravity):** CPM or CPC, contextual-only without consent. Fill rate and pay rate for a new CLI unknown ⚠.
3. **Dev ad networks as backfill:** EthicalAds (~$2.50 per 1,000 views to publisher; requires 50K+ monthly pageviews to join), Carbon ($1.50–2.30 publisher eCPM).
4. **Affiliates** (contextual, only when relevant, e.g. user deploys something): DigitalOcean 10% of referral spend for 12 months; Railway 15% of invoices for 12 months; Hostinger up to 40% of first purchase (no paid traffic, no renewals).
5. **Plus subscriptions** and **BYOK** small fee.
6. **Model-lab partnerships:** labs pay cash or free tokens for distribution of new/stealth models and, separately, for opted-in agent traces (4.5). Only with clear disclosure; never via sponsors/advertisers.

### 4.2 Revenue assumptions (per daily active user per day)
Internal economics only — these CPM figures size the pool; they are never quoted to sponsors as a price or an impression guarantee (4.4).
| Scenario | Composition | $/DAU/day |
|---|---|---|
| Low | 5 impressions × $2 network eCPM | $0.010 |
| Mid | 10 impressions × $5 direct CPM + $0.005 affiliate | $0.055 |
| High | 20 impressions × $15 CPM + $0.02 affiliate | $0.32 |
| Freebuff benchmark | ($591K × 92%) ÷ 30 ÷ 53K | ~$0.34 |

### 4.3 Sponsor target list (BIZ lane to research and expand to 50)
- Code review / AI dev tools: Greptile, CodeRabbit (both already buy CLI ads ⚠).
- Secrets / security: Infisical ⚠, Doppler, Snyk, Socket.
- Hosting / deploy: Railway, DigitalOcean, Fly.io, Render, Vercel, Netlify.
- Databases: Neon, Supabase, Turso, PlanetScale.
- Observability: Sentry, Grafana, Axiom, Better Stack.
- **Game-dev niche:** W4 Games (Godot services), itch.io, Kenney, GameAnalytics, Nakama/Heroic Labs, PlayFab, audio middleware, asset stores, game-dev courses (GDQuest).
- AI infra: inference providers (Fireworks, Together, Groq, Cerebras) as sponsors **and** suppliers.

### 4.4 Pricing for sponsors (flat community support, not CPM)
- **Ad stripping is accepted, not fought.** The CLI is an MIT fork of OpenCode: a fork can hide the sponsor line and still hit our backend, and a minimum-version header will not stop a fork that spoofs it. We therefore cannot honestly verify impressions, so we do not sell them.
- **Sponsorships are flat community support / "Sponsor of the week"** — 100% share of voice in one tag category, floor **$250/week** in beta, minimum **$500** per campaign. Sponsors buy association with the project and its audience, reported honestly (users, retention, pool funded), never a CPM rate or a verified-impression count.
- Internal CPM targets ($8 general dev / $12 game-dev / $15 targeted) remain **sizing maths only** for 4.2/5.x — not a rate card, not quoted, not guaranteed.
- Network/remnant (Gravity/EthicalAds/Carbon): whatever they pay, if/when Mikey approves signup; their reporting is theirs, not our impression guarantee.
- **Future option, not a launch build:** binding the session token to a signed ad-render receipt per N requests could make impressions verifiable enough to revisit CPM pricing. Do not build it for launch; revisit only if sponsors demand verified delivery.

### 4.5 Data opt-in: donate traces to labs, never to sponsors (decided 2026-12-23, not a launch build)
- Agent traces (prompt, tool calls, diffs, whether tests passed) are valuable training data; model labs may pay cash or free tokens for them. That deal belongs with labs only — **never sponsors/advertisers** (they cannot use diffs, and "sponsors never see your code" is a headline promise that must stand unqualified).
- Pitch: "Donate your traces to open models, get more free usage." Opted-in users may get a larger pool share (e.g. 3×), funded **only** by lab revenue/credits actually received (zero-loss, 5.6); no larger share promised before payment lands. This could ease the thin free tier, it does not fund it in advance.
- **Off by default, opt in per repo (not per account), revocable with deletion.** Public repos with permissive licences only at first. Secrets/PII scrubbed on the user's machine before anything uploads.
- Only route opted-in traffic through models whose terms allow training use (candidates: DeepSeek, open-weight models on Fireworks — verify per route). Traces contain model outputs; some providers (e.g. OpenAI) forbid training competing models on outputs, and labs will care which model wrote it.
- Risks, stated plainly: traces may not be the user's to give (employer/client code, other people's GPL code, secrets in `.env`); one leaked key or angry employer can kill the project. California: data-for-service is a "financial incentive" needing its own notice and easy opt-out. EU: consent tied to service is shaky. Lawyer review before any launch of this.
- Open Books shows who bought data, how much they paid, and how it funded the pool.

---

## 5. Unit economics (the most important section)

### 5.1 Model prices ($ per 1M tokens: input / cached input / output; checked Dec 22–23, 2026)
| Model / host | Price | Notes |
|---|---|---|
| DeepSeek V4.1 Flash (direct) | peak 0.30 / 0.006 / 1.20; **off-peak 0.15 / 0.003 / 0.60** | Off-peak = outside 01–04 & 06–10 UTC weekdays → covers the whole US workday |
| DeepSeek V4 Pro (direct) | peak 1.32 / 0.044 / 3.96 | Plus-tier candidate |
| Fireworks DS V4.1 Flash | 0.15 / 0.003 / 0.60; **Flex 0.075 / 0.00 / 0.60**; Spot half price | Cheapest option |
| Fireworks GLM 5.3 Flash | 0.15 / 0.03 / 0.50 | |
| Fireworks MiniMax M3.1 Flash | 0.15 / 0.015 / 0.60 | |
| Fireworks Kimi K3.1 Pro | 2.00 / 0.20 / 10.00 | Too expensive for free tier |
| Qwen3-Coder 480B (OpenRouter) | 0.30 / 0.10 / 1.00 | Weak caching discount |
| OpenAI GPT‑6 Luna | 0.10 / 0.01 / 0.50 | Batch/Flex half price; resale terms risk (Section 11) |
| Gemini 3.8 Flash | 0.75 / 0.075 / 3.75 → **doubles Jan 1, 2027** | Avoid |

Caching: cached input is 1–2% of list on DeepSeek, ~10% on OpenAI/Gemini/most Fireworks. **Cache hit rate is the #1 cost lever** (typical agent traffic is 87–95% cache reads).

### 5.2 Usage benchmarks
- Agent Burn Index (Sep–Oct 2026): median active day **8.6M tokens / 95 requests**; P90 87M / 491 requests; 87% cache reads; ~192 input tokens per output token; session ≈ 16 requests over 8 min.
- 1,583-dev cohort (Dec 2026): uncached daily tokens P10 0.72M, P25 1.8M, median 5.14M, P90 34M; 95.4% of volume cache reads.
- Claude Code enterprise: ~$13/dev/active day at list prices.

### 5.3 Cost per active user per day
| Model | Light (2M) | Median (8.6M) | P90 (87M) | Blended $/M |
|---|---|---|---|---|
| DS Flash on Fireworks Flex | $0.035 | $0.110 | $1.11 | $0.013 |
| GPT‑6 Luna | $0.056 | $0.208 | $2.11 | $0.024 |
| DS Flash off-peak (direct) | $0.059 | $0.216 | $2.19 | $0.025 |
| MiniMax M3.1 Flash | $0.080 | $0.306 | $3.09 | $0.035 |
| GLM 5.3 Flash | $0.104 | $0.414 | $4.19 | $0.048 |
| Qwen3-Coder 480B | $0.277 | $1.13 | $11.4 | $0.130 |
| Gemini Flash (2027 price) | $0.84 | $3.12 | $31.6 | $0.361 |

### 5.4 Break-even free tokens per user per day
| Model | Low rev | Mid rev | High rev |
|---|---|---|---|
| DS Flash off-peak | 0.40M | 2.2M | 12.8M |
| GPT‑6 Luna | 0.42M | 2.3M | 13.3M |
| DS Flash Flex | 0.79M | 4.3M | 25M |
| Qwen3-Coder | 0.08M | 0.42M | 2.4M |

### 5.5 Monthly scenarios (DS Flash off-peak; fixed infra guess $0.5K / $2K / $10K)
| DAU | Cost (capped light users) | Cost (uncapped median) | Rev Low | Rev Mid | Rev High |
|---|---|---|---|---|---|
| 1,000 | $2.3K | $7.0K | $0.3K | $1.7K | $9.6K |
| 10,000 | $20K | $67K | $3K | $17K | $96K |
| 100,000 | $188K | $658K | $30K | $165K | $960K |

### 5.6 Economic operating rules (zero-loss, ADR-0007)
- **Never spend more than we earn.** No Mikey-funded inference, no beta budget. Hard out-of-pocket cap $10/month total.
- **Revenue-pegged daily paid pool** (turns on only after the first sponsor/ad dollar is received):
  `daily_paid_pool_usd = yesterday's confirmed revenue (ads + sponsors + Plus) + unspent inference credits allotted to that day + unused pool rolled over (at most 7 days) − fixed infra cost per day`. Never negative; no carry-forward of debt.
- Split the pool across active Free users; show each user their share and today's pool in `/usage`. Cap expressed internally in **dollars**, shown as share/percentage.
- Pool empty or data missing/unreadable → pool $0, Free/Guest fall back to $0 promo models or BYOK with a clear message. Fail closed, always.
- Route paid requests by time once funded: DeepSeek direct off-peak; Fireworks Flex/Spot otherwise; GPT‑6 Luna only as fallback. Provider prepaid balances/spend limits set to the current pool, never auto-recharge.
- Weekly review: if `rev/DAU/day ≥ 1.3 × cost/DAU/day` for 2 consecutive weeks, raise cap 25%. If `< 0.8×`, lower cap 20% or tighten guest access. Caps can never exceed what the pool funds.
- Country tiers: higher caps where ad CPMs are higher (US/UK/CA/AU), lower elsewhere (Freebuff does this), within the pool.

### 5.7 Model script
A Python model exists at `adcli_model.py` (handed over separately if needed). BIZ lane: port it to a spreadsheet or `biz/model.py` with editable inputs: DAU, tokens/user distribution, cache hit rate, model mix, impressions/user, fill rate, CPM by source, affiliate conversion, Plus conversion, infra fixed cost.

---

## 6. Technical architecture

```
┌────────────┐   HTTPS (session JWT)   ┌──────────────────────┐     ┌─────────────────────┐    ┌──────────────┐
│ busker CLI  │ ──────────────────────► │ Cloudflare Worker    │ ──► │ Cloudflare AI       │ ─► │ DeepSeek /   │
│ (OpenCode  │                         │  - auth/JWT verify   │     │ Gateway             │    │ Fireworks /  │
│  fork)     │ ◄────────────────────── │  - budget check      │     │  - caching          │    │ OpenAI       │
│            │   streamed tokens       │  - model routing     │     │  - per-user $ policy│    └──────────────┘
│  ad slot   │                         │  - usage ledger write│     │  - analytics        │
│            │ ◄─── ad JSON ────────── │  - ad broker         │ ──► Gravity / EthicalAds / house ads
└────────────┘                         └──────────┬───────────┘
                                                  │
                                     D1 (users, ledger, ads) + Durable Objects (per-user live budget)
                                     KV (config, kill-switch flags) + Queues (async analytics)
```

### 6.1 Repository layout (monorepo)
```
busker/
  cli/                 # fork of OpenCode (MIT) — lane CLI
  backend/             # Cloudflare Worker (TypeScript) — lane BACKEND
    src/auth/          # GitHub OAuth device flow, JWT
    src/proxy/         # model routing, streaming passthrough
    src/budget/        # Durable Object per user, ledger writes
    src/ads/           # ad broker — lane ADS
    src/abuse/         # risk scoring — lane ABUSE
    migrations/        # D1 schema — lane DATA
  dashboard/           # internal metrics (Grafana or simple Worker + D1 queries) — lane DATA
  infra/               # wrangler.toml, terraform/pulumi if used — lane INFRA
  biz/                 # model, rate card, sponsor CRM, pitch deck — lane BIZ
  legal/               # ToS, privacy policy, ad policy drafts — lane LEGAL
  site/                # landing page + docs — lane GROWTH
  docs/                # ARCHITECTURE.md, HANDOFF.md, DECISIONS.md (ADRs)
```

### 6.2 Fork choice
- **Base: OpenCode (MIT, ~233K stars, multi-provider).** Fork, rebrand, keep LICENSE and attribution.
- Alternatives (Apache-2.0: keep NOTICE files): Codebuff/Freebuff CLI (public mirror only; backend/ads not included), Aider (activity reportedly stalled since May 2026 ⚠), Qwen Code, Gemini CLI.
- **Do not** embed Claude Code: it must run unmodified and Anthropic forbids intermediating Claude usage for end users.
- Strategy: minimal-diff fork. Put our changes in clearly separated modules (`cli/src/busker/*`) and rebase upstream monthly.

### 6.3 CLI changes
1. **Provider:** add a single built-in provider `busker` that talks only to our Worker with a session JWT. Remove/hide arbitrary provider config in the free build (keep it in BYOK mode).
2. **Auth:** `busker login` → GitHub OAuth device flow (user enters code at github.com/login/device). Store refresh token in OS keychain (fallback: `~/.config/busker/credentials` with 0600).
3. **Device identity:** generate `install_id` (random UUID on first run) and `machine_id` (hash of OS machine ID + salt). Send both as headers. Backend stores keyed HMACs only.
4. **Usage meter:** status bar segment fed by `X-Busker-Budget-Remaining` response header.
5. **Ad slot:** see Section 8.
6. **Commands:** `/usage`, `/upgrade`, `/privacy`, `/feedback`, `/byok`.
7. **Telemetry:** opt-out flag `busker config set telemetry false`; event schema in Section 7.4.
8. **Updates:** self-update check; minimum-supported-version header so backend can force upgrades (kill old ad-less forks).
9. **Distribution:** npm (`npm i -g busker-cli`), Homebrew tap, curl installer, GitHub Releases binaries.
10. **Free model catalog (ADR-0010).** Two extra BYOK providers, `openrouter-free` and `nvidia-free`, list the free tool-calling models on OpenRouter and NVIDIA NIM. The list is built nightly in CI (`cli/scripts/build-free-models.mjs`, `.github/workflows/free-models.yml`) and published to the `catalog` branch; the CLI caches it for 6 h in the user's cache dir, falling back to the last cache and then a snapshot bundled at build time. Picker labels: Free / Stealth / Leaving soon. A vanished model (404/410) falls back to the next free model on the same provider and triggers a refresh. Stealth models (unreleased, prompts may be logged for training) warn on first use and can be blocked (`busker config block-stealth on`). The user's own key, direct to the provider: Busker pays nothing and proxies nothing.

### 6.4 Backend (Cloudflare Worker, TypeScript)
**Endpoints** (all require `Authorization: Bearer <session JWT>` except auth):
| Method & path | Purpose |
|---|---|
| `POST /v1/auth/device/start` | Begin GitHub device flow |
| `POST /v1/auth/device/poll` | Exchange for session JWT + refresh token; runs signup risk checks |
| `POST /v1/auth/refresh` | Rotate session |
| `POST /v1/agent/completions` | **Our own schema**, not OpenAI-compatible (see 6.5). Streams SSE |
| `GET /v1/usage` | Today's budget, used, reset time, tier |
| `GET /v1/ads/next?slot=…&tags=…` | Ad decision (Section 8) |
| `POST /v1/ads/event` | Impression / click / dismiss beacons |
| `POST /v1/telemetry` | Batched anonymous metrics |
| `GET /v1/config` | Feature flags, min CLI version, model list |

**Request pipeline for `/v1/agent/completions`:**
1. Verify JWT (short-lived, 15 min), check `min_cli_version`, check kill-switch flags in KV.
2. Fetch user's Durable Object → check remaining $ budget; reject with `429 budget_exhausted` + reset time if empty.
3. Reserve an estimated cost (pessimistic: input tokens × fresh price + max_tokens × output price).
4. Choose route (Section 6.6), call via AI Gateway with `cf-aig-metadata: {"user_id": "<id>"}` set **only by the Worker**.
5. Stream response to client, count actual usage from provider's final usage block.
6. Settle: refund reservation − actual cost; append ledger row to D1 (via Queue for batching).
7. Emit headers: `X-Busker-Budget-Remaining`, `X-Busker-Reset-At`.

### 6.5 Anti-resale request schema
- **Amended 2026-12-23: the server owns the agent.** A client-side secret/HMAC or prompt-byte check ships inside the client and gets extracted (freebuff2api re-implemented Freebuff's protocol, byte-checked system prompt included), so the original `{messages, tools, hmac}` envelope is superseded. On the sponsor-funded routes (promo, paid incl. Plus) the Worker supplies the system prompt, a versioned tool manifest (`backend/src/agent/manifest.ts`, `busker-godot@1`, tools mirror the CLI fork's read/write/edit/patch/glob/grep/shell/todowrite) and the model. The client sends only a turn envelope: `{session_id, mode, agent, max_cost_usd_micros?, promo_opt_in?, tier?, route?, input, history?, history_mac?}`, where `input` is a user message (optional file attachments) or results for the tool calls the server issued last turn. Client `system`/`messages`/`tools`/`model`/sampling fields are refused `400 agent_envelope_rejected` with a reason, never merged.
- Prior turns come back exactly as the server returned them (`history_append`) with the server's `history_mac`: HMAC-SHA256 (key derived from `SESSION_JWT_SECRET`) over the canonical transcript, bound to account, session id and manifest id. No prompt content is stored server-side (7.3). Forged/edited/injected history, tool results for ids the server never issued, and model tool calls outside the manifest are refused. BYOK stays CLI-direct and keeps its own `$0 byok_direct` shape.
- Not a boundary against someone driving Busker's own agent by hand; it makes the endpoint useless as a generic model backend. Per-account $ caps, signup gating and risk scoring (9.x) are the complementary layers.
- Rate limit per user: max concurrent streams 2; max requests/min 20.

### 6.6 Model routing
```
if user.tier == "byok": route to user's provider directly from CLI (backend not in path)
    # incl. openrouter-free / nvidia-free (free model catalog, ADR-0010):
    # same direct path, user's own key; on 404/410 the CLI falls back to the
    # next free catalog model on the same provider (never to a paid model)
elif now in DeepSeek off-peak window: deepseek direct (deepseek-flash)
else: fireworks flex (deepseek v4.1 flash 1214) → fallback fireworks standard → fallback gpt-6-luna
```
- Prompt caching: keep system prompt + tool definitions byte-stable; append-only message history; use provider cache keys where supported. Track cache hit rate per route in dashboard. **Target ≥ 85%.**
- Context management: auto-compact at 60% of context window to control cost.
- Promo models: config-driven list; any model that logs/trains on data requires per-user opt-in and a visible badge.

### 6.7 Infra costs (baseline)
- Cloudflare Workers Paid: $5/mo, 10M requests included, $0.30 per extra million.
- AI Gateway: core features free.
- D1/KV/Durable Objects/Queues: low at beta scale (INFRA lane to estimate at 1K/10K DAU).
- Domain: ~$12/yr. Email on domain (needed for credit programs): Cloudflare Email Routing (free) + a sending provider.

---

## 7. Data model (D1, SQLite)

### 7.1 Tables
```sql
CREATE TABLE users (
  id TEXT PRIMARY KEY,              -- ulid
  github_id INTEGER UNIQUE NOT NULL,
  github_login TEXT,
  github_created_at TEXT,           -- for account-age scoring
  email_hash TEXT,                  -- HMAC, never plaintext unless needed for billing
  tier TEXT NOT NULL DEFAULT 'free',-- guest|free|plus|byok|banned
  country TEXT,                     -- from CF-IPCountry at signup
  risk_score REAL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_seen_at TEXT
);
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  install_id_hmac TEXT NOT NULL,
  machine_id_hmac TEXT NOT NULL,
  first_seen_at TEXT, last_seen_at TEXT
);
CREATE INDEX idx_devices_machine ON devices(machine_id_hmac);
CREATE TABLE usage_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  route TEXT NOT NULL,              -- deepseek-direct|fireworks-flex|...
  model TEXT NOT NULL,
  input_tokens INTEGER, cached_input_tokens INTEGER, output_tokens INTEGER,
  cost_usd_micros INTEGER NOT NULL  -- integer micro-dollars
);
CREATE INDEX idx_ledger_user_day ON usage_ledger(user_id, ts);
CREATE TABLE ad_events (
  id TEXT PRIMARY KEY,
  user_id TEXT, ts TEXT NOT NULL,
  slot TEXT, source TEXT,           -- direct|gravity|ethicalads|house
  campaign_id TEXT, event TEXT,     -- impression|click|dismiss|nofill
  revenue_usd_micros INTEGER DEFAULT 0
);
CREATE TABLE campaigns (
  id TEXT PRIMARY KEY, advertiser TEXT, headline TEXT, body TEXT, url TEXT,
  tags TEXT,                        -- JSON array of context tags
  countries TEXT, cpm_usd_micros INTEGER, flat_usd_micros INTEGER,
  start_at TEXT, end_at TEXT, impressions_goal INTEGER, status TEXT
);
CREATE TABLE daily_rollup (
  day TEXT, country TEXT, tier TEXT,
  dau INTEGER, cost_usd_micros INTEGER, ad_rev_usd_micros INTEGER,
  affiliate_rev_usd_micros INTEGER, impressions INTEGER, clicks INTEGER,
  PRIMARY KEY (day, country, tier)
);
```

### 7.2 Durable Object: `UserBudget`
- State: `day`, `budget_usd_micros`, `spent_usd_micros`, `reserved_usd_micros`.
- Methods: `reserve(amount)`, `settle(reservation_id, actual)`, `status()`.
- Resets at 00:00 America/Los_Angeles (display reset time in user's local time in CLI).
- Source of truth for live budget; ledger in D1 is the audit trail. Nightly reconciliation job compares DO totals vs ledger vs AI Gateway analytics; alert on >5% drift.

### 7.3 Data retention
- Prompts/completions: **not stored** server-side (pass-through). Only token counts.
- Ledger: 13 months. Ad events: 13 months. Device HMACs: life of account + 90 days.

### 7.4 Telemetry events (anonymous, no content)
`session_start`, `turn_complete{tokens_in, tokens_cached, tokens_out, latency_ms, route}`, `cap_hit`, `upgrade_view`, `ad_impression`, `ad_click`, `ad_dismiss`, `error{code}`.

---

## 8. Ads system

### 8.1 Placement rules (FTC-compliant)
- Single ad line/box **above the input prompt** and optionally **between turns**. Never inside model output. Never generated or paraphrased by the model.
- Always labeled **"Ad"** or **"Sponsored"** (never "Promoted"), adjacent to and before the content.
- Format: `[Ad] <Advertiser>: <headline ≤ 80 chars> — <short link>`; clickable via OSC 8 terminal hyperlinks, plus `/ad open` fallback.
- Rotation: every 60 s while active; pause after 3 rotations when user idle >30 s (Freebuff pattern) so impressions reflect real attention.
- Impression counted only when rendered ≥ 1 s while the terminal is focused (if detectable) or after a user action. Counts are internal telemetry and honest reporting only — **never billable or "verified"** for sponsors (4.4: an MIT fork can strip the line and spoof the version header).
- Free/Guest: ads cannot be disabled. Plus/BYOK: no ads.
- No ads during first 3 turns of a brand-new user's first session (onboarding grace).

### 8.2 Ad decisioning (`/v1/ads/next`)
Waterfall, decided server-side within 300 ms budget:
1. Direct campaign matching context tags + country, pacing-eligible (highest priority).
2. Gravity request (parallel, ≤ 4 s timeout; if slower, show next-best and use Gravity on next rotation). Contextual-only mode.
3. EthicalAds / Carbon backfill (once traffic qualifies).
4. House ads (Plus upsell, Discord invite, "star us on GitHub").

### 8.3 Pacing and frequency
- Per-user frequency cap: same campaign max 6 impressions/day.
- Campaign pacing: even delivery across flight dates; daily cap = remaining goal ÷ remaining days × 1.2.

### 8.4 Privacy-safe context tags (our differentiator)
- Tags are computed **locally in the CLI** from coarse signals: primary language(s) by file extension counts, detected frameworks from manifest filenames (`package.json` deps names only, `project.godot` presence, `Cargo.toml`, etc.), and task category (debug/test/deploy/refactor) from a local heuristic.
- Only the tag list (e.g. `["lang:gdscript","engine:godot","task:deploy"]`) and country are sent to `/v1/ads/next`. Never file contents, prompts, paths, repo names or remotes.
- Ad partners receive only these tags. Documented publicly in `/privacy` and on the site.

### 8.5 Affiliate offers
- Shown only when task tag matches (e.g. `task:deploy` → Railway/DigitalOcean house-affiliate card).
- Same "Ad" labeling. Track via affiliate link params; reconcile monthly from partner dashboards.
- Respect program rules (Hostinger bans paid/PPC traffic; verify CLI placement is allowed before use).

### 8.6 Advertiser self-serve (Phase 3)
- Simple web form: headline, URL, tags, countries, budget, flat sponsorship; Stripe prepay; manual approval queue; ad policy (no crypto scams, no malware, no gambling, dev-relevant only).

---

## 9. Abuse prevention

### 9.1 Signup gating
- GitHub OAuth required for Free tier. Minimum GitHub account age **30 days** (configurable). Accounts <30 days → Guest-level allowance until age threshold or phone verification.
- Reject disposable-email-only GitHub accounts (if email visible) — flag, don't block.
- One free account per person (ToS). Device HMAC collision across accounts → flag.

### 9.2 Risk scoring (hourly job)
Score inputs (start with these weights, tune from data; run in **dry-run mode for 2 weeks** before enforcing):
| Signal | Weight |
|---|---|
| Usage spread over >20 h of a day (24/7 bot pattern) | +3 |
| Daily usage consistently at 100% cap from day 1 | +2 |
| GitHub account age < 90 days | +2 |
| Same machine_id across ≥3 accounts | +4 |
| Requests lacking expected tool signature | +3 |
| Plus-addressed / alias email | +1 |
| GitHub account age ≥ 1 year | −2 |
| GitHub account age ≥ 3 years with public repos | −3 |
Actions: score ≥ 5 → reduce cap 50% + require phone check; ≥ 8 → suspend pending review. Always log reason; provide appeal via `/feedback`.

### 9.3 What not to do
- Do not key quotas on IP (CGNAT/campus false positives). Use IP only as a weak signal.

### 9.4 VPN / region
- Detect VPN/hosting ASNs (CF `cf.asOrganization` heuristics) → smaller allowance (Freebuff: 4 h vs 5 h). Not a ban.

### 9.5 Kill-switches and daily paid pool (must exist before beta)
- **Daily paid pool** (replaces the cancelled $15/day `GLOBAL_DAILY_SPEND_LIMIT_USD`): computed nightly from the revenue ledger, written to KV key `daily-paid-pool`, default/fallback $0. Reserve-based enforcement (reserve max cost, settle actual) so concurrency cannot overshoot by more than one request's max cost; automatic trip when today's spend reaches the pool. Empty/exhausted pool: Free/Guest fall back to $0 promo models or BYOK with a clear message; Plus/BYOK unaffected by the pool.
- Runtime KV kill-switch `{"paused":true}`: hard stop, every tier, flippable instantly with no redeploy.
- `SIGNUPS_ENABLED` flag.
- `MODEL_ROUTE_DISABLED[route]` flags.
- Alerts at 50%, 80%, 100% of the daily pool; pool/revenue figures public via `/usage` and Open Books.

---

## 10. Metrics and dashboard (lane DATA)

North-star: **contribution margin per DAU per day** = (ad + affiliate + subscription revenue) − inference cost.

Daily dashboard:
- DAU, WAU, MAU; new signups; D1/D7/D30 retention.
- Tokens per DAU (P10/P50/P90), cache hit rate by route, cost per DAU.
- Impressions per DAU, fill rate by source, eCPM by source, CTR.
- Revenue per DAU by stream; contribution margin per DAU; by country and tier.
- Cap-hit rate (% of users hitting cap daily) — target 15–30%: enough to motivate Plus, not so much it churns users.
- Plus conversion rate; BYOK adoption.
- Abuse: flagged accounts, suspended accounts, false-positive appeals.

Weekly decision rule (Section 5.6) is computed automatically and posted to the team channel.

---

## 11. Legal and compliance (lane LEGAL)

### 11.1 Provider terms (summary)
- Building a product on top of APIs: allowed by all major providers. Reselling raw access/keys: prohibited.
- **OpenRouter:** §5.1 allows incorporating into products; §7 bans reselling API access or a competing service, and multiple accounts to dodge limits; must flow model terms to users.
- **Anthropic:** may power a product; no resale without express approval; Claude Code cannot be intermediated.
- **OpenAI:** no resale/key transfer; platforms passing access to others may need review/approval → **LEGAL task: confirm GPT‑6 Luna use in a free agent is permitted before enabling it in production.**
- **Google Gemini:** no sublicensing/API-clone clients. (Not planned anyway.)
- **DeepSeek:** product use OK; resale needs authorisation.
- **Together:** no standalone resale.
- **NVIDIA NIM (build.nvidia.com hosted API):** ⚠ UNVERIFIED — understood to be free for prototyping/evaluation with rate limits, not for production; LEGAL to read NVIDIA's current API trial terms before launch. Busker only lists models for the user's own key (ADR-0010) and says so in user docs.
- **OpenRouter free models:** request caps per minute and per day (tiered by credits the user bought; OpenRouter limits docs, checked 2026-12-23); stealth models may log prompts/completions for training. Users see both warnings (ADR-0010).
- Design rules derived: no OpenAI-compatible endpoint; agent loop lives in our product; tokens bound to our client.

### 11.2 Advertising law
- FTC native advertising guidance: clear, prominent "Ad"/"Sponsored" disclosure near/above content. FTC staff have stated AI output must distinguish organic vs paid content. Our design (ads outside model output) satisfies this.

### 11.3 Privacy
- **CCPA/CPRA** applies if any: revenue > $26.625M ($28,488,750 from Jan 1, 2027); buy/sell/share personal info of ≥100K consumers/yr; ≥50% revenue from selling/sharing PI. Behavioral ad "sharing" counts. Our contextual-only tag design minimizes exposure; still honor Global Privacy Control and provide a "Do Not Sell or Share" link.
- **GDPR:** not yet researched with sources. v1: geo-restrict EU/UK to BYOK-only or block, until consent flows and a DPA are in place.
- Required docs: Terms of Service, Privacy Policy, Ad Policy, Acceptable Use Policy, Model Terms pass-through page.

### 11.4 Entity
- Form a **California LLC** before accepting ad money (liability for agent actions on user machines; required by most credit programs). Estimated first-year cost ~$870 ($70 filing + $800 annual franchise tax) ⚠ verify. Get EIN, business bank account, domain email.
- Consider liability insurance (tech E&O) once revenue exists.

### 11.5 Licensing
- Keep OpenCode MIT license notice. If any Apache-2.0 code is pulled in, preserve NOTICE.
- Our own code: decide MIT (community goodwill, easy forks — but forks can strip ads) vs source-available for backend. **Recommendation:** CLI MIT, backend private.

---

## 12. Funding and credits (lane BIZ)

Bootstrapped-eligible (✓) — most require LLC + company website + domain email:
| Program | Amount | Notes |
|---|---|---|
| ✓ Cloudflare for Startups (Tier 3) | $10K | Bootstrapped/<$1M raised; excludes Workers AI & AI Gateway |
| ✓ Together AI accelerator | up to $15K | ≤$5M raised; reportedly accepts bootstrapped ⚠ |
| ✓ AWS Activate Founders | $1K–5K | |
| ✓ Google for Startups (Start) | $2K | AI tier ($350K) needs funding |
| ✓ Microsoft for Startups | $200 → $5K after entity verification ⚠ | |
| ✓ NVIDIA Inception | Partner credits, no fixed amount | Needs incorporation |
| ✗ OpenRouter Startups | up to $3K | Needs VC/accelerator referral |
| ✗ DeepInfra, Baseten, Fireworks, Claude programs | — | Need VC funding |

Other paths:
- **Inference-provider sponsorship:** pitch Fireworks/Together/DeepSeek/Groq/Cerebras: discounted tokens in exchange for "Powered by X" placement.
- **Model-lab promos:** register to host free promo models (with disclosed data terms).
- **Accelerators:** YC (Freebuff precedent), a16z speedrun, etc. — Phase 3 once metrics exist.

---

## 13. Task backlog

Format: `ID | Lane | Task | Depends on | Acceptance criteria`

**Backlog order (zero-loss ADR-0007 + 2026-12-23 worries):** (1) usable BYOK CLI (B-002/B-015/B-033) + Godot pack (B-035, pulled from Phase 2 to launch) into Godot devs' hands, (2) $0 promo-model routing + house ads, (3) revenue-pegged pool before any paid provider key is configured, (4) flat community-sponsorship pitch (10 dev-tool sponsors, transparency angle, no CPM/verified-impression claims) as top BIZ task — first paying sponsor before paid models turn on. **Docs/ADR freeze** except launch-blocking items. Paused: Mikey-funded beta inference, paid provider keys pre-pool, LLC formation (until revenue covers it), Gravity/EthicalAds/Carbon/affiliate signups, signed ad-render receipts (future option, 4.4). Zero-cost credits not requiring an LLC only; LLC-requiring programs listed for Mikey.

### Phase 0 — Foundations (week 1)
| ID | Lane | Task | Deps | Acceptance |
|---|---|---|---|---|
| B-001 | INFRA | Create monorepo per 6.1, CI (lint, typecheck, test) on GitHub Actions | — | CI green on empty skeleton; branch protection on `main` |
| B-002 | CLI | Fork OpenCode into `cli/`, rebrand to Busker, keep LICENSE | B-001 | `busker --version` runs; upstream remote documented |
| B-003 | DATA | D1 schema + migrations (Section 7.1) | B-001 | `wrangler d1 migrations apply` succeeds locally |
| B-004 | INFRA | wrangler.toml with D1, KV, DO, Queue bindings; dev & prod envs | B-001 | `wrangler dev` boots; secrets documented in README |
| M-001 | BIZ | Port economic model to `biz/model.py` + spreadsheet with editable inputs (5.7) | — | Reproduces Section 5.5 table within 5% |
| M-002 | LEGAL | Verify GPT‑6 Luna, DeepSeek, Fireworks terms allow free ad-supported agent use; write `legal/provider-terms.md` | — | Clause citations + go/no-go per provider |
| M-003 | BIZ | Clear the name "Busker": domain, npm (`busker` unclaimed as of 2026-12-23), Homebrew, GitHub org, USPTO trademark search (software classes 9/42) | — | Availability report; fallback names Freewright, Tallyho if blocked |

### Phase 1 — Core loop (weeks 2–3)
| ID | Lane | Task | Deps | Acceptance |
|---|---|---|---|---|
| B-010 | BACKEND | GitHub device-flow auth + JWT/refresh | B-004 | `busker login` end-to-end; JWT 15-min expiry; refresh works |
| B-011 | BACKEND | `/v1/agent/completions` streaming proxy: $0 promo routing first, paid routes pool-gated (5.6/9.5) | B-010, B-017 | Agent completes a multi-file edit task; pool $0 blocks paid Free/Guest, BYOK unaffected |
| B-012 | BACKEND | `UserBudget` Durable Object: reserve/settle/status | B-003 | Unit tests: concurrency of 5 parallel requests never overspends > 1 request's max cost |
| B-013 | BACKEND | Ledger writes via Queue + nightly reconciliation | B-012 | Drift report job runs; alert fires on synthetic 10% drift |
| B-014 | BACKEND | Model routing + fallbacks (6.6) | B-011 | Off-peak routing verified by time-mocked test; failover on 5xx |
| B-015 | CLI | Built-in `busker` provider; hide arbitrary providers in free build | B-002, B-011 | Free build cannot target other endpoints |
| B-016 | CLI | Usage meter + cap-hit UX + `/usage` | B-012 | Meter updates per turn; cap hit shows reset time and options |
| B-017 | INFRA | Kill-switch + revenue-pegged daily paid pool + alerts (9.5) | B-004 | Pool $0 blocks paid Free/Guest with promo/BYOK fallback message; missing ledger → pool $0; concurrency overshoot ≤ 1 request max cost |
| B-018 | CLI | Prompt-cache stability: byte-stable system prompt/tools, append-only history | B-015 | Measured cache hit ≥ 85% on a 20-turn scripted session |
| B-019 | ABUSE | Device ID headers + HMAC storage | B-010 | Same machine on 2 accounts produces a flag row |
| B-033 | BACKEND | BYOK mode (direct provider from CLI) — **pulled forward, launch tier** | B-015 | BYOK users bypass backend inference and the pool; fully featured, no cap from us |
| B-035 | CLI | Godot prompt pack + headless test runner integration (3.5) — **launch wedge, pulled forward from Phase 2** | B-015 | Scripted Godot tasks succeed ≥ 70% on a 20-task eval set |

### Phase 2 — Ads + beta (weeks 4–6)
| ID | Lane | Task | Deps | Acceptance |
|---|---|---|---|---|
| B-020 | ADS | Ad slot rendering in CLI (8.1) with OSC 8 links, rotation, idle pause | B-015 | Visual check in 3 terminals (iTerm2/Windows Terminal/GNOME); label always visible |
| B-021 | ADS | `/v1/ads/next` with house ads + direct campaigns from D1 | B-003 | Waterfall unit tests; p95 decision < 300 ms |
| B-022 | ADS | Local context tagger (8.4) | B-002 | Unit test asserts no paths/content leave the machine; Godot project → `engine:godot` |
| B-023 | ADS | Impression/click beacons + `ad_events` + frequency cap | B-021 | Frequency cap test passes |
| B-024 | DATA | Daily dashboard v1 (Section 10 metrics) | B-013, B-023 | Shows cost/DAU, rev/DAU, margin/DAU per day |
| B-025 | ABUSE | Risk scoring job in dry-run mode (9.2) | B-019 | Hourly scores written; no enforcement; weekly report |
| B-026 | CLI | Telemetry opt-out + event batching (7.4) | B-015 | `telemetry false` sends nothing (verified by proxy log) |
| B-027 | GROWTH | Landing page + docs + privacy explainer | M-003 | Live on domain; install in one command |
| B-028 | INFRA | Distribution: npm, Homebrew tap, curl installer, release binaries | B-015 | Fresh macOS/Linux/Windows install in < 2 min |
| M-010 | LEGAL | Draft ToS, Privacy Policy, Ad Policy, AUP | M-002 | Drafts in `legal/`; flagged items for lawyer review |
| M-011 | BIZ | Sponsor list of 50 with contact, fit, est. budget (4.3) | — | CSV in `biz/sponsors.csv` |
| M-012 | BIZ | Flat community-sponsorship rate card + one-page media kit (4.4; no CPM/verified-impression claims) | M-001 | PDF + markdown |
| M-013 | GROWTH | Recruit 100–300 beta users (Godot Discord, r/godot, itch.io devlog, OSDF audience) | B-027 | Waitlist ≥ 300; invites sent |
| M-014 | BIZ | Gravity publisher program — **paused** (signup/outreach needs Mikey; terms vs contextual-only unresolved); research/document only | — | Terms documented; no application without Mikey |

### Phase 3 — Monetize + launch (weeks 7–12)
| ID | Lane | Task | Deps | Acceptance |
|---|---|---|---|---|
| B-030 | ADS | Gravity integration in waterfall (contextual-only) | M-014, B-021 | Fill rate and eCPM visible in dashboard |
| B-031 | ADS | Affiliate cards on `task:deploy` etc. (8.5) | B-022 | Links tagged; clicks tracked |
| B-032 | BACKEND | Plus tier via Stripe Checkout; webhook updates tier | M-020 | Test purchase upgrades tier and removes ads within 1 min |
| B-034 | ABUSE | Enforce risk actions after dry-run review | B-025 | False-positive rate < 2% on reviewed sample |
| B-036 | ADS | Advertiser self-serve form + approval queue (8.6) | B-032 | One external campaign live end-to-end |
| M-020 | LEGAL | Form California LLC, EIN, business bank, domain email — **deferred until revenue covers it** | M-003, first revenue | Entity docs in vault (not repo) |
| M-021 | BIZ | **Top BIZ task:** pitch 10 dev-tool sponsors now (transparency angle + waitlist); close first paying sponsor before paid models turn on | M-011, M-012 | Pitches sent (needs Mikey for outreach); first payment received opens the pool gate |
| M-022 | BIZ | Apply for zero-cost credits not requiring an LLC; list LLC-requiring ones + cost for Mikey | — | Applications submitted (needs Mikey for signups); tracker updated |
| M-023 | GROWTH | Public launch: Show HN, r/LocalLLaMA, r/godot, Godot forums, X/Bluesky devs, Cline-refugee messaging around Jan 15, 2027 | B-034, M-010 | Launch post live; DAU tracked |
| M-024 | BIZ | Week-12 review: apply decision rule, update model with real data, go/no-go on scaling | B-024 | Written review in `biz/reviews/week-12.md` |

---

## 14. Go-to-market

- **Pre-launch:** waitlist on landing page; devlog posts on itch.io; OSDF and Urist audiences (Mikey's projects) as seed users.
- **Timing hook:** Cline's free models end **Jan 15, 2027** → "free agent, no code sent to advertisers" messaging aimed at displaced users.
- **Channels:** Show HN, r/godot, r/gamedev, r/LocalLLaMA, Godot Discord/forums, GDQuest community, Bluesky/X dev circles, YouTube Godot tutorial creators (sponsorship swap: free Plus accounts for mentions).
- **Content:** "How we keep your code private while showing ads" technical post; monthly public cost/revenue transparency report (builds trust, differentiates from Freebuff/freecode).
- **Referral:** +20% daily cap for 7 days per referred active user (cap the bonus to avoid farming).

---

## 15. Budget (first 6 months, bootstrapped)

| Item | Estimate |
|---|---|
| Cloudflare Workers Paid | $5/mo, only if Mikey approves |
| Domain | ~$12/yr, only if Mikey approves |
| California LLC (first year) | ~$870 ⚠ verify — **deferred until revenue covers it** |
| Beta inference | **$0 — cancelled.** Paid Free inference only from the revenue-pegged pool (5.6) |
| Post-launch inference | Funded only by revenue/credits already received; pool $0 until a sponsor/ad network has paid |
| Fingerprint/phone verification | Use only on high-risk signups; free tiers first |
| Stripe | 2.9% + 30¢ per transaction |
| **Hard out-of-pocket cap** | **$10/month total** (currently $0 provisioned) |

Nothing may be provisioned that can exceed the cap without Mikey's written approval; no auto-recharge/auto-scaling/pay-as-you-go beyond it. Credits (Section 12): zero-cost, no-LLC programs first.

---

## 16. Risks and mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Sponsor revenue far below assumptions / free tier feels thin (~2.2M funded tokens vs 8.6M median day at mid revenue) | High | High | State it plainly (3.3); BYOK full-power path; Godot wedge for adoption; flat sponsorships; pool grows only with received revenue; strict caps |
| Inference price changes / promo models disappear | Medium | High | $-denominated caps; multi-provider routing; config-driven model list |
| Abuse/account farming drains budget | High | High | GitHub age gate, device IDs, risk scoring, kill-switch |
| Provider ToS action (resale interpretation) | Low–Medium | High | No compatible endpoint, client-bound tokens, written confirmation (M-002) |
| Freebuff/others copy the privacy angle | Medium | Medium | Niche depth (Godot), community, transparency reports |
| Forks strip ads | High (trivially possible) | Low–Medium | Accepted: MIT fork can hide the sponsor line and spoof min-version, so sponsorships are flat community support, never CPM/verified impressions (4.4); signed ad-render receipts are a future option only |
| Trust damage from ads | Medium | High | Ads outside model output, contextual tags only, public privacy doc |
| Solo-founder bandwidth | High | Medium | Agent team + this backlog; cut Phase 3 scope if needed |
| Legal/privacy (CCPA, GDPR) | Low early | High later | Contextual-only ads, GPC, EU geo-limit, LLC |

---

## 17. Open questions (for Mikey / BIZ / LEGAL)

1. Brand identity for Busker (logo, tagline, domain).
2. CLI license: MIT (recommended) vs source-available.
3. ~~Godot-first niche launch, or general launch with Godot as a feature?~~ **Decided 2026-12-23: Godot tooling at launch (3.5/B-035) — it is the reason to switch from plain OpenCode.**
4. Plus price point: $5 vs $8.
5. GPT‑6 Luna as fallback — keep only if M-002 confirms terms.
6. ~~Opt-in data-sharing for higher caps?~~ **Decided 2026-12-23: yes, labs only, per 4.5 — off by default, per-repo, never sponsors. "Agentic ads" still default no.**
7. Entity and business-banking path.
8. EU: block, BYOK-only, or full GDPR compliance at launch?

---

## 18. Research gaps to close (Track M)

- ⚠ Real CTR/eCPM for terminal ads (only Freebuff aggregate exists). Get from Gravity and beta.
- ⚠ Freebuff advertiser list and hour tiers (from search excerpts; their docs page 404'd).
- ⚠ Affiliate conversion rates for dev tools from a CLI placement.
- ⚠ Groq/Cerebras pricing; TLDR newsletter and dev-YouTube rates (excerpts only).
- ⚠ GDPR requirements and LLC costs with sources.
- ⚠ Whether Hostinger/other affiliate programs permit CLI placements.
- ⚠ Phind status; freecode.sh and DeepAI revenue.

---

## 19. Sources (fetched unless marked)

Competitors
- https://freebuff.com/blog/freebuff-series-a
- https://freebuff.com/blog/how-is-freebuff-free
- https://freebuff.com/trust · https://freebuff.com/terms-of-service · https://freebuff.com/privacy-policy
- https://github.com/codebuffai/freebuff · PRs #527, #534
- https://deepwiki.com/CodebuffAI/freebuff/1.2.4-ads-sponsored-proposals-and-gravity-index
- https://theforloops.com/posts/freebuff-review-ad-supported-coding-agent-real-cost
- https://freecode.sh/how-its-free · https://freecode.sh/docs/usage-limits
- http://deep.ai/chat/ai-code
- https://opencode.ai/docs/console/models
- https://kilo.ai/docs/getting-started/using-kilo-for-free
- https://enjoyagentic.com/blog/cline-replit-january-15 (third-party summary)
- https://openai.com/index/expanding-access-to-ai-with-chatgpt-ads/
- https://aiadstracker.com/copilot-ads
- https://searchengineland.com/perplexity-stops-testing-advertising-469452
- https://openrouter.ai/terms/stealth

Economics
- https://api-docs.deepseek.com/quick_start/pricing
- https://docs.fireworks.ai/serverless/pricing
- https://openrouter.ai/qwen/qwen3-coder
- https://developers.openai.com/api/docs/pricing
- https://aistudio.google.com/docs/pricing
- https://openrouter.ai/docs/api_reference/limits
- https://standardcompute.com/agent-burn-index
- https://dev.to/vibefriends/1381-trillion-tokens-across-36-ai-coding-tools-what-30-days-of-real-developer-logs-show-2lcc
- https://code.claude.com/docs/en/costs
- https://www.ethicalads.io/advertisers/pricing · https://www.ethicalads.io/publishers/faq/
- https://www.carbonads.net/more-info · https://www.carbonads.net/faq
- https://changelog.com/sponsor/pricing
- http://www.digitalocean.com/affiliates · https://railway.com/affiliate-program.md · https://www.hostinger.com/affiliates/faqs
- https://digiday.com/marketing/everything-is-coming-down-chatgpt-ads-are-getting-cheaper/

Build / legal / credits
- https://github.com/anomalyco/opencode/blob/dev/LICENSE
- https://github.com/anomalyco/opencode/issues/59781
- https://code.claude.com/docs/en/legal-and-compliance
- https://developers.cloudflare.com/workers/platform/pricing/
- https://developers.cloudflare.com/ai-gateway/features/policies
- https://docs.trygravity.com/introduction/how-it-works
- https://www.ftc.gov/business-guidance/resources/native-advertising-guide-businesses
- https://www.fenwick.com/insights/publications/ftc-outlines-five-donts-for-ai-chatbots
- https://commentllm.com/blog/can-you-resell-ai-api-access
- https://openrouter.ai/terms
- https://privacy.ca.gov/laws-and-regulations/monetary-thresholds-in-the-ccpa
- https://www.cloudflare.com/forstartups/ · https://aws.amazon.com/startups/credits · https://cloud.google.com/startup/benefits
- https://www.together.ai/startup-accelerator · https://openrouter.ai/startups

Free model catalog (ADR-0010, fetched 2026-12-23)
- https://openrouter.ai/api/v1/models · https://openrouter.ai/docs/api-reference/limits (free-model request caps)
- https://integrate.api.nvidia.com/v1/models · https://models.dev/api.json (NVIDIA tool/context metadata)

_End of plan.md_
