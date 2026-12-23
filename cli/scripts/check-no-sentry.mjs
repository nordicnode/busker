// Telemetry-SDK absence check for Busker's own code.
//
// Adapted from nordicnode008@gmail.com's check-no-sentry.sh paste
// (2026-12-23; claimed sha256 f61a8413... did not match the pasted
// bytes, so this is a corrected repo-native version, not verbatim).
// Crash/telemetry must stay off: no Sentry/PostHog/Honeycomb/
// Mixpanel/Amplitude/Segment SDK references in cli/src, cli/bin or
// backend/src. "segment" alone is not flagged (prompt-segment code
// in backend/src/cache.ts is unrelated); Segment the vendor is
// matched as segment.io / @segment/.
//
// Excluded by design: cli/src/busker/egress.mjs, whose default-deny
// denylist legitimately names the telemetry hosts, and this script
// plus its test, which name the vendors to forbid them. Upstream
// (cli/upstream) is not scanned here; its egress is governed by
// docs/egress-allowlist.md.
//
// Usage: node cli/scripts/check-no-sentry.mjs [dir ...]
// Exit 1 with file:line hits, else prints "ok 0".

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEFAULT_DIRS = ["cli/src", "cli/bin", "backend/src"];
export const EXCLUDED = new Set([
  "cli/src/busker/egress.mjs",
  "cli/scripts/check-no-sentry.mjs",
  "cli/test/legal-code-checks.test.mjs",
]);
export const PATTERN =
  /\b(sentry|posthog|honeycomb|mixpanel|amplitude)\b|segment\.io|@segment\//i;

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile()) yield path;
  }
}

export function scanDirs(dirs, root = repoDir) {
  const hits = [];
  for (const dir of dirs) {
    const abs = resolve(root, dir);
    if (!statSync(abs, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const file of walk(abs)) {
      const rel = relative(root, file);
      if (EXCLUDED.has(rel)) continue;
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (PATTERN.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
    }
  }
  return hits;
}

function main(argv) {
  const dirs = argv.length > 0 ? argv : DEFAULT_DIRS;
  const hits = scanDirs(dirs);
  if (hits.length > 0) {
    console.error(hits.join("\n"));
    process.exit(1);
  }
  console.log("ok 0");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
