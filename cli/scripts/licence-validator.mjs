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
// SBOM this reports rows 843, bad 0 and exits 0. That clears only
// this deny list; LGPL source offer, asset provenance and Busker
// licence/D1 keep ship NO-GO.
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

// Allowlist mode (nordicnode008@gmail.com licence work 2026-12-23,
// peer licence-validator.ts 2123B sha256 e554abb51b08045d4c9fe3b9105c8a5a8f5d8f6c27b339f31de900e1c3be2e35,
// test 2538B sha256 62a6b5622d4156f9f8cad29a6777962caa98216e83b114d9bb2ff1db2d40cc72,
// ok31, allowlist only UNKNOWN/GPL/NC deny — exact paste never
// arrived, repo-native): stricter than the deny list. Every shipped
// licence expression must consist solely of allowlisted SPDX ids
// joined by AND/OR/WITH; anything else (UNKNOWN, GPL, NC/ND,
// CC-BY, LGPL, MPL, custom refs) fails until a human allowlists it.
// Opt-in via --allowlist; not CI-gated, current SBOM will not pass
// it (LGPL/MPL/CC-BY rows are flagged for review, not cleared).
export const ALLOW = Object.freeze([
  "MIT", "MIT-0", "Apache-2.0", "ISC", "BSD-2-Clause", "BSD-3-Clause",
  "BlueOak-1.0.0", "0BSD", "Unlicense", "CC0-1.0", "Zlib", "Python-2.0",
]);

export function validateAllowlist(inv, allow = ALLOW) {
  const rows = Array.isArray(inv) ? inv : (inv.packages ?? inv.rows ?? []);
  const allowed = new Set(allow.map((id) => id.toLowerCase()));
  const bad = [];
  for (const row of rows) {
    const shipped =
      row.disposition === undefined && row.shipped === undefined
        ? true
        : row.disposition === "shipped" || row.shipped === true;
    if (!shipped) continue;
    const licence = row.licence ?? row.concludedSpdx ?? null;
    const tokens = typeof licence === "string"
      ? licence.replace(/[()]/g, " ").split(/\s+/).filter(Boolean)
      : [];
    const ids = tokens.filter((t) => !["AND", "OR", "WITH"].includes(t));
    if (ids.length === 0 || ids.some((id) => !allowed.has(id.toLowerCase()))) {
      bad.push({ name: row.purl ?? row.key ?? row.name, licence });
    }
  }
  return { rows: rows.length, bad };
}

function main(argv) {
  const allowlist = argv.includes("--allowlist");
  const input = argv.find((a) => a !== "--allowlist") ?? DEFAULT_INPUT;
  const inv = JSON.parse(readFileSync(input, "utf8"));
  const { rows, bad } = allowlist ? validateAllowlist(inv) : validateInventory(inv);
  for (const entry of bad) console.log("deny", entry.name, entry.licence);
  console.log("rows", rows, "bad", bad.length);
  if (bad.length > 0) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
