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
