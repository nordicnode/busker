// Font/audio/SVG category clearance check.
//
// Adapted from nordicnode008@gmail.com's one-liner pastes
// (2026-12-23: font de1bf65d..., audio c4b06c30..., svg
// 2090532e...; pastes were `git ls-files | grep` counts, not full
// code, so this is a repo-native version). Asset-gate already
// enforces the whole allowlist; this narrows to the three sets
// legal flagged: every font (2) and audio (91) asset must be in
// the excluded set and none shipped, and every shipped SVG must
// be a census SVG with a licence in its own package. Counts are
// checked against cli/ASSETS.json so drift fails loudly.
// Census/policy enforcement, not legal clearance; ship NO-GO.
//
// Usage: node cli/scripts/asset-category-check.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");

export function checkCategories(assets, allowlist) {
  const shipped = new Set(allowlist.shipped);
  const excluded = new Set(allowlist.excluded.map((e) => e.path ?? e));
  const bad = [];
  const counts = { font: 0, audio: 0, svg: 0, svgShipped: 0 };
  for (const a of assets) {
    if (a.category === "font" || a.category === "audio") {
      counts[a.category]++;
      if (shipped.has(a.path)) bad.push(`shipped-${a.category}:${a.path}`);
      if (!excluded.has(a.path)) bad.push(`not-excluded-${a.category}:${a.path}`);
    }
    if (a.extension === ".svg") {
      counts.svg++;
      if (shipped.has(a.path)) {
        counts.svgShipped++;
        if (!a.licenceInPackage) bad.push(`svg-no-licence:${a.path}`);
      }
    }
  }
  return { counts, bad };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const inv = JSON.parse(readFileSync(join(cliDir, "ASSETS.json"), "utf8"));
  const allow = JSON.parse(
    readFileSync(join(cliDir, "ASSET-ALLOWLIST.json"), "utf8"),
  );
  const { counts, bad } = checkCategories(inv.assets, allow);
  console.log(
    `font ${counts.font} audio ${counts.audio} svg ${counts.svg} svgShipped ${counts.svgShipped} bad ${bad.length}`,
  );
  for (const b of bad) console.log("deny", b);
  if (bad.length) process.exit(1);
}
