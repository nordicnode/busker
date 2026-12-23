// Busker overlay on the OpenCode fork (cli/upstream, pin in cli/README.md).
// Rebrand is overlay-only: binary name `busker`, BYOK config, Godot pack.
// No prompt mutation (docs/CACHING.md); upstream LICENSE kept intact.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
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

const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
const SIGNAL_NUMBERS = { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };

function defaultKillGroup(child, signal) {
  // The fork spawns its own children (standalone serve, tools). Killing
  // only the direct bun child orphans them: in the real Gemini BYOK
  // test (2026-12-23) a timed-out wrapper left bun run/serve alive and
  // they finished the edit after the timeout. The child therefore runs
  // in its own process group (detached) and signals go to the group.
  if (child.pid && process.platform !== "win32") {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Group already gone; fall through to the direct child.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Already exited.
  }
}

/**
 * Delegate to the fork via the overlay entry wrapper, preserving the
 * caller's cwd: the fork resolves the session location and project
 * config (opencode.json providers) from process.cwd(), so delegating
 * with cwd=upstream made it operate on the upstream tree and ignore
 * the user's project. See fork-entry.mjs for the JSX preload reason.
 *
 * Async (not spawnSync) so SIGINT/SIGTERM/SIGHUP to this wrapper are
 * forwarded to the fork's whole process group instead of orphaning
 * bun run/serve children. A second signal, or `graceMs` without exit,
 * escalates to SIGKILL on the group. Resolves the exit code, or
 * 128+signal when the fork died from a forwarded signal. Resolves
 * null when the fork is not installed. (SIGKILL to the wrapper itself
 * still orphans children; nothing can intercept that.)
 */
export function runFork(
  argv,
  {
    spawn: spawnFn = spawn,
    cwd = process.cwd(),
    env = process.env,
    killGroup = defaultKillGroup,
    graceMs = 5000,
    proc = process,
  } = {},
) {
  if (!forkInstalled()) return Promise.resolve(null);
  return new Promise((resolve) => {
    const child = spawnFn("bun", [forkEntryPath(), ...argv], {
      cwd,
      stdio: "inherit",
      env: forkEnv(env),
      detached: process.platform !== "win32",
    });
    let forwarded = null;
    let graceTimer = null;
    const handlers = new Map();
    const cleanup = () => {
      if (graceTimer) clearTimeout(graceTimer);
      for (const [signal, handler] of handlers) proc.removeListener(signal, handler);
    };
    for (const signal of FORWARDED_SIGNALS) {
      const handler = () => {
        if (forwarded) {
          killGroup(child, "SIGKILL");
          return;
        }
        forwarded = signal;
        killGroup(child, signal);
        graceTimer = setTimeout(() => killGroup(child, "SIGKILL"), graceMs);
        graceTimer.unref?.();
      };
      handlers.set(signal, handler);
      proc.on(signal, handler);
    }
    child.on("error", () => {
      cleanup();
      resolve(1);
    });
    child.on("close", (status, signal) => {
      cleanup();
      if (status !== null && status !== undefined) return resolve(status);
      const died = forwarded ?? signal;
      resolve(died ? 128 + (SIGNAL_NUMBERS[died] ?? 0) : 1);
    });
  });
}

/**
 * First-run / prewarm state. A fresh HOME makes the fork bootstrap its
 * database and install provider packages into its cache before the
 * first model call: real Gemini BYOK runs on 2026-12-23 exceeded
 * 120-180s with no output and looked hung. Bundling the provider deps
 * is a packaging decision (upstream node_modules is ~1.2GB locally),
 * so until then the overlay (a) warns clearly on first run and
 * (b) offers `busker prewarm` to pay the cost up front. The marker
 * lives in the user's cache dir, never in the project.
 */
export function prewarmMarkerPath(env = process.env) {
  const cache = env.XDG_CACHE_HOME || join(env.HOME || homedir(), ".cache");
  return join(cache, "busker", "prewarmed");
}

export function isPrewarmed(env = process.env) {
  return existsSync(prewarmMarkerPath(env));
}

export function markPrewarmed(env = process.env) {
  try {
    const marker = prewarmMarkerPath(env);
    mkdirSync(dirname(marker), { recursive: true });
    writeFileSync(marker, `${new Date().toISOString()}\n`);
    return true;
  } catch {
    return false;
  }
}

export const FIRST_RUN_NOTICE =
  "busker: first run — the fork bootstraps its database and installs provider packages, " +
  "which can take a few minutes with little output. It is not hung. " +
  "Run `busker prewarm` once to pay this cost up front.";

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
