import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  isBlocker,
  renderNotices,
  shippedRows,
} from "../scripts/generate-notices.mjs";
import { PATTERN, scanDirs } from "../scripts/check-no-sentry.mjs";
import { validateRows } from "../scripts/sdk-terms-check.mjs";

test("notices: shipped rows only when disposition stated, sorted, text verbatim", () => {
  const { text, count, blockers } = renderNotices({
    rows: [
      {
        name: "b-pkg",
        version: "1.0.0",
        concludedSpdx: "MIT",
        disposition: "shipped",
        copyright: "Copyright B",
        noticeText: "MIT text B",
      },
      { name: "a-pkg", version: "2.0.0", licence: "Apache-2.0", shipped: true },
      { name: "excluded", version: "3.0.0", licence: "MIT", disposition: "excluded" },
    ],
  });
  assert.equal(count, 2);
  assert.equal(blockers, 0);
  assert.ok(text.indexOf("a-pkg") < text.indexOf("b-pkg"));
  assert.ok(text.includes("MIT text B"));
  assert.ok(!text.includes("excluded"));
});

test("notices: UNKNOWN and SEE LICENSE are blockers, never cleared", () => {
  assert.equal(isBlocker({ licence: "UNKNOWN" }), true);
  assert.equal(isBlocker({ licence: "SEE LICENSE IN LICENSE.md" }), true);
  assert.equal(isBlocker({}), true);
  assert.equal(isBlocker({ licence: "MIT" }), false);
  const { text, blockers } = renderNotices({
    packages: [{ name: "x", version: "1", licence: "UNKNOWN" }],
  });
  assert.equal(blockers, 1);
  assert.ok(text.includes("## Blockers"));
  assert.ok(text.includes("not legal"));
});

test("notices: SBOM shape lists every package", () => {
  assert.equal(shippedRows({ packages: [{ name: "a" }, { name: "b" }] }).length, 2);
});

test("no-sentry: vendor SDK names flagged, prompt segment is not", () => {
  assert.ok(PATTERN.test("import * as Sentry from '@sentry/node'"));
  assert.ok(PATTERN.test("posthog.capture()"));
  assert.ok(PATTERN.test("https://cdn.segment.io/analytics.js"));
  assert.ok(!PATTERN.test("segmentFingerprint(segment)"));
});

test("no-sentry: scan finds hits and skips the egress denylist", () => {
  const root = mkdtempSync(join(tmpdir(), "busker-legal-"));
  mkdirSync(join(root, "cli/src/busker"), { recursive: true });
  writeFileSync(join(root, "cli/src/busker/egress.mjs"), '"sentry.io",\n');
  writeFileSync(join(root, "cli/src/clean.mjs"), "export const x = 1;\n");
  assert.deepEqual(scanDirs(["cli/src"], root), []);
  writeFileSync(join(root, "cli/src/bad.mjs"), "init('mixpanel');\n");
  const hits = scanDirs(["cli/src"], root);
  assert.equal(hits.length, 1);
  assert.ok(hits[0].startsWith("cli/src/bad.mjs:1:"));
});

const goodRow = {
  name: "sdk",
  version: "1.0.0",
  source: "npm",
  termsUrl: "https://example.invalid/terms",
  termsHash: "a".repeat(64),
  commercial: true,
  redistribute: false,
  userShip: false,
  telemetry: "none",
  dataUse: "none",
  reviewer: "legal",
  expiry: "2027-01-01",
};

test("sdk terms: complete unexpired row passes", () => {
  assert.deepEqual(validateRows([goodRow], "2026-12-23"), []);
});

test("sdk terms: missing fields, bad hash and expiry fail closed", () => {
  const problems = validateRows(
    [{ ...goodRow, reviewer: "", termsHash: "nope", expiry: "2020-01-01" }],
    "2026-12-23",
  );
  assert.ok(problems.some((p) => p.includes("missing sdk reviewer")));
  assert.ok(problems.some((p) => p.includes("bad termsHash")));
  assert.ok(problems.some((p) => p.includes("expired")));
  assert.equal(validateRows("nope").length, 1);
});

import { DENY, validateInventory } from "../scripts/licence-validator.mjs";

test("licence validator: denies UNKNOWN/GPL/NC/SEE LICENSE shipped rows", () => {
  const { rows, bad } = validateInventory({
    rows: [
      { name: "ok", concludedSpdx: "MIT", disposition: "shipped" },
      { name: "unknown", concludedSpdx: "UNKNOWN", disposition: "shipped" },
      { name: "gpl", concludedSpdx: "GPL-3.0-only", disposition: "shipped" },
      { name: "nc", concludedSpdx: "CC-BY-NC-4.0", disposition: "shipped" },
      { name: "see", concludedSpdx: "SEE LICENSE IN LICENSE.md", disposition: "shipped" },
      { name: "excluded-gpl", concludedSpdx: "GPL-3.0-only", disposition: "excluded" },
    ],
  });
  assert.equal(rows, 6);
  assert.deepEqual(
    bad.map((b) => b.name),
    ["unknown", "gpl", "nc", "see"],
  );
});

test("licence validator: LGPL/MPL/CC-BY are flagged elsewhere, not denied as GPL", () => {
  assert.ok(!DENY.test("LGPL-3.0-or-later"));
  assert.ok(!DENY.test("MIT AND LGPL-2.1-or-later"));
  assert.ok(!DENY.test("MPL-2.0"));
  assert.ok(!DENY.test("CC-BY-4.0"));
  const { bad } = validateInventory({
    packages: [{ key: "x", name: "x", licence: "Apache-2.0 AND LGPL-3.0-or-later" }],
  });
  assert.equal(bad.length, 0);
});
