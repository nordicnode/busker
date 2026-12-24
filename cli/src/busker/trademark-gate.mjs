// Trademark / Godot nominative-use gate (legal peer
// nordicnode008@gmail.com, 2026-12-23; peer reported Godot
// 11,138 B sha256 0872c791… ok31 and trademark 14,153 B
// sha256 4d555a0d… ok59 — exact pastes never arrived HAL-side,
// so this is a repo-native selective landing, not verbatim).
//
// Busker is tuned for Godot projects but is not affiliated
// with, endorsed by, or sponsored by the Godot project or its
// foundation. This gate keeps public copy inside nominative
// fair use:
// - "Godot" may name compatibility ("for Godot projects"),
//   never the product itself, never as Busker's own mark.
// - Endorsement/partnership/official claims about any third
//   party (Godot, OpenCode, model providers, sponsors) are
//   refused unless a recorded written permission covers that
//   exact claim; junk permission records never count.
// - Third-party logos/mascots/icons are never bundled or
//   rendered by default; a logo needs the same recorded
//   permission plus a provenance entry.
// - Marketing surfaces that mention Godot must carry the
//   non-affiliation disclaimer verbatim.
// - Busker's own name must not be presented with a ®/™ claim
//   or "registered trademark" wording: no registration exists
//   and none is claimed.
//
// Pure/host-injected. Policy enforcement, not legal clearance;
// name clearance remains UNKNOWN, licence/D1 Mikey's, ship
// NO-GO unchanged. Publishes nothing.

export const GODOT_DISCLAIMER =
  "Busker is an independent tool for Godot projects. It is not " +
  "affiliated with, endorsed by, or sponsored by the Godot " +
  "project or the Godot Foundation. Godot is a trademark of " +
  "its respective owner.";

const THIRD_PARTY_MARKS = Object.freeze([
  "godot", "opencode", "anthropic", "claude", "openai", "gpt",
  "deepseek", "google", "gemini", "github", "cloudflare",
]);

const ENDORSEMENT = /\b(official|endorsed by|in partnership with|partner(?:ed)? with|approved by|sponsored by|certified by|powered by)\b/i;
const LOGO_WORDS = /\b(logo|mascot|icon|wordmark)\b/i;
const OWN_MARK_CLAIM = /(busker\s*[®™]|registered trademark|trademark of (?:busker|nordicnode))/i;
const MARKETING = new Set(["readme", "website", "store", "ad", "sponsor_copy", "release_notes"]);

function safeGet(object, key) {
  try { return { ok: true, value: object?.[key] }; }
  catch { return { ok: false, value: undefined }; }
}

function permissionCovers(permissions, mark, claim) {
  if (!Array.isArray(permissions) || permissions.length > 64) return false;
  for (const entry of permissions) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
    const m = safeGet(entry, "mark");
    const c = safeGet(entry, "claim");
    const written = safeGet(entry, "written");
    const revoked = safeGet(entry, "revoked");
    if (!m.ok || !c.ok || !written.ok || !revoked.ok) continue;
    if (written.value !== true || revoked.value === true) continue;
    if (typeof m.value === "string" && m.value.toLowerCase() === mark &&
        c.value === claim) return true;
  }
  return false;
}

export function checkTrademarkUse(input) {
  const reasons = [];
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { allowed: false, reasons: ["junk_input"], disclaimer_required: false };
  }
  const textR = safeGet(input, "text");
  const surfaceR = safeGet(input, "surface");
  const productNameR = safeGet(input, "product_name");
  const logosR = safeGet(input, "logos");
  const permissionsR = safeGet(input, "permissions");
  if (!textR.ok || typeof textR.value !== "string" ||
      textR.value.length === 0 || textR.value.length > 20000) {
    return { allowed: false, reasons: ["junk_text"], disclaimer_required: false };
  }
  const text = textR.value;
  const surface = surfaceR.ok && typeof surfaceR.value === "string"
    ? surfaceR.value : "unknown";
  const permissions = permissionsR.ok ? permissionsR.value : undefined;
  // The disclaimer itself says "not endorsed by / sponsored
  // by"; scan the rest of the copy for endorsement claims.
  const scanned = text.split(GODOT_DISCLAIMER).join(" ");
  const lower = scanned.toLowerCase();

  if (OWN_MARK_CLAIM.test(text)) reasons.push("own_mark_registration_claim");

  if (productNameR.ok && typeof productNameR.value === "string") {
    const name = productNameR.value.toLowerCase();
    for (const mark of THIRD_PARTY_MARKS) {
      if (name.includes(mark)) reasons.push(`third_party_mark_in_product_name:${mark}`);
    }
  } else if (!productNameR.ok) {
    reasons.push("junk_product_name");
  }

  for (const mark of THIRD_PARTY_MARKS) {
    if (!lower.includes(mark)) continue;
    if (ENDORSEMENT.test(scanned) &&
        !permissionCovers(permissions, mark, "endorsement")) {
      reasons.push(`endorsement_claim_without_permission:${mark}`);
    }
  }

  const logos = logosR.ok ? logosR.value : undefined;
  if (logos !== undefined) {
    if (!Array.isArray(logos) || logos.length > 64) {
      reasons.push("junk_logos");
    } else {
      for (const logo of logos) {
        if (typeof logo !== "string" || !THIRD_PARTY_MARKS.includes(logo.toLowerCase())) {
          reasons.push("unknown_logo");
          continue;
        }
        const mark = logo.toLowerCase();
        if (!permissionCovers(permissions, mark, "logo")) {
          reasons.push(`logo_without_permission:${mark}`);
        }
      }
    }
  }
  if (LOGO_WORDS.test(scanned) && lower.includes("godot") &&
      /\b(use|using|include|includes|bundle|ship|display|show)\b/i.test(text) &&
      !permissionCovers(permissions, "godot", "logo")) {
    reasons.push("godot_logo_use_without_permission");
  }

  const disclaimerRequired = MARKETING.has(surface) && lower.includes("godot");
  if (disclaimerRequired && !text.includes(GODOT_DISCLAIMER)) {
    reasons.push("godot_disclaimer_missing");
  }

  return {
    allowed: reasons.length === 0,
    reasons: [...new Set(reasons)],
    disclaimer_required: disclaimerRequired,
    publish_authorized: false,
  };
}
