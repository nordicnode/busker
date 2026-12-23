import assert from "node:assert/strict";
import test from "node:test";
import {
  formatBytes,
  median,
  parseArgs,
  speedup,
  summarizeRuns,
} from "../scripts/package-prototype.mjs";

test("median handles odd, even, and empty", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), null);
});

test("formatBytes scales and labels unknown", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(42), "42.0 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(235 * 1024 * 1024), "235 MB");
  assert.equal(formatBytes(null), "unknown");
});

test("summarizeRuns reports median/min/max and exits", () => {
  const summary = summarizeRuns([
    { exit: 0, ms: 3000 },
    { exit: 0, ms: 2000 },
    { exit: 1, ms: 4000 },
  ]);
  assert.equal(summary.count, 3);
  assert.deepEqual(summary.exits, [0, 0, 1]);
  assert.equal(summary.medianMs, 3000);
  assert.equal(summary.minMs, 2000);
  assert.equal(summary.maxMs, 4000);
});

test("speedup is median ratio, null when a side is missing", () => {
  assert.equal(speedup(3000, 300), 10);
  assert.equal(speedup(null, 300), null);
  assert.equal(speedup(3000, 0), null);
});

test("parseArgs defaults and flags", () => {
  assert.deepEqual(parseArgs([]), {
    runs: 3, mock: true, skipBuild: false, binary: null, out: null, json: false, keep: false,
  });
  const parsed = parseArgs(["--runs", "5", "--no-mock", "--json", "--keep", "--out", "/tmp/dist"]);
  assert.equal(parsed.runs, 5);
  assert.equal(parsed.mock, false);
  assert.equal(parsed.json, true);
  assert.equal(parsed.keep, true);
  assert.equal(parsed.out, "/tmp/dist");
});

test("parseArgs rejects unknown flags and bare --skip-build", () => {
  assert.throws(() => parseArgs(["--bogus"]), /unknown argument/);
  assert.throws(() => parseArgs(["--skip-build"]), /needs --binary/);
  assert.equal(parseArgs(["--skip-build", "--binary", "/tmp/opencode"]).binary, "/tmp/opencode");
});
