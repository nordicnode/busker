import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkCategories } from "../scripts/asset-category-check.mjs";
import { validateGodotManifest } from "../scripts/godot-manifest-validator.mjs";
import { validatePoolLedger } from "../scripts/pool-reserve-validator.mjs";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");

test("font/audio excluded, svg shipped only with licence (real census)", () => {
  const inv = JSON.parse(readFileSync(join(cliDir, "ASSETS.json"), "utf8"));
  const allow = JSON.parse(
    readFileSync(join(cliDir, "ASSET-ALLOWLIST.json"), "utf8"),
  );
  const { counts, bad } = checkCategories(inv.assets, allow);
  assert.deepEqual(counts, { font: 2, audio: 91, svg: 1221, svgShipped: 1221 });
  assert.equal(bad.length, 0);
});

test("shipped font is denied", () => {
  const { bad } = checkCategories(
    [{ path: "f.ttf", extension: ".ttf", category: "font" }],
    { shipped: ["f.ttf"], excluded: [] },
  );
  assert.equal(bad.length, 2);
});

test("godot manifest: cleared MIT row passes, UNKNOWN/NC/GPL denied", () => {
  const ok = validateGodotManifest({
    rows: [{ name: "save", licence: "MIT", disposition: "shipped-cleared" }],
  });
  assert.deepEqual(ok, { rows: 1, bad: [] });
  const bad = validateGodotManifest({
    rows: [
      { name: "a", licence: "UNKNOWN", disposition: "shipped-cleared" },
      { name: "b", licence: "CC-BY-NC-4.0", shipped: true },
      { name: "c", licence: "GPL-3.0-only", disposition: "shipped" },
      { name: "d", licence: "UNKNOWN", disposition: "excluded" },
      { name: "e", licence: "LGPL-3.0-or-later", disposition: "shipped-cleared" },
    ],
  });
  assert.equal(bad.bad.length, 3);
});

test("pool ledger: 100-3-10=87, negative and garbled fail closed", () => {
  const ok = validatePoolLedger([
    { receivedMicros: 100, feesMicros: 3, reserveMicros: 10 },
  ]);
  assert.deepEqual(ok, { rows: 1, balance: 87, bad: [] });
  assert.equal(
    validatePoolLedger([{ receivedMicros: 5, feesMicros: 3, reserveMicros: 10 }])
      .bad.length,
    1,
  );
  assert.ok(
    validatePoolLedger([{ receivedMicros: "100", feesMicros: 0, reserveMicros: 0 }])
      .bad.length > 0,
  );
});
