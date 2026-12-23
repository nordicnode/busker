<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/wordmark-dark.png">
    <img src=".github/assets/wordmark-light.png" alt="busker" width="360">
  </picture>
</p>

<p align="center">
  <strong>A free AI coding agent for your terminal.<br>Paid for by sponsors, never by your code.</strong>
</p>

<p align="center">
  <img alt="status" src="https://img.shields.io/badge/status-phase%200%20%C2%B7%20pre--alpha-F2A93B?style=flat-square&labelColor=111114">
  <img alt="price" src="https://img.shields.io/badge/price-free-FAF7F0?style=flat-square&labelColor=111114">
</p>

---

> A busker plays for free and gets paid by the crowd.
> **Busker** is a coding agent that works for free and gets paid by sponsors.

Busker gives you a capable AI pair-programmer in the terminal: it reads your
project, edits files, runs commands (with your approval) and works through
multi-step tasks. You don't pay for it. A small, clearly labelled sponsor
line next to your prompt does.

## Why Busker

- **Free, for real — and never at a loss.** Bring your own key (BYOK,
  uncapped by us) or use free promo models from day one. Paid models
  for Free accounts turn on only when sponsors have actually paid, and
  the daily pool they fund is split across Free users. No card, no
  trial clock.
- **Your code stays yours.** Sponsors never see your code, prompts, file
  names or repo — no exceptions, no toggle. Ads are picked from coarse
  tags computed on your machine (like `lang:gdscript`), and nothing else
  leaves it for ad purposes. Separately, and off by default, you may one
  day be able to donate agent traces from a repo you choose to model labs
  (never advertisers) for more free usage; until that ships, nothing is
  collected.
- **Ads stay out of the answers.** Sponsors live in their own labelled line
  above your prompt. The model never writes, recommends or mentions them.
- **Honest limits, open books.** `/usage` shows today's sponsor-funded
  pool, your share, yesterday's revenue, which provider serves you, and
  what your last request really cost. A public Open Books page lists
  revenue by source, inference spend by provider, infra cost, net,
  current sponsors and what they paid, and every cap change with its
  reason. If the pool is empty we say so, and you fall back to free
  promo models or BYOK — never a silent hard stop.
- **Made for game devs first.** First-class help for Godot and GDScript, then
  everything else.

## How it works

```text
┌──────────────────────────────────────────────────────────────┐
│ [Ad] Acme Cloud: deploy your game server in one click  acme.dev│  ← sponsor line
├──────────────────────────────────────────────────────────────┤
│ > add a save/load system to my Godot project                 │
│                                                              │
│   Reading project.godot, scenes/, autoload/...               │
│   Plan: 1) SaveManager autoload  2) serialize player state…  │
│                                                              │
│ 62% of today's free budget left · resets 00:00 PT             │
└──────────────────────────────────────────────────────────────┘
```

1. Sign in once with GitHub (`busker login`).
2. Work as you would with any coding agent.
3. A sponsor line rotates quietly above the prompt. That's the whole deal.

Want more, or no ads? **Plus** lifts the daily cap and removes ads, and
**BYOK** lets you bring your own model key.

| Plan  | Price         | Daily allowance        | Ads |
|-------|---------------|------------------------|-----|
| Free  | $0            | Free promo models; paid models from the sponsor-funded daily pool once sponsors pay | House ads first |
| Plus  | A few $ / mo  | Several times Free     | No  |
| BYOK  | $0            | Your own key, no cap from us | No  |

*Busker never spends more than it earns: paid inference for Free
accounts is funded only by revenue and credits already received. See
docs/TRANSPARENCY.md.*

## Status

**Phase 0: pre-alpha.** Busker isn't usable yet. This repo currently holds
the backend skeleton (Cloudflare Worker, D1 schema, kill-switch) and the
project scaffolding. The CLI (an OpenCode fork) is next.

| Milestone | What ships | State |
|---|---|---|
| Phase 0 | Monorepo, CI, backend skeleton, D1 schema, runtime kill-switch | ✅ in progress |
| Phase 1 | CLI fork, BYOK, Godot pack, GitHub sign-in, usage meter | ⏳ next |
| Phase 2 | Sponsor line, privacy-safe tags, private beta | ⏳ |
| Phase 3 | Plus, abuse controls, public launch | ⏳ |

Want in on the beta? Watch this repo. A waitlist is coming with the site.

## For advertisers

Reach developers in the moment they're building, with a single clean line
in their terminal. Context-only targeting (language, framework, task type),
no tracking, no code access. Sponsorship is flat community support
(sponsor-of-the-week), not CPM: the CLI is open source, so we will not
claim verified impressions we cannot honestly prove. Sponsorship details
will be published with the site.

---

## Contributing / development

### Repository layout

| Path | Lane | State |
|---|---|---|
| `cli/` | CLI | stub; OpenCode fork is B-002, not done |
| `backend/` | BACKEND | TypeScript Worker skeleton, D1 migration, runtime kill-switch |
| `dashboard/` | DATA | stub |
| `infra/` | INFRA | stub; wrangler config lives in `backend/wrangler.toml` |
| `biz/` | BIZ | stub |
| `legal/` | LEGAL | stub |
| `site/` | GROWTH | stub |
| `docs/` | all | ARCHITECTURE.md, HANDOFF.md, DECISIONS.md |

### Hard rules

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

### Local development (backend)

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

### Secrets (names only; values via `wrangler secret put`, never committed)

| Name | Purpose | State |
|---|---|---|
| `GITHUB_OAUTH_CLIENT_SECRET` | GitHub device-flow auth (client id is the `GITHUB_OAUTH_CLIENT_ID` var in wrangler.toml, empty = auth off) | not set |
| `SESSION_JWT_SECRET` | Session JWT signing | not set |
| `DEVICE_HMAC_SECRET` | HMAC key for install/machine IDs | not set |
| `DEEPSEEK_API_KEY` | Model provider | not set |
| `FIREWORKS_API_KEY` | Model provider | not set |
| `ALERT_WEBHOOK_URL` | Kill-switch alerts (50/80/100%) | not set |

Binding IDs in `backend/wrangler.toml` are `REPLACE_ME_*` placeholders until
the Cloudflare resources are created.

### Brand

Assets live in `.github/assets/`. The mark is a lowercase **b** built from
two shapes: a text cursor and a coin dropping in.

| Token | Hex |
|---|---|
| Ink | `#111114` |
| Coin (accent) | `#F2A93B` |
| Cream | `#FAF7F0` |

Wordmark typeface: a geometric sans (URW Gothic Demi in the current
artwork); outline the lettering before shipping print or merch.

---

<p align="center">
  <img src=".github/assets/icon.png" alt="" width="48"><br>
  <sub>Busker · free code, paid by the crowd</sub>
</p>
