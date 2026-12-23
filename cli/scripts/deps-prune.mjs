// Packaging deps-prune plan.
//
// Repo-native selective landing of nordicnode008@gmail.com's
// deps-prune deliverable (2026-12-23, 2854B sha256
// 17b25ff3fbbbda75ab36337b8506753e89b33e5e1137cd148db4aec64d1b4cb4,
// tests 2326B ok5; exact paste not received, summary only).
// Pure planner over cli/SBOM-licences.json for a single-target
// package (packaging decision still Mikey's; prototype measured
// in cli/README.md): platform-variant native payloads for other
// OS/arch are prunable, sharp/libvips is prunable whole (optional
// image handling, also removes the LGPL-3.0 payload), and rows
// with UNKNOWN licence are flagged, never silently pruned or
// kept-as-cleared. Plan only: deletes nothing.
//
// Usage: node cli/scripts/deps-prune.mjs [--platform linux] [--arch x64]

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");

const PLATFORMS = ["darwin", "linux", "win32", "linuxmusl", "wasm32"];
const ARCHES = ["arm64", "x64", "arm", "ia32", "ppc64", "riscv64", "s390x"];

export function variantOf(name) {
  const tail = name.split("-");
  const platform = PLATFORMS.find((p) => tail.includes(p));
  if (!platform) return null;
  const arch = ARCHES.find((a) => tail.includes(a)) ?? null;
  const musl = tail.includes("musl") || platform === "linuxmusl";
  return { platform: platform === "linuxmusl" ? "linux" : platform, arch, musl };
}

export function planPrune(rows, { platform = "linux", arch = "x64", musl = false } = {}) {
  const keep = [];
  const prune = [];
  const flagged = [];
  for (const row of rows) {
    if (!row.licence || /\bUNKNOWN\b/i.test(row.licence)) {
      flagged.push({ name: row.name, reason: "unknown-licence" });
      continue;
    }
    if (row.name === "sharp" || row.name.startsWith("@img/sharp")) {
      prune.push({ name: row.name, reason: "optional-sharp-lgpl" });
      continue;
    }
    const v = variantOf(row.name);
    if (
      v &&
      (v.platform !== platform ||
        (v.arch && v.arch !== arch) ||
        v.musl !== musl)
    ) {
      prune.push({ name: row.name, reason: "other-platform-variant" });
      continue;
    }
    keep.push({ name: row.name });
  }
  const byName = (a, b) => a.name.localeCompare(b.name);
  return {
    target: { platform, arch, musl },
    keep: keep.sort(byName),
    prune: prune.sort(byName),
    flagged: flagged.sort(byName),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (flag, fallback) => {
    const i = process.argv.indexOf(flag);
    return i >= 0 ? process.argv[i + 1] : fallback;
  };
  const inv = JSON.parse(
    readFileSync(join(cliDir, "SBOM-licences.json"), "utf8"),
  );
  const plan = planPrune(inv.packages ?? [], {
    platform: arg("--platform", "linux"),
    arch: arg("--arch", "x64"),
    musl: process.argv.includes("--musl"),
  });
  console.log(
    `target ${plan.target.platform}-${plan.target.arch} keep ${plan.keep.length} ` +
      `prune ${plan.prune.length} flagged ${plan.flagged.length}`,
  );
  for (const f of plan.flagged) console.log("flag", f.name, f.reason);
}
