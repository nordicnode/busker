// Policy set gate (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported policy 16,020 B sha256 02ba6ebb…
// ok58 — the exact paste never arrived HAL-side, so this is a
// repo-native selective landing, not verbatim).
//
// terms-acceptance.mjs enforces that users accept the current
// version of every required document. This gate is the other
// side: the document set itself must be complete and current
// before any of it may be presented for acceptance:
//
// - Every REQUIRED_DOCUMENTS entry present exactly once;
//   unknown or duplicate documents deny (a set claiming
//   documents we do not publish cannot be trusted).
// - Each document: parseable version, real effective date
//   not in the future, review_by in the future and within
//   365 days of effective, named owner, sha256 of the exact
//   content, placeholder_free strictly true (attested by
//   placeholder-gate, never assumed), counsel_reviewed
//   strictly true. String "true" never counts.
// - Material version changes need re-acceptance; that rule
//   lives in terms-acceptance and is re-exported here so a
//   policy publisher cannot invent a weaker one.
// - Junk, impossible dates and throwing getters deny.
//
// Pure/host-injected: no network, storage, env or clock.
// Policy enforcement, not legal clearance; publish_authorized
// is always false — publishing policies stays Mikey/counsel
// work, and no policy text is created or approved here.
// Ship NO-GO unchanged.

import {
  REQUIRED_DOCUMENTS,
  isMaterialVersionChange,
} from "./terms-acceptance.mjs";

export { REQUIRED_DOCUMENTS };
export const policyChangeNeedsReacceptance =
  isMaterialVersionChange;

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const OWNER = /^[a-z][a-z0-9_-]{1,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
export const MAX_POLICY_REVIEW_WINDOW_MS =
  365 * 24 * 60 * 60 * 1000;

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

// Real calendar date only: 2026-02-31 must not parse-roll.
function parseDate(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const ms = Date.UTC(
    Number(match[1]), Number(match[2]) - 1, Number(match[3]),
  );
  const back = new Date(ms);
  if (back.getUTCFullYear() !== Number(match[1]) ||
      back.getUTCMonth() !== Number(match[2]) - 1 ||
      back.getUTCDate() !== Number(match[3])) {
    return null;
  }
  return ms;
}

export function evaluatePolicySet(input) {
  const deny = (failures, present = []) => Object.freeze({
    ok: false,
    failures: Object.freeze(failures),
    present: Object.freeze(present),
    publish_authorized: false,
  });
  if (!isRecord(input)) return deny(["policy_input_invalid"]);
  const policies = read(input, "policies");
  const now = read(input, "now");
  if (!policies.ok || !now.ok) {
    return deny(["policy_input_unreadable"]);
  }
  const nowMs = parseDate(now.value);
  if (nowMs === null) return deny(["policy_now_invalid"]);
  if (!Array.isArray(policies.value) ||
      policies.value.length === 0 ||
      policies.value.length > 32) {
    return deny(["policy_set_invalid"]);
  }
  const failures = [];
  const present = [];
  const seen = new Set();
  for (const policy of policies.value) {
    if (!isRecord(policy)) return deny(["policy_entry_invalid"]);
    const doc = read(policy, "document");
    if (!doc.ok || typeof doc.value !== "string" ||
        !REQUIRED_DOCUMENTS.includes(doc.value)) {
      return deny(["policy_document_unknown"]);
    }
    if (seen.has(doc.value)) {
      return deny([`policy_document_duplicate:${doc.value}`]);
    }
    seen.add(doc.value);
    present.push(doc.value);
    const fields = {};
    for (const key of [
      "version", "effective_date", "review_by", "owner",
      "content_sha256", "placeholder_free", "counsel_reviewed",
    ]) {
      fields[key] = read(policy, key);
    }
    if (Object.values(fields).some((f) => !f.ok)) {
      failures.push(`${doc.value}:unreadable`);
      continue;
    }
    if (typeof fields.version.value !== "string" ||
        !VERSION.test(fields.version.value)) {
      failures.push(`${doc.value}:version_invalid`);
    }
    const effectiveMs = parseDate(fields.effective_date.value);
    const reviewMs = parseDate(fields.review_by.value);
    if (effectiveMs === null) {
      failures.push(`${doc.value}:effective_date_invalid`);
    } else if (effectiveMs > nowMs) {
      failures.push(`${doc.value}:not_yet_effective`);
    }
    if (reviewMs === null) {
      failures.push(`${doc.value}:review_by_invalid`);
    } else if (reviewMs <= nowMs) {
      failures.push(`${doc.value}:review_stale`);
    } else if (effectiveMs !== null &&
        reviewMs - effectiveMs > MAX_POLICY_REVIEW_WINDOW_MS) {
      failures.push(`${doc.value}:review_window_too_long`);
    }
    if (typeof fields.owner.value !== "string" ||
        !OWNER.test(fields.owner.value)) {
      failures.push(`${doc.value}:owner_invalid`);
    }
    if (typeof fields.content_sha256.value !== "string" ||
        !SHA256.test(fields.content_sha256.value)) {
      failures.push(`${doc.value}:content_sha256_invalid`);
    }
    if (fields.placeholder_free.value !== true) {
      failures.push(`${doc.value}:placeholder_free_unattested`);
    }
    if (fields.counsel_reviewed.value !== true) {
      failures.push(`${doc.value}:counsel_review_missing`);
    }
  }
  for (const doc of REQUIRED_DOCUMENTS) {
    if (!seen.has(doc)) failures.push(`policy_missing:${doc}`);
  }
  return Object.freeze({
    ok: failures.length === 0,
    failures: Object.freeze(failures),
    present: Object.freeze(present),
    publish_authorized: false,
  });
}
