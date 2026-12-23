// Proprietary-SDK terms registry validator.
//
// Adapted from nordicnode008@gmail.com's sdk-terms-check.ts paste
// (2026-12-23; claimed sha256 b12e09e0... did not match the pasted
// bytes, so this is a corrected repo-native version, not verbatim).
// Any proprietary SDK Busker ships (e.g. an SDK whose SBOM licence
// reads "SEE LICENSE ...") needs a reviewed terms row before it can
// ship: who reviewed it, what the terms allow, and when that review
// expires. Missing, malformed or expired rows fail closed.
//
// Usage:
//   node cli/scripts/sdk-terms-check.mjs <registry.json> [--today YYYY-MM-DD]
// Registry: a JSON array of rows, or {rows: [...]}. No registry is
// committed yet: an empty/absent registry must not read as clearance
// while SEE LICENSE rows remain in cli/SBOM-licences.json.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const REQUIRED = [
  "name",
  "version",
  "source",
  "termsUrl",
  "termsHash",
  "commercial",
  "redistribute",
  "userShip",
  "telemetry",
  "dataUse",
  "reviewer",
  "expiry",
];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SHA256 = /^[0-9a-f]{64}$/i;

export function validateRows(rows, today = new Date().toISOString().slice(0, 10)) {
  const problems = [];
  if (!Array.isArray(rows)) return ["registry is not an array of rows"];
  rows.forEach((row, i) => {
    const label = row?.name ?? `row ${i}`;
    for (const key of REQUIRED) {
      const value = row?.[key];
      if (value === undefined || value === null || value === "") {
        problems.push(`missing ${label} ${key}`);
      }
    }
    if (row?.termsHash && !SHA256.test(row.termsHash)) {
      problems.push(`bad termsHash ${label} (want sha256 hex)`);
    }
    if (row?.expiry) {
      if (!DATE.test(row.expiry)) {
        problems.push(`bad expiry ${label} (want YYYY-MM-DD)`);
      } else if (row.expiry < today) {
        problems.push(`expired ${label} ${row.expiry} < ${today}`);
      }
    }
  });
  return problems;
}

function main(argv) {
  const todayFlag = argv.indexOf("--today");
  const today =
    todayFlag >= 0 ? argv[todayFlag + 1] : new Date().toISOString().slice(0, 10);
  const file = argv.find((a) => !a.startsWith("--") && a !== today);
  if (!file) {
    console.error("usage: sdk-terms-check.mjs <registry.json> [--today YYYY-MM-DD]");
    process.exit(2);
  }
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  const rows = Array.isArray(parsed) ? parsed : parsed.rows;
  const problems = validateRows(rows, today);
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`ok ${rows.length}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
