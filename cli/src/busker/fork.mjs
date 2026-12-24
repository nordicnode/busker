// Busker overlay on the OpenCode fork (cli/upstream, pin in cli/README.md).
// Rebrand is overlay-only: binary name `busker`, BYOK config, Godot pack.
// No prompt mutation (docs/CACHING.md); upstream LICENSE kept intact.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  resolveBuskerConfig,
  scrubEnv,
  validateForkConfigContent,
} from "./env-config-ad.mjs";
import { applyRoutePin, normalizeRoute, parseForkRoute } from "./route-pin.mjs";
import {
  BLOCKING_CONFIG_ISSUES,
  atomicWritePrivateFile,
  readUserConfig,
} from "./user-config.mjs";
import {
  freeModelsEnabled,
  freeProvidersConfig,
  loadCatalogSync,
  stealthBlocked,
} from "./free-models.mjs";
import {
  detectGodotProject,
  forkInstalled,
  godotPackPath,
  prewarmMarkerPath,
} from "./fork-light.mjs";

export {
  FIRST_RUN_NOTICE,
  FORK_COMMANDS,
  UPSTREAM_PIN,
  detectGodotProject,
  forkDepsInstalled,
  forkInstalled,
  forkReadiness,
  godotPackPath,
  isPrewarmed,
  markPrewarmed,
  prewarmMarkerPath,
  shellQuotePath,
  upstreamCliDir,
  upstreamDir,
} from "./fork-light.mjs";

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
  const base = JSON.stringify(config);
  // Free model catalog (ADR-0010): openrouter-free / nvidia-free from
  // the cached (or bundled) catalog. Failure-isolated: if anything
  // about it fails the self-check below, the plain BYOK config still
  // goes in, so a bad catalog can never take the user's own
  // providers down with it.
  const free = freeProvidersFragment(env);
  if (free) {
    const withFree = JSON.stringify({ ...config, provider: { ...config.provider, ...free } });
    if (validateForkConfigContent(withFree).ok) return withFree;
  }
  // Self-check: injected config is env references only, never a
  // literal secret, remote, or sharing enablement.
  return validateForkConfigContent(base).ok ? base : undefined;
}

/** openrouter-free / nvidia-free provider entries, or null. Never throws. */
export function freeProvidersFragment(env = process.env) {
  try {
    if (!freeModelsEnabled(env)) return null;
    const { catalog } = loadCatalogSync({ env });
    const fragment = freeProvidersConfig(catalog, {
      blockStealth: stealthBlocked(env, readUserConfig(env).config),
    });
    return Object.keys(fragment).length ? fragment : null;
  } catch {
    return null;
  }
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
 * of project root + session selector — no path or repo name on disk
 * beyond the cache dir itself, and the file holds only route id,
 * epoch, and (when known) the session id it belongs to.
 *
 * Project root, not raw cwd: users run from scripts/ and other
 * subdirs, and a pin keyed by the exact cwd was invisible when the
 * same session resumed from the project root (or vice versa), so
 * the resumed session drifted onto config-default routing. Godot
 * root wins, then the nearest .git ancestor, then cwd itself.
 * Pins written before root keying are still read as a fallback.
 */
export function projectRootForPin(cwd = process.cwd()) {
  const godot = detectGodotProject(cwd);
  if (godot.isGodot && godot.root) return godot.root;
  let dir = resolve(cwd);
  for (let depth = 0; depth < 64; depth++) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(cwd);
}

function pinFilePath(env, projectKey, session) {
  const key = createHash("sha256")
    .update(`${projectKey}\0${session ?? "default"}`)
    .digest("hex");
  return join(dirname(prewarmMarkerPath(env)), "route-pins", `${key}.json`);
}

export function routePinPath(env = process.env, cwd = process.cwd(), session = null) {
  return pinFilePath(env, projectRootForPin(cwd), session);
}

const MAX_PIN_BYTES = 4096;
const PIN_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function readPinFile(path) {
  let raw;
  try {
    const st = statSync(path);
    if (!st.isFile() || st.size > MAX_PIN_BYTES) return { pin: null, corrupt: true };
    raw = readFileSync(path, "utf8");
  } catch (error) {
    // Absent is a fresh session; anything else unreadable is
    // corrupt state the caller may want to surface.
    return { pin: null, corrupt: error?.code !== "ENOENT" };
  }
  try {
    const parsed = JSON.parse(raw);
    const route = normalizeRoute(parsed?.route);
    // Strict: a stored route must already be in canonical form and
    // the epoch a real generation. The old reader accepted epoch 0
    // and junk routes, and pinRoute then refused the whole run as
    // "invalid --model" even when the user passed a valid route.
    if (
      !route ||
      route.id !== parsed.route ||
      !Number.isSafeInteger(parsed.epoch) ||
      parsed.epoch < 1 ||
      parsed.epoch >= Number.MAX_SAFE_INTEGER
    ) {
      return { pin: null, corrupt: true };
    }
    return {
      pin: {
        route,
        epoch: parsed.epoch,
        session:
          typeof parsed.session === "string" && PIN_SESSION_ID.test(parsed.session)
            ? parsed.session
            : null,
      },
      corrupt: false,
    };
  } catch {
    return { pin: null, corrupt: true };
  }
}

/** Pin plus whether a pin file existed but was unreadable/junk. */
export function inspectRoutePin(env = process.env, cwd = process.cwd(), session = null) {
  const root = projectRootForPin(cwd);
  const primary = readPinFile(pinFilePath(env, root, session));
  if (primary.pin || resolve(cwd) === root) return primary;
  // Legacy fallback: pins keyed by raw cwd before root keying.
  const legacy = readPinFile(pinFilePath(env, resolve(cwd), session));
  if (legacy.pin) return legacy;
  return { pin: null, corrupt: primary.corrupt || legacy.corrupt };
}

export function readRoutePin(env = process.env, cwd = process.cwd(), session = null) {
  return inspectRoutePin(env, cwd, session).pin;
}

export function writeRoutePin(state, env = process.env, cwd = process.cwd(), session = null) {
  try {
    const route = normalizeRoute(state?.route);
    if (
      !route ||
      route.id !== state.route.id ||
      !Number.isSafeInteger(state.epoch) ||
      state.epoch < 1
    ) {
      return false;
    }
    const record = { route: route.id, epoch: state.epoch };
    // Remember which upstream session this pin belongs to when the
    // selector is a real id, so the "last" alias can hand --continue
    // the same cache identity the named session had.
    const sessionId =
      typeof session === "string" && PIN_SESSION_ID.test(session) &&
      !["default", "last", "continue"].includes(session)
        ? session
        : typeof state.session === "string" && PIN_SESSION_ID.test(state.session)
          ? state.session
          : null;
    if (sessionId) record.session = sessionId;
    // Atomic + 0600 (user-config.mjs): a crash mid-write must not
    // leave a torn pin that blocks or misroutes the next resume.
    atomicWritePrivateFile(routePinPath(env, cwd, session), JSON.stringify(record) + "\n");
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
  // Route resolution for agent commands (docs/CACHING.md rule 5),
  // highest precedence first:
  //   1. explicit --model/-m — pins the session route; a switch
  //      bumps the cache epoch and is surfaced, never silent.
  //   2. session resume pin (--session/--continue) — re-injected so
  //      a resumed session cannot drift onto config defaults and
  //      fragment its prefix cache. --continue reads the "last"
  //      alias every pinned run updates: a fresh run creates an
  //      upstream session whose id Busker never sees, so keying
  //      only by the literal selector left --continue unpinned.
  //   3. BUSKER_DEFAULT_MODEL, then the persisted default route
  //      (`busker config set-model`) — injected and pinned like an
  //      explicit choice, so first-run BYOK setup happens once.
  // Invalid explicit/env routes and a corrupt persisted config
  // fail before spawn (values never echoed: they may be mistyped
  // keys). Other fork commands (models/auth/session/...) take no
  // route and pass through untouched.
  let pin = {
    ok: true, argv, state: null, switched: false,
    prefixStable: false, injected: false, route: null,
  };
  let cacheSession = "last";
  if (argv[0] === "run" || argv[0] === "mini") {
    const routeSel = parseForkRoute(argv);
    if (routeSel.session === "") {
      err?.write?.("busker: invalid --session (expected a session id); not starting the fork.\n");
      return Promise.resolve(1);
    }
    let storedPin = null;
    let pinCorrupt = false;
    if (pinState !== undefined) {
      storedPin = pinState;
    } else if (routeSel.session) {
      ({ pin: storedPin, corrupt: pinCorrupt } = inspectRoutePin(env, cwd, routeSel.session));
    } else if (routeSel.continue) {
      // "last" first: it is updated by every pinned run, while a
      // "continue" pin from an older resume would otherwise shadow
      // the session that actually ran most recently.
      for (const key of ["last", "continue", null]) {
        const inspected = inspectRoutePin(env, cwd, key);
        if (inspected.pin) { storedPin = inspected.pin; break; }
        pinCorrupt = pinCorrupt || inspected.corrupt;
      }
    } else {
      ({ pin: storedPin, corrupt: pinCorrupt } = inspectRoutePin(env, cwd, null));
    }
    cacheSession = routeSel.session || storedPin?.session || "last";
    if (routeSel.model !== null) {
      pin = applyRoutePin(argv, storedPin);
      if (!pin.ok) {
        err?.write?.("busker: invalid --model route (expected provider/model); not starting the fork.\n");
        return Promise.resolve(1);
      }
    } else if ((routeSel.session || routeSel.continue) && storedPin) {
      pin = applyRoutePin(argv, storedPin);
    } else {
      let defaultRoute = null;
      let envDefault;
      try { envDefault = env?.BUSKER_DEFAULT_MODEL; } catch { envDefault = "junk"; }
      if (typeof envDefault === "string" && envDefault.trim().length > 0) {
        const normalized = normalizeRoute(envDefault.trim());
        if (!normalized || normalized.id !== envDefault.trim()) {
          err?.write?.("busker: invalid BUSKER_DEFAULT_MODEL route (expected provider/model); not starting the fork.\n");
          return Promise.resolve(1);
        }
        defaultRoute = normalized.id;
      } else if (envDefault !== undefined && typeof envDefault !== "string") {
        err?.write?.("busker: invalid BUSKER_DEFAULT_MODEL route (expected provider/model); not starting the fork.\n");
        return Promise.resolve(1);
      } else {
        const userConfig = readUserConfig(env);
        const blocking = userConfig.issues.filter((issue) =>
          BLOCKING_CONFIG_ISSUES.has(issue),
        );
        if (blocking.length > 0) {
          err?.write?.(
            `busker: persisted config invalid (${blocking.join(", ")}); not starting the fork. ` +
              "Fix it or run `busker config set-model provider/model`.\n",
          );
          return Promise.resolve(1);
        }
        defaultRoute = userConfig.config.defaultRoute;
      }
      if (defaultRoute) {
        pin = applyRoutePin([argv[0], "--model", defaultRoute, ...argv.slice(1)], storedPin);
        pin = { ...pin, injected: true };
      } else {
        pin = applyRoutePin(argv, storedPin);
        if ((routeSel.session || routeSel.continue) && pinCorrupt) {
          err?.write?.(
            "busker: stored route pin unreadable; resuming unpinned. " +
              "Pass --model provider/model to re-pin this session.\n",
          );
        }
      }
    }
    argv = pin.argv;
    if (pin.route && pinState === undefined) {
      const state = { ...pin.state, session: cacheSession === "last" ? null : cacheSession };
      const keys = new Set(["last"]);
      if (routeSel.session) keys.add(routeSel.session);
      if (routeSel.continue) keys.add("continue");
      if (!routeSel.session && !routeSel.continue) keys.add(null);
      for (const key of keys) writeRoutePin(state, env, cwd, key);
    }
    if (pin.switched) {
      err?.write?.(
        `busker: route switch to ${pin.route.id} — new cache epoch ${pin.state.epoch}, ` +
          "cached prefix will be rebuilt (not reused across routes).\n",
      );
    }
  }
  // Startup heartbeat: fork boot is CPU-bound TS transpile/import and
  // produces no output until the first model response. Warm mock runs
  // measured 2026-12-23 took ~13s to first output at load ~6 on a
  // 1.5-CPU VM, and a real Gemini Godot run sat silent ~14.5 minutes
  // under contention before location boot (log 20:45:49 serve start,
  // 21:00:12 boot) — indistinguishable from hung. For non-interactive
  // `run`, pipe output through and report elapsed silence on stderr
  // every heartbeatMs so a slow start is visible as slow, not dead.
  // `models` too: prewarm bootstraps through it and a fresh-HOME
  // models measured 26-40s silent (2026-12-23), including two
  // managed-service spawn retries on a port collision.
  // Interactive commands (mini) keep inherited stdio/TTY untouched.
  // BUSKER_HEARTBEAT_MS=0 disables; default 15000.
  const heartbeat = heartbeatMs ?? resolveBuskerConfig(env).heartbeatMs;
  const watchSilence = (argv[0] === "run" || argv[0] === "models") && heartbeat > 0;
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
                .update(`${pin.route.id}\0${pin.state.epoch}\0${projectRootForPin(cwd)}\0${cacheSession}`)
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
      // openrouter-free / nvidia-free (free model catalog, ADR-0010)
      // are added by buskerConfigContent from the catalog.
    },
  };
}
