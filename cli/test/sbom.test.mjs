import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  LOCKFILE_PATH,
  SBOM_PATH,
  buildSbom,
  generateSbomText,
  parseLockfile,
  readManifests,
  renderSbom,
} from "../scripts/sbom.mjs";

test("sbom generation is deterministic: same input, byte-identical output", () => {
  const first = generateSbomText();
  const second = generateSbomText();
  assert.equal(first, second);

  // Also from a fresh parse, so no hidden state leaks between runs.
  const lock = parseLockfile(readFileSync(LOCKFILE_PATH, "utf8"));
  assert.equal(renderSbom(buildSbom(lock, readManifests())), first);
});

test("sbom package count matches bun.lock package entries", () => {
  const lock = parseLockfile(readFileSync(LOCKFILE_PATH, "utf8"));
  const sbom = JSON.parse(generateSbomText());
  assert.equal(sbom.counts.total, Object.keys(lock.packages).length);
  assert.equal(sbom.packages.length, sbom.counts.total);
  assert.equal(
    sbom.counts.workspace + sbom.counts.registry,
    sbom.counts.total,
  );
  // Every lockfile key appears exactly once.
  assert.deepEqual(
    sbom.packages.map((p) => p.key).sort(),
    Object.keys(lock.packages).sort(),
  );
});

test("committed cli/SBOM.json is not stale", () => {
  assert.equal(readFileSync(SBOM_PATH, "utf8"), generateSbomText());
});

test("licences are stated or UNKNOWN, never invented", () => {
  const sbom = JSON.parse(generateSbomText());
  for (const pkg of sbom.packages) {
    assert.equal(typeof pkg.licence, "string");
    assert.ok(pkg.licence.length > 0, pkg.key);
    if (pkg.licence === "UNKNOWN") {
      assert.equal(pkg.licenceSource, null, pkg.key);
    } else {
      // A known licence must cite the manifest that states it.
      assert.match(pkg.licenceSource, /^upstream\/.*package\.json$/, pkg.key);
    }
  }
  assert.equal(
    sbom.counts.licenceKnown + sbom.counts.licenceUnknown,
    sbom.counts.total,
  );
  assert.equal(
    Object.values(sbom.counts.byLicence).reduce((a, b) => a + b, 0),
    sbom.counts.total,
  );
});

test("workspace packages carry manifest licence and version", () => {
  const sbom = JSON.parse(generateSbomText());
  const cli = sbom.packages.find((p) => p.key === "@opencode/cli");
  assert.equal(cli.source, "workspace");
  assert.equal(cli.version, "2.6.7");
  assert.equal(cli.licence, "MIT");
  assert.equal(cli.licenceSource, "upstream/packages/cli/package.json");

  // Manifest states no licence -> UNKNOWN, even for a workspace package.
  const latex = sbom.packages.find((p) => p.key === "@opencode/latex");
  assert.equal(latex.source, "workspace");
  assert.equal(latex.licence, "UNKNOWN");
});
