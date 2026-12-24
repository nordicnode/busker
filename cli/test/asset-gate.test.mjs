import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  ASSETS_PATH,
  buildInventory,
} from "../scripts/asset-inventory.mjs";
import {
  ALLOWLIST_PATH,
  EXPECTED_CENSUS,
  buildAllowlist,
  exclusionReasons,
  isShippedCleared,
  packageFileNegations,
  renderAllowlist,
  runGate,
  verifyAllowlist,
  verifyPackageFiles,
  withPackageNegations,
} from "../scripts/asset-gate.mjs";

function fixtureTree(files) {
  const root = mkdtempSync(join(tmpdir(), "busker-asset-gate-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(root, dirname(rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

function fixtureInventory() {
  const root = fixtureTree({
    LICENSE: "MIT",
    "packages/ui/package.json": "{}",
    "packages/ui/LICENSE": "MIT",
    "packages/ui/src/icon.svg": "<svg/>",
    "packages/ui/src/font.ttf": "font",
    "packages/ui/src/alert.mp3": "audio",
    "packages/core/package.json": "{}",
    "packages/core/test/fixture.pdf": "%PDF",
    "packages/core/test/clip.mp4": "video",
    "packages/core/examples/photo.jpg": "jpg",
  });
  return buildInventory(root);
}

test("flagged categories are uncleared even with licence in package", () => {
  const inv = fixtureInventory();
  const byPath = new Map(inv.assets.map((a) => [a.path, a]));
  for (const path of [
    "packages/ui/src/font.ttf",
    "packages/ui/src/alert.mp3",
    "packages/core/test/fixture.pdf",
    "packages/core/test/clip.mp4",
  ]) {
    assert.equal(isShippedCleared(byPath.get(path)), false, path);
    assert.match(exclusionReasons(byPath.get(path))[0], /^flagged-category:/);
  }
  // Image with licence in package ships; root-licence-only image does not.
  assert.equal(isShippedCleared(byPath.get("packages/ui/src/icon.svg")), true);
  assert.deepEqual(
    exclusionReasons(byPath.get("packages/core/examples/photo.jpg")),
    ["no-licence-in-package"],
  );
});

test("allowlist: shipped-cleared only, uncleared count 0, notices carried", () => {
  const inv = fixtureInventory();
  const allowlist = buildAllowlist(inv);
  assert.deepEqual(allowlist.shipped, ["packages/ui/src/icon.svg"]);
  assert.equal(allowlist.counts.total, 6);
  assert.equal(allowlist.counts.excluded, 5);
  assert.equal(allowlist.counts.flagged, 4);
  assert.equal(allowlist.counts.unclearedInShipped, 0);
  assert.deepEqual(allowlist.notices, ["packages/ui/LICENSE"]);
  assert.ok(allowlist.excluded.every((e) => e.reasons.length > 0));
  assert.deepEqual(verifyAllowlist(inv, allowlist, () => true), []);
});

test("gate rejects an uncleared artefact smuggled into shipped", () => {
  const inv = fixtureInventory();
  const allowlist = buildAllowlist(inv);
  allowlist.shipped.push("packages/ui/src/font.ttf");
  allowlist.excluded = allowlist.excluded.filter(
    (e) => e.path !== "packages/ui/src/font.ttf",
  );
  const errors = verifyAllowlist(inv, allowlist, () => true);
  assert.ok(errors.some((e) => e.includes("uncleared artefact shipped")));
  assert.ok(errors.some((e) => e.includes("uncleared artefact count 1")));
  assert.ok(errors.some((e) => e.includes("flagged asset not excluded")));
});

test("gate rejects missing exclusions, duplicates and stale notices", () => {
  const inv = fixtureInventory();
  const allowlist = buildAllowlist(inv);
  allowlist.excluded.pop();
  allowlist.shipped.push(allowlist.shipped[0]);
  allowlist.notices = [];
  const errors = verifyAllowlist(inv, allowlist, () => false);
  assert.ok(errors.some((e) => e.includes("missing from gate")));
  assert.ok(errors.some((e) => e.includes("duplicate or shipped+excluded")));
  assert.ok(errors.some((e) => e.includes("notices mismatch")));
});

test("gate rejects a notice file missing from the tree", () => {
  const inv = fixtureInventory();
  const allowlist = buildAllowlist(inv);
  const errors = verifyAllowlist(inv, allowlist, () => false);
  assert.ok(
    errors.some((e) => e.includes("notice file missing from tree")),
    errors.join("; "),
  );
});

test("real census: 1,345 assets, gate passes, committed files fresh", () => {
  const committedAssets = JSON.parse(readFileSync(ASSETS_PATH, "utf8"));
  const { errors, allowlist, inventory } = runGate({
    committedAssets,
    committedAllowlistText: readFileSync(ALLOWLIST_PATH, "utf8"),
  });
  assert.deepEqual(errors, []);
  assert.equal(inventory.counts.total, EXPECTED_CENSUS.total);
  assert.equal(allowlist.counts.shipped, 1237);
  assert.equal(allowlist.counts.excluded, 108);
  assert.equal(allowlist.counts.flagged, 106);
  assert.equal(allowlist.counts.unclearedInShipped, 0);
  assert.deepEqual(allowlist.notices, ["LICENSE", "packages/ui/LICENSE"]);
  // No font/audio/pdf/video in the shipped set, by category.
  const byPath = new Map(inventory.assets.map((a) => [a.path, a]));
  assert.ok(
    allowlist.shipped.every((p) => byPath.get(p).category === "image"),
  );
  // The 2 root-licence-only images are excluded alongside the 106 flagged.
  const excludedPaths = allowlist.excluded.map((e) => e.path);
  assert.ok(excludedPaths.includes("packages/ai/examples/assets/photo.jpg"));
  assert.ok(
    excludedPaths.includes("packages/tui/test/fixture/media/image.png"),
  );
  assert.equal(
    readFileSync(ALLOWLIST_PATH, "utf8"),
    renderAllowlist(buildAllowlist(buildInventory())),
  );
});

test("package files negate every excluded asset out of the artefact", () => {
  const inv = fixtureInventory();
  const allowlist = buildAllowlist(inv);
  const files = withPackageNegations(
    ["bin", "upstream", "!upstream/.github", "!upstream/**/node_modules", "NOTICE"],
    allowlist,
  );
  assert.deepEqual(verifyPackageFiles(files, allowlist), []);
  // Negations sit after "upstream"; shipped asset never negated.
  assert.ok(files.indexOf("!upstream/packages/ui/src/font.ttf") > files.indexOf("upstream"));
  assert.ok(!files.includes("!upstream/packages/ui/src/icon.svg"));
  assert.equal(packageFileNegations(allowlist).length, 5);
  // Idempotent regeneration.
  assert.deepEqual(withPackageNegations(files, allowlist), files);
});

test("package gate rejects missing, early, extra and duplicate negations", () => {
  const inv = fixtureInventory();
  const allowlist = buildAllowlist(inv);
  const good = withPackageNegations(["upstream", "NOTICE"], allowlist);
  const missing = good.filter((f) => !f.endsWith("font.ttf"));
  assert.ok(verifyPackageFiles(missing, allowlist)
    .some((e) => e.includes("not negated")));
  const early = ["!upstream/packages/ui/src/font.ttf",
    ...good.filter((f) => !f.endsWith("font.ttf"))];
  assert.ok(verifyPackageFiles(early, allowlist)
    .some((e) => e.includes("before")));
  const extra = [...good, "!upstream/packages/ui/src/icon.svg"];
  assert.ok(verifyPackageFiles(extra, allowlist)
    .some((e) => e.includes("not in allowlist")));
  const dup = [...good, good[1]];
  assert.ok(verifyPackageFiles(dup, allowlist)
    .some((e) => e.includes("duplicate")));
  assert.ok(verifyPackageFiles("upstream", allowlist).length > 0);
  assert.ok(verifyPackageFiles([], allowlist)
    .some((e) => e.includes('ship "upstream"')));
});

test("real package.json negates all 108 excluded, none shipped", () => {
  const allowlist = buildAllowlist(buildInventory());
  const pkg = JSON.parse(readFileSync(join(dirname(ALLOWLIST_PATH), "package.json"), "utf8"));
  assert.deepEqual(verifyPackageFiles(pkg.files, allowlist), []);
  assert.equal(packageFileNegations(allowlist).length, 108);
  const { errors } = runGate({ packageFiles: pkg.files });
  assert.deepEqual(errors, []);
  const broken = pkg.files.filter((f) => !f.endsWith(".woff2"));
  assert.ok(runGate({ packageFiles: broken }).errors
    .some((e) => e.includes("not negated")));
});
