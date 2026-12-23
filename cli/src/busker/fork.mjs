// Busker overlay on the OpenCode fork (cli/upstream, pin in cli/README.md).
// Rebrand is overlay-only: binary name `busker`, BYOK config, Godot pack.
// No prompt mutation (docs/CACHING.md); upstream LICENSE kept intact.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const UPSTREAM_PIN = "1b18877181a7c61336769ab1ee4e189403096872";
export const FORK_COMMANDS = ["run", "mini", "models", "auth", "mcp", "session", "stats", "acp"];

export function upstreamCliDir() {
  const here = dirname(fileURLToPath(import.meta.url)); // cli/src/busker
  return join(here, "..", "..", "upstream", "packages", "cli");
}

export function forkInstalled() {
  return existsSync(join(upstreamCliDir(), "src", "index.ts"));
}

export function forkEntryPath() {
  const here = dirname(fileURLToPath(import.meta.url)); // cli/src/busker
  return join(here, "fork-entry.mjs");
}

/**
 * Env for the fork child. Busker must not phone home to upstream by
 * default: the fork's updater checks opencode.ai and its models
 * catalog fetch defaults on (legal census 2026-12-23), so the overlay
 * defaults both off. An explicit user value always wins, including
 * "0"/"false" to re-enable: only unset vars get the default.
 * Upstream honours "1"/"true" for both flags
 * (packages/cli/src/services/updater.ts, server-process.ts).
 *
 * OPENCODE_API_KEY is stripped: it authenticates the upstream
 * `opencode` inference provider (Zen successor, opencode.ai/inference),
 * which Busker does not offer and must never route or resell
 * (full-tree egress grep 2026-12-23). A user who deliberately wants
 * that provider sets BUSKER_ALLOW_OPENCODE_KEY=1 to keep the key.
 * Console sign-in is likewise not offered (no credential, no Console
 * calls; no env kill-switch upstream), and the remote tunnel stays
 * opt-in only (`pair --remote` / config.remote, never default).
 */
export function forkEnv(env = process.env) {
  const out = {
    ...env,
    OPENCODE_DISABLE_AUTOUPDATE: env.OPENCODE_DISABLE_AUTOUPDATE ?? "1",
    OPENCODE_DISABLE_MODELS_FETCH: env.OPENCODE_DISABLE_MODELS_FETCH ?? "1",
  };
  if (env.BUSKER_ALLOW_OPENCODE_KEY !== "1") delete out.OPENCODE_API_KEY;
  return out;
}

/**
 * Delegate to the fork via the overlay entry wrapper, preserving the
 * caller's cwd: the fork resolves the session location and project
 * config (opencode.json providers) from process.cwd(), so delegating
 * with cwd=upstream made it operate on the upstream tree and ignore
 * the user's project. See fork-entry.mjs for the JSX preload reason.
 */
export function runFork(argv, { spawn = spawnSync, cwd = process.cwd(), env = process.env } = {}) {
  if (!forkInstalled()) return null;
  const result = spawn("bun", [forkEntryPath(), ...argv], {
    cwd,
    stdio: "inherit",
    env: forkEnv(env),
  });
  return result.status ?? 1;
}

/**
 * BYOK provider config for the fork (opencode.json fragment).
 * Direct user-key only: keys referenced by env var name, never values,
 * never sent to Busker. Anthropic + DeepSeek included (legal re-check
 * pending; terms risk is resale, not direct user-key use).
 */
export function byokConfig() {
  return {
    provider: {
      anthropic: { options: { apiKey: "{env:ANTHROPIC_API_KEY}" } },
      deepseek: { options: { apiKey: "{env:DEEPSEEK_API_KEY}" } },
      openai: { options: { apiKey: "{env:OPENAI_API_KEY}" } },
      google: { options: { apiKey: "{env:GOOGLE_API_KEY}" } },
      openrouter: { options: { apiKey: "{env:OPENROUTER_API_KEY}" } },
    },
  };
}
