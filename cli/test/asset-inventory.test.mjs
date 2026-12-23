import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  ASSETS_PATH,
  buildInventory,
  categoryOf,
  generateInventoryText,
  isLicenceFile,
} from "../scripts/asset-inventory.mjs";

function fixtureTree(files) {
  const root = mkdtempSync(join(tmpdir(), "busker-assets-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(root, dirname(rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

test("categoryOf maps asset extensions and rejects code", () => {
  assert.equal(categoryOf("a/b.mp3"), "audio");
  assert.equal(categoryOf("a/b.WOFF2"), "font");
  assert.equal(categoryOf("a/b.svg"), "image");
  assert.equal(categoryOf("a/b.pdf"), "pdf");
  assert.equal(categoryOf("a/b.mp4"), "video");
  assert.equal(categoryOf("a/b.ts"), null);
  assert.equal(categoryOf("a/LICENSE"), null);
});

test("isLicenceFile matches licence/notice/copying names only", () => {
  for (const name of ["LICENSE", "LICENSE.md", "LICENCE", "NOTICE.txt", "COPYING"]) {
    assert.equal(isLicenceFile(name), true, name);
  }
  for (const name of ["license.ts", "NOTICES.md", "my-license", "README.md"]) {
    assert.equal(isLicenceFile(name), false, name);
  }
});

test("inventory records licence in package vs root-only licence", () => {
  const root = fixtureTree({
    LICENSE: "MIT",
    "packages/ui/package.json": "{}",
    "packages/ui/LICENSE": "MIT",
    "packages/ui/src/font.ttf": "font-bytes",
    "packages/ui/src/icon.svg": "<svg/>",
    "packages/core/package.json": "{}",
    "packages/core/test/fixture.pdf": "%PDF",
    "packages/core/src/code.ts": "export {}",
    "packages/core/node_modules/dep/logo.png": "png",
  });
  const inv = buildInventory(root);
  assert.equal(inv.counts.total, 3);
  assert.deepEqual(inv.counts.byCategory, { font: 1, image: 1, pdf: 1 });
  assert.equal(inv.counts.flagged, 2);
  assert.equal(inv.counts.withLicenceInPackage, 2);
  assert.equal(inv.counts.withoutLicenceInPackage, 1);
  assert.equal(inv.counts.withoutAnyLicenceAncestor, 0);
  assert.deepEqual(inv.licenceFiles, ["LICENSE", "packages/ui/LICENSE"]);

  const pdf = inv.assets.find((a) => a.extension === ".pdf");
  assert.equal(pdf.packageDir, "packages/core");
  assert.equal(pdf.licenceInPackage, null);
  assert.equal(pdf.nearestLicence, "LICENSE");
  assert.equal(pdf.provenance, "unknown");
  assert.equal(pdf.flagged, true);

  const font = inv.assets.find((a) => a.extension === ".ttf");
  assert.equal(font.licenceInPackage, "packages/ui/LICENSE");
  assert.equal(font.size, "font-bytes".length);
  assert.match(font.sha256, /^[0-9a-f]{64}$/);
});

test("inventory generation is deterministic and sorted", () => {
  const root = fixtureTree({
    "b/z.png": "1",
    "a/y.mp3": "2",
    "a/x.svg": "3",
  });
  const first = generateInventoryText(root);
  assert.equal(generateInventoryText(root), first);
  const paths = JSON.parse(first).assets.map((a) => a.path);
  assert.deepEqual(paths, [...paths].sort());
});

test("committed cli/ASSETS.json is not stale", () => {
  assert.equal(readFileSync(ASSETS_PATH, "utf8"), generateInventoryText());
});

test("upstream census: exact asset counts, provenance never invented", () => {
  const inv = buildInventory();
  assert.equal(inv.counts.total, 1345);
  assert.deepEqual(inv.counts.byExtension, {
    ".aac": 45,
    ".ico": 2,
    ".jpg": 1,
    ".mp3": 46,
    ".mp4": 2,
    ".pdf": 11,
    ".png": 15,
    ".svg": 1221,
    ".ttf": 1,
    ".woff2": 1,
  });
  assert.equal(inv.counts.flagged, 106);
  assert.equal(inv.counts.withoutLicenceInPackage, 16);
  assert.equal(inv.counts.licenceFiles, 6);
  assert.ok(inv.assets.every((a) => a.provenance === "unknown"));
  const fonts = inv.assets
    .filter((a) => a.category === "font")
    .map((a) => a.path);
  assert.deepEqual(fonts, [
    "packages/ui/src/assets/fonts/Inter.ttf",
    "packages/ui/src/assets/fonts/JetBrainsMonoNerdFontMono-Regular.woff2",
  ]);
});
