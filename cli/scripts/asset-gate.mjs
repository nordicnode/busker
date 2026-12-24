// Asset build allowlist gate: shipped-cleared assets only.
//
// The inventory (cli/ASSETS.json, scripts/asset-inventory.mjs) is a census,
// not a clearance: provenance is "unknown" for every one of the 1,345
// upstream assets and ship stays NO-GO until legal clears it. This gate is
// the build-side enforcement of the current policy so an uncleared artefact
// cannot slip into a shipped set by accident:
//
//   shipped-cleared = non-flagged category (image only today) AND a licence
//                     file inside the asset's own package.
//   excluded        = everything else. Fonts, audio, PDF and video are
//                     flagged categories: uncleared, always excluded, even
//                     when a licence file sits in their package (an adjacent
//                     MIT licence does not establish font/audio provenance).
//                     Images with only the upstream root licence are also
//                     excluded.
//
// The gate enforces, and fails the build (exit 1) unless all hold:
//   - census: fresh inventory of cli/upstream matches committed
//     cli/ASSETS.json exactly (1,345 assets) and committed
//     cli/ASSET-ALLOWLIST.json matches the allowlist derived from it;
//   - uncleared artefact count in the shipped set is exactly 0 (no flagged
//     category, no root-licence-only asset, nothing both shipped+excluded);
//   - exclusions are complete: shipped + excluded = census, no duplicates,
//     every excluded asset carries at least one reason;
//   - notices: every licence file the shipped set relies on is listed in
//     the inventory's licenceFiles, exists in the tree, and is carried in
//     the allowlist's "notices" so a build ships those notices with it;
//   - artefact: cli/package.json "files" ships "upstream" whole, so it
//     must carry an exact negation ("!upstream/<path>") for every
//     excluded asset, after the "upstream" entry, and none for a
//     shipped asset. Without this the allowlist was policy on paper
//     while `npm pack` still carried all 108 excluded assets
//     (91 audio, 2 font, 11 pdf, 2 video, 2 root-licence-only images).
//     Exclusion from the artefact is not clearance of what remains:
//     provenance is still unknown for every shipped image.
//
// Usage:
//   node cli/scripts/asset-gate.mjs           check, print summary
//   node cli/scripts/asset-gate.mjs --check   same (CI entry point)
//   node cli/scripts/asset-gate.mjs --write   regenerate ASSET-ALLOWLIST.json
//   node cli/scripts/asset-gate.mjs --json    print allowlist JSON

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ASSETS_PATH,
  FLAGGED_CATEGORIES,
  UPSTREAM_DIR,
  buildInventory,
} from "./asset-inventory.mjs";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");
export const ALLOWLIST_PATH = join(cliDir, "ASSET-ALLOWLIST.json");
export const PACKAGE_PATH = join(cliDir, "package.json");

// Exact census of the imported tree; a drift here means the fork changed
// and the allowlist must be re-derived and re-reviewed, not silently passed.
export const EXPECTED_CENSUS = {
  total: 1345,
  flagged: 106,
  shipped: 1237,
  excluded: 108,
  licenceFiles: 6,
};

// Only these categories may ship under current policy. Everything in
// FLAGGED_CATEGORIES (audio/font/pdf/video) is uncleared and excluded.
export const SHIPPED_CATEGORIES = ["image"];

export function exclusionReasons(asset) {
  const reasons = [];
  if (FLAGGED_CATEGORIES.includes(asset.category)) {
    reasons.push(`flagged-category:${asset.category}`);
  } else if (!SHIPPED_CATEGORIES.includes(asset.category)) {
    reasons.push(`category-not-cleared:${asset.category}`);
  }
  if (!asset.licenceInPackage) reasons.push("no-licence-in-package");
  return reasons;
}

export function isShippedCleared(asset) {
  return exclusionReasons(asset).length === 0;
}

export function buildAllowlist(inventory) {
  const shipped = [];
  const excluded = [];
  for (const asset of inventory.assets) {
    const reasons = exclusionReasons(asset);
    if (reasons.length === 0) shipped.push(asset.path);
    else excluded.push({ path: asset.path, reasons });
  }
  shipped.sort();
  excluded.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const byPath = new Map(inventory.assets.map((a) => [a.path, a]));
  const notices = [
    ...new Set(shipped.map((p) => byPath.get(p).licenceInPackage)),
  ].sort();
  return {
    source: "cli/upstream",
    policy:
      "shipped-cleared only: non-flagged category (image) with a licence " +
      "file in its own package; fonts/audio/pdf/video are flagged " +
      "uncleared and excluded. Census, not legal clearance: provenance " +
      "is unknown for every asset, ship stays NO-GO until legal review.",
    counts: {
      total: inventory.assets.length,
      shipped: shipped.length,
      excluded: excluded.length,
      flagged: inventory.assets.filter((a) => a.flagged).length,
      unclearedInShipped: shipped.filter(
        (p) => !isShippedCleared(byPath.get(p)),
      ).length,
    },
    notices,
    shipped,
    excluded,
  };
}

export function renderAllowlist(allowlist) {
  return JSON.stringify(allowlist, null, 2) + "\n";
}

// Verify an allowlist against an inventory. Returns a list of error
// strings; empty means the gate passes. `exists` checks notice files in
// the tree (injectable for fixtures).
export function verifyAllowlist(inventory, allowlist, exists = null) {
  const errors = [];
  const byPath = new Map(inventory.assets.map((a) => [a.path, a]));
  const shipped = allowlist.shipped ?? [];
  const excluded = allowlist.excluded ?? [];
  const excludedPaths = excluded.map((e) => e.path);

  const seen = new Set();
  for (const path of [...shipped, ...excludedPaths]) {
    if (seen.has(path)) errors.push(`duplicate or shipped+excluded: ${path}`);
    seen.add(path);
    if (!byPath.has(path)) errors.push(`not in census: ${path}`);
  }
  for (const asset of inventory.assets) {
    if (!seen.has(asset.path)) errors.push(`missing from gate: ${asset.path}`);
  }
  if (shipped.length + excluded.length !== inventory.assets.length) {
    errors.push(
      `shipped (${shipped.length}) + excluded (${excluded.length}) != ` +
        `census (${inventory.assets.length})`,
    );
  }

  // Uncleared artefact count in the shipped set must be exactly 0.
  let uncleared = 0;
  for (const path of shipped) {
    const asset = byPath.get(path);
    if (!asset) continue;
    const reasons = exclusionReasons(asset);
    if (reasons.length > 0) {
      uncleared += 1;
      errors.push(`uncleared artefact shipped: ${path} (${reasons.join(", ")})`);
    }
  }
  if (uncleared !== 0) {
    errors.push(`uncleared artefact count ${uncleared}, must be 0`);
  }
  if (allowlist.counts?.unclearedInShipped !== 0) {
    errors.push("allowlist counts.unclearedInShipped must be 0");
  }

  // Exclusions complete and reasoned: every flagged asset excluded, every
  // excluded asset actually uncleared with reasons recorded.
  for (const asset of inventory.assets) {
    if (asset.flagged && !excludedPaths.includes(asset.path)) {
      errors.push(`flagged asset not excluded: ${asset.path}`);
    }
  }
  for (const entry of excluded) {
    const asset = byPath.get(entry.path);
    if (!asset) continue;
    const expected = exclusionReasons(asset);
    if (expected.length === 0) {
      errors.push(`cleared asset wrongly excluded: ${entry.path}`);
    }
    if (!entry.reasons?.length) {
      errors.push(`excluded without reasons: ${entry.path}`);
    } else if (JSON.stringify(entry.reasons) !== JSON.stringify(expected)) {
      errors.push(
        `exclusion reasons mismatch: ${entry.path} ` +
          `(${entry.reasons.join(", ")} != ${expected.join(", ")})`,
      );
    }
  }

  // Notices: shipped set's licence files must be inventoried, present in
  // the tree, and carried in the allowlist so builds ship them.
  const neededNotices = [
    ...new Set(
      shipped.map((p) => byPath.get(p)?.licenceInPackage).filter(Boolean),
    ),
  ].sort();
  if (JSON.stringify(allowlist.notices ?? []) !== JSON.stringify(neededNotices)) {
    errors.push(
      `notices mismatch: allowlist [${(allowlist.notices ?? []).join(", ")}] ` +
        `!= needed [${neededNotices.join(", ")}]`,
    );
  }
  for (const notice of neededNotices) {
    if (!inventory.licenceFiles.includes(notice)) {
      errors.push(`notice not in inventory licenceFiles: ${notice}`);
    }
    if (exists && !exists(notice)) {
      errors.push(`notice file missing from tree: ${notice}`);
    }
  }
  return errors;
}


// Exact package.json "files" negations carrying the allowlist into
// the npm artefact. A path with glob metacharacters cannot be
// negated exactly by a plain pattern, so it fails closed here
// rather than silently matching more (or less) than the one asset.
export function packageFileNegations(allowlist) {
  return allowlist.excluded.map((e) => {
    if (/[*?\[\]{}!]/.test(e.path)) {
      throw new Error(`excluded path needs glob escaping: ${e.path}`);
    }
    return `!upstream/${e.path}`;
  });
}

// Verify package.json "files" against the allowlist. Returns error
// strings; empty means every excluded asset is negated out of the
// artefact and no shipped asset is.
export function verifyPackageFiles(files, allowlist) {
  const errors = [];
  if (!Array.isArray(files) || files.some((f) => typeof f !== "string")) {
    return ["package.json files must be an array of strings"];
  }
  const upstreamAt = files.indexOf("upstream");
  if (upstreamAt === -1) {
    errors.push('package.json files must ship "upstream" for negations to apply');
  }
  let expected;
  try {
    expected = packageFileNegations(allowlist);
  } catch (err) {
    return [...errors, err.message];
  }
  const assetNegations = files.filter(
    (f) => f.startsWith("!upstream/") && !f.includes("node_modules") && f !== "!upstream/.github",
  );
  for (const negation of expected) {
    const at = files.indexOf(negation);
    if (at === -1) errors.push(`excluded asset not negated in package files: ${negation}`);
    else if (upstreamAt !== -1 && at < upstreamAt) {
      errors.push(`package negation before "upstream" entry does not exclude: ${negation}`);
    }
  }
  const expectedSet = new Set(expected);
  for (const negation of assetNegations) {
    if (!expectedSet.has(negation)) {
      errors.push(`package negation not in allowlist exclusions: ${negation}`);
    }
  }
  if (new Set(assetNegations).size !== assetNegations.length) {
    errors.push("duplicate package asset negations");
  }
  return errors;
}

// Rewrite "files" with the allowlist negations, preserving every
// other entry and its relative order. Negations sit immediately
// after "upstream" (npm applies later patterns over earlier ones).
export function withPackageNegations(files, allowlist) {
  const negations = new Set(packageFileNegations(allowlist));
  const kept = files.filter((f) => !negations.has(f) &&
    !(f.startsWith("!upstream/") && !f.includes("node_modules") && f !== "!upstream/.github"));
  const at = kept.indexOf("upstream");
  if (at === -1) throw new Error('package.json files has no "upstream" entry');
  return [...kept.slice(0, at + 1), ...negations, ...kept.slice(at + 1)];
}

// Full gate over the real tree: census vs committed ASSETS.json, exact
// expected counts, allowlist verification, committed allowlist freshness.
export function runGate({
  inventory = buildInventory(),
  committedAssets = null,
  committedAllowlistText = null,
  packageFiles = null,
  exists = (rel) => existsSync(join(UPSTREAM_DIR, rel)),
  expected = EXPECTED_CENSUS,
} = {}) {
  const errors = [];
  const allowlist = buildAllowlist(inventory);

  if (committedAssets) {
    if (committedAssets.counts?.total !== inventory.counts.total) {
      errors.push(
        `census drift: ASSETS.json total ${committedAssets.counts?.total} ` +
          `!= fresh inventory ${inventory.counts.total}`,
      );
    }
    const committedPaths = (committedAssets.assets ?? []).map((a) => a.path);
    const freshPaths = inventory.assets.map((a) => a.path);
    if (JSON.stringify(committedPaths) !== JSON.stringify(freshPaths)) {
      errors.push("census drift: ASSETS.json asset paths != fresh inventory");
    }
    const committedSha = new Map(
      (committedAssets.assets ?? []).map((a) => [a.path, a.sha256]),
    );
    for (const asset of inventory.assets) {
      if (committedSha.get(asset.path) !== asset.sha256) {
        errors.push(`census drift: sha256 changed for ${asset.path}`);
        break;
      }
    }
  }

  if (expected) {
    const actual = {
      total: inventory.counts.total,
      flagged: inventory.counts.flagged,
      shipped: allowlist.counts.shipped,
      excluded: allowlist.counts.excluded,
      licenceFiles: inventory.counts.licenceFiles,
    };
    for (const [key, value] of Object.entries(expected)) {
      if (actual[key] !== value) {
        errors.push(`expected census ${key}=${value}, got ${actual[key]}`);
      }
    }
  }

  errors.push(...verifyAllowlist(inventory, allowlist, exists));

  // Busker's own NOTICE (fork attribution, PR #29) must ship with any
  // build carrying the allowlisted assets.
  if (!existsSync(join(cliDir, "NOTICE"))) {
    errors.push("cli/NOTICE missing; shipped set must carry Busker NOTICE");
  }

  if (packageFiles !== null) {
    errors.push(...verifyPackageFiles(packageFiles, allowlist));
  }

  if (committedAllowlistText !== null) {
    if (committedAllowlistText !== renderAllowlist(allowlist)) {
      errors.push(
        "cli/ASSET-ALLOWLIST.json is stale; run asset-gate.mjs --write",
      );
    }
  }
  return { errors, allowlist, inventory };
}

const isMain =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const readOrNull = (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  };
  if (process.argv.includes("--write")) {
    const allowlist = buildAllowlist(buildInventory());
    writeFileSync(ALLOWLIST_PATH, renderAllowlist(allowlist));
    const pkg = JSON.parse(readFileSync(PACKAGE_PATH, "utf8"));
    pkg.files = withPackageNegations(pkg.files, allowlist);
    writeFileSync(PACKAGE_PATH, JSON.stringify(pkg, null, 2) + "\n");
    console.log(
      `wrote cli/ASSET-ALLOWLIST.json: ${allowlist.counts.shipped} shipped, ` +
        `${allowlist.counts.excluded} excluded, ` +
        `${allowlist.counts.unclearedInShipped} uncleared in shipped`,
    );
  } else if (process.argv.includes("--json")) {
    process.stdout.write(renderAllowlist(buildAllowlist(buildInventory())));
  } else {
    const assetsText = readOrNull(ASSETS_PATH);
    const pkgText = readOrNull(PACKAGE_PATH);
    const { errors, allowlist } = runGate({
      committedAssets: assetsText ? JSON.parse(assetsText) : null,
      committedAllowlistText: readOrNull(ALLOWLIST_PATH),
      packageFiles: pkgText ? JSON.parse(pkgText).files : [],
    });
    if (!assetsText) errors.push("cli/ASSETS.json missing");
    if (errors.length > 0) {
      for (const error of errors) console.error(`asset-gate: ${error}`);
      process.exit(1);
    }
    console.log(
      `asset-gate OK: census ${allowlist.counts.total}, ` +
        `shipped-cleared ${allowlist.counts.shipped}, ` +
        `excluded ${allowlist.counts.excluded} ` +
        `(flagged ${allowlist.counts.flagged}), ` +
        `uncleared in shipped ${allowlist.counts.unclearedInShipped}, ` +
        `notices [${allowlist.notices.join(", ")}]`,
    );
  }
}
