# cli/ (lane CLI)

## B-002 first runnable slice (2026-12-23)

`busker --version` runs. This is the smallest honest runnable slice,
**not yet the OpenCode fork**: a dependency-free Node shell with

- `busker --version` / `--help`
- `busker doctor` — BYOK key presence by env-var name only (values
  never printed/logged). Direct user-key providers include Anthropic
  and DeepSeek (terms risk is Busker reselling access, not a user
  plugging their own key straight to the provider; legal re-check
  pending 2026-12-23), plus OpenAI paid / Google paid / OpenRouter
  pinned. Fireworks/unpaid Busker-routed routes remain excluded.
- `busker godot` — Godot launch-wedge pack status (B-035 in
  `cli/godot/pack.md`), with one real task proven end to end:
  `cli/godot/sample-save/` "add a save system" passes
  `godot --headless --path cli/godot/sample-save --script tests/test_save_system.gd`

Run it: `node cli/bin/busker.js --version` (or `npm link` in `cli/`).
Tests: `npm test --workspace cli`.

## Exact next fork step (B-002 proper)

Upstream: https://github.com/anomalyco/opencode (MIT, default branch
`dev`, verified 2026-12-23). It is a large Bun monorepo; vendoring it
blindly into this repo would bury the Busker diff, so the import is
its own slice:

1. Pin an upstream commit on `dev`; record it here.
2. Import with `git subtree add --prefix cli/upstream <remote> <pin>
   --squash`, keeping upstream LICENSE/attribution intact.
3. Rebrand via overlay only (`cli/src/busker/*` + minimal patches):
   binary name `busker`, BYOK provider wiring (B-033), Godot pack
   (B-035), house-ad slot later (B-020). No prompt mutation
   (docs/CACHING.md).
4. Acceptance stays plan B-002: `busker --version` runs from the
   fork, upstream remote documented (this file).

Launch order (ADR-0007): BYOK direct-to-provider and $0 promo-model
routing first (visible logging/training badge + opt-in for any model
that logs/trains), house ads only. `/usage` must show today's pool,
your share, yesterday's revenue, model/provider, and real cost of the
last request (docs/TRANSPARENCY.md). Empty pool falls back to promo
models or BYOK with a clear message, never a bare hard stop.
