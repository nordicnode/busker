// Terminal matrix harness tests: iTerm2 / Windows Terminal / GNOME
// OSC 8, plain fallback everywhere else, label always visible.
// Adapted on landing to overlay.mjs rows; fixture is reserved
// busker.dev only, placeholders .example serve nothing, no network.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  LABEL, MATRIX_FAMILIES, MATRIX_FIXTURE_CREATIVE,
  PLACEHOLDER_MATRIX_CREATIVES, TERMINAL_MATRIX, autoLinkMode,
  formatTerminalMatrix, placeholderMatrixCheck, runTerminalCase,
  runTerminalMatrix, summarizeTerminalMatrix, visibleText,
} from "../src/busker/terminal-matrix.mjs";

const byId = (results, id) => results.find((r) => r.id === id);
const OSC_ROW = "[Ad] Sponsored — Busker: " +
  "\x1b]8;;https://busker.dev/plus\x1b\\" +
  "Headline a\x1b]8;;\x1b\\ (busker.dev)";
const PLAIN_ROW = "[Ad] Sponsored — Busker: Headline a (busker.dev)";

describe("matrix shape", () => {
  test("covers iterm2, windows-terminal, gnome and plain families", () => {
    const families = new Set(TERMINAL_MATRIX.map((c) => c.family));
    assert.deepEqual([...families].sort(), [...MATRIX_FAMILIES].sort());
    for (const family of ["iterm2", "windows-terminal", "gnome"])
      assert.ok(TERMINAL_MATRIX.some(
        (c) => c.family === family && c.expectedLinkMode === "osc8"),
        `${family} has an osc8 case`);
    assert.ok(TERMINAL_MATRIX.some((c) => c.expectedLinkMode === "plain"));
  });

  test("case ids unique, env frozen, fixture is house-domain only", () => {
    assert.equal(new Set(TERMINAL_MATRIX.map((c) => c.id)).size,
      TERMINAL_MATRIX.length);
    assert.ok(Object.isFrozen(TERMINAL_MATRIX));
    assert.ok(TERMINAL_MATRIX.every((c) => Object.isFrozen(c.env)));
    assert.ok(MATRIX_FIXTURE_CREATIVE.destinationUrl
      .startsWith("https://busker.dev/"));
  });

  test("autoLinkMode spec: allowlist TTY only, overrides win", () => {
    assert.equal(autoLinkMode({ TERM_PROGRAM: "iTerm.app" }, true), "osc8");
    assert.equal(autoLinkMode({ WT_SESSION: "x" }, true), "osc8");
    assert.equal(autoLinkMode({ VTE_VERSION: "5004" }, true), "osc8");
    assert.equal(autoLinkMode({ VTE_VERSION: "5003" }, true), "plain");
    assert.equal(autoLinkMode({ TERM_PROGRAM: "iTerm.app" }, false), "plain");
    assert.equal(autoLinkMode({ TERM_PROGRAM: "iTerm.app", CI: "1" }, true), "plain");
    assert.equal(autoLinkMode({ WT_SESSION: "x", TERM: "dumb" }, true), "plain");
    assert.equal(autoLinkMode({}, true), "plain");
  });
});

describe("full matrix run", () => {
  const results = runTerminalMatrix();

  test("every case passes with its pinned link mode", () => {
    assert.deepEqual(results.filter((r) => !r.pass), []);
    assert.equal(results.length, TERMINAL_MATRIX.length);
  });

  test("allowlisted terminals render the exact OSC 8 row", () => {
    for (const id of ["iterm2-tty", "windows-terminal-tty",
                      "gnome-vte-5004", "gnome-vte-newer"]) {
      const r = byId(results, id);
      assert.equal(r.linkMode, "osc8", id);
      assert.equal(r.row, OSC_ROW, id);
      assert.equal(r.visibleText,
        "[Ad] Sponsored — Busker: Headline a (busker.dev)", id);
      assert.equal(r.hasOsc8, true, id);
      assert.equal(r.hasAdFallback, false, id);
    }
  });

  test("plain environments render the exact fallback row", () => {
    for (const r of results.filter((x) => x.linkMode === "plain")) {
      assert.equal(r.row, PLAIN_ROW, r.id);
      assert.equal(r.hasOsc8, false, r.id);
      assert.equal(r.hasAdFallback, true, r.id);
      assert.ok(!r.row.includes("\x1b"), r.id);
      assert.ok(!r.row.includes("https://"), r.id);
    }
  });

  test("label first and visible on every shown row (B-020)", () => {
    for (const r of results) {
      assert.equal(r.labelVisible, true, r.id);
      assert.ok(r.visibleText.startsWith(`${LABEL} Sponsored`), r.id);
      assert.ok(!r.visibleText.includes("https://"), r.id);
    }
  });

  test("activation hints: cmd-click iTerm2, ctrl-click WT/GNOME, /ad plain", () => {
    assert.equal(byId(results, "iterm2-tty").activation, "cmd-click");
    assert.equal(byId(results, "windows-terminal-tty").activation,
      "ctrl-click");
    assert.equal(byId(results, "gnome-vte-5004").activation, "ctrl-click");
    for (const r of results.filter((x) => x.linkMode === "plain"))
      assert.equal(r.activation, "/ad", r.id);
  });

  test("summary counts by family and mode", () => {
    const s = summarizeTerminalMatrix(results);
    assert.equal(s.total, TERMINAL_MATRIX.length);
    assert.equal(s.passed, s.total);
    assert.equal(s.failed, 0);
    assert.equal(s.allLabelVisible, true);
    assert.equal(s.osc8Cases, 4);
    assert.equal(s.plainCases, s.total - 4);
    assert.equal(s.byFamily.iterm2.total, 1);
    assert.equal(s.byFamily["windows-terminal"].total, 1);
    assert.equal(s.byFamily.gnome.total, 2);
    assert.equal(s.byFamily.plain.passed, s.byFamily.plain.total);
  });
});

describe("width and placeholder safety", () => {
  test("width 31 hides; 32 unfittable fixture suppresses; 80 shows label", () => {
    for (const r of runTerminalMatrix({ width: 31 })) {
      assert.equal(r.row, null, r.id);
      assert.equal(r.labelVisible, false, r.id);
      assert.equal(r.pass, true, r.id);
    }
    // Main overlay prefix+suffix is 38 cells, so the fixture cannot
    // fit width 32: suppress whole (Space139), never partial label.
    for (const r of runTerminalMatrix({ width: 32 })) {
      assert.equal(r.pass, true, r.id);
      assert.equal(r.row, null, r.id);
    }
    for (const r of runTerminalMatrix({ width: 80 })) {
      assert.equal(r.pass, true, r.id);
      assert.ok(r.visibleText.startsWith(LABEL), r.id);
      assert.ok(r.visibleText.length <= 80, r.id);
    }
  });

  test("placeholders serve nothing in any terminal", () => {
    const check = placeholderMatrixCheck();
    assert.equal(check.pass, true);
    assert.deepEqual(check.served, []);
    assert.equal(check.creatives, PLACEHOLDER_MATRIX_CREATIVES.length);
    assert.equal(check.cases, TERMINAL_MATRIX.length);
    for (const creative of PLACEHOLDER_MATRIX_CREATIVES)
      for (const r of runTerminalMatrix({ creative }))
        assert.equal(r.row, null, `${creative.id} in ${r.id}`);
  });
});

describe("harness detects regressions", () => {
  test("wrong pinned mode fails the case", () => {
    const r = runTerminalCase({
      id: "bad-pin", family: "iterm2", name: "bad pin",
      env: { TERM_PROGRAM: "iTerm.app" }, isTTY: true,
      expectedLinkMode: "plain", activation: "/ad",
    });
    assert.equal(r.pass, false);
    assert.deepEqual(r.failures, ["link_mode:osc8!=plain"]);
  });

  test("placeholder creative fails as row_missing, not a silent pass", () => {
    const r = runTerminalCase(TERMINAL_MATRIX[0], {
      creative: PLACEHOLDER_MATRIX_CREATIVES[0],
    });
    assert.equal(r.pass, false);
    assert.deepEqual(r.failures, ["row_missing"]);
  });

  test("visibleText strips OSC 8 and passes plain/null through", () => {
    assert.equal(visibleText(OSC_ROW),
      "[Ad] Sponsored — Busker: Headline a (busker.dev)");
    assert.equal(visibleText(PLAIN_ROW), PLAIN_ROW);
    assert.equal(visibleText(null), null);
  });
});

describe("report format", () => {
  test("one PASS line per case plus summary, no live escape bytes", () => {
    const report = formatTerminalMatrix(runTerminalMatrix());
    const lines = report.trimEnd().split("\n");
    assert.equal(lines.length, TERMINAL_MATRIX.length + 1);
    assert.ok(lines.slice(0, -1).every((l) => l.startsWith("PASS ")));
    assert.match(lines.at(-1),
      new RegExp(`^matrix ${TERMINAL_MATRIX.length}/` +
        `${TERMINAL_MATRIX.length} pass \\(osc8 4, plain \\d+, ` +
        `label-visible all\\)$`));
    assert.ok(!report.includes("\x1b"));
    assert.ok(report.includes("\\x1b]8;;https://busker.dev/plus"));
  });

  test("hidden rows report as (hidden)", () => {
    const report = formatTerminalMatrix(runTerminalMatrix({ width: 31 }));
    assert.ok(report.includes("row=(hidden)"));
    assert.ok(!report.includes("\x1b"));
  });
});

test("harness source: no network, no process.env, no clock", () => {
  const src = readFileSync(
    new URL("../src/busker/terminal-matrix.mjs", import.meta.url), "utf8");
  for (const banned of ["fetch(", "node:http", "node:net", "node:dns",
                        "child_process", "process.env", "Date.now"])
    assert.ok(!src.includes(banned), banned);
});
