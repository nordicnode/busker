// Fill in registry licences for the SBOM inventory (cli/SBOM.json).
//
// cli/scripts/sbom.mjs inventories every bun.lock entry, but bun.lock
// states no per-package licence, so registry packages land as UNKNOWN.
// This script queries the public npm registry metadata for each unique
// registry name@version (GET https://registry.npmjs.org/<name>/<version>,
// no keys, no spend) and records the licence the registry document for
// that exact version states. Anything the registry does not state —
// missing field, 404, network failure after retries — stays UNKNOWN.
// Licences are never guessed, inferred from a different version, or
// copied from a similarly named package.
//
// Output: cli/SBOM-licences.json, one record per SBOM entry (843 at
// time of writing), deterministic: sorted by SBOM key, fixed key order,
// no timestamps. The file doubles as the resume cache: re-running
// reuses every record already checked against the registry and only
// fetches what is missing, so an interrupted scan resumes where it
// stopped. Registry metadata can change after the fact (a publisher
// can edit licence fields), so this is a dated-by-commit snapshot, not
// a live guarantee; --refresh re-checks everything.
//
// Usage:
//   node cli/scripts/sbom-licences.mjs            scan + write cache
//   node cli/scripts/sbom-licences.mjs --refresh  ignore cache, re-fetch all
//   node cli/scripts/sbom-licences.mjs --offline  cache + SBOM only, no network
//   node cli/scripts/sbom-licences.mjs --check    exit 1 if output would change (offline)
//
// Workspace packages and entries whose licence an in-tree manifest
// already states keep that licence and provenance from cli/SBOM.json;
// only UNKNOWN registry entries are queried.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SBOM_PATH = join(cliDir, "SBOM.json");
export const LICENCES_PATH = join(cliDir, "SBOM-licences.json");
export const REGISTRY = "https://registry.npmjs.org";

// Normalise the licence shapes npm metadata has used over the years:
//   "MIT"                                  (current string form, SPDX expr)
//   { type: "MIT", url: "..." }            (legacy object form)
//   [{ type: "MIT" }, { type: "Apache-2.0" }]  (legacy licenses array)
//   ["MIT", "Apache-2.0"]
// Returns an SPDX-ish expression string, or null when nothing usable is
// stated. Array entries are joined with " AND " only when every entry
// is usable; a partially readable array states nothing we can rely on.
export function normalizeLicence(value) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    const parts = value.map((entry) => normalizeLicence(entry));
    if (parts.some((part) => part === null)) return null;
    return [...new Set(parts)].sort().join(" AND ");
  }
  if (value && typeof value === "object" && typeof value.type === "string") {
    const trimmed = value.type.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

// Licence stated by one registry version document. Prefers the modern
// "license" field, falls back to the legacy "licenses" field. Also
// surfaces the deprecation notice when the registry carries one.
export function licenceFromRegistryDoc(doc) {
  if (!doc || typeof doc !== "object") {
    return { licence: null, deprecated: null };
  }
  const licence =
    normalizeLicence(doc.license) ?? normalizeLicence(doc.licenses);
  const deprecated =
    typeof doc.deprecated === "string" && doc.deprecated.trim().length > 0
      ? doc.deprecated.trim()
      : null;
  return { licence, deprecated };
}

export function registryUrl(name, version) {
  return `${REGISTRY}/${encodeURIComponent(name)}/${encodeURIComponent(version)}`;
}

// Merge SBOM entries with registry results. `registryResults` maps
// "name@version" -> { licence, deprecated, checked } where checked
// means the registry was actually consulted (a checked entry with no
// licence stated stays UNKNOWN but is not re-fetched on resume).
export function buildLicenceIndex(sbom, registryResults) {
  const packages = sbom.packages.map((pkg) => {
    let licence = pkg.licence;
    let licenceSource = pkg.licenceSource;
    let deprecated = null;
    let registryChecked = false;
    if (pkg.source === "registry" && pkg.licence === "UNKNOWN") {
      const result = registryResults.get(`${pkg.name}@${pkg.version}`);
      if (result && result.checked) {
        registryChecked = true;
        deprecated = result.deprecated ?? null;
        if (result.licence) {
          licence = result.licence;
          licenceSource = `registry.npmjs.org ${pkg.name}@${pkg.version}`;
        }
      }
    }
    return {
      key: pkg.key,
      name: pkg.name,
      version: pkg.version,
      source: pkg.source,
      licence,
      licenceSource,
      registryChecked,
      deprecated,
    };
  });

  const byLicence = {};
  for (const pkg of packages) {
    byLicence[pkg.licence] = (byLicence[pkg.licence] ?? 0) + 1;
  }
  const sortedByLicence = {};
  for (const licence of Object.keys(byLicence).sort()) {
    sortedByLicence[licence] = byLicence[licence];
  }
  const licenceUnknown = byLicence.UNKNOWN ?? 0;
  const workspace = packages.filter((p) => p.source === "workspace").length;
  const registry = packages.filter((p) => p.source === "registry").length;

  return {
    generatedBy: "cli/scripts/sbom-licences.mjs",
    source: "cli/SBOM.json",
    registry: REGISTRY,
    note: "Licence is UNKNOWN unless an in-tree manifest or the recognised upstream root licence for a silent workspace manifest (see cli/SBOM.json), or the npm registry document for that exact name@version, states it; see licenceSource. Registry metadata is a snapshot at scan time and can be edited by publishers afterwards.",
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

export function renderLicenceIndex(index) {
  return JSON.stringify(index, null, 2) + "\n";
}

// Recover registry results from a previously written SBOM-licences.json
// so a re-run resumes instead of re-fetching everything.
export function registryResultsFromCache(cache) {
  const results = new Map();
  if (!cache || !Array.isArray(cache.packages)) return results;
  for (const pkg of cache.packages) {
    if (!pkg || pkg.source !== "registry" || !pkg.registryChecked) continue;
    const id = `${pkg.name}@${pkg.version}`;
    if (results.has(id)) continue;
    results.set(id, {
      licence:
        pkg.licence && pkg.licence !== "UNKNOWN" ? pkg.licence : null,
      deprecated: pkg.deprecated ?? null,
      checked: true,
    });
  }
  return results;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchRegistryLicence(name, version, fetchImpl) {
  const url = registryUrl(name, version);
  let lastError = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await sleep(500 * 2 ** attempt);
    let response;
    try {
      response = await fetchImpl(url, {
        headers: {
          accept: "application/json",
          "user-agent": "busker-sbom-licences (licence inventory scan)",
        },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      lastError = error;
      continue;
    }
    if (response.status === 404) {
      // No such name@version on the registry: checked, states nothing.
      return { licence: null, deprecated: null, checked: true };
    }
    if (response.status === 429 || response.status >= 500) {
      lastError = new Error(`registry HTTP ${response.status} for ${url}`);
      continue;
    }
    if (!response.ok) {
      lastError = new Error(`registry HTTP ${response.status} for ${url}`);
      break;
    }
    let doc;
    try {
      doc = await response.json();
    } catch (error) {
      // Unparseable registry body: not checked, retry next run;
      // never crash the whole scan (and its resume cache) for one pkg.
      lastError = error;
      continue;
    }
    // Paranoia: only trust the document if it is the version asked for.
    if (doc.name !== name || doc.version !== version) {
      return { licence: null, deprecated: null, checked: true };
    }
    return { ...licenceFromRegistryDoc(doc), checked: true };
  }
  // Network/registry failure: NOT checked, stays UNKNOWN and will be
  // retried on the next run. Never invented.
  console.error(
    `warning: could not check ${name}@${version}: ${lastError?.message ?? "unknown error"}`,
  );
  return { licence: null, deprecated: null, checked: false };
}

export async function scanLicences({
  sbom,
  cache = null,
  offline = false,
  refresh = false,
  concurrency = 6,
  fetchImpl = fetch,
  onProgress = null,
} = {}) {
  const results = refresh ? new Map() : registryResultsFromCache(cache);
  const wanted = new Map();
  for (const pkg of sbom.packages) {
    if (pkg.source !== "registry" || pkg.licence !== "UNKNOWN") continue;
    const id = `${pkg.name}@${pkg.version}`;
    if (!results.has(id)) wanted.set(id, pkg);
  }
  const queue = [...wanted.values()];
  let done = 0;
  if (!offline && queue.length > 0) {
    const workers = Array.from(
      { length: Math.min(concurrency, queue.length) },
      async () => {
        while (queue.length > 0) {
          const pkg = queue.shift();
          const result = await fetchRegistryLicence(
            pkg.name,
            pkg.version,
            fetchImpl,
          );
          if (result.checked) {
            results.set(`${pkg.name}@${pkg.version}`, result);
          }
          done++;
          if (onProgress) onProgress(done, wanted.size, results);
        }
      },
    );
    await Promise.all(workers);
  }
  return buildLicenceIndex(sbom, results);
}

async function main(argv) {
  const sbom = JSON.parse(readFileSync(SBOM_PATH, "utf8"));
  const cache = existsSync(LICENCES_PATH)
    ? JSON.parse(readFileSync(LICENCES_PATH, "utf8"))
    : null;
  const offline = argv.includes("--offline") || argv.includes("--check");
  const refresh = argv.includes("--refresh");

  let lastWrite = 0;
  const index = await scanLicences({
    sbom,
    cache,
    offline,
    refresh,
    onProgress: (done, total, results) => {
      if (done % 50 === 0 || done === total) {
        console.error(`checked ${done}/${total} registry packages`);
      }
      // Persist progress so an interrupted scan resumes from cache.
      if (done - lastWrite >= 100) {
        lastWrite = done;
        writeFileSync(
          LICENCES_PATH,
          renderLicenceIndex(buildLicenceIndex(sbom, results)),
        );
      }
    },
  });
  const text = renderLicenceIndex(index);

  if (argv.includes("--check")) {
    const current = existsSync(LICENCES_PATH)
      ? readFileSync(LICENCES_PATH, "utf8")
      : null;
    if (current !== text) {
      console.error(
        "cli/SBOM-licences.json is stale; run: node cli/scripts/sbom-licences.mjs",
      );
      return 1;
    }
    console.log("cli/SBOM-licences.json is up to date");
    return 0;
  }
  if (argv.includes("--stdout")) {
    process.stdout.write(text);
    return 0;
  }
  writeFileSync(LICENCES_PATH, text);
  const { counts } = index;
  console.log(
    `wrote cli/SBOM-licences.json: ${counts.total} packages ` +
      `(${counts.workspace} workspace, ${counts.registry} registry), ` +
      `licence known ${counts.licenceKnown}, UNKNOWN ${counts.licenceUnknown}`,
  );
  for (const [licence, count] of Object.entries(counts.byLicence)) {
    console.log(`  ${licence}: ${count}`);
  }
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
