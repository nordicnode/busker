import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { classifyLgpl, isGpl, isLgpl, lgplShipGate } from "../scripts/lgpl-isolation.mjs";
import { planPrune, variantOf } from "../scripts/deps-prune.mjs";
import { isBlocker, renderNotices } from "../scripts/generate-notices.mjs";
import { checkSvg } from "../scripts/svg-gate.mjs";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const sbom = JSON.parse(readFileSync(join(cliDir, "SBOM-licences.json"), "utf8"));

test("lgpl: spelling variants match, lookalikes do not", () => {
  for (const l of ["LGPLv3", "LGPL-2.1+", "lgpl-3.0-only", "MIT AND LGPL 2.1"]) {
    assert.equal(isLgpl(l), true, l);
  }
  for (const l of ["GPL-3.0-only", "AGPL-3.0-only", "MIT", "xLGPL-3.0", 42, null]) {
    assert.equal(isLgpl(l), false, String(l));
  }
  assert.equal(isGpl("GPL-3.0-only"), true);
  assert.equal(isGpl("AGPL-3.0-only"), true);
  assert.equal(isGpl("LGPL-3.0-only"), false);
});

test("lgpl: junk rows and plain GPL are flagged, never crash or pass", () => {
  const r = classifyLgpl([null, 42, {}, { licence: "LGPL-3.0-only" }, { name: "g", licence: "GPL-2.0-only" }]);
  assert.equal(r.classified.length, 0);
  assert.equal(r.unknown.length, 5);
  assert.ok(r.unknown.some((e) => e.reason === "gpl-no-disposition"));
  assert.deepEqual(classifyLgpl(null), { total: 0, classified: [], unknown: [], byFamily: {} });
});

test("lgpl: ship gate needs evidenced disposition per family", () => {
  const bare = lgplShipGate(sbom.packages);
  assert.equal(bare.ok, false);
  assert.equal(bare.publish_authorized, false);
  assert.ok(bare.reasons.includes("disposition-not-evidenced:sharp-libvips"));
  assert.ok(bare.reasons.includes("disposition-not-evidenced:opentui-core"));
  const partial = lgplShipGate(sbom.packages, { "sharp-libvips": { removed: true } });
  assert.equal(partial.ok, false);
  const noOffer = lgplShipGate(sbom.packages, {
    "sharp-libvips": { removed: true },
    "opentui-core": { isolated: true, notice_included: true },
  });
  assert.equal(noOffer.ok, false);
  const done = lgplShipGate(sbom.packages, {
    "sharp-libvips": { removed: true },
    "opentui-core": { isolated: true, notice_included: true, source_offer: "https://example.invalid/src" },
  });
  assert.equal(done.ok, true);
  assert.equal(done.publish_authorized, false);
  assert.equal(lgplShipGate([{ name: "x", licence: "MIT" }]).ok, true);
});

test("prune: unknown target refused, junk/duplicate rows flagged", () => {
  assert.throws(() => planPrune([], { platform: "plan9", arch: "x64" }), RangeError);
  assert.throws(() => planPrune([], { platform: "linux", arch: "sparc" }), RangeError);
  assert.equal(variantOf(null), null);
  const plan = planPrune(
    [null, {}, { name: "a", version: "1", licence: "MIT" }, { name: "a", version: "1", licence: "MIT" }],
    { platform: "linux", arch: "x64" },
  );
  assert.equal(plan.keep.length, 1);
  assert.equal(plan.flagged.filter((f) => f.reason === "junk-row").length, 2);
  assert.equal(plan.flagged.filter((f) => f.reason === "duplicate-row").length, 1);
});

test("prune: kept LGPL payload is marked for isolation", () => {
  const plan = planPrune(sbom.packages, { platform: "linux", arch: "x64" });
  const kept = plan.keep.find((k) => k.name === "@opentui/core-linux-x64");
  assert.equal(kept.reason, "kept-lgpl-needs-isolation");
  assert.equal(plan.keep.length + plan.prune.length + plan.flagged.length, sbom.packages.length);
});

test("notices: blocker spelling variants all block", () => {
  for (const licence of ["unknown", "Unknown", "SEE LICENCE IN FILE", "UNLICENSED", "NONE", "proprietary", "", null]) {
    assert.equal(isBlocker({ name: "x", licence }), true, String(licence));
  }
  assert.equal(isBlocker({ name: "x", licence: "MIT" }), false);
});

test("notices: exact duplicates listed once, versions kept", () => {
  const inv = {
    packages: [
      { name: "a", version: "1", licence: "MIT" },
      { name: "a", version: "1", licence: "MIT" },
      { name: "a", version: "2", licence: "MIT" },
    ],
  };
  const r = renderNotices(inv);
  assert.equal(r.count, 2);
  const real = renderNotices(sbom);
  assert.equal(real.blockers, 0); // root-licence provenance resolved the 3 UNKNOWN
  assert.ok(real.count < sbom.packages.length);
});

test("svg: clean icon passes, publish never authorised", () => {
  const r = checkSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0h1v1z"/></svg>');
  assert.equal(r.ok, true);
  assert.equal(r.publish_authorized, false);
});

test("svg: script, handlers, external refs, entities refused", () => {
  const bad = [
    '<svg><script>alert(1)</script></svg>',
    '<svg onload="alert(1)"></svg>',
    '<svg><a href="https://evil.example/x"><rect/></a></svg>',
    '<svg><image href="//evil.example/x.png"/></svg>',
    '<svg><foreignObject><body/></foreignObject></svg>',
    '<!DOCTYPE svg [<!ENTITY x "y">]><svg></svg>',
    '<svg><a href="javascript:alert(1)"><rect/></a></svg>',
    '<svg><style>@import "https://evil.example/x.css";</style></svg>',
    "<html><body>not svg</body></html>",
    "",
    null,
  ];
  for (const b of bad) assert.equal(checkSvg(b).ok, false, String(b).slice(0, 40));
});
