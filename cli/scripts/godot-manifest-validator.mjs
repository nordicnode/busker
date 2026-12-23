// Godot template manifest validator.
//
// Adapted from nordicnode008@gmail.com's paste (2026-12-23,
// sha256 2851392c4044cf352e69288a5930dcaff10caae5dec3d5a4b9251d454002ec4b
// claimed; paste was a one-line summary, not full code, so this
// is repo-native). A Godot template row may only be marked
// shipped-cleared when its licence is known and not denied:
// UNKNOWN/UNLICENSED/LicenseRef, plain GPL/AGPL (LGPL flagged
// elsewhere, not denied as GPL), SSPL, BUSL, -NC/-ND, SEE
// LICENSE. Rows not shipped-cleared are reported, not denied.
// No template is cleared by this script; licence/D1 is Mikey's.
//
// Usage: node cli/scripts/godot-manifest-validator.mjs <manifest.json>
// Manifest: {rows:[{name, licence|concludedSpdx, disposition|shipped}]}
// or a bare array. Exit 1 if any shipped-cleared row is denied.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DENY } from "./licence-validator.mjs";

export function validateGodotManifest(manifest) {
  const rows = Array.isArray(manifest)
    ? manifest
    : (manifest.rows ?? manifest.templates ?? []);
  const bad = [];
  for (const row of rows) {
    const cleared =
      row.disposition === "shipped-cleared" ||
      row.disposition === "shipped" ||
      row.shipped === true;
    if (!cleared) continue;
    const licence = row.licence ?? row.concludedSpdx ?? "";
    if (!licence || DENY.test(licence)) {
      bad.push({ name: row.name ?? row.path ?? "?", licence: licence || null });
    }
  }
  return { rows: rows.length, bad };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: godot-manifest-validator.mjs <manifest.json>");
    process.exit(2);
  }
  const { rows, bad } = validateGodotManifest(
    JSON.parse(readFileSync(file, "utf8")),
  );
  for (const b of bad) console.log("deny", b.name, b.licence);
  console.log("rows", rows, "bad", bad.length);
  if (bad.length) process.exit(1);
}
