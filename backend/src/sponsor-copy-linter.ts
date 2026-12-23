// Sponsor copy separation linter (BIZ nordicnode0010@gmail.com).
// Selective TS port of exact paste
// busker-sponsor-copy-linter-20261223-v1.py (9,445 B, sha256
// 4fa3f887…) + tests (5,969 B, 0d5b65bb…, 58 passed). Inert
// lint/decision only: sponsor copy lives on exactly one labelled
// static surface, never code/diff/output/AI answer/commit/log,
// never model-generated, never personal-targeted. Renders and
// sends nothing; destinations/approver remain Mikey's.
export class CopyError extends Error {}
export const ALLOWED_SURFACE = "sponsor_line";
export const LABEL = "Sponsored";
export const MAX_COPY_CHARS = 120;
const SOURCES = ["static_config"] as const;
const TARGETING = ["none", "contextual_topic"] as const;
const FORBIDDEN_SURFACES = ["code", "diff", "output", "ai_answer",
  "commit", "pr_text", "error", "log", "prompt", "system_prompt",
  "tool_result", "file", "comment", "docstring", "test",
  "config_value"] as const;
const RECORD_KEYS = new Set(["surface", "label", "copy",
  "sponsor_ref", "source", "targeting"]);
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/;
const URL_RE = /(https?:\/\/|www\.)/i;
const TRACKING = /(utm_|gclid|fbclid|ref=|click_id|tracking)/i;
const MD_LINK = /\[[^\]]+\]\([^)]+\)/;
const LABEL_MARKER =
  /(sponsored|sponsor\s*[:-]|paid\s+promotion|advertisement)/i;
const PERSONAL_PHRASES = ["for you", "based on your", "your repo",
  "your code", "your project", "your history", "your location",
  "developers like you", "people like you", "near you",
  "in your area", "your team", "your company", "you recently",
  "you searched", "you viewed", "personalised for",
  "personalized for", "tailored for", "recommended for you"];
const FORBIDDEN_KEYS = new Set(["user", "user_id", "username",
  "email", "phone", "full_name", "name", "address", "ip",
  "ip_address", "device_id", "repo", "repo_ref", "code",
  "source_code", "prompt", "trace", "session_id", "api_key",
  "token", "password", "secret", "cookie", "card", "card_number",
  "demographic", "age", "gender", "location", "history", "profile",
  "behaviour", "behavior", "click_url", "tracking_url",
  "impression_url"]);
const rec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
function normalise(text: string): string {
  return text.normalize("NFKC").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").split(/\s+/)
    .filter(Boolean).join(" ");
}
export interface CopyRecord {
  surface: string; label: string; copy: string;
  sponsor_ref: string; source: string; targeting: string;
}
export function validateRecord(record: unknown): CopyRecord {
  if (!rec(record) || !Object.keys(record).length)
    throw new CopyError("record must be a non-empty dict");
  const bad = Object.keys(record)
    .filter((k) => FORBIDDEN_KEYS.has(k.toLowerCase()));
  if (bad.length)
    throw new CopyError(`forbidden keys present: ${bad.sort()}`);
  if (Object.keys(record).length !== RECORD_KEYS.size ||
      Object.keys(record).some((k) => !RECORD_KEYS.has(k)))
    throw new CopyError(
      `record keys must be exactly ${[...RECORD_KEYS].sort()}`);
  if (record.surface !== ALLOWED_SURFACE)
    throw new CopyError(
      "sponsor copy only on labelled sponsor_line surface; " +
      `${String(record.surface)} is forbidden`);
  if (record.label !== LABEL)
    throw new CopyError(`label must be exactly ${LABEL}`);
  if (!SOURCES.includes(record.source as typeof SOURCES[number]))
    throw new CopyError(
      "copy must be static_config, never model-generated");
  if (!TARGETING.includes(record.targeting as
      typeof TARGETING[number]))
    throw new CopyError(
      `targeting must be one of ${TARGETING}; personal ` +
      "targeting is forbidden");
  if (typeof record.sponsor_ref !== "string" ||
      !ID.test(record.sponsor_ref))
    throw new CopyError("sponsor_ref must be an opaque slug id");
  const copy = record.copy;
  if (typeof copy !== "string" || !copy.trim())
    throw new CopyError("copy must be non-empty text");
  if (copy !== copy.trim() || copy.includes("\n") ||
      copy.includes("\r"))
    throw new CopyError("copy must be one trimmed line");
  if (copy.length > MAX_COPY_CHARS)
    throw new CopyError(`copy exceeds ${MAX_COPY_CHARS} chars`);
  if ([...copy].some((c) => c.charCodeAt(0) < 32 ||
      c.charCodeAt(0) === 127))
    throw new CopyError("copy contains control characters");
  if (copy.includes("`"))
    throw new CopyError("copy must not contain code formatting");
  if (MD_LINK.test(copy) || URL_RE.test(copy))
    throw new CopyError("copy must not contain links or URLs");
  if (TRACKING.test(copy))
    throw new CopyError("copy must not contain tracking parameters");
  if (EMAIL.test(copy))
    throw new CopyError("copy must not contain email addresses");
  if (LABEL_MARKER.test(copy))
    throw new CopyError(
      "copy must not contain its own label (label spoofing)");
  const lowered = copy.toLowerCase();
  const hits = PERSONAL_PHRASES.filter((p) => lowered.includes(p));
  if (hits.length)
    throw new CopyError(
      `personal-targeting phrasing forbidden: ${hits}`);
  return { ...(record as unknown as CopyRecord) };
}
export function renderLine(record: unknown): string {
  return `${LABEL}: ${validateRecord(record).copy}`;
}
export function lintArtifact(kind: string, text: unknown,
  known_copy: unknown[] = []): string[] {
  if (kind === ALLOWED_SURFACE)
    throw new CopyError("use validate_record for the sponsor line");
  if (!FORBIDDEN_SURFACES.includes(kind as
      typeof FORBIDDEN_SURFACES[number]))
    throw new CopyError(`unknown artifact kind ${kind}: fail closed`);
  if (typeof text !== "string")
    throw new CopyError("artifact text must be a string");
  const violations: string[] = [];
  if (LABEL_MARKER.test(text))
    violations.push(`sponsor_label_marker_in_${kind}`);
  const haystack = ` ${normalise(text)} `;
  for (const copy of known_copy) {
    if (typeof copy !== "string" || !copy.trim())
      throw new CopyError("known_copy entries must be non-empty text");
    const needle = normalise(copy);
    if (needle && haystack.includes(` ${needle} `)) {
      violations.push(`sponsor_copy_leaked_into_${kind}`);
      break;
    }
  }
  return violations;
}
export function lintRecords(records: unknown):
  [CopyRecord[], [number, string][]] {
  if (!Array.isArray(records))
    throw new CopyError("records must be a list");
  const valid: CopyRecord[] = [];
  const errors: [number, string][] = [];
  const seen = new Set<string>();
  records.forEach((record, index) => {
    let r: CopyRecord;
    try {
      r = validateRecord(record);
    } catch (exc) {
      errors.push([index, String((exc as Error).message ?? exc)]);
      return;
    }
    const key = `${r.sponsor_ref}\0${normalise(r.copy)}`;
    if (seen.has(key)) {
      errors.push([index, "duplicate sponsor copy in batch"]);
      return;
    }
    seen.add(key);
    valid.push(r);
  });
  return [valid, errors];
}
export function aggregateReport(records_checked: unknown,
  artifacts_checked: unknown,
  violations: unknown): Record<string, unknown> {
  for (const [name, value] of [["records_checked", records_checked],
      ["artifacts_checked", artifacts_checked],
      ["violations", violations]] as const) {
    if (typeof value !== "number" ||
        !Number.isSafeInteger(value) || value < 0)
      throw new CopyError(`${name} must be a non-negative int`);
  }
  return {
    allowed_surface: ALLOWED_SURFACE,
    label: LABEL,
    records_checked, artifacts_checked, violations,
    clean: violations === 0,
    personal_targeting_allowed: false,
    model_generated_copy_allowed: false,
    identities_included: false,
    external_send_authorized: false,
  };
}
