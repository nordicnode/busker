import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  LICENCES_PATH,
  SBOM_PATH,
  buildLicenceIndex,
  licenceFromRegistryDoc,
  normalizeLicence,
  registryResultsFromCache,
  registryUrl,
  renderLicenceIndex,
  scanLicences,
} from "../scripts/sbom-licences.mjs";

test("normalizeLicence handles string, object and array forms", () => {
  assert.equal(normalizeLicence("MIT"), "MIT");
  assert.equal(normalizeLicence("  Apache-2.0 "), "Apache-2.0");
  assert.equal(normalizeLicence("(MIT OR Apache-2.0)"), "(MIT OR Apache-2.0)");
  assert.equal(normalizeLicence({ type: "ISC", url: "https://x" }), "ISC");
  assert.equal(
    normalizeLicence([{ type: "MIT" }, { type: "Apache-2.0" }]),
    "Apache-2.0 AND MIT",
  );
  assert.equal(normalizeLicence(["MIT", "MIT"]), "MIT");
});

test("normalizeLicence returns null for anything unstated or unreadable", () => {
  for (const value of [
    null,
    undefined,
    "",
    "   ",
    42,
    {},
    { url: "https://x" },
    [],
    [{ type: "MIT" }, {}],
    ["MIT", null],
  ]) {
    assert.equal(normalizeLicence(value), null, JSON.stringify(value));
  }
});

test("licenceFromRegistryDoc prefers license, falls back to licenses", () => {
  assert.deepEqual(
    licenceFromRegistryDoc({ license: "MIT", licenses: [{ type: "ISC" }] }),
    { licence: "MIT", deprecated: null },
  );
  assert.deepEqual(
    licenceFromRegistryDoc({ licenses: [{ type: "BSD-3-Clause" }] }),
    { licence: "BSD-3-Clause", deprecated: null },
  );
  assert.deepEqual(licenceFromRegistryDoc({ name: "x" }), {
    licence: null,
    deprecated: null,
  });
  assert.deepEqual(
    licenceFromRegistryDoc({ license: "MIT", deprecated: " use y instead " }),
    { licence: "MIT", deprecated: "use y instead" },
  );
  assert.deepEqual(licenceFromRegistryDoc(null), {
    licence: null,
    deprecated: null,
  });
});

test("registryUrl encodes scoped names and versions", () => {
  assert.equal(
    registryUrl("@ai-sdk/provider", "3.0.19"),
    "https://registry.npmjs.org/%40ai-sdk%2Fprovider/3.0.19",
  );
  assert.equal(
    registryUrl("left-pad", "1.3.0"),
    "https://registry.npmjs.org/left-pad/1.3.0",
  );
});

const fixtureSbom = {
  packages: [
    {
      key: "@opencode/cli",
      name: "@opencode/cli",
      version: "2.6.7",
      source: "workspace",
      licence: "MIT",
      licenceSource: "upstream/packages/cli/package.json",
    },
    {
      key: "@opencode/latex",
      name: "@opencode/latex",
      version: "2.6.7",
      source: "workspace",
      licence: "UNKNOWN",
      licenceSource: null,
    },
    {
      key: "known-pkg",
      name: "known-pkg",
      version: "1.0.0",
      source: "registry",
      licence: "UNKNOWN",
      licenceSource: null,
    },
    {
      key: "parent/known-pkg",
      name: "known-pkg",
      version: "1.0.0",
      source: "registry",
      licence: "UNKNOWN",
      licenceSource: null,
    },
    {
      key: "silent-pkg",
      name: "silent-pkg",
      version: "2.0.0",
      source: "registry",
      licence: "UNKNOWN",
      licenceSource: null,
    },
    {
      key: "unchecked-pkg",
      name: "unchecked-pkg",
      version: "3.0.0",
      source: "registry",
      licence: "UNKNOWN",
      licenceSource: null,
    },
  ],
};

test("buildLicenceIndex merges registry results, UNKNOWN stays UNKNOWN", () => {
  const results = new Map([
    ["known-pkg@1.0.0", { licence: "Apache-2.0", deprecated: null, checked: true }],
    ["silent-pkg@2.0.0", { licence: null, deprecated: "gone", checked: true }],
  ]);
  const index = buildLicenceIndex(fixtureSbom, results);
  assert.equal(index.counts.total, 6);
  assert.equal(index.counts.licenceKnown, 3);
  assert.equal(index.counts.licenceUnknown, 3);
  assert.deepEqual(index.counts.byLicence, {
    "Apache-2.0": 2,
    MIT: 1,
    UNKNOWN: 3,
  });

  const known = index.packages.find((p) => p.key === "known-pkg");
  assert.equal(known.licenceSource, "registry.npmjs.org known-pkg@1.0.0");
  assert.equal(known.registryChecked, true);

  // Checked but registry states nothing: UNKNOWN, no invented source.
  const silent = index.packages.find((p) => p.key === "silent-pkg");
  assert.equal(silent.licence, "UNKNOWN");
  assert.equal(silent.licenceSource, null);
  assert.equal(silent.registryChecked, true);
  assert.equal(silent.deprecated, "gone");

  // Never checked (offline / fetch failure): UNKNOWN, not checked.
  const unchecked = index.packages.find((p) => p.key === "unchecked-pkg");
  assert.equal(unchecked.licence, "UNKNOWN");
  assert.equal(unchecked.registryChecked, false);

  // Workspace provenance from the SBOM is preserved untouched.
  const cli = index.packages.find((p) => p.key === "@opencode/cli");
  assert.equal(cli.licenceSource, "upstream/packages/cli/package.json");
});

test("cache round-trip: registryResultsFromCache resumes a prior scan", () => {
  const results = new Map([
    ["known-pkg@1.0.0", { licence: "Apache-2.0", deprecated: null, checked: true }],
    ["silent-pkg@2.0.0", { licence: null, deprecated: null, checked: true }],
  ]);
  const cache = buildLicenceIndex(fixtureSbom, results);
  const recovered = registryResultsFromCache(cache);
  assert.deepEqual(recovered.get("known-pkg@1.0.0"), {
    licence: "Apache-2.0",
    deprecated: null,
    checked: true,
  });
  assert.deepEqual(recovered.get("silent-pkg@2.0.0"), {
    licence: null,
    deprecated: null,
    checked: true,
  });
  assert.equal(recovered.has("unchecked-pkg@3.0.0"), false);
  // Rebuilding from the recovered cache is byte-identical.
  assert.equal(
    renderLicenceIndex(buildLicenceIndex(fixtureSbom, recovered)),
    renderLicenceIndex(cache),
  );
});

test("scanLicences offline uses cache only and never fetches", async () => {
  const cache = buildLicenceIndex(
    fixtureSbom,
    new Map([
      ["known-pkg@1.0.0", { licence: "MIT", deprecated: null, checked: true }],
    ]),
  );
  const index = await scanLicences({
    sbom: fixtureSbom,
    cache,
    offline: true,
    fetchImpl: async () => {
      throw new Error("network must not be touched offline");
    },
  });
  assert.equal(index.counts.byLicence.MIT, 3); // workspace + 2 known-pkg entries
  assert.equal(index.counts.licenceUnknown, 3);
});

test("scanLicences fetches each unique name@version once (fixture fetch)", async () => {
  const fetched = [];
  const docs = {
    "known-pkg@1.0.0": { name: "known-pkg", version: "1.0.0", license: "ISC" },
    "silent-pkg@2.0.0": { name: "silent-pkg", version: "2.0.0" },
    // unchecked-pkg 404s: checked, states nothing.
  };
  const fetchImpl = async (url) => {
    fetched.push(url);
    const match = Object.entries(docs).find(([id]) =>
      url.endsWith(`/${id.split("@")[0]}/${id.split("@")[1]}`),
    );
    if (!match) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => match[1] };
  };
  const index = await scanLicences({ sbom: fixtureSbom, fetchImpl });
  assert.equal(fetched.length, 3); // known-pkg once despite 2 SBOM entries
  assert.equal(index.counts.byLicence.ISC, 2);
  assert.equal(index.counts.licenceUnknown, 3);
  for (const pkg of index.packages) {
    if (pkg.source === "registry") assert.equal(pkg.registryChecked, true);
  }
});

test("committed SBOM-licences.json matches SBOM and is deterministic", async () => {
  const sbom = JSON.parse(readFileSync(SBOM_PATH, "utf8"));
  const committed = readFileSync(LICENCES_PATH, "utf8");
  const cache = JSON.parse(committed);
  // Offline rebuild from the committed cache reproduces it byte for byte,
  // and every SBOM entry is present exactly once.
  const rebuilt = await scanLicences({ sbom, cache, offline: true });
  assert.equal(renderLicenceIndex(rebuilt), committed);
  assert.equal(cache.counts.total, sbom.counts.total);
  assert.deepEqual(
    cache.packages.map((p) => p.key),
    sbom.packages.map((p) => p.key),
  );
  assert.equal(
    cache.counts.licenceKnown + cache.counts.licenceUnknown,
    cache.counts.total,
  );
  for (const pkg of cache.packages) {
    if (pkg.licence === "UNKNOWN") {
      assert.equal(pkg.licenceSource, null, pkg.key);
    } else {
      assert.ok(pkg.licenceSource, pkg.key);
    }
  }
});
