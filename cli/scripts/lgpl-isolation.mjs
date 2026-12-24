// LGPL isolation/removal gate.
//
// Repo-native selective landing of nordicnode008@gmail.com's
// lgpl-isolation-removal.ts (2026-12-23, 8347B sha256
// 8720a2affeb6147e354daf817fa116a46cc6959b186751970cd86ff9d2348441,
// tests 4107B ok13; exact paste not received, summary only:
// "sharp/libvips remove-or-isolate opentui MIT notice-gated").
//
// Every LGPL-bearing row in cli/SBOM-licences.json must fall in a
// known family with a stated disposition; an LGPL row outside them
// fails the gate so a re-sync cannot silently add a new LGPL
// component. Dispositions are policy, not legal clearance:
//   sharp/libvips  remove-or-isolate (optional image handling;
//                  dropping sharp removes the LGPL-3.0 payload)
//   opentui core-* isolate-notice-gated (TUI core, MIT AND
//                  LGPL-2.1-or-later native payload; separately
//                  licensed component + source offer before ship)
// --strict exits 1 while any LGPL row remains: ship stays NO-GO
// until isolation/removal is actually done, not just classified.
//
// Hardened 2026-12-23 selective landing of nordicnode008@gmail.com's
// lgpl module (reported 12459B ok17; exact paste not received
// HAL-side, not verbatim): spelling variants, junk rows, plain
// GPL/AGPL flagged, evidence-gated ship check.
// Usage: node cli/scripts/lgpl-isolation.mjs [--strict] [sbom.json]

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");

export const FAMILIES = [
  {
    id: "sharp-libvips",
    match: (name) =>
      name === "sharp" ||
      name.startsWith("@img/sharp-") ||
      name.startsWith("@img/sharp-libvips-"),
    disposition: "remove-or-isolate",
  },
  {
    id: "opentui-core",
    match: (name) => name.startsWith("@opentui/core-"),
    disposition: "isolate-notice-gated",
  },
];

// Spelling variants seen in the wild: LGPL-3.0, LGPLv3, LGPL-2.1+,
// lgpl-3.0-only. Token-aware so plain GPL and words containing the
// letters do not match.
export function isLgpl(licence) {
  return (
    typeof licence === "string" &&
    /(?<![A-Za-z])LGPL(?:v|-|\s|$)/i.test(licence)
  );
}

export function isGpl(licence) {
  return (
    typeof licence === "string" &&
    /(?<![A-Za-z])A?GPL(?:v|-|\s|$)/i.test(licence) &&
    !isLgpl(licence)
  );
}

export function classifyLgpl(rows) {
  const classified = [];
  const unknown = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (
      !row ||
      typeof row !== "object" ||
      typeof row.name !== "string" ||
      !row.name ||
      typeof row.licence !== "string" ||
      !row.licence
    ) {
      unknown.push({ name: null, licence: null, family: null, disposition: null, reason: "junk-row" });
      continue;
    }
    // Plain GPL/AGPL has no disposition here at all: flag it rather
    // than letting it pass as "not LGPL".
    if (isGpl(row.licence)) {
      unknown.push({ name: row.name ?? null, licence: row.licence, family: null, disposition: null, reason: "gpl-no-disposition" });
      continue;
    }
    if (!isLgpl(row.licence)) continue;
    const family =
      typeof row.name === "string"
        ? FAMILIES.find((f) => f.match(row.name))
        : undefined;
    const entry = {
      name: row.name,
      licence: row.licence,
      family: family?.id ?? null,
      disposition: family?.disposition ?? null,
    };
    (family ? classified : unknown).push(entry);
  }
  const byFamily = {};
  for (const e of classified) byFamily[e.family] = (byFamily[e.family] ?? 0) + 1;
  return { total: classified.length + unknown.length, classified, unknown, byFamily };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const strict = process.argv.includes("--strict");
  const input =
    process.argv.slice(2).find((a) => !a.startsWith("--")) ??
    join(cliDir, "SBOM-licences.json");
  const inv = JSON.parse(readFileSync(input, "utf8"));
  const { total, unknown, byFamily } = classifyLgpl(inv.packages ?? inv.rows ?? []);
  console.log(
    `lgpl ${total} sharp-libvips ${byFamily["sharp-libvips"] ?? 0} ` +
      `opentui-core ${byFamily["opentui-core"] ?? 0} unknown ${unknown.length}`,
  );
  for (const e of unknown) console.log("deny unknown-lgpl", e.name, e.licence);
  if (unknown.length) process.exit(1);
  if (strict && total) {
    console.log("strict: LGPL rows remain, ship NO-GO until isolated/removed");
    process.exit(1);
  }
}

// Ship gate over the classification: classification alone never
// authorises shipping. Each family still present needs recorded
// evidence that its disposition was actually carried out (removed,
// or isolated as a separately licensed component with a source
// offer). Evidence is operator-supplied data, checked for shape
// only; this is not legal clearance and no Busker licence is
// assumed or granted here.
export function lgplShipGate(rows, evidence = {}) {
  const { total, unknown, byFamily } = classifyLgpl(rows);
  const reasons = [];
  if (unknown.length) reasons.push("unclassified-lgpl-or-gpl");
  for (const family of Object.keys(byFamily)) {
    const ev = evidence && typeof evidence === "object" ? evidence[family] : null;
    const done =
      ev &&
      typeof ev === "object" &&
      (ev.removed === true ||
        (ev.isolated === true &&
          typeof ev.source_offer === "string" &&
          ev.source_offer.trim().length > 0 &&
          ev.notice_included === true));
    if (!done) reasons.push(`disposition-not-evidenced:${family}`);
  }
  return {
    ok: reasons.length === 0,
    total,
    byFamily,
    reasons,
    publish_authorized: false,
  };
}
