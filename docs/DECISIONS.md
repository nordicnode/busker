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
