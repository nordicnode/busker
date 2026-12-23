// Telemetry-absence scanner + ad-payload content rejection.
//
// Repo-native selective landing of nordicnode008@gmail.com's
// telemetry work (2026-12-23; peer reported
// telemetry-absence-scanner.ts 12263B sha256
// 674a0878e4370bd838eadc2ab7310463f7bb5c255fa4a6f4f320a8fea60ca604,
// test 5551B sha256 983e7ef077553e9d54a52984dc06ebf4d9b55f35881079b48f4576e6585f7f1d,
// ok28, default-deny egress, ad payload code/prompt reject — the
// exact paste never arrived, so this is not verbatim; semantics
// follow the report). Broader than check-no-sentry.mjs (which stays
// the CI gate for the named SDKs): this also flags analytics/crash
// vendors, beacon/collect endpoints, and validates that an ad
// request payload carries coarse tags only — never code, prompts,
// paths, or repo identity. Default-deny: unknown payload keys fail.
//
// Scan scope is Busker's own CLI code (cli/src, cli/bin). Backend
// aggregate analytics (backend/src/analytics.ts, telemetry-rollup.ts)
// is allowlisted server-side counting, governed separately; upstream
// egress is governed by docs/egress-allowlist.md and egress.mjs,
// whose denylist legitimately names these hosts (excluded here).
//
// Usage: node cli/scripts/telemetry-absence-scanner.mjs [dir ...]
// Exit 1 with file:line hits, else prints "ok 0".

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEFAULT_DIRS = ["cli/src", "cli/bin"];
export const EXCLUDED = new Set([
  "cli/src/busker/egress.mjs",
  "cli/scripts/telemetry-absence-scanner.mjs",
  "cli/test/legal-claims-telemetry.test.mjs",
]);

export const VENDOR_PATTERN =
  /\b(sentry|posthog|honeycomb|mixpanel|amplitude|datadog|bugsnag|rollbar|fullstory|hotjar|plausible|umami|crashlytics|appcenter|newrelic|gtag)\b|segment\.io|@segment\/|google-analytics|googletagmanager/i;
export const ENDPOINT_PATTERN =
  /sendBeacon|\/collect\b|\/beacon\b|telemetry\.[a-z0-9-]+\.[a-z]{2,}|analytics\.[a-z0-9-]+\.[a-z]{2,}/i;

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
        if (VENDOR_PATTERN.test(line) || ENDPOINT_PATTERN.test(line)) {
          hits.push(`${rel}:${i + 1}: ${line.trim()}`);
        }
      });
    }
  }
  return hits;
}

// Ad payload contract: coarse tags only (lang/engine/task/country,
// closed vocabularies enforced by context-tags.mjs), plus the
// placement/tier facts the house-ad decision needs. Anything else —
// above all code, prompt, path, repo, file, message content — is
// rejected, not stripped, so a leaking caller fails loudly.
export const AD_PAYLOAD_KEYS = Object.freeze([
  "lang", "engine", "task", "country", "tier", "turn", "placement",
]);
export const FORBIDDEN_PAYLOAD_KEYS = Object.freeze([
  "code", "prompt", "path", "repo", "repository", "file", "files",
  "cwd", "message", "messages", "diff", "content", "text", "query",
  "remote", "branch", "email", "user", "user_id", "ip",
]);

export function validateAdPayload(payload) {
  const failures = [];
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, failures: ["payload: not an object"] };
  }
  for (const key of Object.keys(payload)) {
    if (FORBIDDEN_PAYLOAD_KEYS.includes(key)) {
      failures.push(`${key}: content/identity field must never reach ad partners`);
    } else if (!AD_PAYLOAD_KEYS.includes(key)) {
      failures.push(`${key}: unknown field (default-deny)`);
    }
  }
  for (const key of ["lang", "engine", "task", "country", "tier", "placement"]) {
    const value = payload[key];
    if (value !== undefined && (typeof value !== "string" || value.length > 32 || /\s/.test(value))) {
      failures.push(`${key}: not a coarse token`);
    }
  }
  if (payload.turn !== undefined &&
      (!Number.isInteger(payload.turn) || payload.turn < 0)) {
    failures.push("turn: not a non-negative integer");
  }
  return { ok: failures.length === 0, failures };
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
