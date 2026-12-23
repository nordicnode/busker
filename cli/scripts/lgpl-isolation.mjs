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

export function isLgpl(licence) {
  return typeof licence === "string" && /\bLGPL\b/.test(licence);
}

export function classifyLgpl(rows) {
  const classified = [];
  const unknown = [];
  for (const row of rows) {
    if (!isLgpl(row.licence)) continue;
    const family = FAMILIES.find((f) => f.match(row.name));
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
