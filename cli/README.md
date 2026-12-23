# cli/ (lane CLI)

## B-002 first runnable slice (2026-12-23)

`busker --version` runs from the OpenCode fork import (below) plus a
dependency-free Node overlay shell with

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

## OpenCode fork import (B-002, 2026-12-23)

Upstream https://github.com/anomalyco/opencode (MIT, branch `dev`),
pinned commit `1b18877181a7c61336769ab1ee4e189403096872`
(version 2.6.7). Imported with
`git subtree add --prefix cli/upstream --squash`, LICENSE kept intact.
Pruned before import (not part of the CLI product, 196 MB of the
344 MB tree): `packages/desktop`, `packages/cli-rs`, `packages/ai-rs`,
`packages/data`, `packages/locale`, `packages/identity`,
`packages/nav-menus`, `services/`, `sdks/`, `salesforce/`, translated
READMEs, and `packages/ai/test/fixtures` recordings. Imported tree:
6,076 files, 72 MB. Re-sync: re-pin, re-prune the same paths, subtree
pull --squash.

Rebrand is overlay-only (`cli/src/busker/fork.mjs`): binary name
`busker`, fork commands (`run`, `mini`, `models`, `auth`, ...) delegate
to `bun cli/upstream/packages/cli/src/index.ts`, BYOK provider config
(env-var key references only, Anthropic + DeepSeek direct included,
legal re-check pending). No prompt mutation (docs/CACHING.md).

Verified 2026-12-23: `bun install --filter @opencode/cli` in
`cli/upstream` (665 packages, Bun 1.4.4), fork
`bun src/index.ts --version` -> `opencode vlocal`,
`busker --version` -> `busker 0.1.0 (opencode fork 1b18877)`.

**Edit-a-file blocker (exact):** `busker run --standalone --auto
--model mock/mock-1 "Say hello" <dir>` against a local mock
OpenAI-compatible provider hangs >90 s after server DB bootstrap
(80 migrations, 53 ms) with no provider request reaching the mock.
Agent edit end-to-end is therefore NOT yet proven; next step is
diagnosing the client/server handshake after bootstrap (models
catalog fetch is the prime suspect) before any edit claim.

Launch order (ADR-0007): BYOK direct-to-provider and $0 promo-model
routing first (visible logging/training badge + opt-in for any model
that logs/trains), house ads only. `/usage` must show today's pool,
your share, yesterday's revenue, model/provider, and real cost of the
last request (docs/TRANSPARENCY.md). Empty pool falls back to promo
models or BYOK with a clear message, never a bare hard stop.
