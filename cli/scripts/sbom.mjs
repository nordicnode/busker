// Generate a deterministic SBOM / licence inventory for the forked CLI.
//
// Source of truth: cli/upstream/bun.lock (JSONC). Every lockfile package
// entry becomes one inventory record: name, version, workspace vs registry,
// and licence ONLY where the lockfile or an in-tree package.json manifest
// actually states it. Anything else is "UNKNOWN" — never guessed. The
// bun.lock format carries no per-package licence field, so registry
// packages are UNKNOWN until a registry/metadata scan fills them in; that
// gap is the point of this inventory, not something to paper over.
//
// Licence provenance rule: an in-tree manifest's "license" is used only when
// the manifest name matches the entry and either the entry is a workspace
// package or the manifest version exactly equals the entry version. The
// manifest path is recorded in "licenceSource".
//
// Usage:
//   node cli/scripts/sbom.mjs           write cli/SBOM.json
//   node cli/scripts/sbom.mjs --check   exit 1 if cli/SBOM.json is stale
//   node cli/scripts/sbom.mjs --stdout  print instead of writing
//
// Output is deterministic: sorted entries, fixed key order, no timestamps.
// Same lockfile + manifests in -> byte-identical file out.

import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");
export const LOCKFILE_PATH = join(cliDir, "upstream", "bun.lock");
export const UPSTREAM_DIR = join(cliDir, "upstream");
export const SBOM_PATH = join(cliDir, "SBOM.json");

// bun.lock is JSONC: JSON plus trailing commas (and possibly comments).
// Strip both with a string-aware scan so string contents are never touched.
export function parseLockfile(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += text[++i] ?? "";
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      i--; // keep the newline
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++; // land on the closing slash; loop step moves past it
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === "}" || text[j] === "]") continue; // trailing comma
    }
    out += ch;
  }
  return JSON.parse(out);
}

// All package.json manifests in the upstream tree, keyed by package name.
// Skips node_modules. Paths recorded relative to cli/ for provenance.
export function readManifests(upstreamDir = UPSTREAM_DIR) {
  const manifests = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (entry.name === "package.json") {
        let pkg;
        try {
          pkg = JSON.parse(readFileSync(path, "utf8"));
        } catch {
          continue; // unparseable manifest states nothing we can rely on
        }
        if (typeof pkg.name !== "string") continue;
        // Legacy shapes too: {type} object and licenses/license
        // arrays of strings or {type} objects. An array counts only
        // when every entry is usable; partial states nothing.
        const licenceOf = (value) => {
          if (typeof value === "string") return value.trim() || null;
          if (Array.isArray(value)) {
            if (value.length === 0) return null;
            const parts = value.map(licenceOf);
            return parts.some((x) => x === null)
              ? null
              : [...new Set(parts)].sort().join(" AND ");
          }
          if (value && typeof value === "object" && typeof value.type === "string") {
            return value.type.trim() || null;
          }
          return null;
        };
        const licence = licenceOf(pkg.license) ?? licenceOf(pkg.licenses);
        manifests.set(pkg.name, {
          version: typeof pkg.version === "string" ? pkg.version : null,
          licence,
          path: relative(cliDir, path),
        });
      }
    }
  };
  walk(upstreamDir);
  return manifests;
}

// "name@version" / "@scope/name@version" / "name@workspace:path"
function splitSpec(spec) {
  const at = spec.indexOf("@", 1);
  if (at === -1) throw new Error(`unparseable lockfile package spec: ${spec}`);
  return { name: spec.slice(0, at), rest: spec.slice(at + 1) };
}

export function buildSbom(lock, manifests) {
  if (!lock || typeof lock.packages !== "object" || lock.packages === null) {
    throw new Error("bun.lock has no packages section");
  }
  // Workspace versions by name, from the lockfile's own workspaces section.
  const workspaceVersions = new Map();
  for (const ws of Object.values(lock.workspaces ?? {})) {
    if (ws && typeof ws.name === "string") {
      workspaceVersions.set(
        ws.name,
        typeof ws.version === "string" ? ws.version : null,
      );
    }
  }

  const packages = [];
  for (const key of Object.keys(lock.packages).sort()) {
    const entry = lock.packages[key];
    if (!Array.isArray(entry) || typeof entry[0] !== "string") {
      throw new Error(`unparseable lockfile entry for key: ${key}`);
    }
    const { name, rest } = splitSpec(entry[0]);
    const isWorkspace = rest.startsWith("workspace:");
    // Only a plain version spec is a registry package. git/file/link/
    // github:/http(s): specs are "other": labelling them registry
    // made the licence scan query npm for a name@version that was
    // never published there and inflated the registry count.
    const isRegistry = !isWorkspace && /^[0-9]/.test(rest);
    const version = isWorkspace
      ? (workspaceVersions.get(name) ?? null)
      : rest;

    let licence = "UNKNOWN";
    let licenceSource = null;
    const manifest = manifests.get(name);
    if (
      manifest &&
      manifest.licence &&
      (isWorkspace || manifest.version === version)
    ) {
      licence = manifest.licence;
      licenceSource = manifest.path;
    }

    packages.push({
      key,
      name,
      version,
      source: isWorkspace ? "workspace" : isRegistry ? "registry" : "other",
      licence,
      licenceSource,
    });
  }

  const byLicence = {};
  for (const pkg of packages) {
    byLicence[pkg.licence] = (byLicence[pkg.licence] ?? 0) + 1;
  }
  const sortedByLicence = {};
  for (const licence of Object.keys(byLicence).sort()) {
    sortedByLicence[licence] = byLicence[licence];
  }

  const workspace = packages.filter((p) => p.source === "workspace").length;
  const registry = packages.filter((p) => p.source === "registry").length;
  const licenceUnknown = byLicence.UNKNOWN ?? 0;

  return {
    generatedBy: "cli/scripts/sbom.mjs",
    source: "cli/upstream/bun.lock",
    lockfileVersion: lock.lockfileVersion ?? null,
    note: "Licence is UNKNOWN unless the lockfile or an in-tree package.json states it; see licenceSource. Registry licences are not in bun.lock and must be filled by a metadata scan before distribution.",
    counts: {
      total: packages.length,
      uniqueNameVersions: new Set(packages.map((p) => `${p.name}@${p.version}`))
        .size,
      workspace,
      registry,
      other: packages.length - workspace - registry,
      licenceKnown: packages.length - licenceUnknown,
      licenceUnknown,
      byLicence: sortedByLicence,
    },
    packages,
  };
}

export function renderSbom(sbom) {
  return JSON.stringify(sbom, null, 2) + "\n";
}

export function generateSbomText() {
  const lock = parseLockfile(readFileSync(LOCKFILE_PATH, "utf8"));
  return renderSbom(buildSbom(lock, readManifests()));
}

function main(argv) {
  const text = generateSbomText();
  if (argv.includes("--stdout")) {
    process.stdout.write(text);
    return 0;
  }
  if (argv.includes("--check")) {
    const current = existsSync(SBOM_PATH)
      ? readFileSync(SBOM_PATH, "utf8")
      : null;
    if (current !== text) {
      console.error(
        "cli/SBOM.json is stale; run: node cli/scripts/sbom.mjs",
      );
      return 1;
    }
    console.log("cli/SBOM.json is up to date");
    return 0;
  }
  writeFileSync(SBOM_PATH, text);
  const { counts } = JSON.parse(text);
  console.log(
    `wrote cli/SBOM.json: ${counts.total} packages ` +
      `(${counts.workspace} workspace, ${counts.registry} registry), ` +
      `licence known ${counts.licenceKnown}, UNKNOWN ${counts.licenceUnknown}`,
  );
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
