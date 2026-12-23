// Absence gate for components removed on legal grounds (2026-12-23):
//
// - `@anthropic-ai/claude-agent-sdk` (+ platform packages): proprietary
//   "SEE LICENSE" terms, and its plugin ran the local `claude` binary
//   (subscription-auth path Busker must not ship). Anthropic access in
//   Busker is BYOK direct API only. The whole upstream
//   `packages/core/src/plugin/provider/claude-agent/` plugin was deleted.
// - `@sentry/*`: telemetry bundle; Busker ships no crash/telemetry SDK.
//   Only catalog entries existed; no package imported them.
//
// Re-sync from upstream must re-apply both removals; this gate fails CI
// if either creeps back via a manifest, the lockfile, or the plugin tree.
// Docs that *record* the removal (cli/README.md, cli/NOTICE) are not
// scanned — only dependency surfaces and the plugin path.
//
// Usage: node cli/scripts/check-removed-proprietary.mjs [--check]
// Exit 1 with one line per violation; prints "ok 0" when clean.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");
export const UPSTREAM_DIR = join(cliDir, "upstream");

export const BANNED_PACKAGES = ["@anthropic-ai/claude-agent-sdk", "@sentry/"];
export const BANNED_PATHS = [
  "packages/core/src/plugin/provider/claude-agent",
  "packages/core/test/plugin/provider/claude-agent",
  "packages/cli/src/claude-folder-worker.ts",
];

function manifests(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) manifests(path, out);
    else if (entry.name === "package.json") out.push(path);
  }
  return out;
}

export function checkRemovedProprietary(upstreamDir = UPSTREAM_DIR) {
  const violations = [];
  for (const rel of BANNED_PATHS) {
    if (existsSync(join(upstreamDir, rel))) violations.push(`banned path present: ${rel}`);
  }
  for (const manifest of manifests(upstreamDir)) {
    const text = readFileSync(manifest, "utf8");
    for (const banned of BANNED_PACKAGES) {
      if (text.includes(`"${banned}`)) {
        violations.push(`banned dependency ${banned} in ${manifest.slice(upstreamDir.length + 1)}`);
      }
    }
  }
  const lock = join(upstreamDir, "bun.lock");
  if (existsSync(lock)) {
    const text = readFileSync(lock, "utf8");
    for (const banned of BANNED_PACKAGES) {
      if (text.includes(`"${banned}`)) violations.push(`banned dependency ${banned} in bun.lock`);
    }
  }
  return violations;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const violations = checkRemovedProprietary();
  for (const v of violations) console.error(v);
  if (violations.length) process.exit(1);
  console.log("ok 0");
}
