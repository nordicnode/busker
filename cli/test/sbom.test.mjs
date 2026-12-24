import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  LOCKFILE_PATH,
  SBOM_PATH,
  buildSbom,
  generateSbomText,
  identifyLicenceText,
  parseLockfile,
  readManifests,
  readRootLicence,
  renderSbom,
} from "../scripts/sbom.mjs";

test("sbom generation is deterministic: same input, byte-identical output", () => {
  const first = generateSbomText();
  const second = generateSbomText();
  assert.equal(first, second);

  // Also from a fresh parse, so no hidden state leaks between runs.
  const lock = parseLockfile(readFileSync(LOCKFILE_PATH, "utf8"));
  assert.equal(
    renderSbom(buildSbom(lock, readManifests(), readRootLicence())),
    first,
  );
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
      // A known licence must cite its evidence: the manifest that
      // states it, or the upstream root licence for a silent
      // workspace manifest (provenance names both files).
      assert.match(
        pkg.licenceSource,
        /^upstream\/(.*package\.json|LICENSE \(upstream root licence; upstream\/.*package\.json states no licence\))$/,
        pkg.key,
      );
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

  // Silent workspace manifests inherit the recognised upstream root
  // licence with exact provenance (the 3 former UNKNOWN blockers).
  for (const name of ["httpapi-codegen", "latex", "merman"]) {
    const pkg = sbom.packages.find((p) => p.key === `@opencode/${name}`);
    assert.equal(pkg.source, "workspace", name);
    assert.equal(pkg.licence, "MIT", name);
    assert.equal(
      pkg.licenceSource,
      `upstream/LICENSE (upstream root licence; upstream/packages/${name}/package.json states no licence)`,
      name,
    );
  }
  assert.deepEqual(readRootLicence(), {
    licence: "MIT",
    path: "upstream/LICENSE",
  });
});

test("root-licence inheritance fails closed", () => {
  const lock = {
    lockfileVersion: 1,
    workspaces: { "packages/x": { name: "@opencode/x", version: "1.0.0" } },
    packages: {
      "@opencode/x": ["@opencode/x@workspace:packages/x"],
      "registry-pkg": ["registry-pkg@1.0.0"],
    },
  };
  const silent = {
    version: "1.0.0",
    licence: null,
    path: "upstream/packages/x/package.json",
    ownLicenceFile: null,
  };
  const root = { licence: "MIT", path: "upstream/LICENSE" };
  const licenceOf = (manifests, rootLicence, key = "@opencode/x") =>
    buildSbom(lock, manifests, rootLicence).packages.find(
      (p) => p.key === key,
    ).licence;

  // Happy path: silent workspace manifest, recognised root licence.
  assert.equal(licenceOf(new Map([["@opencode/x", silent]]), root), "MIT");
  // No root licence recognised -> UNKNOWN, never assumed.
  assert.equal(licenceOf(new Map([["@opencode/x", silent]]), null), "UNKNOWN");
  // In-package licence/notice file could state other terms -> UNKNOWN.
  assert.equal(
    licenceOf(
      new Map([
        ["@opencode/x", { ...silent, ownLicenceFile: "upstream/packages/x/LICENSE" }],
      ]),
      root,
    ),
    "UNKNOWN",
  );
  // No manifest in tree at all -> UNKNOWN.
  assert.equal(licenceOf(new Map(), root), "UNKNOWN");
  // Manifest outside the upstream tree -> UNKNOWN.
  assert.equal(
    licenceOf(
      new Map([["@opencode/x", { ...silent, path: "elsewhere/package.json" }]]),
      root,
    ),
    "UNKNOWN",
  );
  // Registry entries never inherit, even with a silent in-tree manifest.
  assert.equal(
    licenceOf(
      new Map([
        ["@opencode/x", silent],
        ["registry-pkg", { ...silent, path: "upstream/packages/x/package.json" }],
      ]),
      root,
      "registry-pkg",
    ),
    "UNKNOWN",
  );
  // A manifest that states a licence keeps its own, root or not.
  assert.equal(
    licenceOf(
      new Map([["@opencode/x", { ...silent, licence: "ISC" }]]),
      root,
    ),
    "ISC",
  );
});

test("identifyLicenceText recognises only the MIT template", () => {
  const mit =
    "MIT License\n\nCopyright (c) 2025 opencode\n\nPermission is hereby " +
    "granted, free of charge, to any person obtaining a copy of this " +
    'software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY.';
  assert.equal(identifyLicenceText(mit), "MIT");
  assert.equal(identifyLicenceText("Apache License\nVersion 2.0"), null);
  assert.equal(identifyLicenceText("MIT License"), null);
  assert.equal(identifyLicenceText(""), null);
  assert.equal(identifyLicenceText(null), null);
});
