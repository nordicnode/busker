// Log redaction: strip secrets and user content before anything is
// logged, printed in diagnostics, or attached to a support report.
//
// Selective repo-native landing of nordicnode008@gmail.com's log
// module (2026-12-23, reported 6,323 B sha256 609c4ada..., ok28;
// exact paste not received HAL-side, so this implements the reported
// rules, not verbatim bytes — precedent PR #34/#37/#53).
//
// Rules: API keys/tokens/passwords, Authorization headers, emails,
// and prompt/code/file-content fields never survive redaction.
// Unknown structured fields are kept only when they are plain
// scalars under non-sensitive keys; nested content under a
// content-bearing key is replaced wholesale, never partially kept.
// Redaction is fail-closed: junk input redacts to a placeholder,
// it never throws the original back at the caller.

export const REDACTED = "[redacted]";

const CONTENT_KEYS = new Set([
  "prompt", "prompts", "code", "content", "contents", "filecontent",
  "filecontents", "file_content", "message", "messages", "diff",
  "patch", "completion", "completions", "output", "input", "body",
  "source", "text", "transcript", "conversation", "history",
]);

const SECRET_KEY =
  /(api[-_]?key|access[-_]?token|refresh[-_]?token|auth|authorization|bearer|cookie|credential|password|passwd|passphrase|private[-_]?key|secret|session|token|^pwd$)/i;

// Content keys also match compound names (systemPrompt, user_prompt,
// fileContentText): normalised (lowercase, separators stripped) keys
// ending in a content word carry user content, never scalars to keep.
const CONTENT_SUFFIXES = [
  "prompt", "prompts", "filecontent", "filecontents", "transcript",
  "conversation", "completion", "completions",
];
function isContentKey(key) {
  const lower = key.toLowerCase();
  if (CONTENT_KEYS.has(lower)) return true;
  const normalised = lower.replace(/[-_]/g, "");
  return CONTENT_SUFFIXES.some((suffix) => normalised.endsWith(suffix));
}

const PATTERNS = [
  // URL credentials first, before the email pattern can eat half.
  /(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s:]+(?::[^/@\s]*)?@/gi,
  // Provider key shapes.
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bxai-[A-Za-z0-9]{16,}\b/g,
  // Authorization / api-key headers and assignments.
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(x-api-key|api[-_]?key|authorization|cookie)\s*[:=]\s*\S+/gi,
  /\b[A-Z][A-Z0-9_]*(?:_KEY|_TOKEN|_SECRET|_PASSWORD)\s*=\s*\S+/g,
  // Any-case secret assignments (password=..., refresh_token: ...,
  // client_secret=...) and CLI flags (--password hunter2). The
  // uppercase rule above only caught ENV_STYLE names.
  /\b([A-Za-z0-9_-]*(?:password|passwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|credentials?))\s*[:=]\s*\S+/gi,
  /(--(?:password|passwd|secret|token|api-key|access-token|refresh-token))\s+\S+/gi,
  // URL query secrets (?key=..., &auth=...): bare `key`/`auth`
  // names the assignment patterns above do not cover.
  /([?&](?:key|auth|api[-_]?key|access[-_]?token|token|secret|password)=)[^&\s]+/gi,
  // JWTs.
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  // Emails.
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
];

// Quoted-key assignments (JSON/logfmt): {"password":"..."} — the
// quote between key and colon defeats the bare-assignment patterns
// below, so quoted secrets survived redaction verbatim (bug hunt
// 2026-12-23, same class as PR #92). Keep the key label, drop the
// value whether quoted or bare.
const QUOTED_SECRET =
  /(["'])([A-Za-z0-9_-]*(?:password|passwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|credentials?|authorization|cookie))\1(\s*[:=]\s*)(?:(["'])(?:(?!\4)[^\\]|\\.)*\4|[^\s,}\]]+)/gi;

export function redactString(value) {
  if (typeof value !== "string") return REDACTED;
  let out = value.replace(
    QUOTED_SECRET,
    (_match, quote, key, sep) => `${quote}${key}${quote}${sep}${REDACTED}`,
  );
  // PEM private-key blocks: the base64 body matches no other
  // pattern and would otherwise survive line by line. An unterminated
  // block redacts to end of string (fail closed).
  out = out.replace(
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    REDACTED,
  );
  // Quoted values under bare keys: password: "a secret phrase"
  // would otherwise lose only its first word. (Quoted keys are
  // handled by QUOTED_SECRET above.)
  out = out.replace(
    /([A-Za-z0-9_-]*(?:password|passwd|passphrase|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|credentials?|pwd))(\s*[:=]\s*)("[^"]*"|'[^']*')/gi,
    (match, key, sep, val) => `${key}${sep}${val[0]}${REDACTED}${val[0]}`,
  );
  // Cookie headers: every pair on the line is credential material,
  // not just the first \S+ token.
  out = out.replace(/\b(set-cookie|cookie)(\s*[:=]\s*)[^\r\n]+/gi, `$1$2${REDACTED}`);
  // Authorization headers: the whole value is credential material
  // whatever the scheme. The generic header rule below only drops
  // the first token, which is the scheme word ("token", "Bot",
  // "Api-Key", or a Bearer under 8 chars), so the credential after
  // it survived verbatim (bug hunt 2026-12-23, a3fc477..77274be).
  out = out.replace(/\b((?:proxy-)?authorization)(\s*[:=]\s*)[^\r\n]+/gi, `$1$2${REDACTED}`);
  for (const pattern of PATTERNS) {
    out = out.replace(pattern, (match, prefix) => {
      if (typeof prefix !== "string" || !match.startsWith(prefix)) return REDACTED;
      // URL scheme prefix keeps no space: https://[redacted]host
      return prefix.endsWith("://") || prefix.endsWith("=")
        ? `${prefix}${REDACTED}`
        : `${prefix} ${REDACTED}`;
    });
  }
  // Header/assignment replacements above keep the label; normalise
  // "Bearer [redacted]" style output and any double placeholders.
  return out.replace(/(\[redacted\]\s*){2,}/g, `${REDACTED} `).trimEnd();
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function redactValue(value, depth = 0, seen = new WeakSet()) {
  if (depth > 8) return REDACTED;
  if (typeof value === "string") return redactString(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value === null || value === undefined) return value ?? null;
  if (Array.isArray(value)) {
    if (seen.has(value)) return REDACTED;
    seen.add(value);
    return value.slice(0, 100).map((v) => redactValue(v, depth + 1, seen));
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) return REDACTED;
    seen.add(value);
    const out = {};
    for (const [key, v] of Object.entries(value).slice(0, 100)) {
      if (SECRET_KEY.test(key) || isContentKey(key)) {
        out[key] = REDACTED;
      } else {
        out[key] = redactValue(v, depth + 1, seen);
      }
    }
    return out;
  }
  // Errors: name + redacted message only, never the stack (paths and
  // embedded request data ride along in stacks).
  if (value instanceof Error) {
    return { name: redactString(String(value.name)), message: redactString(String(value.message)) };
  }
  return REDACTED;
}

export function redactLogLine(...parts) {
  return parts
    .map((part) =>
      typeof part === "string" ? redactString(part) : JSON.stringify(redactValue(part)),
    )
    .join(" ");
}
