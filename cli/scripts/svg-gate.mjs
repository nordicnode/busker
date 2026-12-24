// SVG packaging safety gate.
//
// Selective repo-native landing of nordicnode008@gmail.com's svg
// module (2026-12-23, reported 6825B ok23; exact paste not received
// HAL-side, rules implemented repo-natively, not verbatim). No SVG
// safety gate existed on main: asset-category-check only counts
// shipped SVGs and requires a licence in-package.
//
// A shipped SVG is code, not just a picture: it can carry script,
// event handlers, external references (tracking / SSRF-shaped loads
// in some renderers), foreignObject HTML, and XML entity expansion.
// This gate refuses all of those, plus oversized files and anything
// that is not recognisably an <svg> document. Pure check over text;
// reads nothing, publishes nothing. Provenance/licence clearance is
// asset-provenance's job, not this gate's; ship stays NO-GO until
// assets are cleared there too.
//
// Usage: node cli/scripts/svg-gate.mjs file.svg [...]

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const MAX_SVG_BYTES = 512 * 1024;

const RULES = [
  ["script-element", /<\s*script\b/i],
  ["foreign-object", /<\s*foreignObject\b/i],
  ["event-handler", /\son[a-z]+\s*=/i],
  ["javascript-uri", /javascript\s*:/i],
  ["data-html-uri", /data\s*:\s*text\/html/i],
  ["doctype-entity", /<!DOCTYPE[^>]*\[/i],
  ["entity-decl", /<!ENTITY\b/i],
  ["external-href", /\b(?:xlink:href|href|src)\s*=\s*["']\s*(?:https?:)?\/\//i],
  ["external-css", /@import\b|url\(\s*["']?\s*(?:https?:)?\/\//i],
  ["iframe-object-embed", /<\s*(?:iframe|object|embed|audio|video)\b/i],
  ["animate-href", /<\s*(?:animate|set)\b[^>]*\battributeName\s*=\s*["']\s*(?:xlink:href|href)\s*["']/i],
];

export function checkSvg(text) {
  if (typeof text !== "string" || !text.trim()) {
    return { ok: false, reasons: ["empty-or-not-text"], publish_authorized: false };
  }
  const reasons = [];
  if (Buffer.byteLength(text, "utf8") > MAX_SVG_BYTES) reasons.push("oversized");
  // Strip comments/CDATA-free prolog noise for the root check only;
  // rules below scan the full text so nothing hides in a comment
  // that a lenient renderer might still honour.
  const stripped = text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\?xml[\s\S]*?\?>/i, "")
    .trimStart();
  if (!/^<svg[\s>]/i.test(stripped) && !/^<!DOCTYPE\s+svg[\s>]/i.test(stripped)) {
    reasons.push("not-svg-root");
  }
  for (const [id, re] of RULES) if (re.test(text)) reasons.push(id);
  return { ok: reasons.length === 0, reasons, publish_authorized: false };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error("usage: svg-gate.mjs file.svg [...]");
    process.exit(2);
  }
  let bad = 0;
  for (const f of files) {
    const r = checkSvg(readFileSync(f, "utf8"));
    if (!r.ok) {
      bad++;
      console.log("deny", f, r.reasons.join(","));
    }
  }
  console.log(`svg ${files.length} bad ${bad}`);
  if (bad) process.exit(1);
}
