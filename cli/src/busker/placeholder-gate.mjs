// Placeholder gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported placeholder 10,756 B ok46 — the
// exact paste never arrived HAL-side, so this is a repo-native
// selective landing, not verbatim).
//
// Placeholder values (.example destinations, REPLACE_ME config,
// TODO/TBD copy, lorem ipsum, changeme secrets) are how a
// scaffold silently becomes a shipped product: an ad pointing
// at example.com, a support address nobody reads, a kill-switch
// id that was never provisioned. Ads already render nothing
// for placeholder creatives; this gate is the general surface
// check for copy/config fields before any ship/publish step:
//
// - Strong placeholder tokens fail closed, per named field.
// - Required fields that are empty/whitespace fail too.
// - Values are never echoed back: field names + reason codes
//   + counts only, so a changeme secret cannot leak via report.
// - The one exemption is a field explicitly marked example
//   on an internal_docs surface; it is counted, not hidden,
//   and never exempts a shipped surface.
// - Junk, duplicates, oversized input and throwing getters
//   deny, never grant. Single-read snapshot per field.
//
// Pure/host-injected: no network, storage, env or clock.
// Policy enforcement, not legal clearance; publish_authorized
// is always false — shipping stays a named human decision.
// Ship NO-GO unchanged.

const FIELD_NAME = /^[a-z][a-z0-9_.-]{0,63}$/;
const MAX_FIELDS = 256;
const MAX_VALUE = 100000;

const PATTERNS = Object.freeze([
  ["replace_me", /replace[_-]?me/i],
  ["todo_marker", /\b(?:todo|tbd|fixme|xxx+)\b/i],
  ["lorem_ipsum", /lorem\s+ipsum/i],
  ["placeholder_word", /\bplaceholder\b/i],
  ["changeme", /change[_-]?me/i],
  ["your_here", /your[-_ ][a-z0-9_-]+[-_ ]here/i],
  ["angle_template", /<[a-z][a-z0-9_-]{1,40}>/i],
  ["brace_template", /\{\{\s*[a-z][a-z0-9_.-]{0,60}\s*\}\}/i],
  ["reserved_host", /(?:^|[/@.])(?:[a-z0-9-]+\.)*(?:example|invalid|test|localhost)(?:[/:?#.]|$)/i],
  ["example_domain", /\bexample\.(?:com|org|net)\b/i],
  ["zero_id", /\b0{8,}\b/],
  ["sample_value", /\b(?:sample|dummy|fake)[-_]?(?:value|key|token|id|secret)\b/i],
]);

function read(obj, key) {
  try {
    return { ok: true, value: obj?.[key] };
  } catch {
    return { ok: false, value: undefined };
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" &&
    !Array.isArray(value);
}

// Classify one value. Reasons only; the value is not echoed.
export function classifyPlaceholderValue(value) {
  if (typeof value !== "string" || value.length > MAX_VALUE) {
    return Object.freeze({
      placeholder: true,
      reasons: Object.freeze(["invalid_value"]),
    });
  }
  if (value.trim() === "") {
    return Object.freeze({
      placeholder: true,
      reasons: Object.freeze(["empty_value"]),
    });
  }
  const reasons = [];
  for (const [code, pattern] of PATTERNS) {
    if (pattern.test(value)) reasons.push(code);
  }
  return Object.freeze({
    placeholder: reasons.length > 0,
    reasons: Object.freeze(reasons),
  });
}

// input: {surface, fields:[{name, value, required?, example?}]}
// required defaults true; example exempts internal_docs only.
export function evaluatePlaceholderGate(input) {
  const deny = (reason) => Object.freeze({
    ok: false,
    failures: Object.freeze([reason]),
    checked: 0,
    placeholders: 0,
    exempt: 0,
    publish_authorized: false,
  });
  if (!isRecord(input)) return deny("placeholder_input_invalid");
  const surface = read(input, "surface");
  const fields = read(input, "fields");
  if (!surface.ok || typeof surface.value !== "string" ||
      !FIELD_NAME.test(surface.value)) {
    return deny("placeholder_surface_invalid");
  }
  if (!fields.ok || !Array.isArray(fields.value) ||
      fields.value.length === 0 ||
      fields.value.length > MAX_FIELDS) {
    return deny("placeholder_fields_invalid");
  }
  const failures = [];
  const seen = new Set();
  let placeholders = 0;
  let exempt = 0;
  for (const field of fields.value) {
    if (!isRecord(field)) return deny("placeholder_field_invalid");
    const name = read(field, "name");
    const value = read(field, "value");
    const required = read(field, "required");
    const example = read(field, "example");
    if (!name.ok || !value.ok || !required.ok || !example.ok) {
      return deny("placeholder_field_unreadable");
    }
    if (typeof name.value !== "string" ||
        !FIELD_NAME.test(name.value) || seen.has(name.value)) {
      return deny("placeholder_field_name_invalid");
    }
    seen.add(name.value);
    if (required.value !== undefined &&
        typeof required.value !== "boolean") {
      return deny("placeholder_field_invalid");
    }
    if (example.value !== undefined &&
        typeof example.value !== "boolean") {
      return deny("placeholder_field_invalid");
    }
    const verdict = classifyPlaceholderValue(value.value);
    if (!verdict.placeholder) continue;
    // Optional + empty is fine; optional + placeholder is not:
    // a present placeholder value can still be rendered/sent.
    if (required.value === false &&
        verdict.reasons.length === 1 &&
        verdict.reasons[0] === "empty_value") {
      continue;
    }
    if (example.value === true &&
        surface.value === "internal_docs") {
      exempt += 1;
      continue;
    }
    placeholders += 1;
    for (const reason of verdict.reasons) {
      failures.push(`${name.value}:${reason}`);
    }
  }
  return Object.freeze({
    ok: failures.length === 0,
    failures: Object.freeze(failures),
    checked: fields.value.length,
    placeholders,
    exempt,
    publish_authorized: false,
  });
}
