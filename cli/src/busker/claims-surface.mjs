// Claims surface scanner (legal peer nordicnode008@gmail.com,
// 2026-12-23; peer reported claims 5,729 B sha256 d652f470…
// ok30 — exact paste never arrived HAL-side, selective
// repo-native landing, not verbatim).
//
// Marketing copy may only carry registered, approved, unexpired
// claims (claims-register-validator owns the register). This
// scanner checks surface text itself: banned phrases and
// absolute/unsubstantiated claim patterns fail closed, and any
// registered claim text present must be approved+unexpired.
// Counts/reasons only in the report — offending copy is not
// echoed back. Policy enforcement, not legal clearance; no
// claim is approved by this module.

const BANNED = Object.freeze([
  "guaranteed", "100% free forever", "unlimited free",
  "no logs ever", "never logs", "completely private",
  "bank-grade", "military-grade", "best in class",
  "#1", "number one", "risk-free", "zero risk",
  "open source", "open-source",
]);

const ABSOLUTE = [
  /\balways\b/i, /\bnever\b/i, /\beveryone\b/i, /\bno one\b/i,
  /\bperfect(?:ly)?\b/i, /\b100\s?%\b/, /\bfree forever\b/i,
];

function validDate(v) {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    !Number.isNaN(Date.parse(v));
}

// text: surface copy. register: {claims:[{id,text,status,
// evidence,expires}]} or array. now: YYYY-MM-DD.
// Licence note: "open source" is banned until Mikey decides the
// licence/D1 — no licence is assumed or granted.
export function scanClaimsSurface(text, register, now) {
  const failures = [];
  if (typeof text !== "string" || text.length > 100000) {
    return Object.freeze({ ok: false, failures: ["invalid_text"], hits: 0 });
  }
  if (!validDate(now)) {
    return Object.freeze({ ok: false, failures: ["invalid_date"], hits: 0 });
  }
  const claims = Array.isArray(register) ? register : register?.claims;
  if (!Array.isArray(claims)) {
    return Object.freeze({ ok: false, failures: ["invalid_register"], hits: 0 });
  }
  const lower = text.toLowerCase();
  let hits = 0;
  for (const phrase of BANNED) {
    if (lower.includes(phrase)) {
      hits += 1;
      failures.push(`banned_phrase:${phrase}`);
    }
  }
  for (const pattern of ABSOLUTE) {
    if (pattern.test(text)) {
      hits += 1;
      failures.push(`absolute_claim:${pattern.source}`);
    }
  }
  for (const claim of claims) {
    let claimText;
    try { claimText = claim?.text; } catch { claimText = null; }
    if (typeof claimText !== "string" || claimText.trim() === "") continue;
    if (!lower.includes(claimText.toLowerCase())) continue;
    hits += 1;
    if (claim.status !== "approved") {
      failures.push(`unapproved_claim_used:${claim.id ?? "unknown"}`);
    } else if (!validDate(claim.expires) || claim.expires < now) {
      failures.push(`expired_claim_used:${claim.id ?? "unknown"}`);
    } else if (typeof claim.evidence !== "string" ||
               claim.evidence.trim() === "") {
      failures.push(`evidence_free_claim_used:${claim.id ?? "unknown"}`);
    }
  }
  return Object.freeze({
    ok: failures.length === 0,
    failures: Object.freeze(failures),
    hits,
  });
}

export const BANNED_CLAIM_PHRASES = BANNED;
