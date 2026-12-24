// Persisted Busker user config (core first-run path).
//
// One small JSON file in the user's config dir holding only
// non-secret preferences — currently the default BYOK route
// (`busker config set-model provider/model`) so a user who picked
// a provider once does not have to repeat --model on every run or
// silently drift onto upstream config defaults. Keys are never
// stored here: BYOK keys stay in env vars / the OS keychain, and a
// config file carrying a secret-shaped key is refused whole
// (fail closed, value never echoed).
//
// Light module (route-pin only, no env-config/egress graph) so
// `busker config` / `doctor` stay on the hot startup path.
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { normalizeRoute } from "./route-pin.mjs";

export const USER_CONFIG_VERSION = 1;
const MAX_CONFIG_BYTES = 16 * 1024;
const KNOWN_KEYS = new Set(["version", "defaultRoute", "blockStealth"]);
const SECRET_KEY = /(key|token|secret|password|passwd|credential|auth|cookie|session)/i;
// Issues that must stop a run that would otherwise need the
// persisted default: proceeding would silently route (and spend)
// somewhere the user did not pick. Unknown keys only warn.
export const BLOCKING_CONFIG_ISSUES = new Set([
  "config_too_large",
  "config_invalid_json",
  "config_not_object",
  "config_version_unsupported",
  "config_secret_key_refused",
  "default_route_invalid",
  "config_unreadable",
]);

/**
 * Config file path. Absolute XDG_CONFIG_HOME wins; a relative one
 * is ignored (XDG spec) rather than writing into the project.
 * HOME likewise must be absolute, else the OS home dir.
 */
export function userConfigPath(env = process.env) {
  const xdg = env?.XDG_CONFIG_HOME;
  if (typeof xdg === "string" && isAbsolute(xdg)) {
    return join(xdg, "busker", "config.json");
  }
  const home =
    typeof env?.HOME === "string" && isAbsolute(env.HOME) ? env.HOME : homedir();
  return join(home, ".config", "busker", "config.json");
}

function emptyState(path, exists, issues = []) {
  return { path, exists, config: { defaultRoute: null, blockStealth: false }, issues };
}

/**
 * Read + strictly validate the persisted config. Never throws and
 * never echoes file values back in issues (codes only): a corrupt
 * or hand-edited file reports what is wrong by code so doctor /
 * `busker config` can name the fix without leaking a pasted key.
 */
export function readUserConfig(env = process.env) {
  const path = userConfigPath(env);
  let raw;
  try {
    const st = statSync(path);
    if (!st.isFile()) return emptyState(path, true, ["config_unreadable"]);
    if (st.size > MAX_CONFIG_BYTES) return emptyState(path, true, ["config_too_large"]);
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return emptyState(path, false);
    return emptyState(path, true, ["config_unreadable"]);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyState(path, true, ["config_invalid_json"]);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return emptyState(path, true, ["config_not_object"]);
  }
  const issues = [];
  for (const key of Object.keys(parsed)) {
    if (SECRET_KEY.test(key)) issues.push("config_secret_key_refused");
    else if (!KNOWN_KEYS.has(key)) issues.push("config_unknown_key");
  }
  if (parsed.version !== undefined && parsed.version !== USER_CONFIG_VERSION) {
    issues.push("config_version_unsupported");
  }
  let defaultRoute = null;
  if (parsed.defaultRoute !== undefined && parsed.defaultRoute !== null) {
    const route = normalizeRoute(parsed.defaultRoute);
    if (route && route.id === parsed.defaultRoute) defaultRoute = route.id;
    else issues.push("default_route_invalid");
  }
  // Free model catalog (ADR-0010): hide/refuse stealth models. Not
  // blocking when junk (it only narrows choices), but reported, and
  // a junk value reads as "blocked" (the cautious reading).
  let blockStealth = false;
  if (parsed.blockStealth !== undefined) {
    if (typeof parsed.blockStealth === "boolean") blockStealth = parsed.blockStealth;
    else {
      issues.push("block_stealth_invalid");
      blockStealth = true;
    }
  }
  const blocking = issues.some((issue) => BLOCKING_CONFIG_ISSUES.has(issue));
  return {
    path,
    exists: true,
    // A blocking issue voids the whole file: never half-apply a
    // config that also carries a secret or an unparseable route.
    config: { defaultRoute: blocking ? null : defaultRoute, blockStealth },
    issues: [...new Set(issues)],
  };
}

/**
 * Atomic private write: temp file in the target directory
 * (O_EXCL, 0600), fsync, rename over the target. A symlinked
 * config (dotfiles repo) is written through to its target so the
 * link survives; the temp file lives beside the real target so
 * the rename stays on one filesystem.
 */
export function atomicWritePrivateFile(path, body) {
  let target = path;
  try {
    if (lstatSync(path).isSymbolicLink()) target = realpathSync(path);
  } catch {
    // Absent (or dangling link): write the path itself; rename
    // replaces a dangling link with a regular file.
    target = path;
  }
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.busker.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  let fd;
  try {
    fd = openSync(tmp, "wx", 0o600);
    writeFileSync(fd, body);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, target);
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* already closed */ }
    }
    // No deletion surface in the overlay (retention source scan):
    // a failed write may leave its own .tmp orphan beside the
    // target; it is never read back and names itself as temp.
    throw error;
  }
  return target;
}

/**
 * Persist the default route (or clear it with null). An explicit
 * set/clear is also the recovery path for a corrupt file: it
 * rewrites the known schema only and reports that it replaced an
 * invalid config (issue codes, never values). Returns
 * { ok, path, defaultRoute, replacedIssues } or { ok:false, error }.
 */
export function writeDefaultRoute(route, env = process.env) {
  const before = readUserConfig(env);
  let defaultRoute = null;
  if (route !== null && route !== undefined) {
    const normalized = normalizeRoute(route);
    if (!normalized || normalized.id !== route) {
      return { ok: false, error: "invalid_route", path: before.path };
    }
    defaultRoute = normalized.id;
  }
  try {
    const record = { version: USER_CONFIG_VERSION, defaultRoute };
    // Keep the stealth preference across set-model/clear-model.
    if (before.config.blockStealth) record.blockStealth = true;
    const path = atomicWritePrivateFile(before.path, JSON.stringify(record, null, 2) + "\n");
    return {
      ok: true,
      path,
      defaultRoute,
      replacedIssues: before.issues.filter((issue) =>
        BLOCKING_CONFIG_ISSUES.has(issue),
      ),
    };
  } catch {
    return { ok: false, error: "config_write_failed", path: before.path };
  }
}

/**
 * Persist the stealth-model preference (`busker config block-stealth
 * on|off`), keeping a valid default route. Same atomic 0600 write.
 */
export function writeBlockStealth(block, env = process.env) {
  const before = readUserConfig(env);
  const record = { version: USER_CONFIG_VERSION, defaultRoute: before.config.defaultRoute };
  if (block === true) record.blockStealth = true;
  try {
    const path = atomicWritePrivateFile(before.path, JSON.stringify(record, null, 2) + "\n");
    return { ok: true, path, blockStealth: block === true };
  } catch {
    return { ok: false, error: "config_write_failed", path: before.path };
  }
}

export function formatUserConfig(state) {
  const lines = [`Config: ${state.path}${state.exists ? "" : " (not created yet)"}`];
  lines.push(
    state.config.defaultRoute
      ? `Default route: ${state.config.defaultRoute} (persisted; --model and session pins win)`
      : "Default route: not set (busker config set-model provider/model)",
  );
  lines.push(
    state.config.blockStealth
      ? "Stealth models: blocked (busker config block-stealth off)"
      : "Stealth models: allowed, with a warning on first use (busker config block-stealth on to hide them)",
  );
  if (state.issues.length) {
    lines.push(
      `Config issues: ${state.issues.join(", ")} — fix the file or run ` +
        "`busker config set-model provider/model` to replace it.",
    );
  }
  return lines.join("\n");
}
