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

/** Delegate to the fork: bun packages/cli/src/index.ts <args> */
export function runFork(argv, { spawn = spawnSync } = {}) {
  if (!forkInstalled()) return null;
  const result = spawn("bun", ["src/index.ts", ...argv], {
    cwd: upstreamCliDir(),
    stdio: "inherit",
    env: process.env,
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
