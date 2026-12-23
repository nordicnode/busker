// Backend wide-character parity (Space140 selective).
//
// Source: nordicnode009@gmail.com Space busker-house-ad-package
// Space140, backend/test/wide-parity.test.mjs (5,238 B, sha256
// a80ce847...). Adapted to main surfaces, stated here: Space
// cli/src/busker/ads.mjs is not on main, so the backend/CLI
// byte-identical sweep is replaced with exact-string assertions
// plus a width-oracle sweep; table identity is pinned against
// the 121-range Unicode 15.0.0 east_asian_width "WF" table
// (verified range-for-range vs Python unicodedata 15.0.0).
//
// Backend house.mjs previously carried a hand-shortened wide
// table: emoji/symbols such as U+1F680, U+2B50, U+23F0 and
// U+1F7E2 counted 1 cell, so rows could overflow the declared
// terminal width. Label first, width <32 hides, serving
// disabled, placeholders render nothing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { renderSlot } from "../src/ads/house.mjs";

const approved = (over = {}) => ({
  id: "plus",
  type: "house",
  headline: "Join the Busker Plus waitlist for early access",
  displayDomain: "busker.example",
  destinationUrl: "https://busker.example/plus",
  advertiser: "Busker",
  status: "approved",
  approvedBy: "test-approver",
  approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
  ...over,
});

const wideTable = (path) => {
  const src = readFileSync(new URL(path, import.meta.url), "utf8");
  const m = src.match(/const WIDE_RANGES = \[([\s\S]*?)\n\];/);
  assert.ok(m, path);
  return [...m[1].matchAll(/\[0x([0-9a-f]+),0x([0-9a-f]+)\]/g)]
    .map(([, lo, hi]) => [parseInt(lo, 16), parseInt(hi, 16)]);
};

// Test-side cell oracle for the characters used below only:
// known-wide emoji/CJK/fullwidth = 2, everything else = 1.
const ORACLE_WIDE = new Set([..."🚀⭐⏰🟢🫠⌚⏳⛔👩💻"]);
const oracleWidth = (text) => [...text].reduce((n, ch) => {
  const cp = ch.codePointAt(0);
  return n + (ORACLE_WIDE.has(ch) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xff00 && cp <= 0xff60) ? 2 : 1);
}, 0);

describe("backend wide parity", () => {
  test("WIDE_RANGES is the exact 121-range WF table, sorted", () => {
    const backend = wideTable("../src/ads/house.mjs");
    assert.equal(backend.length, 121);
    for (let i = 0; i < backend.length; i++) {
      assert.ok(backend[i][0] <= backend[i][1]);
      if (i) assert.ok(backend[i][0] > backend[i - 1][1]);
    }
    // Previously-missed ranges present; narrow neighbours absent.
    const has = (cp) => backend.some(([lo, hi]) => cp >= lo && cp <= hi);
    for (const cp of [0x1f680, 0x2b50, 0x23f0, 0x1f7e2, 0x1fa70,
      0x231a, 0x23e9, 0x26a1, 0xff01])
      assert.ok(has(cp), cp.toString(16));
    for (const cp of [0x2708, 0x2764, 0x2192, 0x00b7, 0x1f5a5])
      assert.ok(!has(cp), cp.toString(16));
  });

  test("previously-missed wide chars truncate, never overflow 32", () => {
    // Prefix "[Ad] Busker: " 13 cells + suffix " (/ad)" 6 = 19,
    // headline budget 13 cells: six 2-cell chars + … exactly.
    for (const ch of ["🚀", "⭐", "⏰", "🟢", "🫠", "⌚", "⏳", "⛔"]) {
      const row = renderSlot(approved({ headline: ch.repeat(10) }),
        { width: 32, linkMode: "plain" });
      assert.equal(row, `[Ad] Busker: ${ch.repeat(6)}… (/ad)`, ch);
    }
  });

  test("narrow symbols still count 1 cell", () => {
    for (const ch of ["✈", "❤", "→", "·"]) {
      const row = renderSlot(approved({ headline: ch.repeat(20) }),
        { width: 32, linkMode: "plain" });
      // 13-cell budget: 12 narrow chars + …
      assert.equal(row, `[Ad] Busker: ${ch.repeat(12)}… (/ad)`, ch);
    }
  });

  test("plain rows never exceed declared width, widths 28-90", () => {
    const headlines = [
      "🚀".repeat(10), "⭐ launch ⭐ launch ⭐ launch",
      "日本語の見出しテキストですこれはテストです",
      "ＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰ",
      "ééé combining marks here ok",
      "👩‍💻👩‍💻👩‍💻 zwj sequence headline",
      "mixed 🚀⭐⏰🟢 ascii tail tail tail",
      "Join the Busker Plus waitlist for early access",
    ];
    const advertisers = ["Busker", "🚀🚀", "日本", "⭐⭐⭐⭐⭐⭐⭐⭐⭐"];
    for (const headline of headlines)
      for (const advertiser of advertisers)
        for (let width = 28; width <= 90; width++) {
          const row = renderSlot(
            approved({ headline, advertiser, impressionId: "imp-1" }),
            { width, linkMode: "plain" });
          if (width < 32) {
            assert.equal(row, null, `${width}`);
          } else if (row !== null) {
            assert.ok(row.startsWith("[Ad] "), row);
            assert.ok(oracleWidth(row) <= width,
              `${oracleWidth(row)} > ${width}: ${row}`);
          }
        }
  });

  test("width <32 hides whole slot even for wide headlines", () => {
    for (const width of [0, 20, 31, 31.999]) {
      assert.equal(renderSlot(approved({ headline: "🚀".repeat(10) }),
        { width, linkMode: "plain" }), null);
      assert.equal(renderSlot(approved({ headline: "🚀".repeat(10) }),
        { width, linkMode: "osc8" }), null);
    }
  });

  test("wide advertiser budget fails closed, not truncated", () => {
    // 9 stars = 18 cells: prefix 4+1+18+2=25, +suffix 6 = 31,
    // one headline cell (the …) remains at width 32.
    const nine = approved({ advertiser: "⭐".repeat(9) });
    assert.equal(renderSlot(nine, { width: 32, linkMode: "plain" }),
      "[Ad] ⭐⭐⭐⭐⭐⭐⭐⭐⭐: … (/ad)");
    // 10 stars = 20 cells leaves no headline cell: hide.
    const ten = approved({ advertiser: "⭐".repeat(10) });
    assert.equal(renderSlot(ten, { width: 32, linkMode: "plain" }), null);
    assert.ok(renderSlot(ten, { width: 80, linkMode: "plain" })
      .startsWith("[Ad] "));
  });
});
