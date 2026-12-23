// Font/audio asset provenance gate.
//
// Repo-native selective landing of nordicnode008@gmail.com's
// fonts-audio deliverable (2026-12-23, 6167B sha256
// caaf3801e28ad6febee6e66195ec88b5e9c6907fbf31548f1885c2617f96446a,
// tests 3961B ok14; exact paste not received, summary only).
// Asset-gate/asset-category-check already keep fonts+audio out of
// the shipped set; this adds the provenance rule behind it: a
// font/audio asset ships only with a complete provenance record
// (source, licence, rights holder). Adjacent package MIT does not
// establish provenance, so census rows (provenance unknown) are
// exclude-only. Policy enforcement, not legal clearance; NO-GO.
//
// Usage: node cli/scripts/asset-provenance.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");
export const GATED_CATEGORIES = new Set(["font", "audio"]);

export function provenanceComplete(record) {
  return Boolean(
    record &&
      typeof record.source === "string" && record.source.trim() &&
      typeof record.licence === "string" && record.licence.trim() &&
      !/\bUNKNOWN\b/i.test(record.licence) &&
      typeof record.holder === "string" && record.holder.trim(),
  );
}

// assets: census rows; shipped/excluded: path sets;
// provenance: optional {path: {source, licence, holder}} records.
export function checkProvenance(assets, shipped, excluded, provenance = {}) {
  const bad = [];
  const counts = { font: 0, audio: 0, cleared: 0 };
  for (const a of assets) {
    if (!GATED_CATEGORIES.has(a.category)) continue;
    counts[a.category]++;
    const cleared = provenanceComplete(provenance[a.path]);
    if (cleared) counts.cleared++;
    if (shipped.has(a.path) && !cleared) {
      bad.push(`shipped-without-provenance:${a.path}`);
    }
    if (!cleared && !excluded.has(a.path)) {
      bad.push(`uncleared-not-excluded:${a.path}`);
    }
    if (cleared && shipped.has(a.path) && excluded.has(a.path)) {
      bad.push(`both-shipped-and-excluded:${a.path}`);
    }
  }
  return { counts, bad };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const inv = JSON.parse(readFileSync(join(cliDir, "ASSETS.json"), "utf8"));
  const allow = JSON.parse(
    readFileSync(join(cliDir, "ASSET-ALLOWLIST.json"), "utf8"),
  );
  const shipped = new Set(allow.shipped);
  const excluded = new Set(allow.excluded.map((e) => e.path ?? e));
  const { counts, bad } = checkProvenance(inv.assets, shipped, excluded);
  console.log(
    `font ${counts.font} audio ${counts.audio} cleared ${counts.cleared} bad ${bad.length}`,
  );
  for (const b of bad) console.log("deny", b);
  if (bad.length) process.exit(1);
}
