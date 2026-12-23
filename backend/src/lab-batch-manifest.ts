// Lab batch manifest validator (BIZ nordicnode0010@gmail.com).
// Peer reported manifest 42 checks verified; exact paste not
// available HAL-side, so selective repo-native landing, not
// verbatim. Traces go to labs only, never sponsors/advertisers;
// every record needs active consent, a consent receipt, scrub
// and preview, and a training-allowed route. Consideration
// counts only when actually received. Validation only: sends
// nothing, authorises no transfer, pool unchanged.
export class ManifestError extends Error {}
export const MAX_MANIFEST_RECORDS = 10000;
export const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MANIFEST_KEYS = new Set(["batch_id", "lab_ref",
  "recipient_kind", "created_day", "consent_version",
  "consideration_status", "consideration_cents", "records"]);
const RECORD_KEYS = new Set(["record_ref", "consent_receipt_ref",
  "consent_status", "scrubbed", "preview_shown",
  "training_allowed", "size_bytes", "sha256"]);
const FORBIDDEN = new Set(["user", "user_id", "username", "email",
  "phone", "name", "address", "ip", "repo", "code", "prompt",
  "trace", "content", "card", "account_id", "api_key", "token",
  "password", "secret", "sponsor_ref", "advertiser_ref"]);
type Rec = Record<string, unknown>;
function shape(r: unknown, keys: Set<string>, label: string): Rec {
  if (typeof r !== "object" || r === null || Array.isArray(r)
      || !Object.keys(r).length)
    throw new ManifestError(`${label} must be a non-empty dict`);
  const rec = r as Rec;
  const bad = Object.keys(rec).filter(
    (k) => FORBIDDEN.has(k.toLowerCase()));
  if (bad.length)
    throw new ManifestError(`forbidden keys ${bad.sort()}`);
  if (Object.keys(rec).length !== keys.size
      || !Object.keys(rec).every((k) => keys.has(k)))
    throw new ManifestError(
      `${label} keys must be exactly ${[...keys].sort()}`);
  return rec;
}
const id = (n: string, v: unknown): string => {
  if (typeof v !== "string" || !ID.test(v))
    throw new ManifestError(`${n} must be an opaque slug id`);
  return v;
};
const int = (n: string, v: unknown, lo = 0): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo)
    throw new ManifestError(`${n} must be an int >= ${lo}`);
  return v;
};
const bool = (n: string, v: unknown): boolean => {
  if (typeof v !== "boolean")
    throw new ManifestError(`${n} must be a bool`);
  return v;
};
export interface ManifestRecord {
  record_ref: string; consent_receipt_ref: string;
  consent_status: string; scrubbed: boolean;
  preview_shown: boolean; training_allowed: boolean;
  size_bytes: number; sha256: string;
}
export function validateManifestRecord(
  record: unknown): ManifestRecord {
  const r = shape(record, RECORD_KEYS, "record");
  id("record_ref", r.record_ref);
  id("consent_receipt_ref", r.consent_receipt_ref);
  if (r.consent_status !== "active" && r.consent_status !== "revoked")
    throw new ManifestError("consent_status must be active or revoked");
  bool("scrubbed", r.scrubbed);
  bool("preview_shown", r.preview_shown);
  bool("training_allowed", r.training_allowed);
  int("size_bytes", r.size_bytes, 1);
  if (typeof r.sha256 !== "string" || !SHA256.test(r.sha256))
    throw new ManifestError("sha256 must be 64 lowercase hex");
  return r as unknown as ManifestRecord;
}
export function validateManifest(manifest: unknown) {
  const m = shape(manifest, MANIFEST_KEYS, "manifest");
  id("batch_id", m.batch_id); id("lab_ref", m.lab_ref);
  if (typeof m.recipient_kind !== "string" || !m.recipient_kind)
    throw new ManifestError("recipient_kind must be a string");
  int("created_day", m.created_day);
  int("consent_version", m.consent_version, 1);
  if (!["received", "prospective", "none"].includes(
      m.consideration_status as string))
    throw new ManifestError(
      "consideration_status must be received, prospective or none");
  int("consideration_cents", m.consideration_cents);
  if (!Array.isArray(m.records))
    throw new ManifestError("records must be a list");
  if (m.records.length > MAX_MANIFEST_RECORDS)
    throw new ManifestError("manifest record count over cap");
  const records = m.records.map(validateManifestRecord);
  if (new Set(records.map((r) => r.record_ref)).size
      !== records.length)
    throw new ManifestError("duplicate record_ref");
  if (new Set(records.map((r) => r.sha256)).size !== records.length)
    throw new ManifestError("duplicate record sha256");
  const totalBytes = records.reduce((n, r) => n + r.size_bytes, 0);
  if (!Number.isSafeInteger(totalBytes)
      || totalBytes > MAX_MANIFEST_BYTES)
    throw new ManifestError("manifest size over cap");
  const reasons: string[] = [];
  if (m.recipient_kind !== "lab")
    reasons.push("recipient_not_lab");
  if (records.length === 0) reasons.push("empty_batch");
  if (records.some((r) => r.consent_status !== "active"))
    reasons.push("revoked_consent_present");
  if (records.some((r) => !r.scrubbed))
    reasons.push("unscrubbed_record_present");
  if (records.some((r) => !r.preview_shown))
    reasons.push("preview_not_shown");
  if (records.some((r) => !r.training_allowed))
    reasons.push("training_not_allowed_route");
  if (m.consideration_status === "prospective")
    reasons.push("consideration_not_received");
  if (m.consideration_status === "none"
      && (m.consideration_cents as number) !== 0)
    reasons.push("consideration_cents_without_status");
  if (m.consideration_status === "received"
      && (m.consideration_cents as number) === 0)
    reasons.push("received_consideration_zero");
  return {
    batch_id: m.batch_id as string,
    eligible: reasons.length === 0,
    reasons,
    record_count: records.length,
    total_bytes: totalBytes,
    // Only received consideration may ever fund a larger pool;
    // prospective/none contribute $0 (zero-loss).
    received_consideration_cents:
      m.consideration_status === "received"
        ? m.consideration_cents as number : 0,
    send_authorized: false, pool_change_authorized: false,
    identities_included: false,
  };
}
export function aggregateReport(
  v: ReturnType<typeof validateManifest>) {
  return { eligible: v.eligible, reasons: v.reasons,
    record_count: v.record_count, total_bytes: v.total_bytes,
    received_consideration_cents: v.received_consideration_cents,
    send_authorized: false, pool_change_authorized: false,
    identities_included: false };
}
