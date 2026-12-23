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
