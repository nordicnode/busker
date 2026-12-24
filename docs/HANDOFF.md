# Handoff

Lane ownership per plan 6.1. Do not edit another lane's files without leaving
a note here.

## 2026-12-23 - Phase 0 skeleton (B-001/B-003/B-004, local only)

- Created local monorepo skeleton at `~/workspace/busker/repo/`.
- No GitHub repo created, nothing pushed, no Cloudflare resources created,
  no secrets, no signups, no spend.
- Backend is a stub Worker: `/health`, `/v1/config`, `501` elsewhere.
- D1 migration `0001_init.sql` is plan 7.1 verbatim; verified with sqlite3.
- Kill-switch is config parsing + pure evaluation only; no enforcement.
- Owed for B-001 acceptance: GitHub repo creation + branch protection on
  `main` + CI green on GitHub Actions (needs Mikey).
- Verified locally 2026-12-23: `npm run lint`, `npm run typecheck`,
  `npm test` (4/4), sqlite3 migration syntax, `wrangler d1 migrations
  apply busker --local` (9 commands, B-003 acceptance met locally), and
  `wrangler dev` boot with `/health` 200, `/v1/config` 200,
  `/v1/agent/completions` 501 stub (B-004 local boot met).
- Still owed: real Cloudflare D1/KV/DO/Queue resources + binding IDs
  replacing `REPLACE_ME_*` (needs Mikey's account; possible spend).

## 2026-12-23 - Zero-loss funding model (ADR-0007, Mikey priority change)

Busker must never lose money. $300-500 beta inference budget and
$15/day global spend limit are cancelled; hard out-of-pocket cap
$10/month total (Workers Paid $5 + domain), currently $0 provisioned.
Paid Free/Guest inference only from revenue/credits already received,
via the revenue-pegged daily paid pool; sponsor-first (pool $0 until
a sponsor/ad network has actually paid); fail closed; radical
transparency (/usage + Open Books, docs/TRANSPARENCY.md).

Paused / re-ordered because they assumed Mikey funds inference:
- Beta inference budget $300-500: **cancelled** (plan 1, 15).
- `GLOBAL_DAILY_SPEND_LIMIT_USD` $15/day: **removed** from code,
  wrangler vars, and plan 9.5; replaced by the daily paid pool.
- Configuring paid provider keys (DeepSeek/Fireworks) before the pool
  exists and a sponsor has paid: **paused**. Provider prepaid caps =
  current pool, never auto-recharge (infra/README.md).
- B-011 proxy-to-DeepSeek as the launch path: **re-ordered** behind
  BYOK + $0 promo routing + house ads; paid routing is pool-gated.
- M-020 California LLC (~$870): **deferred** until revenue covers it.
- M-014 Gravity application and any EthicalAds/Carbon/affiliate
  signup assuming paid fill: **paused** (also needs Mikey for
  signup/outreach; Gravity terms conflict with contextual-only).
- M-022 credits: only zero-cost credits not requiring an LLC for now;
  LLC-requiring programs listed for Mikey to decide later.
- Plus tier (B-032): after revenue exists; Plus revenue feeds the pool.

Backlog order now: (1) BYOK direct CLI->provider, (2) $0 promo-model
routing with logging/training badge + opt-in, (3) house ads,
(4) revenue-pegged pool + nightly ledger job before any paid provider
key, (5) sponsor pitch (10 dev-tool sponsors, transparency angle) as
top BIZ task. Expected monthly out-of-pocket: $0 now; at most
$5 Workers Paid + ~$1 domain amortised, only if Mikey approves,
inside the $10 cap.

## 2026-12-23 - Mikey's worries: flat sponsorship, Godot wedge, docs freeze

Mikey flagged: ad stripping (MIT fork can hide the sponsor line and
spoof the minimum-version header, so impressions cannot be verified),
a thin free tier (mid $0.055/user/day funds ~2.2M tokens vs an 8.6M
median agent day), chicken-and-egg (paid models off until a sponsor
pays, sponsors want users first, day one promo+BYOK = plain OpenCode
without a wedge), and docs outrunning code (~1,300 lines of TypeScript
vs a 51 KB plan; proxy/auth/ads/CLI still stubs).

HAL decisions, now in plan.md v1.2:
- Sponsorships priced flat as community support / sponsor-of-the-week
  (floor $250/week, $500 campaign minimum), NOT CPM and NOT verified
  impressions, until signed ad-render receipts exist. Internal CPM
  figures are sizing maths only, never quoted or guaranteed. Binding
  the session token to a signed ad-render receipt per N requests is a
  future option, not a launch build.
- Godot tooling pulled from Phase 2 to launch (plan 3.5, B-035 now
  Phase 1; B-033 BYOK also Phase 1): it is the reason to switch.
- Docs/ADR freeze except launch-blocking items. No new ADR for this.
- Thin free tier stated plainly in plan 3.3; never promise a full
  median day on Free until received revenue funds it.

Backlog order now: (1) usable BYOK CLI + Godot pack into Godot devs'
hands, (2) $0 promo-model routing + house ads, (3) revenue-pegged
pool before any paid provider key, (4) flat community-sponsorship
pitch (10 dev-tool sponsors, transparency angle, no CPM/verified
claims) as top BIZ task. No spend, signups, or outreach without Mikey.

## 2026-12-23 - Data opt-in: labs only, never sponsors

Mikey's summary, recorded in plan.md v1.3 (4.5): agent traces
(prompt/tool calls/diffs/test outcome) are sought-after training data
labs pay cash/free tokens for, and opted-in users could get a larger
pool share (e.g. 3x) — easing the thin free tier. But never "send it
to sponsors": traces often are not the user's to give (employer/client
code, others' GPL code, secrets in .env), it would break the headline
"sponsors never see your code" promise, advertisers cannot use diffs,
provider terms may ban training on outputs, and CA financial-incentive
/ EU consent rules need lawyer review.

Shape if built (NOT a launch build; docs freeze otherwise): off by
default, per-repo opt-in, revocable with deletion, public
permissive-licence repos only first, local secret/PII scrub before
upload, only models whose terms allow training use (DeepSeek /
open-weight Fireworks candidates, verify), Open Books shows buyer,
amount, pool funding. Larger share funded only by lab revenue/credits
actually received (zero-loss); no promise before payment. Pitch:
"donate your traces to open models, get more free usage."

## 2026-12-23 - B-002 first runnable CLI slice

`busker --version` runs (cli/bin/busker.js, dependency-free Node).
Not yet the OpenCode fork: BYOK `doctor` (key presence by name only,
launch allowlist OpenAI/Google/OpenRouter) + Godot detection/pack
seed (B-035). Exact fork-import step in cli/README.md (upstream
anomalyco/opencode, MIT, pin + git subtree + overlay rebrand).
Tests 31 backend + 5 cli.

## 2026-12-23 - Backend completions/usage/house-ad wiring
POST /v1/agent/completions (own schema) enforces kill-switch pause + pool reserve/settle via GlobalBudget, pool $0 => promo/BYOK fallback, BYOK bypasses pool direct; GET /v1/usage pool/share/yesterday revenue/providers; GET /v1/ads/next static house Ad-Busker. No provider route/auth yet: admitted paid/promo settles $0 provider_not_configured.

- 2026-12-23 fork slice: OpenCode pin 1b18877 subtree cli/upstream (6,076 files/72MB pruned, LICENSE kept), busker overlay delegation + BYOK Anthropic/DeepSeek direct (legal re-check pending), /v1/usage share server-only, Godot save-system headless PASS. Edit-a-file proven 2026-12-23 vs local mock provider (busker run --standalone --auto --model mock/mock-1 edits hello.txt, exit 0 ~11-14s); root cause was delegation cwd=upstream ignoring project opencode.json, fixed by overlay fork-entry.mjs preload wrapper + caller cwd preserved (cli/README.md).

## 2026-12-23 - Free + stealth model catalog (ADR-0010, lane CLI; touches INFRA/LEGAL files)

New CI workflow `.github/workflows/free-models.yml` (INFRA): nightly +
manual, builds `free-models.json` and pushes it to the `catalog`
branch only on change (GITHUB_TOKEN, `contents: write`, never main).
Optional repo secret `NVIDIA_API_KEY` enables a 1-token probe for
NVIDIA models models.dev doesn't know; without it they are skipped.
Egress allowlist (LEGAL doc) gains `integrate.api.nvidia.com`
(explicit BYOK) and the catalog path on raw.githubusercontent.com.
plan.md bumped to 1.4 (Mikey authorized docs for this feature).
Owed: the catalog URL 404s while the repo is private (clients fall
back to the bundled snapshot); LEGAL to read NVIDIA's API trial terms
(plan 11.1, ⚠ UNVERIFIED); refresh the bundled snapshot at release.
