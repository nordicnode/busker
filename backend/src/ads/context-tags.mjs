// Local coarse context-tag extraction (B-020/B-021, launch scope).
//
// The ONLY context that may accompany an ad decision is four coarse
// tags: lang / engine / task / country. This module derives them
// exclusively from coarse local signals the host already holds for
// other reasons (UI locale, engine family, task category chosen by
// the host UI, country). It never reads, infers from, or echoes
// prompt text, code, file paths, repo names/remotes, or identity:
// those keys are not accessed at all, so even a hostile object with
// throwing getters for them is safe to pass in.
//
// Extraction is deliberately lossy (coarser than the wire format):
//   lang    primary language subtag only: "en-US" -> "en",
//           "zh-Hans-CN" -> "zh" (script/region dropped from lang)
//   country ISO 3166-1 alpha-2 only: explicit country wins, else
//           the locale region ("en-GB" -> "GB"); subdivisions and
//           numeric regions ("es-419") yield nothing
//   engine  family only, version/variant stripped:
//           "gpt-5.2" -> "gpt", "claude-sonnet-4" -> "claude",
//           "llama3.1" -> "llama"; path/URL-shaped values dropped
//   task    fixed category allowlist only (TASK_TAGS); unknown or
//           free-text categories are dropped, never passed through
//
// Output is run through sanitizeCoarseTags (next.mjs) as a final
// gate, so anything this module returns is exactly what
// GET /v1/ads/next accepts. Tags do not target house creatives at
// launch; they exist so the wire shape is settled before direct
// (parked, aggregate cap Mikey #6) ever needs them. Pure and sync:
// no network, no clock, no storage, no environment access — the
// host passes signals in, nothing is read from process/env/files.

import { sanitizeCoarseTags } from "./next.mjs";

// Fixed task-category allowlist. Hosts map their own UI modes onto
// one of these; anything else extracts to no task tag at all.
export const TASK_TAGS = Object.freeze([
  "chat",
  "code",
  "debug",
  "review",
  "test",
  "refactor",
  "docs",
  "research",
  "data",
  "ops",
  "other",
]);

const TASK_ALIASES = Object.freeze({
  coding: "code",
  programming: "code",
  debugging: "debug",
  bugfix: "debug",
  code_review: "review",
  reviewing: "review",
  testing: "test",
  tests: "test",
  refactoring: "refactor",
  documentation: "docs",
  general: "chat",
  conversation: "chat",
});

// Input keys read, in priority order per tag. Nothing outside this
// table is ever accessed on the input object.
const SIGNAL_KEYS = Object.freeze({
  lang: Object.freeze(["lang", "language", "locale"]),
  engine: Object.freeze(["engine", "engineFamily", "modelFamily"]),
  task: Object.freeze(["task", "taskType", "taskCategory"]),
  country: Object.freeze(["country", "countryCode"]),
});

const MAX_SIGNAL_LENGTH = 64;

const signal = (input, keys) => {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.length <= MAX_SIGNAL_LENGTH) {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return null;
};

// BCP 47-ish: primary subtag 2-3 letters, then optional subtags.
// Returns {lang, region} with region alpha-2 or null.
function parseLocale(value) {
  if (!value) return null;
  const parts = value.split(/[-_]/);
  if (!/^[A-Za-z]{2,3}$/.test(parts[0])) return null;
  if (parts.some((p) => !/^[A-Za-z0-9]{2,8}$/.test(p))) return null;
  let region = null;
  for (const part of parts.slice(1)) {
    if (/^[A-Za-z]{2}$/.test(part)) {
      region = part.toUpperCase();
      break;
    }
  }
  return { lang: parts[0].toLowerCase(), region };
}

function extractEngine(value) {
  if (!value) return null;
  const lower = value.toLowerCase();
  // Path/URL/remote-shaped values are never an engine family.
  if (/[/\\:@\s]/.test(lower)) return null;
  // Family = leading alphabetic run: strips "-5.2", "3.1", "-sonnet-4".
  const match = /^[a-z]{2,32}/.exec(lower);
  if (!match) return null;
  // The remainder, if any, must look like a version/variant suffix,
  // not arbitrary text glued onto a family name.
  const rest = lower.slice(match[0].length);
  if (rest && !/^[-_.0-9][a-z0-9._-]*$/.test(rest)) return null;
  return match[0];
}

function extractTask(value) {
  if (!value) return null;
  const normalized = value.toLowerCase().replace(/[\s-]+/g, "_");
  if (TASK_TAGS.includes(normalized)) return normalized;
  return TASK_ALIASES[normalized] ?? null;
}

function extractCountry(value) {
  if (!value) return null;
  return /^[A-Za-z]{2}$/.test(value) ? value.toUpperCase() : null;
}

// Derive coarse tags from local signals. Accepts null/undefined/
// non-object input (returns {}). Explicit coarse fields win over
// locale-derived ones; invalid signals drop that tag only, never
// the whole set, and never throw.
export function extractContextTags(input = {}) {
  if (input === null || typeof input !== "object" || Array.isArray(input))
    return {};
  const locale = parseLocale(
    signal(input, ["locale"]) ?? signal(input, SIGNAL_KEYS.lang),
  );
  const langSignal = signal(input, ["lang", "language"]);
  const lang = (langSignal ? parseLocale(langSignal)?.lang : null) ??
    locale?.lang ??
    null;
  const country =
    extractCountry(signal(input, SIGNAL_KEYS.country)) ??
    locale?.region ??
    null;
  return sanitizeCoarseTags({
    lang: lang ?? undefined,
    engine: extractEngine(signal(input, SIGNAL_KEYS.engine)) ?? undefined,
    task: extractTask(signal(input, SIGNAL_KEYS.task)) ?? undefined,
    country: country ?? undefined,
  });
}
