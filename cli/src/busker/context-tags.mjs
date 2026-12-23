// Local coarse context-tag extraction for Busker ads (plan section 8).
//
// Privacy contract, the whole point of this module:
//   - the ONLY tags that can exist are lang / engine / task / country;
//   - values come from closed vocabularies below, never free text, so a
//     tag can never carry a prompt word, a file or project name, or any
//     other content-derived string off the machine;
//   - extraction reads ONLY the four allowlisted signal fields (plus
//     their documented aliases) from the host-supplied object. It never
//     reads prompt/code/path/repo/remote/cwd/files/messages fields —
//     they are not accessed at all, let alone returned or logged;
//   - no I/O, no clock, no network, no environment access: the host
//     supplies coarse signals it already knows (declared language,
//     model/engine family, task category, country code) and this
//     module validates/normalizes them. Country is expected from the
//     host/server geo, never derived here from IP or locale files.
//
// Unknown or malformed values are dropped silently (fail closed to
// fewer tags, untargeted house fallback), matching the backend
// sanitizeCoarseTags shape in backend/src/ads/next.mjs, but stricter:
// backend accepts any token, the client only ever emits vocabulary
// values. Extending a vocabulary is a deliberate code change reviewed
// by HAL, not something runtime data can do.

export const COARSE_TAG_KEYS = Object.freeze(["lang", "engine", "task", "country"]);

export const LANG_TAGS = Object.freeze([
  "javascript", "typescript", "python", "rust", "go", "java", "kotlin",
  "swift", "c", "cpp", "csharp", "ruby", "php", "lua", "gdscript",
  "html", "css", "sql", "shell", "powershell", "r", "scala", "haskell",
  "elixir", "erlang", "clojure", "dart", "vue", "react", "svelte",
  "zig", "nim", "perl", "objective-c", "assembly", "other",
]);

export const ENGINE_TAGS = Object.freeze([
  "claude", "gpt", "gemini", "llama", "mistral", "qwen", "deepseek",
  "grok", "local", "byok", "other",
]);

export const TASK_TAGS = Object.freeze([
  "coding", "debugging", "testing", "refactoring", "review", "docs",
  "devops", "data", "design", "writing", "research", "planning",
  "gamedev", "security", "performance", "migration", "other",
]);

const VOCAB = {
  lang: new Set(LANG_TAGS),
  engine: new Set(ENGINE_TAGS),
  task: new Set(TASK_TAGS),
};

// Host-signal aliases normalized to vocabulary values. Keys are the
// only alternate spellings accepted; anything else must already be a
// vocabulary value (case/whitespace-insensitive) or it is dropped.
const ALIASES = {
  lang: {
    js: "javascript", ts: "typescript", py: "python", golang: "go",
    rs: "rust", rb: "ruby", "c++": "cpp", "c#": "csharp", sh: "shell",
    bash: "shell", zsh: "shell", objc: "objective-c", asm: "assembly",
    postgres: "sql", mysql: "sql", sqlite: "sql",
  },
  engine: {
    anthropic: "claude", openai: "gpt", google: "gemini", meta: "llama",
    xai: "grok", ollama: "local", lmstudio: "local",
  },
  task: {
    code: "coding", debug: "debugging", test: "testing",
    refactor: "refactoring", documentation: "docs", game: "gamedev",
    perf: "performance", infra: "devops",
  },
};

// Signal field names read from the host object, per tag. This list is
// exhaustive: no other property of the input is ever accessed.
const SIGNAL_FIELDS = {
  lang: ["lang", "language"],
  engine: ["engine", "modelEngine", "modelFamily"],
  task: ["task", "taskCategory"],
  country: ["country", "countryCode"],
};

const COUNTRY = /^[A-Za-z]{2}$/;

function normalizeVocabValue(key, value) {
  if (typeof value !== "string") return null;
  const token = value.trim().toLowerCase();
  if (VOCAB[key].has(token)) return token;
  return ALIASES[key][token] ?? null;
}

function normalizeCountry(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  // "XX"/"ZZ" are the conventional unknown/reserved placeholders, not
  // a country; emitting them would be a false signal, so drop them.
  if (!COUNTRY.test(trimmed)) return null;
  const upper = trimmed.toUpperCase();
  return upper === "XX" || upper === "ZZ" ? null : upper;
}

// Extract coarse tags from host-supplied signals. Returns a plain
// object with a subset of {lang, engine, task, country} in that key
// order; {} when nothing valid is supplied (untargeted fallback).
// Extra input fields — including prompt/code/path/repo/remote — are
// ignored and never accessed.
export function extractContextTags(signals = {}) {
  const tags = {};
  if (signals === null || typeof signals !== "object" || Array.isArray(signals))
    return tags;
  for (const key of COARSE_TAG_KEYS) {
    for (const field of SIGNAL_FIELDS[key]) {
      const value = signals[field];
      if (value === undefined || value === null) continue;
      const normalized =
        key === "country" ? normalizeCountry(value) : normalizeVocabValue(key, value);
      if (normalized !== null) {
        tags[key] = normalized;
        break;
      }
      // Present but invalid: do not fall through to an alias field to
      // hunt for a value; the host's primary signal was unusable.
      break;
    }
  }
  return tags;
}

// Same extraction, named for parity with backend sanitizeCoarseTags:
// re-validating an already-extracted tag object is idempotent.
export const sanitizeContextTags = extractContextTags;

// Wire form for B-021: ["lang:javascript", "engine:claude",
// "task:coding", "country:US"] in fixed key order. Input is
// re-extracted first, so a hand-built object cannot smuggle values.
export function contextTagList(tags = {}) {
  const clean = extractContextTags(tags);
  return COARSE_TAG_KEYS.filter((key) => key in clean).map(
    (key) => `${key}:${clean[key]}`,
  );
}

// Inverse of contextTagList. Unknown prefixes (prompt:, path:, repo:,
// free text), unknown values, duplicates and malformed entries are
// dropped; first valid value per key wins.
export function parseContextTagList(list = []) {
  const tags = {};
  if (!Array.isArray(list)) return tags;
  for (const entry of list) {
    if (typeof entry !== "string") continue;
    const sep = entry.indexOf(":");
    if (sep <= 0) continue;
    const key = entry.slice(0, sep).trim().toLowerCase();
    if (!COARSE_TAG_KEYS.includes(key) || key in tags) continue;
    const value = entry.slice(sep + 1);
    const normalized =
      key === "country" ? normalizeCountry(value) : normalizeVocabValue(key, value);
    if (normalized !== null) tags[key] = normalized;
  }
  // Fixed key order regardless of list order.
  const ordered = {};
  for (const key of COARSE_TAG_KEYS) if (key in tags) ordered[key] = tags[key];
  return ordered;
}
