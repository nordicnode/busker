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
