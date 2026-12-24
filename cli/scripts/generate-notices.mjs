// Generate cli/THIRD_PARTY_NOTICES.md from cli/SBOM-licences.json.
//
// Adapted from nordicnode008@gmail.com's generate-notices.ts paste
// (2026-12-23; claimed sha256 0e4d823b... did not match the pasted
// bytes, so this is a corrected repo-native version, not verbatim).
// The peer version required a noticeText per shipped row and threw on
// UNKNOWN. The real SBOM carries no licence texts, so this generator
// never fabricates them: it emits a deterministic licence inventory
// (name, version, licence as stated, source) and lists blockers —
// UNKNOWN licences and "SEE LICENSE ..." rows whose terms have not
// been extracted — at the top. Rows that do carry noticeText (and
// copyright) have it included, with control/escape characters
// stripped and markdown headings defanged so a hostile or corrupt
// inventory row cannot forge sections (e.g. a fake empty Blockers
// list) in the generated file. Hardened 2026-12-23 selective
// landing of nordicnode008@gmail.com's notices module (reported
// 11,528 B sha256 f27b79cc..., ok23; exact paste not received
// HAL-side, rules implemented repo-natively, not verbatim).
//
// Hardened 2026-12-23 selective landing of nordicnode008@gmail.com's
// notices module (reported 13710B ok28; exact paste not received
// HAL-side, not verbatim): blocker spelling variants, exact
// duplicate rows listed once.
// This is an inventory, not licence texts and not legal clearance.
// Ship stays NO-GO while blockers exist; --strict exits 1 then.
//
// Usage:
//   node cli/scripts/generate-notices.mjs           write the file
//   node cli/scripts/generate-notices.mjs --check   exit 1 if stale
//   node cli/scripts/generate-notices.mjs --strict  exit 1 on blockers
//   node cli/scripts/generate-notices.mjs [in.json] [out.md]

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_INPUT = join(cliDir, "SBOM-licences.json");
export const DEFAULT_OUTPUT = join(cliDir, "THIRD_PARTY_NOTICES.md");

// Rows from either shape: the SBOM ({packages:[...]}) or the peer's
// inventory ({rows:[...]} / bare array). When a row states a
// disposition, only shipped rows are noticed; SBOM rows state none,
// so every inventoried package is listed.
export function shippedRows(inv) {
  const rows = Array.isArray(inv)
    ? inv
    : inv && typeof inv === "object"
      ? (inv.packages ?? inv.rows ?? [])
      : [];
  if (!Array.isArray(rows)) return [];
  return rows.filter(
    (r) =>
      r &&
      typeof r === "object" &&
      (r.disposition === undefined && r.shipped === undefined
        ? true
        : r.disposition === "shipped" || r.shipped === true),
  );
}

// Single-line fields (name, version, licence, source, copyright):
// strings only, control/escape characters stripped, whitespace
// collapsed so no field can break out of its line or forge a
// heading, length capped.
export function singleLine(value, cap = 300) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, cap);
}

// Multi-line notice text: keep the words, strip control/escape
// characters, defang markdown headings, cap the size.
export function noticeBody(value, cap = 20000) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/^(\s*)#/gm, "$1\\#")
    .slice(0, cap)
    .trim();
}

export function licenceOf(row) {
  if (!row || typeof row !== "object") return null;
  const licence = singleLine(row.licence ?? row.concludedSpdx ?? "", 200);
  return licence ? licence : null;
}

function labelOf(row) {
  const name = singleLine(row.name) || "(unnamed package)";
  const version = singleLine(
    typeof row.version === "number" && Number.isFinite(row.version)
      ? String(row.version)
      : row.version,
    100,
  );
  return version ? `${name} ${version}` : name;
}

export function isBlocker(row) {
  const licence = licenceOf(row);
  if (licence === null) return true;
  // Case/spelling variants must not slip a blocker past: "unknown",
  // "SEE LICENCE IN ...", UNLICENSED (no licence granted at all),
  // NONE / proprietary / all-rights-reserved.
  return (
    /^(?:unknown|unlicensed|none|proprietary|all rights reserved)$/i.test(licence) ||
    /^SEE LICEN[CS]E\b/i.test(licence)
  );
}

export function renderNotices(inv) {
  // Exact duplicate inventory rows (same name/version/licence) are
  // listed once; distinct versions of one package all stay.
  const deduped = [];
  const seenRows = new Set();
  for (const r of shippedRows(inv)) {
    const key = `${singleLine(r.name)}\0${singleLine(String(r.version ?? ""))}\0${licenceOf(r) ?? ""}`;
    if (seenRows.has(key)) continue;
    seenRows.add(key);
    deduped.push(r);
  }
  const rows = deduped.sort((a, b) =>
    String(a.key ?? a.purl ?? a.name).localeCompare(
      String(b.key ?? b.purl ?? b.name),
    ),
  );
  const blockers = rows.filter(isBlocker);
  let out =
    "# Third-party notices\n\n" +
    "Generated by `cli/scripts/generate-notices.mjs` from " +
    "`cli/SBOM-licences.json`. Licence inventory only: licence " +
    "texts are not reproduced here and this file is not legal " +
    "clearance. No Busker licence is granted by this file.\n\n" +
    `Packages listed: ${rows.length}. Blockers: ${blockers.length} ` +
    "(UNKNOWN licence or unextracted SEE LICENSE terms; " +
    "unknown = exclude, ship stays NO-GO while any remain).\n";
  if (blockers.length > 0) {
    out += "\n## Blockers\n";
    for (const r of blockers) {
      out += `- ${labelOf(r)} — ${licenceOf(r) ?? "UNKNOWN"}\n`;
    }
  }
  out += "\n## Packages\n";
  for (const r of rows) {
    out += `\n### ${labelOf(r)} — ${licenceOf(r) ?? "UNKNOWN"}\n`;
    const source = singleLine(r.licenceSource, 500);
    if (source) out += `Source: ${source}\n`;
    const copyright = singleLine(r.copyright, 500);
    if (copyright) out += `${copyright}\n`;
    const body = noticeBody(r.noticeText);
    if (body) out += `\n${body}\n`;
  }
  return { text: out, count: rows.length, blockers: blockers.length };
}

function main(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith("--")));
  const positional = argv.filter((a) => !a.startsWith("--"));
  const input = positional[0] ?? DEFAULT_INPUT;
  const output = positional[1] ?? DEFAULT_OUTPUT;
  const inv = JSON.parse(readFileSync(input, "utf8"));
  const { text, count, blockers } = renderNotices(inv);
  if (flags.has("--check")) {
    const current = existsSync(output) ? readFileSync(output, "utf8") : null;
    if (current !== text) {
      console.error(`${output} is stale; run generate-notices.mjs`);
      process.exit(1);
    }
    console.log(`ok ${count} packages, ${blockers} blockers`);
  } else {
    writeFileSync(output, text);
    console.log(`wrote ${count} packages, ${blockers} blockers`);
  }
  if (flags.has("--strict") && blockers > 0) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
