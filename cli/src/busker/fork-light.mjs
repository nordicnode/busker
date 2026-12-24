// Light fork facts for the hot startup path: pin, readiness,
// Godot detection, prewarm marker. cli.mjs imports only this module
// so --version/--help/doctor/godot/usage do not pay to parse
// fork.mjs and its env-config/egress/route-pin graph (~68KB,
// measured ~80ms under load 2026-12-23) before printing anything.
// fork.mjs re-exports everything here for existing importers.
import { closeSync, existsSync, mkdirSync, openSync, readSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

