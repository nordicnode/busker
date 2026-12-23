// Licence inventory validator: deny list for shipped rows.
//
// Adapted from nordicnode008@gmail.com's validator paste
// (2026-12-23, sha256 bfd8b4f0dbdbcbae9ba0ce0c5b076cf043a08c2bfe781f89c436e36ef3a29f7b
// verified exact against the pasted bytes). Two corrections for the
// real SBOM shape: rows come from {packages:[...]} with `licence`
// (peer shape {rows:[...]} / concludedSpdx also accepted), and the
// deny pattern is token-aware — the paste's /GPL/ also matches
// LGPL, which is flagged for review elsewhere but is not plain GPL,
// and /NC|ND/ would match inside unrelated words. SEE LICENSE rows
// are denied too: unextracted proprietary terms cannot ship.
//
// Rows stating a disposition are only denied when shipped; SBOM
// rows state none, so all are treated as shipped. On the current
// SBOM this reports rows 921, bad 12 (3 UNKNOWN + 9 SEE LICENSE)
// and exits 1 — honest NO-GO, so CI does not gate on it yet.
//
// Usage: node cli/scripts/licence-validator.mjs [inventory.json]

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_INPUT = join(cliDir, "SBOM-licences.json");

// Deny: unknown/unlicensed/custom refs, plain GPL/AGPL (not LGPL),
// SSPL, BUSL, non-commercial / no-derivatives tokens, SEE LICENSE.
export const DENY =
  /\bUNKNOWN\b|\bUNLICENSED\b|LicenseRef|(?<![A-Za-z])GPL\b|\bAGPL\b|\bSSPL\b|\bBUSL\b|-NC\b|-ND\b|^SEE LICENSE\b/i;

export function validateInventory(inv) {
  const rows = Array.isArray(inv) ? inv : (inv.packages ?? inv.rows ?? []);
  const bad = [];
  for (const row of rows) {
    const shipped =
      row.disposition === undefined && row.shipped === undefined
        ? true
        : row.disposition === "shipped" || row.shipped === true;
    if (!shipped) continue;
    const licence = row.licence ?? row.concludedSpdx ?? null;
    if (!licence || DENY.test(licence)) {
      bad.push({ name: row.purl ?? row.key ?? row.name, licence });
    }
  }
  return { rows: rows.length, bad };
}

function main(argv) {
  const input = argv[0] ?? DEFAULT_INPUT;
  const inv = JSON.parse(readFileSync(input, "utf8"));
  const { rows, bad } = validateInventory(inv);
  for (const entry of bad) console.log("deny", entry.name, entry.licence);
  console.log("rows", rows, "bad", bad.length);
  if (bad.length > 0) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
