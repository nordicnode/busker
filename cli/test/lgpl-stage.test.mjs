import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ISOLATION_NOTICE_PATH, findPayloads, isSharpPayload, stageLgpl } from "../scripts/lgpl-stage.mjs";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");

function stagedTree() {
  const root = mkdtempSync(join(tmpdir(), "busker-lgpl-stage-"));
  const nm = join(root, "upstream", "node_modules");
  for (const name of [
    "sharp",
    "@img/sharp-linux-x64",
    "@img/sharp-libvips-linux-x64",
    "@img/colour",
    "@opentui/core",
    "@opentui/core-linux-x64",
    "@opentui/core-darwin-arm64",
    "@opentui/core-linux-x64-musl",
    "miniflare",
  ]) {
    mkdirSync(join(nm, name), { recursive: true });
    writeFileSync(join(nm, name, "payload.bin"), "x");
  }
  // Nested workspace node_modules carries its own sharp copy.
  const nested = join(root, "upstream", "packages", "core", "node_modules", "@img", "sharp-win32-x64");
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, "payload.bin"), "x");
  return root;
}

test("lgpl-stage: sharp family removed whole, target opentui isolated by notice", () => {
  const root = stagedTree();
  const r = stageLgpl(root, { platform: "linux", arch: "x64" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.sharp_remaining, []);
  assert.deepEqual(r.kept_opentui, ["@opentui/core-linux-x64"]);
  assert.deepEqual(r.opentui_remaining, ["@opentui/core-linux-x64"]);
  const nm = join(root, "upstream", "node_modules");
  assert.equal(existsSync(join(nm, "sharp")), false);
  assert.equal(existsSync(join(nm, "@img", "sharp-libvips-linux-x64")), false);
  assert.equal(existsSync(join(root, "upstream", "packages", "core", "node_modules", "@img", "sharp-win32-x64")), false);
  assert.equal(existsSync(join(nm, "@opentui", "core-darwin-arm64")), false);
  assert.equal(existsSync(join(nm, "@opentui", "core-linux-x64-musl")), false);
  // Non-LGPL neighbours and the JS half of opentui stay.
  assert.equal(existsSync(join(nm, "@img", "colour")), true);
  assert.equal(existsSync(join(nm, "@opentui", "core")), true);
  assert.equal(existsSync(join(nm, "miniflare")), true);
  const notice = JSON.parse(readFileSync(join(root, ISOLATION_NOTICE_PATH), "utf8"));
  assert.equal(notice.component, "@opentui/core-linux-x64");
  assert.equal(notice.licence, "MIT AND LGPL-2.1-or-later");
  assert.equal(notice.source_offer, null);
  assert.equal(notice.source_offer_required, true);
  assert.equal(notice.publish_authorized, false);
  assert.equal(r.publish_authorized, false);
});

test("lgpl-stage: dry-run removes nothing and writes no notice", () => {
  const root = stagedTree();
  const r = stageLgpl(root, { dryRun: true });
  assert.equal(r.ok, true);
  assert.ok(r.removed.length >= 6);
  assert.equal(existsSync(join(root, "upstream", "node_modules", "sharp")), true);
  assert.equal(existsSync(join(root, ISOLATION_NOTICE_PATH)), false);
});

test("lgpl-stage: musl target keeps the musl variant only", () => {
  const root = stagedTree();
  const r = stageLgpl(root, { platform: "linux", arch: "x64", musl: true });
  assert.deepEqual(r.kept_opentui, ["@opentui/core-linux-x64-musl"]);
  assert.equal(existsSync(join(root, "upstream", "node_modules", "@opentui", "core-linux-x64")), false);
});

test("lgpl-stage: refuses repo tree, home, missing and symlinked stage", () => {
  assert.throws(() => stageLgpl(cliDir), /stage_is_repo_or_home|stage_inside_repo/);
  assert.throws(() => stageLgpl(join(cliDir, "upstream")), /stage/);
  assert.throws(() => stageLgpl("/nonexistent-busker-stage"), /stage_not_a_directory/);
  assert.throws(() => stageLgpl(""), /stage_required/);
  const root = stagedTree();
  const link = join(root, "link");
  symlinkSync(join(root, "upstream"), link);
  assert.throws(() => stageLgpl(link), /stage_is_symlink/);
});

test("lgpl-stage: symlinked payload is unlinked, target outside stage untouched", () => {
  const root = stagedTree();
  const outside = mkdtempSync(join(tmpdir(), "busker-lgpl-outside-"));
  writeFileSync(join(outside, "keep.bin"), "x");
  const link = join(root, "upstream", "node_modules", "@img", "sharp-darwin-arm64");
  symlinkSync(outside, link);
  const r = stageLgpl(root);
  assert.equal(r.ok, true);
  assert.equal(existsSync(link), false);
  assert.equal(existsSync(join(outside, "keep.bin")), true);
});

test("lgpl-stage: payload scan and sharp matcher are exact", () => {
  assert.equal(isSharpPayload("sharp"), true);
  assert.equal(isSharpPayload("@img/sharp-libvips-linux-x64"), true);
  assert.equal(isSharpPayload("@img/colour"), false);
  assert.equal(isSharpPayload("sharpish"), false);
  const names = findPayloads(stagedTree()).map((p) => p.name);
  assert.ok(names.includes("@opentui/core-linux-x64"));
  assert.ok(names.includes("@img/sharp-win32-x64"));
});

test("lgpl-stage: cli package files exclude node_modules payloads from the artefact", () => {
  const pkg = JSON.parse(readFileSync(join(cliDir, "package.json"), "utf8"));
  assert.ok(pkg.files.includes("!upstream/**/node_modules"));
  assert.ok(pkg.files.includes("!upstream/**/node_modules/**"));
  assert.equal(pkg.private, true);
});
