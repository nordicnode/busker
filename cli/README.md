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
- `busker config set-model provider/model` — persist the default
  BYOK route once (`$XDG_CONFIG_HOME/busker/config.json`, default
  `~/.config/busker/config.json`, atomic 0600 write, non-secret
  preferences only — keys are never stored; a secret-shaped key in
  the file is refused whole). `busker config` shows it,
  `clear-model` removes it, `doctor` reports it. Route precedence
  on `run`/`mini`: explicit `--model`/`-m` > session resume pin >
  `BUSKER_DEFAULT_MODEL` > persisted default. Session pins live in
  the cache dir keyed by project root (Godot root, else `.git`
  ancestor) + session, so resuming from a project subdir finds the
  pin; every pinned run also updates a "last" alias so
  `--continue` re-injects the last session's route instead of
  drifting onto upstream defaults. Corrupt config blocks runs that
  would need the default (explicit `--model` still proceeds;
  `set-model` is the recovery path), and a corrupt pin never blocks
  an explicit valid route.
- `busker agent` — one sponsored server-owned agent turn
  (`POST /v1/agent/completions`, plan 6.5): the Worker owns the
  system prompt, tool manifest (`busker-godot@1`) and model, so the
  CLI sends only a turn envelope, never system/messages/tools/
  model/sampling. Promo needs `--mode promo --promo-opt-in` (the
  log/train badge is shown); paid needs `--mode paid
  --max-cost-usd-micros <n>` as an explicit per-turn ceiling and
  stays pool-gated fail-closed ($0 until a sponsor has paid).
  `--attach <project-file>` adds file context (credential files and
  paths outside the project are refused). Server-issued tool calls
  execute locally with `--execute-tools` (read/glob/grep/todowrite
  inside the project directory, results continue the transcript
  automatically, `--max-tool-steps <1-32>` bounds the loop);
  write/edit/patch/shell additionally need `--approve-tools` for
  that invocation, and a batch containing an unapproved call runs
  nothing and stays pending for `--execute-pending
  --approve-tools`. Paths are confined to the project (escapes,
  symlink exits, `.git`, credential files refused), shell runs
  with a scrubbed environment (no provider keys/session token)
  and bounded timeout/output, and executed results are cached
  privately so a failed send re-sends rather than re-executing.
  Without `--execute-tools`, pending calls are printed and answered
  manually with `--tool-results <file.json>`. `--compact` asks the
  server to replace a long signed transcript (120+ items or 700k+
  chars, no pending tool calls) with a signed summary epoch
  retaining the most recent exchanges; the same promo opt-in /
  paid ceiling applies, and local state only swaps after the
  replacement validates against the transcript sent. The signed
  transcript (`history_append` +
  `history_mac`) persists 0600 in the user's state dir per session
  (default session is an opaque project-path hash; `--session id`
  and `--new-session` override), and only advances after a response
  that validates against the turn sent. Needs `BUSKER_API_URL` +
  session token; provider keys are never read or sent (BYOK stays
  fork-direct).
- Free model catalog (ADR-0010): `openrouter-free` and
  `nvidia-free` providers (user's own `OPENROUTER_API_KEY` /
  `NVIDIA_API_KEY`, direct, never via Busker) listing free
  tool-calling models from `free-models.json` (built nightly by
  `scripts/build-free-models.mjs` + `.github/workflows/free-models.yml`,
  published on the `catalog` branch). Cached 6 h in the cache dir
  (`free-models.json`), refreshed with a 2.5 s timeout only when one
  of those keys is set; else last cache, else
  `src/busker/free-models.snapshot.json`. Picker labels Free /
  Stealth / Leaving soon. `src/busker/free-models-fetch.mjs`
  (installed by `fork-entry.mjs`) falls back to the next free model
  on 404/410 and warns once before a stealth model is used;
  `busker config block-stealth on|off` or `BUSKER_BLOCK_STEALTH=1`
  hides and refuses stealth models; `BUSKER_FREE_MODELS=0` disables
  the feature; `BUSKER_FREE_MODELS_URL` points at another https
  catalog (egress-checked). Refresh the bundled snapshot at release:
  `node cli/scripts/build-free-models.mjs --out cli/src/busker/free-models.snapshot.json`.
  Curated exclusions: `catalog/denylist.json` (each with a reason).
- `busker godot` — Godot launch-wedge pack status (B-035 in
  `cli/godot/pack.md`), with one real task proven end to end:
  `cli/godot/sample-save/` "add a save system" passes
  `godot --headless --path cli/godot/sample-save --script tests/test_save_system.gd`

Run it: `node cli/bin/busker.js --version` (or `npm link` in `cli/`).
Tests: `npm test --workspace cli`.

First run from a clean checkout (smoke-tested 2026-12-23, main
`77274be`): prerequisites are Node >=22 and Bun (https://bun.sh) —
`busker doctor` reports both, plus BYOK key presence and fork
state. Fork dependencies are not in git, so install them once with
the exact command `busker doctor` prints
(`cd '<checkout>/cli/upstream' && bun install --filter @opencode/cli`),
set one BYOK env var (see `busker doctor`), then `busker prewarm`.
Until deps are installed, fork commands fail fast with that fix
instead of a raw bun module error. `npm pack` in `cli/` produces an
installable tarball (`files` allowlist: bin/src/godot/upstream +
notices; tests, scripts and census JSON stay in the repo); the
package stays `private: true` — no registry publish, packaging and
licence/D1 decisions are still open, ship NO-GO.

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

Removed after import (2026-12-23, legal): `packages/plugins/figma/skills/`
(NOTICE.md plus 14 skill dirs, 92 files) — third-party Figma content
under the Figma Developer Terms, not relicensed by OpenCode's MIT
licence, so it must not ship in the Busker artefact; and the
"OpenCode Zen" fixtures in `packages/cli/test/auth.test.ts` — Zen is
upstream's hosted inference, which Busker does not offer or ship.
Re-sync must re-apply both removals.

Also removed after import (2026-12-23): the whole
`packages/plugins/figma/` plugin. With its skills gone, the plugin's
`index.ts` still loaded `./skills/` at runtime via
`skills-source.json` if enabled, so it was dead weight and
Figma-terms adjacent; Busker does not offer Figma integration. The
row was also dropped from `packages/plugins/README.md`. Re-sync must
re-apply this removal too.

Also removed after import (2026-12-23, legal): the whole
`packages/core/src/plugin/provider/claude-agent/` plugin (57 files
with its tests, plus `packages/cli/src/claude-folder-worker.ts`).
It depended on the proprietary `@anthropic-ai/claude-agent-sdk`
("SEE LICENSE" terms) and ran the local `claude` binary — a
subscription-auth path Busker must not ship; Anthropic access is
BYOK direct API only. Unregistered from `plugin/provider.ts`, its
web-search node dropped from `plugin/internal.ts`, SDK dropped from
core dev/peer dependencies and the `#claude-agent-sdk` import map,
lockfile regenerated (921 -> 843 entries). The `@sentry/solid` /
`@sentry/vite-plugin` catalog entries were dropped in the same pass
(no package imported them; Busker ships no telemetry SDK).
`cli/scripts/check-removed-proprietary.mjs` gates both in CI.
Re-sync must re-apply these removals. LGPL components remain and are
not removed: `@opentui/core-*` is the TUI core and `@img/sharp-*`
image handling — isolate as separately-licensed native components
with source offer before distribution; ship stays NO-GO.
`cli/scripts/lgpl-isolation.mjs` gates this: every LGPL row in the
SBOM must be sharp/libvips (14, remove-or-isolate) or
`@opentui/core-*` (8, isolate-notice-gated); a new LGPL family
fails, and `--strict` fails while any LGPL row remains.
`cli/scripts/asset-provenance.mjs` requires a complete
source/licence/holder record before any font/audio asset ships
(census: font 2, audio 91, cleared 0, all excluded).
`cli/scripts/deps-prune.mjs` plans single-target packaging prune
(linux-x64: keep 683, prune 149 incl. sharp whole, flag 11 duplicate
rows, UNKNOWN 0);
plan only, packaging decision still open.

Patched after import (2026-12-23, caching shared head,
docs/CACHING.md rule 2): the system prompt embedded absolute paths,
so the head differed per user/project and provider prefix caches
could not reuse it across sessions. Three minimal upstream edits,
each marked "Busker patch" in-file; re-sync must re-apply all three:

- `packages/core/src/instructions/builtins.ts` — environment block
  renders `Working directory: .` and the workspace root relative to
  it, never absolute paths (machine cwd likewise; machine name kept).
- `packages/core/src/plugin/home-memory.ts` — personal-workspace
  description renders home paths as `~/...` (outside-home XDG dirs
  stay absolute).
- `packages/core/src/reference/instructions.ts` — reference `<path>`
  renders home paths as `~/...`, outside-home paths absolute.

File tools and the shell expand `~`, and relative paths/commands
already resolve in the working directory, so nothing the model
could do before is lost; `pwd` recovers the absolute path. Project
instruction headers (`Instructions from: /abs/AGENTS.md`) remain
project-specific by design — project instructions sit after the
shared head. Upstream tests updated/added in
`packages/core/test/instructions/builtins.test.ts`,
`session-cwd-instructions.test.ts`, `reference-instructions.test.ts`
(25 pass, bun, 2026-12-23; Busker CI does not run upstream tests).

Rebrand is overlay-only (`cli/src/busker/fork.mjs`): binary name
`busker`, fork commands (`run`, `mini`, `models`, `auth`, ...) delegate
via `cli/src/busker/fork-entry.mjs` (preloads the Solid JSX runtime,
then imports upstream `packages/cli/src/index.ts`), BYOK provider
config injected as `OPENCODE_CONFIG_CONTENT` (env-var key references
only, never values; Anthropic + DeepSeek direct-only, legal cleared
2026-12-23; user's own `OPENCODE_CONFIG_CONTENT` wins,
`BUSKER_DISABLE_BYOK_CONFIG=1` opts out). In a Godot project
(`project.godot` in cwd) the Godot pack (`cli/godot/pack.md`) is
injected as fork instructions; absent, no-op. No prompt mutation beyond the
shared-head path rendering above (docs/CACHING.md). Delegation
preserves the caller's cwd: the fork
resolves the session location and project `opencode.json` from
`process.cwd()`. The overlay defaults `OPENCODE_DISABLE_AUTOUPDATE=1`
and `OPENCODE_DISABLE_MODELS_FETCH=1` for the fork child so Busker
does not phone home to upstream (opencode.ai updater, models catalog
fetch); an explicit user value for either var always wins, including
`0`/`false` to re-enable. The overlay also strips `OPENCODE_API_KEY`
from the fork child: it authenticates the upstream `opencode`
inference provider (Zen successor), which Busker does not offer and
must never route or resell; set `BUSKER_ALLOW_OPENCODE_KEY=1` to keep
it deliberately. OpenCode Console sign-in is not offered (no
credential, no Console calls), and the remote tunnel is opt-in only
(`pair --remote` / `config.remote`), never on by default.

Verified 2026-12-23: `bun install --filter @opencode/cli` in
`cli/upstream` (665 packages, Bun 1.4.4), fork
`bun src/index.ts --version` -> `opencode vlocal`,
`busker --version` -> `busker 0.1.0 (opencode fork 1b18877)`.

**Edit-a-file proven 2026-12-23** against a local mock
OpenAI-compatible provider (`mock/mock-1` in the project
`opencode.json`, package `@opencode/ai/providers/openai-compatible`,
baseURL `http://127.0.0.1:18765/v1`; mock answers the first chat
request with an `execute` tool call running
`tools.edit({path:"hello.txt",oldString:"hello",newString:"hello busker"})`,
then final text after the tool result):

```
$ timeout 60 busker run --standalone --auto --model mock/mock-1 \
    "Edit hello.txt: change hello to hello busker"
> build · mock-1
⚙ execute {"code":"return await tools.edit(...)"}
> build · mock-1
Edited hello.txt.        # exit 0, ~11-14 s
$ diff hello.txt.before hello.txt
-hello
+hello busker
```

Root cause of the earlier hang/no-provider-request: delegation ran
the fork with cwd=`cli/upstream/packages/cli`, so the session
location was the upstream tree and the project's `opencode.json`
(mock provider) was ignored. Running upstream `index.ts` directly
from a project cwd instead died on `react/jsx-dev-runtime` (Solid
JSX preload only wired via upstream bunfig/tsconfig), including in
the standalone server child, which respawns `process.argv[1]` —
hence the overlay entry wrapper, which the child respawns too.

Launch order (ADR-0007): BYOK direct-to-provider and $0 promo-model
routing first (visible logging/training badge + opt-in for any model
that logs/trains), house ads only. `/usage` must show today's pool,
your share, yesterday's revenue, model/provider, and real cost of the
last request (docs/TRANSPARENCY.md). Empty pool falls back to promo
models or BYOK with a clear message, never a bare hard stop.

## Process cleanup + first-run cold start (2026-12-23)

Real Gemini BYOK test found 2 warts, fixed overlay-only in
`src/busker/fork.mjs` + `src/cli.mjs`:

- Killing/timing-out the node wrapper orphaned bun `run`/`serve`
  children, which kept working after the timeout. Delegation is now
  async: the fork runs in its own process group and
  SIGINT/SIGTERM/SIGHUP to the wrapper are forwarded to the whole
  group, escalating to SIGKILL on a second signal or after 5 s.
  Exit code is 128+signal. (SIGKILL to the wrapper itself still
  orphans children; nothing can intercept that.)
- Fresh-HOME first runs bootstrap the fork database and install
  provider packages with minutes of near-silence, looking hung.
  Bundling provider deps is a packaging decision (upstream
  `node_modules` ~1.2 GB locally), so until then: first fork command
  prints a clear first-run notice to stderr, `busker prewarm
  [--model provider/model]` pays the cost up front (tiny BYOK probe
  from a temp dir with `--model`), `busker doctor` reports prewarm
  status, and a successful fork run marks
  `$XDG_CACHE_HOME/busker/prewarmed` (default `~/.cache/busker/`).
- Even warm, fork boot is CPU-bound TS transpile/import with no
  output until the first model response: warm mock runs measured
  2026-12-23 took ~13 s to first output at load ~6 on a 1.5-CPU VM
  (fresh HOME ~15.6 s to first request), and a real Gemini Godot
  run sat silent ~14.5 minutes under contention before location
  boot. Non-interactive `busker run` therefore heartbeats on
  stderr every 15 s of silence (elapsed + silent time;
  `BUSKER_HEARTBEAT_MS=0` disables) so slow reads as slow, not
  hung. Interactive `mini` keeps inherited stdio/TTY.

## Cache prefix-stability harness (B-018, 2026-12-23)

`node cli/scripts/cache-harness.mjs --turns 6` runs a scripted
multi-turn `busker run` session against a local mock
OpenAI-compatible provider (127.0.0.1 only, dummy key, no spend;
mock answers each turn with an `execute` edit of hello.txt, then
final text after the tool result), captures every request body, and
reports exact common-prefix bytes between consecutive main requests
plus a simulated exact-prefix cache hit ratio (tokens estimated as
bytes/4). Manual only: it needs bun plus upstream deps installed
(`bun install --filter @opencode/cli` in `cli/upstream`), which CI
does not install. CI runs the computation's unit tests on fixture
bodies (`cli/test/cache-harness.test.mjs`, 9 tests).

First real run, 2026-12-23, 6 turns, all exit 0, 69 s total:
13 requests captured (12 main, 1 auxiliary title request), hello.txt
ended `line0`..`line6`. Main bodies 30,726 -> 34,846 bytes.
System prompt identical across all 12 main requests (22,373 bytes,
1 hash); tool order identical every request
(cancel, question, skill, subagent, execute). No timestamps or
session IDs diverged inside the session: every consecutive pair
diverges exactly where history grew.

Two ratios, because wire order is not render order:

- Raw body prefix: 69.4% cumulative including cold, 73.9-76.7%
  warm. The fork's JSON puts `tools` after `messages`, so the
  unchanged ~7.7 KB tool block sits after the divergence point and
  counts as a miss. Pessimistic lower bound.
- Canonical prefix (system + tools + history, how providers render
  the prompt before tokenising): 91.1% cumulative including cold,
  98.7-99.0% warm, 98.9% from turn 5 onward.

Honest limits: mock provider, bytes/4 token estimate, canonical
rendering is an assumption about the provider, and 6 short turns
have a head-dominated prompt (22 KB system + 7.7 KB tools vs small
history). This does not prove the B-018 gate (>=90% cumulative,
>=95% turns 5-20 on the real route); it proves the fork's prompt
construction is append-only and prefix-stable in-session, which is
the property the gate depends on.

Shared-head wart fixed 2026-12-23: the system-prompt hash differed
between runs in different temp dirs because the head embedded the
home-files reference paths and the absolute working/workspace
directories (first divergence at byte 18,636 of 22,274). The three
upstream patches above render those as `~/...` / `.` / relative.
Verified: 1-turn mock runs in `/tmp/busker-head-aaaa` and
`/tmp/busker-head-bbbbbbbb-longer` (different path lengths) produce
byte-identical system prompts, 22,086 bytes, SHA-256
`2dc2f76a64d9a1830b1973b67b3b945246ddaf94a11998329f5d251206f2f4bb`
both. Compare future runs with `--root <dir>` (pins project/home
dirs, kept) — the report prints the system-prompt hash. Re-run of
the 6-turn harness after the fix: canonical 91.1% cumulative
including cold, 98.9% from request #8 onward (unchanged); raw
69.2% cumulative.

## SBOM licence inventory (2026-12-23)

`cli/SBOM.json` inventories all 843 `bun.lock` entries (24 workspace,
819 registry) but bun.lock states no per-package licence, so most
entries start UNKNOWN. `node cli/scripts/sbom-licences.mjs` queries
the public npm registry document for each unique registry
name@version and writes `cli/SBOM-licences.json`: licence known
843/843, UNKNOWN 0. The output doubles as a resume cache
(`--offline` rebuilds from cache, `--refresh` re-checks everything,
`--check` fails if stale); CI runs fixture tests only, no network.
Licences are recorded exactly as the registry states them, never
guessed; registry metadata is a scan-time snapshot publishers can
edit afterwards.

Counts by licence (843 entries): MIT 571, Apache-2.0 115, ISC 72,
BlueOak-1.0.0 15, BSD-2-Clause 14, MPL-2.0 12, LGPL-3.0-or-later 10,
MIT AND LGPL-2.1-or-later 8, BSD-3-Clause 6, MIT OR Apache-2.0 5,
apache-2.0 4 (lowercase as stated), Apache-2.0 AND
LGPL-3.0-or-later 3, CC0-1.0 2, and 1 each of
(AFL-2.1 OR BSD-3-Clause), (MIT OR CC0-1.0), 0BSD, Apache-2.0 AND
LGPL-3.0-or-later AND MIT, CC-BY-3.0, CC-BY-4.0. No SEE LICENSE
entries remain after the claude-agent-sdk removal above.

Flagged for legal before distribution: no plain GPL/AGPL. LGPL:
`@img/sharp-libvips-*` 1.2.4 (10 platform packages,
LGPL-3.0-or-later), `@img/sharp-win32-*`/`@img/sharp-wasm32` 0.34.5
(Apache-2.0 AND LGPL-3.0-or-later), `@opentui/core-*` 0.9.18
(8 platform packages, MIT AND LGPL-2.1-or-later). MPL-2.0:
`lightningcss` + 11 platform packages 1.33.0. Proprietary `@anthropic-ai/claude-agent-sdk` was
removed entirely (above). CC-BY: `caniuse-lite` (CC-BY-4.0), `spdx-exceptions`
(CC-BY-3.0). The 3 workspace packages whose manifests state no
licence (`@opencode/httpapi-codegen`, `@opencode/latex`,
`@opencode/merman`) are recorded as MIT under the upstream root
licence, with per-row provenance naming both `upstream/LICENSE` and
the silent manifest: the root LICENSE text is the MIT template, the
root manifest states MIT, and none of the 3 package directories
carries a licence/notice file stating different terms. That is the
only inheritance the generator allows — registry entries never
inherit, an unrecognised or disagreed root licence inherits nothing,
and any in-package licence file keeps the row UNKNOWN. Every
registry entry (819/819) has a stated licence. Inventory provenance,
not legal clearance; ship stays NO-GO (LGPL source offer, asset
provenance, Busker licence/D1).

## Upstream asset inventory (2026-12-23)

`node cli/scripts/asset-inventory.mjs` writes `cli/ASSETS.json`: a
deterministic inventory of every binary/media asset in `cli/upstream`
(path, extension, category, size, SHA-256, nearest ancestor licence
file, and whether a licence file exists inside the asset's own
package). Provenance is recorded as `unknown` for every asset — an
ancestor licence file is recorded, never assumed to cover the asset,
and no origin is invented. `--check` fails if the committed file is
stale; CI runs fixture tests plus the exact census below, no network.

Exact counts: 1,345 assets, 5,092,653 bytes total. By extension:
svg 1,221, mp3 46, aac 45, png 15, pdf 11, ico 2, mp4 2, ttf 1,
woff2 1, jpg 1. By category: image 1,239, audio 91, pdf 11, video 2,
font 2. Flagged for legal (audio/font/pdf/video): 106.

Only 6 licence files exist in the tree, all MIT, no NOTICE:
`LICENSE`, `packages/ui/LICENSE`, `packages/http-recorder/LICENSE`,
`packages/process-daemon/LICENSE`,
`packages/process-daemon/src/ghostty/LICENSE`, and
`script/oxlint/anti-slop/vendor/eslint-stylistic/LICENSE`.
1,329 assets have a licence file inside their own package; 16 do not
(root licence only): `packages/ai/examples/assets/hello.mp3` and
`photo.jpg`, the 11 `packages/core/test/fixtures/pdf/*.pdf` test
fixtures, and `packages/tui/test/fixture/media/` (`image.png`,
`video-long.mp4`, `video-only.mp4`).

Flagged by name for legal before distribution: fonts
`packages/ui/src/assets/fonts/Inter.ttf` (874,708 bytes) and
`JetBrainsMonoNerdFontMono-Regular.woff2` (1,060,580 bytes) — the
adjacent `packages/ui/LICENSE` is opencode's own MIT licence and does
not establish Inter/JetBrains Mono provenance. Audio: 90 files in
`packages/ui/src/assets/audio/` (alert/bip-bop/nope/staplebops/yup
sets, mp3+aac pairs) plus `packages/ai/examples/assets/hello.mp3`,
same caveat. This inventory is a census, not a clearance: ship stays
NO-GO until legal clears font/audio provenance.

## Asset build allowlist gate (2026-12-23)

`node cli/scripts/asset-gate.mjs --check` is the build-side enforcement
of the inventory above; CI runs it as its own step plus
`cli/test/asset-gate.test.mjs` (6 tests). Shipped-cleared means
non-flagged category (image only) with a licence file inside its own
package. Fonts, audio, PDF and video are flagged uncleared and always
excluded — even with a licence in package, since an adjacent MIT licence
does not establish font/audio provenance — as are images carrying only
the upstream root licence.

Exact gate result on the current tree: census 1,345 assets matching
`cli/ASSETS.json` (paths and SHA-256), shipped-cleared 1,237, excluded
108 (106 flagged + `packages/ai/examples/assets/photo.jpg` and
`packages/tui/test/fixture/media/image.png`), uncleared artefacts in
the shipped set 0, notices carried with the shipped set: `LICENSE` and
`packages/ui/LICENSE` (both verified present in the tree), plus
Busker's own `cli/NOTICE`, whose presence the gate also requires. The derived
allowlist is committed as `cli/ASSET-ALLOWLIST.json`
(`asset-gate.mjs --write` regenerates it and the matching
`cli/package.json` `files` negations; `--check` fails if stale, if
the census drifts from the expected 1,345/106/1,237/108, if any
exclusion is missing or unreasoned, or if a notice file disappears).
The artefact side is enforced too: `files` ships `upstream` whole, so
it carries an exact `!upstream/<path>` negation for each of the 108
excluded assets (verified by `npm pack --dry-run`: 6,323 → 6,215
files, 0 excluded assets and 0 font/audio/pdf/video files in the pack;
the 2 shipped-cleared `.github` logos stay out via the pre-existing
`!upstream/.github` exclusion). Before this, the allowlist was policy
on paper while the pack still carried all 108. This is enforcement of
current policy, not legal clearance: provenance is still unknown for
every asset, including the shipped images, and ship stays NO-GO until
legal review.

## Packaging prototype: compiled binary (2026-12-23)

`node cli/scripts/package-prototype.mjs` builds the fork with
upstream's own compile script (`packages/cli/script/build.ts
--single --skip-install --skip-web-ui --skip-ripgrep`: host target
only, no network installs, no web-UI archive, no ripgrep download)
and measures it against the current bun + `fork-entry.mjs` path.
Manual only (needs bun + upstream deps, like the cache harness);
CI runs the script's unit tests
(`cli/test/package-prototype.test.mjs`, 6 tests). Prototype only —
no distribution, packaging decision still Mikey's.

Measured 2026-12-23 on the 1.5-CPU VM at load ~7.5-9, fresh HOME
per run, overlay disable-flags set explicitly for both sides:

- Build: 42.7 s. Binary 245,766,320 B (234 MiB, ~102 MiB gzipped)
  vs upstream `node_modules` 1,118,797,414 B (~1.04 GiB) — the
  binary is ~4.6x smaller than the dep tree it replaces, and needs
  no bun install at runtime.
- `--version`, 3 runs each alternating: current median 2.28 s
  (2.23-2.43 s), compiled median 0.26 s (0.19-0.31 s) — 8.8x.
- One mock-provider `run --standalone --auto` turn each
  (cache-harness mock, fresh HOME + project): current first
  provider request 13.4 s, total 14.1 s; compiled first request
  4.0 s, total 4.6 s. Both exit 0, 3 requests, hello.txt edited
  correctly. (Current "first output" is the overlay first-run
  notice at ~0.1 s, not model output; first-request is the honest
  boot metric.) Compiled boot is still ~4 s to first request under
  this load — faster, not instant; the heartbeat stays worthwhile.

Honest limits: `--skip-web-ui` (no embedded web UI) and
`--skip-ripgrep` (rg must be on PATH) shrink the binary vs a full
upstream build; only the host target was built; only `--version`
and one mock `run` turn were smoke-tested (not `mini`/TUI, not a
real provider); the binary is plain upstream — overlay defaults
(autoupdate/models-fetch off, `OPENCODE_API_KEY` stripped,
heartbeat, `busker` rebrand) do not apply unless the overlay
wrapper spawns it or they are baked in, and its version string is
branch-derived (`v0.0.0-feat-...`). Default build output is
`cli/dist/package-prototype/` (gitignored), not tmpdir: the binary
filled a 512 MB tmpfs `/tmp` mid-build (ENOSPC).

## CLI usage + house ad overlay (2026-12-23)

`busker usage` reads `GET /v1/usage` from `BUSKER_API_URL` (https,
or loopback http for a local/mock backend; no default URL, nothing
phones home unset). The session JWT comes by reference only —
`BUSKER_SESSION_TOKEN` or the file named by
`BUSKER_SESSION_TOKEN_FILE` — is sent as an Authorization header to
that backend, and is never printed or echoed in errors. Output
shows tier, day, daily paid pool, yesterday's revenue, your
share/daily cap (unknown until server active-user counts exist,
never faked), and paid providers (none while the pool is $0).
`busker usage` and `busker doctor` also surface the backend's
abuse-params status from the public `GET /v1/config` (no token
sent): whether the HAL-set `ABUSE_*` limits for paid Free/Guest
are configured, or `params_unset` with the missing/invalid param
names — limit values are never shown, and an unreachable backend
renders "unknown" without failing either command.

House ads render in `cli/src/busker/overlay.mjs` as labelled
`[Ad] Sponsored` CLI chrome on stderr with an OSC8 link — separate
from model output by construction; the model never sees them.
Disabled by default on both sides (`BUSKER_HOUSE_ADS_ENABLED=1`
client-side and the backend flag; either off serves nothing), kill
switch (`BUSKER_KILL_SWITCH=1` or backend `kill_switch`) overrides,
Free/Guest only, first 3 turns suppressed, cap 6 viewable/day/user.
Placeholder/.example destinations render nothing; no destination
is invented client-side. Tests: `cli/test/overlay.test.mjs`
(mock backend, no network).

## NOTICE + egress allowlist (2026-12-23)

`cli/NOTICE` lands the legal peer's (nordicnode008@gmail.com)
attribution text: independent fork of OpenCode, non-affiliation
adjacent, upstream MIT text verbatim, fork base
`1b18877181a7c61336769ab1ee4e189403096872`, third-party rows via
THIRD_PARTY_NOTICES/in-CLI licences, unknown = exclude, SBOM flags
recorded (843/843 known, UNKNOWN 0, LGPL/MPL/CC-BY
flags above). No Busker licence is granted by the notice and no
licence file is added by assumption: licence/D1 remains Mikey's
decision. Census, not clearance; ship stays NO-GO.

Egress is default-deny (`docs/egress-allowlist.md`,
`cli/src/busker/egress.mjs`): Zen/auth/Console/inference/share,
auto-update, models catalog, app proxy, tunnel, Figma, Exa-by-default
and telemetry hosts are denied, as are unknown hosts. Only
explicitly user-configured destinations are allowed: direct BYOK
providers (Anthropic/DeepSeek/OpenAI/Google/OpenRouter, user's own
key, device → provider, never via Busker), user-configured MCP
servers, and loopback. `forkEnv` already defaults autoupdate/models
fetch off and strips `OPENCODE_API_KEY`.

## Legal code checks (2026-12-23)

Four scripts adapted from nordicnode008@gmail.com's pastes
(generate-notices, check-no-sentry, sdk-terms-check,
licence-validator). The validator paste SHA-256
(bfd8b4f0...) verified exact; the other three claimed SHA-256s did
not match the pasted bytes, so those are corrected repo-native
versions, not verbatim. The peer's asset-census/egress-classify
one-liners are not landed: asset census/gate and the egress
allowlist above already cover them, and the one-liners wrote to
/tmp and grepped the whole tree with false positives.

- `cli/scripts/generate-notices.mjs` renders
  `cli/THIRD_PARTY_NOTICES.md` from `cli/SBOM-licences.json`:
  832 packages listed, 0 blockers (the 3 UNKNOWN workspace packages
  resolved via upstream root-licence provenance above; the
  `@anthropic-ai/claude-agent-sdk*` SEE LICENSE rows were removed
  with the SDK). Licence
  inventory only — no licence texts are fabricated, `--strict`
  exits 1 while blockers remain, CI runs `--check` for freshness.
  Not legal clearance; ship stays NO-GO.
- `cli/scripts/check-no-sentry.mjs` (CI) fails if Sentry/PostHog/
  Honeycomb/Mixpanel/Amplitude/Segment SDK references appear in
  Busker's own `cli/src`, `cli/bin` or `backend/src`. The egress
  denylist, which legitimately names the telemetry hosts, is the
  one exclusion; prompt-`segment` code is not flagged.
- `cli/scripts/sdk-terms-check.mjs <registry.json>` validates
  proprietary-SDK terms rows (name/version/source/terms URL +
  SHA-256/commercial/redistribute/user-ship/telemetry/data-use/
  reviewer/expiry; expired or malformed rows fail closed). No
  registry is committed yet, so nothing reads as cleared while
  SEE LICENSE rows remain.

- `cli/scripts/licence-validator.mjs` denies shipped rows whose
  licence is UNKNOWN/UNLICENSED/LicenseRef, plain GPL/AGPL (LGPL
  is flagged for review, not denied as GPL), SSPL, BUSL, -NC/-ND,
  or SEE LICENSE. On the current SBOM: rows 843, bad 0, exit 0.
  That clears only this deny list, not distribution: LGPL source
  offer, asset provenance and Busker licence/D1 keep ship NO-GO.

Tests: `cli/test/legal-code-checks.test.mjs` (9 tests). No Busker
licence is granted or assumed by any of this; licence/D1 remains
Mikey's decision.

More validators from nordicnode008@gmail.com's 2026-12-23 pastes
(font/audio/SVG one-liners, Godot manifest sha 2851392c...,
pool reserve sha cdf25aa1...; pastes were summaries, so these
are repo-native): `asset-category-check.mjs` (font 2 + audio 91
all excluded, SVG 1,221 shipped only with in-package licence,
bad 0), `godot-manifest-validator.mjs` (shipped-cleared Godot
rows denied on UNKNOWN/NC/ND/plain-GPL etc via the shared deny
list), `pool-reserve-validator.mjs` (integer micro-USD ledger,
balance never negative, garbled rows fail closed; 100-3-10=87).
Tests: `cli/test/legal-validators.test.mjs` (4 tests). Policy
enforcement only, not legal clearance; ship stays NO-GO.

Claims/telemetry/licence-allowlist (nordicnode008@gmail.com
2026-12-23 reports; exact pastes never arrived — file send
cancelled recipient-storage-full — so repo-native, semantics per
report): `claims-register-validator.mjs` (used claim must be
registered, approved, evidenced, unexpired; banned/unregistered/
expired/pending fail closed), `telemetry-absence-scanner.mjs`
(broader vendor/beacon/collect scan of own CLI code, real tree
ok 0, plus `validateAdPayload` default-deny: coarse tags only,
code/prompt/path/repo/identity fields rejected), and
`licence-validator.mjs --allowlist` (shipped licence expressions
must be solely allowlisted permissive SPDX ids; UNKNOWN/GPL/NC/
LGPL/CC-BY/custom fail; opt-in, not CI-gated, current SBOM does
not pass it). Tests: `cli/test/legal-claims-telemetry.test.mjs`.

Telemetry consent (nordicnode008@gmail.com 2026-12-23 report;
exact paste never arrived, so repo-native, semantics per report):
`src/busker/telemetry-consent.mjs` is the gate any future
telemetry sender must pass — default-off, unknown or garbled
consent denies, an opt-out in any source (env/config/stored,
incl. `DO_NOT_TRACK`) wins over any grant, and payloads are
allowlist-only coarse aggregates (code/prompt/path/repo/identity
fields rejected, not stripped). No sender exists or is enabled;
policy enforcement only, not legal clearance; ship stays NO-GO.
Tests: `cli/test/telemetry-consent.test.mjs`.

Crash reports + support bundle (nordicnode008@gmail.com
2026-12-23 reports; exact pastes never arrived, so repo-native,
semantics per report): `src/busker/crash-report.mjs` builds a
redacted, stack-free report (error class, sanitised truncated
message, coarse context tokens, grouping fingerprint) and its
reporter sends only with explicit telemetry consent, a valid
report, and a caller-supplied sender — otherwise nothing leaves
the machine. `src/busker/support-bundle.mjs` builds a local,
allowlist-only diagnostics summary (app/platform tokens, tier,
boolean/enum settings, consent state, up to 10 validated crash
reports) rendered for the user to review; it has no sending
path. Junk or throwing getters fail both closed. Policy
enforcement only, not legal clearance; ship stays NO-GO.
Tests: `cli/test/legal-crash-support.test.mjs`.

Incident + age gates (nordicnode008@gmail.com 2026-12-23
reports; exact pastes never arrived, so repo-native):
`src/busker/incident.mjs` classifies security/privacy/spend
incidents from closed signals, computes 72-hour regulator and
24-hour escalation planning deadlines, and emits the containment
checklist; it sends and publishes nothing
(`send_authorized`/`publish_authorized` always false), and junk
records escalate instead of reading as no incident.
`src/busker/age-gate.mjs` requires a current 18+
self-attestation for Guest/Free/Plus/lab opt-in, never accepts
or stores a date of birth, and fails closed on unknown, stale,
expired or revoked attestation. Policy enforcement only, not
legal clearance; ship stays NO-GO.
Tests: `cli/test/legal-incident-age.test.mjs`.
