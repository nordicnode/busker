# Egress allowlist — default deny

Legal peer nordicnode008@gmail.com, 2026-12-23: FORK-GATE complete,
SBOM review `8cad112a`, NOTICE attribution `10454f04`, egress
`f3440c6f`. Policy code: `cli/src/busker/egress.mjs`
(`egressDecision` / `assertEgressAllowed`), tests
`cli/test/egress.test.mjs`. Attribution: `cli/NOTICE` (no Busker
licence granted; licence/D1 is Michael's decision).

Default run upstream hosted egress = 0. Anything not listed ALLOW is
denied, including unknown hosts. Kill: flip the Busker kill-switch /
remove the explicit user configuration; target under 5 minutes.

| Host + path | Purpose | Trigger | Default | Payload | Verdict |
|---|---|---|---|---|---|
| `opencode.ai/zen`, `/auth`, `/console`, `/inference` | Upstream Zen/Console/account inference | provider selection upstream | off; `OPENCODE_API_KEY` stripped unless `BUSKER_ALLOW_OPENCODE_KEY=1` | would carry prompts + key | DENY |
| `opencode.ai` update endpoints | Auto-update check | fork startup | off (`OPENCODE_DISABLE_AUTOUPDATE=1` default in `forkEnv`) | version/platform | DENY |
| `models.opencode.ai`, `models.dev` | Models catalog fetch | fork startup | off (`OPENCODE_DISABLE_MODELS_FETCH=1` default); Busker's own CI reads models.dev for the free catalog, the CLI never does | none intended | DENY |
| `opencode.ai/share`, app proxy | Session sharing / proxy | share action upstream | not offered | session content | DENY |
| `opentunnel.dev` | Remote tunnel | `pair --remote` upstream | opt-in only, never default | session traffic | DENY by default |
| `figma.com` | Figma plugin/skills | plugin load | excluded from artefact (PR #14/#15, not MIT) | design data | DENY |
| `exa.ai` | Web search | tool call upstream default | off; explicit user MCP only | query text | DENY by default |
| PostHog/Sentry/Segment/Mixpanel/Amplitude hosts | Telemetry/crash/analytics | SDK init upstream | no SDK offered; verify absent in shipped bundle | usage/crash data | DENY |
| Busker usage/ads network calls | `/v1/usage`, ad fetch | — | local counting only in v1; house ads disabled by default, no network ad call from CLI | counts only, no code/prompts | DENY from CLI |
| `api.anthropic.com`, `api.deepseek.com`, `api.openai.com`, `generativelanguage.googleapis.com`, `openrouter.ai` | Direct BYOK inference | user explicitly configured provider + own key | off until configured | selected prompt/code + Authorization header, device → provider direct, never via Busker | ALLOW explicit only |
| `integrate.api.nvidia.com` | Direct BYOK inference, `nvidia-free` provider (ADR-0010) | user's own `NVIDIA_API_KEY` | off until configured | selected prompt/code + Authorization header, device → NVIDIA direct | ALLOW explicit only |
| `raw.githubusercontent.com/nordicnode/busker/catalog/*` | Free model catalog (ADR-0010) | CLI start when the cache is >6 h old and an OpenRouter/NVIDIA key is set; `BUSKER_FREE_MODELS=0` disables | on (only that path; GET, no query) | none: no key, prompt, path or identifier | ALLOW (catalog path only) |
| `openrouter.ai` for `openrouter-free` | Free OpenRouter models, same host and key as OpenRouter BYOK (ADR-0010) | user's own `OPENROUTER_API_KEY` | off until configured | as OpenRouter BYOK | ALLOW explicit only |
| User-configured MCP server host | MCP tools | user config | off until configured | per MCP tool | ALLOW explicit only |
| `localhost` / `127.0.0.1` / `::1` | Local fork serve, mock provider in tests | local run | on | local session traffic | ALLOW |

Verification: grep/canary = 0 — clean-profile run with canary
key/prompt/code/path; hits outside the intended provider
Authorization header = 0, unknown destinations = 0. Unclassified
`opencode.ai` / telemetry hits in the tree = 0 before distribution.
