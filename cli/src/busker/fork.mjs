// Busker overlay on the OpenCode fork (cli/upstream, pin in cli/README.md).
// Rebrand is overlay-only: binary name `busker`, BYOK config, Godot pack.
// No prompt mutation (docs/CACHING.md); upstream LICENSE kept intact.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  resolveBuskerConfig,
  scrubEnv,
  validateForkConfigContent,
} from "./env-config-ad.mjs";
import { applyRoutePin, parseForkRoute } from "./route-pin.mjs";

export const UPSTREAM_PIN = "1b18877181a7c61336769ab1ee4e189403096872";
export const FORK_COMMANDS = ["run", "mini", "models", "auth", "mcp", "session", "stats", "acp"];

export function upstreamDir() {
  const here = dirname(fileURLToPath(import.meta.url)); // cli/src/busker
  return join(here, "..", "..", "upstream");
}

export function upstreamCliDir() {
  return join(upstreamDir(), "packages", "cli");
}

export function forkInstalled() {
  return existsSync(join(upstreamCliDir(), "src", "index.ts"));
}

/**
 * Fork dependencies are not in git: a clean checkout has the upstream
 * source but no node_modules, so the first `busker run` died inside
 * bun with a raw "Cannot find module '@opentui/solid/preload'" and no
 * hint what to do (measured on main 2026-12-23, fresh HOME, ~1s).
 * fork-entry.mjs preloads @opentui/solid, so its presence is the
 * readiness signal. `bun install --filter @opencode/cli` in
 * cli/upstream installs it at the workspace root; check the package
 * dir too in case the install layout changes.
 */
export function forkDepsInstalled(exists = existsSync, dir = upstreamDir()) {
  const candidates = [
    join(dir, "node_modules", "@opentui", "solid", "package.json"),
    join(dir, "packages", "cli", "node_modules", "@opentui", "solid", "package.json"),
    join(dir, "packages", "node_modules", "@opentui", "solid", "package.json"),
  ];
  return candidates.some((p) => exists(p));
}

/** Single-quote a path for a copy-paste shell command. */
export function shellQuotePath(path) {
  return `'${String(path).replace(/'/g, `'\\''`)}'`;
}

export function forkReadiness({ exists = existsSync, dir = upstreamDir() } = {}) {
  const installed = exists(join(dir, "packages", "cli", "src", "index.ts"));
  const deps = installed && forkDepsInstalled(exists, dir);
  return {
    installed,
    deps,
    ready: installed && deps,
    // Quoted: a checkout under a path with spaces (common on user
    // machines) made the unquoted cd fail as the very first step.
    fix: `cd ${shellQuotePath(dir)} && bun install --filter @opencode/cli`,
  };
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
export function forkEnv(env = process.env, { cwd = process.cwd() } = {}) {
  // Env scrub (env-config-ad.mjs): the fork child and its tools must
  // not inherit unrelated credentials — BUSKER_SESSION_TOKEN, cloud
  // and VCS tokens, credential-shaped values — only the BYOK
  // allowlist plus names the user explicitly allows
  // (BUSKER_ALLOW_ENV, BUSKER_ALLOW_OPENCODE_KEY=1). A user config
  // carrying a literal secret is scrubbed by value shape and no
  // config is injected in its place (fail closed).
  const config = resolveBuskerConfig(env);
  const allow = [...config.allowEnv];
  if (config.allowOpenCodeKey) allow.push("OPENCODE_API_KEY");
  const { env: scrubbed } = scrubEnv(env, { allow });
  // Empty/whitespace is not an explicit re-enable: upstream honours
  // only "1"/"true", so passing "" through would silently turn the
  // updater / models fetch back on. Only a non-empty explicit value
  // (including "0"/"false") wins over the Busker default.
  const disableFlag = (value) =>
    typeof value === "string" && value.trim().length > 0 ? value : "1";
  const out = {
    ...scrubbed,
    OPENCODE_DISABLE_AUTOUPDATE: disableFlag(scrubbed.OPENCODE_DISABLE_AUTOUPDATE),
    OPENCODE_DISABLE_MODELS_FETCH: disableFlag(scrubbed.OPENCODE_DISABLE_MODELS_FETCH),
  };
  // Google BYOK alias: AI Studio users have GEMINI_API_KEY set (the
  // AI SDK name is GOOGLE_GENERATIVE_AI_API_KEY), but the injected
  // config references GOOGLE_API_KEY, so doctor said "no key" and
  // the fork got an empty reference. Map the alias onto the
  // canonical name when that is unset/blank; an explicit
  // GOOGLE_API_KEY always wins. Value never logged.
  if (!(typeof out.GOOGLE_API_KEY === "string" && out.GOOGLE_API_KEY.trim().length > 0)) {
    for (const alias of ["GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"]) {
      if (typeof out[alias] === "string" && out[alias].trim().length > 0) {
        out.GOOGLE_API_KEY = out[alias];
        break;
      }
    }
  }
  const content = buskerConfigContent(env, cwd);
  if (content !== undefined) out.OPENCODE_CONFIG_CONTENT = content;
  // Zen/router bugfix (nordicnode008@gmail.com): a user config that
  // wins over injection must still pass the config gate — one that
  // repoints a BYOK provider at Zen/another host, references the
  // upstream or a BUSKER_* secret, or enables the upstream provider
  // is stripped, fail closed, with nothing injected in its place.
  // Valid user config (incl. custom-provider key references) is
  // untouched.
  if (
    !config.allowOpenCodeKey &&
    typeof out.OPENCODE_CONFIG_CONTENT === "string" &&
    out.OPENCODE_CONFIG_CONTENT.trim() &&
    !validateForkConfigContent(out.OPENCODE_CONFIG_CONTENT).ok
  ) {
    delete out.OPENCODE_CONFIG_CONTENT;
  }
  return out;
}

/**
 * Godot auto-detect: project.godot in the working directory or any
 * parent enables the Godot pack (cli/godot/pack.md) as fork
 * instructions. Users run busker from scripts/ and other subdirs,
 * not only the project root; cwd-only detection made doctor say
 * "no" and silently dropped the pack there. Nearest ancestor wins
 * (nested projects). Absent = no-op, nothing injected. Name read
 * for display only; root is the directory holding project.godot.
 */
export function detectGodotProject(cwd = process.cwd()) {
  let dir = resolve(cwd);
  let projectFile = null;
  // Bounded walk to the filesystem root (existsSync per level).
  for (let depth = 0; depth < 64; depth++) {
    const candidate = join(dir, "project.godot");
    if (existsSync(candidate)) {
      projectFile = candidate;
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (!projectFile) return { isGodot: false };
  const root = dir;
  let name = null;
  try {
    // Bounded read: project.godot is untrusted repo content on the
    // startup path; a huge file must not be slurped whole just to
    // find the display name (it lives in the [application] head).
    const fd = openSync(projectFile, "r");
    try {
      const buf = Buffer.alloc(64 * 1024);
      const n = readSync(fd, buf, 0, buf.length, 0);
      const match = buf.toString("utf8", 0, n).match(/config\/name="([^"]+)"/);
      if (match) {
        // The name is printed by doctor/godot: strip terminal
        // controls (ANSI/OSC/CR/bidi) a hostile repo could embed,
        // and cap the length.
        name = match[1]
          .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "")
          .slice(0, 80)
          .trim() || null;
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    // Unreadable project file still counts as a Godot project.
  }
  return { isGodot: true, name, root };
}

export function godotPackPath() {
  const here = dirname(fileURLToPath(import.meta.url)); // cli/src/busker
  return join(here, "..", "..", "godot", "pack.md");
}

/**
 * Injected fork config (OPENCODE_CONFIG_CONTENT), overlay-first:
 * BYOK providers (env references only, never key values) plus, in a
 * Godot project, the Godot pack as instructions. The user's own
 * OPENCODE_CONFIG_CONTENT always wins (returns undefined, untouched),
 * and BUSKER_DISABLE_BYOK_CONFIG=1 opts out entirely. Project
 * opencode.json still layers above this upstream, so a project's
 * own providers/models keep working.
 */
export function buskerConfigContent(env = process.env, cwd = process.cwd()) {
  // Empty/whitespace user config is no config: it must not silently
  // suppress the BYOK injection and leave the fork provider-less.
  if (
    typeof env.OPENCODE_CONFIG_CONTENT === "string" &&
    env.OPENCODE_CONFIG_CONTENT.trim().length > 0
  ) {
    return undefined;
  }
  if (resolveBuskerConfig(env).disableByokConfig) {
    return undefined;
  }
  const config = byokConfig();
  if (detectGodotProject(cwd).isGodot) config.instructions = [godotPackPath()];
  const content = JSON.stringify(config);
  // Self-check: injected config is env references only, never a
  // literal secret, remote, or sharing enablement.
  return validateForkConfigContent(content).ok ? content : undefined;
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
 * Route-pin persistence (docs/CACHING.md rule 5): one pin per
 * project+session, stored in the user's cache dir (never the
 * project, same rule as the prewarm marker). The filename is a hash
 * of cwd + session selector — no path or repo name on disk beyond
 * the cache dir itself, and the file holds only route id + epoch.
 */
export function routePinPath(env = process.env, cwd = process.cwd(), session = null) {
  const key = createHash("sha256").update(`${cwd}\0${session ?? "default"}`).digest("hex");
  return join(dirname(prewarmMarkerPath(env)), "route-pins", `${key}.json`);
}

export function readRoutePin(env = process.env, cwd = process.cwd(), session = null) {
  try {
    const parsed = JSON.parse(readFileSync(routePinPath(env, cwd, session), "utf8"));
    if (parsed && typeof parsed.route === "string" && Number.isSafeInteger(parsed.epoch)) {
      const i = parsed.route.indexOf("/");
      if (i <= 0) return null;
      return {
        route: { provider: parsed.route.slice(0, i), model: parsed.route.slice(i + 1), id: parsed.route },
        epoch: parsed.epoch,
      };
    }
  } catch { /* absent/corrupt pin = unpinned, never a crash */ }
  return null;
}

export function writeRoutePin(state, env = process.env, cwd = process.cwd(), session = null) {
  try {
    const path = routePinPath(env, cwd, session);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ route: state.route.id, epoch: state.epoch }) + "\n");
    return true;
  } catch {
    return false;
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
    heartbeatMs,
    pinState,
    out = process.stdout,
    err = process.stderr,
  } = {},
) {
  if (!forkInstalled()) return Promise.resolve(null);
  // Route pinning (docs/CACHING.md rule 5): an explicit --model pins
  // the session route; resuming a session without --model re-injects
  // the pinned route so config defaults cannot drift it mid-session
  // and fragment the prefix cache. A route switch bumps the cache
  // epoch and is surfaced on stderr, never silent. Invalid --model
  // fails before spawn (value never echoed: it may be a mistyped key).
  const routeSel = parseForkRoute(argv);
  const sessionKey = routeSel.session || (routeSel.continue ? "continue" : null);
  const storedPin = pinState !== undefined ? pinState : readRoutePin(env, cwd, sessionKey);
  const pin = applyRoutePin(argv, storedPin);
  if (!pin.ok) {
    err?.write?.("busker: invalid --model route (expected provider/model); not starting the fork.\n");
    return Promise.resolve(1);
  }
  argv = pin.argv;
  if (pin.route && pinState === undefined) writeRoutePin(pin.state, env, cwd, sessionKey);
  if (pin.switched) {
    err?.write?.(
      `busker: route switch to ${pin.route.id} — new cache epoch ${pin.state.epoch}, ` +
        "cached prefix will be rebuilt (not reused across routes).\n",
    );
  }
  // Startup heartbeat: fork boot is CPU-bound TS transpile/import and
  // produces no output until the first model response. Warm mock runs
  // measured 2026-12-23 took ~13s to first output at load ~6 on a
  // 1.5-CPU VM, and a real Gemini Godot run sat silent ~14.5 minutes
  // under contention before location boot (log 20:45:49 serve start,
  // 21:00:12 boot) — indistinguishable from hung. For non-interactive
  // `run`, pipe output through and report elapsed silence on stderr
  // every heartbeatMs so a slow start is visible as slow, not dead.
  // Interactive commands (mini) keep inherited stdio/TTY untouched.
  // BUSKER_HEARTBEAT_MS=0 disables; default 15000.
  const heartbeat = heartbeatMs ?? resolveBuskerConfig(env).heartbeatMs;
  const watchSilence = argv[0] === "run" && heartbeat > 0;
  return new Promise((resolve) => {
    const child = spawnFn("bun", [forkEntryPath(), ...argv], {
      cwd,
      stdio: watchSilence ? ["inherit", "pipe", "pipe"] : "inherit",
      env: {
        ...forkEnv(env, { cwd }),
        // Opaque cache identity for the fork/backend: route + epoch +
        // a hash key, never a path, repo name, or prompt material.
        ...(pin.route
          ? {
              BUSKER_ROUTE_ID: pin.route.id,
              BUSKER_CACHE_EPOCH: String(pin.state.epoch),
              BUSKER_PREFIX_STABLE: pin.prefixStable ? "1" : "0",
              BUSKER_CACHE_KEY: createHash("sha256")
                .update(`${pin.route.id}\0${pin.state.epoch}\0${cwd}\0${sessionKey ?? "default"}`)
                .digest("hex"),
            }
          : {}),
      },
      detached: process.platform !== "win32",
    });
    let forwarded = null;
    let graceTimer = null;
    let heartbeatTimer = null;
    const handlers = new Map();
    const cleanup = () => {
      if (graceTimer) clearTimeout(graceTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      for (const [signal, handler] of handlers) proc.removeListener(signal, handler);
    };
    if (watchSilence) {
      const started = Date.now();
      let lastOutput = started;
      const forward = (sink) => (chunk) => {
        lastOutput = Date.now();
        sink?.write?.(chunk);
      };
      child.stdout?.on("data", forward(out));
      child.stderr?.on("data", forward(err));
      heartbeatTimer = setInterval(() => {
        const silentMs = Date.now() - lastOutput;
        if (silentMs >= heartbeat) {
          err?.write?.(
            `busker: fork still starting/working — ${Math.round((Date.now() - started) / 1000)}s elapsed, ` +
              `no output for ${Math.round(silentMs / 1000)}s. Boot is CPU-bound; ` +
              `this is slow, not necessarily hung. Ctrl-C stops it.\n`,
          );
          lastOutput = Date.now();
        }
      }, heartbeat);
      heartbeatTimer.unref?.();
    }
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
    child.on("error", (error) => {
      cleanup();
      // Spawn failure (usually bun not on PATH) used to exit 1 with no
      // output at all. Name the missing piece and the fix.
      err?.write?.(
        `busker: could not start the fork (${error?.code ?? "spawn failed"}). ` +
          "Busker needs bun on PATH: https://bun.sh\n",
      );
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
  // Absolute paths only: a relative XDG_CACHE_HOME/HOME (XDG spec
  // says relative values must be ignored) put the marker under the
  // current project directory — prewarm state then varied by cwd
  // and Busker wrote into the user's repo, which the marker design
  // explicitly forbids. Fall back to the OS home dir.
  const xdg = env.XDG_CACHE_HOME;
  if (typeof xdg === "string" && isAbsolute(xdg)) return join(xdg, "busker", "prewarmed");
  const home = typeof env.HOME === "string" && isAbsolute(env.HOME) ? env.HOME : homedir();
  return join(home, ".cache", "busker", "prewarmed");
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
 * never sent to Busker. Anthropic + DeepSeek included direct-only
 * (legal cleared 2026-12-23: own key direct is not resale;
 * subscription OAuth and pooled/server routes stay excluded).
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
