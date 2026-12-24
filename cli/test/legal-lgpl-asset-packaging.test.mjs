import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { classifyLgpl, isLgpl } from "../scripts/lgpl-isolation.mjs";
import { checkProvenance, provenanceComplete } from "../scripts/asset-provenance.mjs";
import { planPrune, variantOf } from "../scripts/deps-prune.mjs";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const sbom = JSON.parse(readFileSync(join(cliDir, "SBOM-licences.json"), "utf8"));

test("lgpl: token-aware, plain GPL/MIT not LGPL", () => {
  assert.equal(isLgpl("LGPL-3.0-or-later"), true);
  assert.equal(isLgpl("MIT AND LGPL-2.1-or-later"), true);
  assert.equal(isLgpl("GPL-3.0-only"), false);
  assert.equal(isLgpl("MIT"), false);
  assert.equal(isLgpl(null), false);
});

test("lgpl: current SBOM all classified, sharp+opentui only", () => {
  const r = classifyLgpl(sbom.packages);
  assert.equal(r.unknown.length, 0);
  assert.equal(r.byFamily["sharp-libvips"], 14);
  assert.equal(r.byFamily["opentui-core"], 8);
  assert.equal(r.total, 22);
  for (const e of r.classified) assert.ok(e.disposition);
});

test("lgpl: new LGPL family fails classification", () => {
  const r = classifyLgpl([{ name: "evil-lib", licence: "LGPL-3.0-only" }]);
  assert.equal(r.unknown.length, 1);
  assert.equal(r.classified.length, 0);
});

test("provenance: complete record required", () => {
  assert.equal(provenanceComplete(null), false);
  assert.equal(provenanceComplete({ source: "x", licence: "UNKNOWN", holder: "y" }), false);
  assert.equal(provenanceComplete({ source: "x", licence: "OFL-1.1", holder: " " }), false);
  assert.equal(provenanceComplete({ source: "x", licence: "OFL-1.1", holder: "y" }), true);
});

test("provenance: census fonts/audio excluded, none shipped uncleared", () => {
  const inv = JSON.parse(readFileSync(join(cliDir, "ASSETS.json"), "utf8"));
  const allow = JSON.parse(readFileSync(join(cliDir, "ASSET-ALLOWLIST.json"), "utf8"));
  const shipped = new Set(allow.shipped);
  const excluded = new Set(allow.excluded.map((e) => e.path ?? e));
  const r = checkProvenance(inv.assets, shipped, excluded);
  assert.deepEqual(r.bad, []);
  assert.equal(r.counts.cleared, 0);
  assert.ok(r.counts.font > 0 && r.counts.audio > 0);
});

test("provenance: shipped uncleared and uncleared-not-excluded denied", () => {
  const assets = [
    { path: "a.ttf", category: "font" },
    { path: "b.mp3", category: "audio" },
    { path: "c.svg", category: "icon" },
  ];
  const r = checkProvenance(assets, new Set(["a.ttf"]), new Set());
  assert.ok(r.bad.includes("shipped-without-provenance:a.ttf"));
  assert.ok(r.bad.includes("uncleared-not-excluded:b.mp3"));
  const ok = checkProvenance(assets, new Set(["a.ttf"]), new Set(["b.mp3"]), {
    "a.ttf": { source: "s", licence: "OFL-1.1", holder: "h" },
  });
  assert.deepEqual(ok.bad, []);
  assert.equal(ok.counts.cleared, 1);
});

test("deps-prune: variant parsing", () => {
  assert.deepEqual(variantOf("@opentui/core-linux-x64"), { platform: "linux", arch: "x64", musl: false });
  assert.deepEqual(variantOf("@opentui/core-linux-arm64-musl"), { platform: "linux", arch: "arm64", musl: true });
  assert.equal(variantOf("react"), null);
});

test("deps-prune: linux-x64 plan prunes sharp + other variants, no UNKNOWN left", () => {
  const plan = planPrune(sbom.packages, { platform: "linux", arch: "x64" });
  // The 3 former UNKNOWN workspace packages now carry the upstream
  // root MIT licence with provenance, so nothing is unknown-flagged.
  assert.equal(plan.flagged.filter((f) => f.reason === "unknown-licence").length, 0);
  assert.equal(plan.flagged.filter((f) => f.reason === "duplicate-row").length, 11);
  assert.ok(plan.prune.some((p) => p.name === "sharp"));
  assert.ok(plan.prune.every((p) => p.name !== "@opentui/core-linux-x64"));
  assert.ok(plan.keep.some((k) => k.name === "@opentui/core-linux-x64"));
  assert.ok(plan.prune.some((p) => p.name === "@opentui/core-darwin-arm64"));
  assert.equal(plan.keep.length + plan.prune.length + plan.flagged.length, sbom.packages.length);
});

test("deps-prune: deterministic and target-sensitive", () => {
  const a = planPrune(sbom.packages, { platform: "darwin", arch: "arm64" });
  const b = planPrune(sbom.packages, { platform: "darwin", arch: "arm64" });
  assert.deepEqual(a, b);
  assert.ok(a.keep.some((k) => k.name === "@opentui/core-darwin-arm64"));
  assert.ok(a.prune.some((p) => p.name === "@opentui/core-linux-x64"));
});
