// Sponsor disclosure: labelled, flat, cleared-funds only.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// sponsor module (2026-12-23, reported 4,851 B sha256 3c515ac6...,
// ok19; exact paste not received HAL-side — precedent PR
// #34/#53/#77). Distinct from backend sponsor-copy-linter (copy
// rules) and overlay house-ad rendering: this is the CLI-side
// disclosure gate deciding whether a sponsor line may render.
//
// Rules: sponsorship is flat community support, never CPM and
// never personal-targeted; copy is static and human-approved,
// never model-generated; the line is labelled "Sponsored" and
// rendered outside model output; destinations must be real https
// (placeholder/.example/reserved hosts render nothing) with a
// named approver; and nothing renders until funds are received
// and cleared (zero-loss sponsor-first). Serving stays disabled
// unless explicitly enabled. Destinations/approver/pricing remain
// Mikey's decisions. Policy enforcement only, not legal
// clearance; ship stays NO-GO.

export const SPONSOR_LABEL = "Sponsored";

const RESERVED_HOST = /(^|\.)(example|invalid|localhost|test|internal|local)$/i;
const CONTROL = /[\u0000-\u001f\u007f]/;

function snapshot(input) {
  try {
    if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
    const out = {};
    for (const key of Object.keys(input)) out[key] = input[key];
    return out;
  } catch {
    return null;
  }
}

function cleanText(value, max) {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (v.length === 0 || v.length > max || CONTROL.test(v)) return null;
  if (/https?:\/\/|www\./i.test(v)) return null; // links live in destination only
  return v;
}

function validDestination(value) {
  if (typeof value !== "string") return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (RESERVED_HOST.test(url.hostname)) return null;
  if (!url.hostname.includes(".")) return null;
  return url.toString();
}

/**
 * Validate a sponsor line for rendering. Input:
 * { enabled, label, advertiser, line, destination, approver,
 *   flatFee, modelGenerated, targeted, fundsReceivedCleared }
 * Returns frozen { renderable, reasons, disclosure } where
 * disclosure is the exact labelled line when renderable.
 */
export function validateSponsorDisclosure(input) {
  const snap = snapshot(input);
  const reasons = [];
  if (!snap) {
    return Object.freeze({ renderable: false, reasons: Object.freeze(["unreadable"]), disclosure: null });
  }
  if (snap.enabled !== true) reasons.push("serving_disabled");
  if (snap.label !== SPONSOR_LABEL) reasons.push("label_missing");
  const advertiser = cleanText(snap.advertiser, 60);
  if (!advertiser) reasons.push("advertiser_invalid");
  const line = cleanText(snap.line, 140);
  if (!line) reasons.push("line_invalid");
  const destination = validDestination(snap.destination);
  if (!destination) reasons.push("destination_invalid");
  if (typeof snap.approver !== "string" || snap.approver.trim().length === 0) {
    reasons.push("approver_missing");
  }
  if (snap.flatFee !== true) reasons.push("not_flat_fee");
  if (snap.modelGenerated !== false) reasons.push("model_generated");
  if (snap.targeted !== false) reasons.push("targeted");
  if (snap.fundsReceivedCleared !== true) reasons.push("funds_not_cleared");

  const renderable = reasons.length === 0;
  return Object.freeze({
    renderable,
    reasons: Object.freeze(reasons),
    disclosure: renderable
      ? Object.freeze({
          label: SPONSOR_LABEL,
          advertiser,
          line,
          destination,
          text: `[Ad] ${SPONSOR_LABEL} — ${advertiser}: ${line}`,
        })
      : null,
  });
}
