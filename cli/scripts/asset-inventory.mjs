// Deterministic provenance inventory of binary/media assets in the fork.
//
// Source of truth: the cli/upstream tree as imported. Every asset file
// (image, audio, video, font, PDF) becomes one record: path, extension,
// category, size, SHA-256, the nearest ancestor LICENSE/NOTICE/COPYING
// file, and whether a licence file exists inside the asset's own package
// (nearest ancestor directory containing package.json).
//
// Provenance rule: this inventory records only what is in the tree. It
// does NOT infer that an ancestor licence covers an asset, and it never
// invents an origin: "provenance" is "unknown" for every asset until a
// human/legal review establishes otherwise. Font and audio assets are
// flagged by category because their provenance is an open distribution
// blocker (ship NO-GO, fork GO).
//
// Usage:
//   node cli/scripts/asset-inventory.mjs           write cli/ASSETS.json
//   node cli/scripts/asset-inventory.mjs --check   exit 1 if stale
//   node cli/scripts/asset-inventory.mjs --stdout  print instead of writing
//
// Output is deterministic: sorted paths, fixed key order, no timestamps.
// Same tree in -> byte-identical file out.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");
export const UPSTREAM_DIR = join(cliDir, "upstream");
export const ASSETS_PATH = join(cliDir, "ASSETS.json");

export const CATEGORIES = {
  ".aac": "audio",
  ".eot": "font",
  ".gif": "image",
  ".ico": "image",
  ".jpeg": "image",
  ".jpg": "image",
  ".mp3": "audio",
  ".mp4": "video",
  ".ogg": "audio",
  ".otf": "font",
  ".pdf": "pdf",
  ".png": "image",
  ".svg": "image",
  ".ttf": "font",
  ".wav": "audio",
  ".webm": "video",
  ".webp": "image",
  ".woff": "font",
  ".woff2": "font",
};

// Categories whose provenance must be cleared by legal before distribution.
export const FLAGGED_CATEGORIES = ["audio", "font", "pdf", "video"];

// Licence/notice files only: optional -SUFFIX (e.g. LICENSE-MIT) and an
// optional text extension. Code files like license.ts must not match.
const LICENCE_FILE =
  /^(licen[cs]e|notice|copying)(-[a-z0-9.]+)?(\.(md|txt|rst))?$/i;

export function categoryOf(path) {
  return CATEGORIES[extname(path).toLowerCase()] ?? null;
}

export function isLicenceFile(name) {
  return LICENCE_FILE.test(name);
}

// Walk a tree once, collecting asset files, licence files (by directory),
// and package directories (containing package.json). Paths in the result
// are relative to rootDir with forward slashes, sorted.
export function scanTree(rootDir) {
  const assets = [];
  const licenceByDir = new Map(); // dir (relative, "" = root) -> [names]
  const packageDirs = new Set();

  const walk = (dir) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      const rel = relative(rootDir, abs).split(sep).join("/");
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== ".git") walk(abs);
      } else if (entry.isFile()) {
        if (entry.name === "package.json") {
          packageDirs.add(dirname(rel) === "." ? "" : dirname(rel));
        } else if (isLicenceFile(entry.name)) {
          const d = dirname(rel) === "." ? "" : dirname(rel);
          if (!licenceByDir.has(d)) licenceByDir.set(d, []);
          licenceByDir.get(d).push(rel);
        }
        if (categoryOf(entry.name)) assets.push(rel);
      }
    }
  };
  walk(rootDir);
  assets.sort();
  for (const list of licenceByDir.values()) list.sort();
  return { assets, licenceByDir, packageDirs };
}

// Ancestor directories of a relative path, nearest first, ending with ""
// (the tree root).
export function ancestorsOf(relPath) {
  const dirs = [];
  let d = dirname(relPath);
  while (d !== ".") {
    dirs.push(d);
    d = dirname(d);
  }
  dirs.push("");
  return dirs;
}

export function nearestLicence(relPath, licenceByDir) {
  for (const dir of ancestorsOf(relPath)) {
    const found = licenceByDir.get(dir);
    if (found?.length) return found[0];
  }
  return null;
}

export function packageDirOf(relPath, packageDirs) {
  for (const dir of ancestorsOf(relPath)) {
    if (packageDirs.has(dir)) return dir;
  }
  return null;
}

// A licence counts as "in package" only if it sits in the asset's own
// package directory or between the asset and that directory. The upstream
// root licence alone does not clear a package's assets.
export function licenceInPackage(relPath, licenceByDir, packageDirs) {
  const pkg = packageDirOf(relPath, packageDirs);
  if (pkg === null) return null;
  for (const dir of ancestorsOf(relPath)) {
    const found = licenceByDir.get(dir);
    if (found?.length) return found[0];
    if (dir === pkg) break;
  }
  return null;
}

export function buildInventory(rootDir = UPSTREAM_DIR) {
  const { assets, licenceByDir, packageDirs } = scanTree(rootDir);
  const records = assets.map((rel) => {
    const bytes = readFileSync(join(rootDir, rel));
    const category = categoryOf(rel);
    const inPackage = licenceInPackage(rel, licenceByDir, packageDirs);
    return {
      path: rel,
      extension: extname(rel).toLowerCase(),
      category,
      flagged: FLAGGED_CATEGORIES.includes(category),
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      packageDir: packageDirOf(rel, packageDirs),
      nearestLicence: nearestLicence(rel, licenceByDir),
      licenceInPackage: inPackage,
      provenance: "unknown",
    };
  });

  const byExtension = {};
  const byCategory = {};
  for (const r of records) {
    byExtension[r.extension] = (byExtension[r.extension] ?? 0) + 1;
    byCategory[r.category] = (byCategory[r.category] ?? 0) + 1;
  }
  const licenceFiles = [...licenceByDir.values()].flat().sort();

  return {
    source: "cli/upstream",
    note: "Provenance is unknown for every asset until legal review; an ancestor licence file is recorded, not assumed to cover the asset.",
    counts: {
      total: records.length,
      byExtension: sortKeys(byExtension),
      byCategory: sortKeys(byCategory),
      flagged: records.filter((r) => r.flagged).length,
      withLicenceInPackage: records.filter((r) => r.licenceInPackage).length,
      withoutLicenceInPackage: records.filter((r) => !r.licenceInPackage)
        .length,
      withoutAnyLicenceAncestor: records.filter((r) => !r.nearestLicence)
        .length,
      licenceFiles: licenceFiles.length,
    },
    licenceFiles,
    assets: records,
  };
}

function sortKeys(obj) {
  return Object.fromEntries(
    Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

export function renderInventory(inventory) {
  return JSON.stringify(inventory, null, 2) + "\n";
}

export function generateInventoryText(rootDir = UPSTREAM_DIR) {
  return renderInventory(buildInventory(rootDir));
}

const isMain =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const text = generateInventoryText();
  if (process.argv.includes("--stdout")) {
    process.stdout.write(text);
  } else if (process.argv.includes("--check")) {
    let current = null;
    try {
      current = readFileSync(ASSETS_PATH, "utf8");
    } catch {
      // missing file counts as stale
    }
    if (current !== text) {
      console.error("cli/ASSETS.json is stale; run asset-inventory.mjs");
      process.exit(1);
    }
    console.log("cli/ASSETS.json is up to date");
  } else {
    writeFileSync(ASSETS_PATH, text);
    const inv = JSON.parse(text);
    console.log(
      `wrote cli/ASSETS.json: ${inv.counts.total} assets, ` +
        `${inv.counts.flagged} flagged, ` +
        `${inv.counts.withoutLicenceInPackage} without licence in package`,
    );
  }
}
