// Runtime prerequisites for a first run from a clean checkout or an
// installed tarball (packaging/install smoke, main 77274be).
//
// Measured gaps: the fork-not-ready message told the user to run
// `bun install ...` even when bun was not on PATH at all, and doctor
// said nothing about node/bun, so the first-run fix itself failed
// with "command not found" and no hint. package.json declares
// engines node>=22 but nothing enforced or reported it.
//
// Presence only: PATH lookup, no spawning, no version probing of a
// binary we have not decided to trust yet.
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

export const MIN_NODE_MAJOR = 22;
export const BUN_INSTALL_URL = "https://bun.sh";

export function nodeMajor(version) {
  if (typeof version !== "string") return null;
  const m = /^v?(\d+)(?:\.|$)/.exec(version.trim());
  return m ? Number.parseInt(m[1], 10) : null;
}

export function nodeVersionOk(version) {
  const major = nodeMajor(version);
  return major !== null && major >= MIN_NODE_MAJOR;
}

/** Find `bun` on PATH (env.PATH / env.Path). Returns path or null. */
export function findBun(env = process.env, { exists = existsSync, platform = process.platform } = {}) {
  const pathVar = env && typeof env === "object" ? (env.PATH ?? env.Path) : null;
  if (typeof pathVar !== "string" || pathVar.length === 0) return null;
  const names = platform === "win32" ? ["bun.exe", "bun.cmd", "bun"] : ["bun"];
  for (const dir of pathVar.split(delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      try {
        if (exists(candidate)) return candidate;
      } catch {
        // A throwing exists (junk PATH entry) must not break doctor.
      }
    }
  }
  return null;
}

export function runtimeStatus(env = process.env, { nodeVersion = process.versions.node, exists, platform } = {}) {
  const bunPath = findBun(env, { exists, platform });
  return {
    node: { version: nodeVersion, ok: nodeVersionOk(nodeVersion), minMajor: MIN_NODE_MAJOR },
    bun: { found: bunPath !== null, path: bunPath },
  };
}

/** One doctor line per prerequisite. Pure formatting, no key values. */
export function formatRuntimeStatus(status) {
  const node = status.node.ok
    ? `Node: ${status.node.version} (needs >=${status.node.minMajor})`
    : `Node: ${status.node.version} — too old, Busker needs Node >=${status.node.minMajor}`;
  const bun = status.bun.found
    ? `Bun: found (${status.bun.path})`
    : `Bun: not found on PATH — install it first (${BUN_INSTALL_URL}), the fork runs on bun`;
  return [node, bun];
}
