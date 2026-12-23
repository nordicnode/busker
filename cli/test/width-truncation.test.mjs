// Width / truncation (Space139 width slice, nordicnode009@gmail.com,
// adapted to main CLI overlay surface): width <32 hides whole, junk
// fails closed, fractional floors, headline-only truncation with …,
// label/advertiser/domain suffix never truncated, wide chars 2 cells
// never split, placeholders/.example render nothing. Width omitted
// keeps legacy unbounded row; cli/fetch pass real terminal width.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  HOUSE_AD_MIN_WIDTH, renderHouseAd,
} from "../src/busker/overlay.mjs";
import { runTerminalMatrix, visibleText } from "../src/busker/terminal-matrix.mjs";

const AD = {
  type: "house", headline: "x".repeat(80), advertiser: "Busker",
  displayDomain: "busker.dev", destinationUrl: "https://busker.dev/plus",
};
const PREFIX = "[Ad] Sponsored — Busker: "; // 25 cells
const SUFFIX = " (busker.dev)"; // 13 cells

describe("cli overlay width", () => {
  test("below 32 / junk hide whole, both link modes", () => {
    assert.equal(HOUSE_AD_MIN_WIDTH, 32);
    for (const width of [0, 31, 31.999, -5, NaN, Infinity, "80", {}, null, true])
      for (const link of [true, false])
        assert.equal(renderHouseAd(AD, { link, width }), null, String(width));
  });

  test("width 80 truncates headline only, exact row", () => {
    // avail = 80 - 25 - 13 = 42 cells: 41 x + …
    const row = renderHouseAd(AD, { link: false, width: 80 });
    assert.equal(row, PREFIX + "x".repeat(41) + "…" + SUFFIX);
    assert.equal(row.length, 80);
    const osc = renderHouseAd(AD, { link: true, width: 80 });
    assert.equal(visibleText(osc), row);
    assert.ok(osc.indexOf("[Ad]") < osc.indexOf("\x1b]8;"), "label outside link");
  });

  test("exact fit no ellipsis; fractional floors", () => {
    const ad = { ...AD, headline: "y".repeat(42) };
    assert.equal(renderHouseAd(ad, { link: false, width: 80 }),
      PREFIX + "y".repeat(42) + SUFFIX);
    assert.equal(renderHouseAd(AD, { link: false, width: 80.9 }),
      renderHouseAd(AD, { link: false, width: 80 }));
  });

  test("unfittable advertiser suppresses, never truncates it", () => {
    // prefix grows with advertiser; at width 40 avail <1 suppresses.
    const ad = { ...AD, advertiser: "A".repeat(20) };
    assert.equal(renderHouseAd(ad, { link: false, width: 40 }), null);
    const row = renderHouseAd(ad, { link: false, width: 80 });
    assert.ok(row.startsWith(`[Ad] Sponsored — ${"A".repeat(20)}: `));
    assert.ok(row.endsWith(SUFFIX));
  });

  test("wide/emoji count 2 cells, never split", () => {
    for (const ch of ["界", "⭐", "🚀", "🟢"]) {
      const ad = { ...AD, headline: ch.repeat(30) };
      const row = renderHouseAd(ad, { link: false, width: 80 });
      // avail 42: 20 wide (40 cells) + … = 41, one cell short.
      assert.equal(row, PREFIX + ch.repeat(20) + "…" + SUFFIX, ch);
    }
  });

  test("placeholder/.example renders nothing at any width", () => {
    const ph = { ...AD, displayDomain: "busker.example",
      destinationUrl: "https://busker.example/plus" };
    for (const width of [32, 80, 1000])
      assert.equal(renderHouseAd(ph, { width }), null);
  });

  test("width omitted keeps legacy row", () => {
    assert.equal(renderHouseAd(AD, { link: false }),
      PREFIX + "x".repeat(80) + SUFFIX);
  });

  test("terminal matrix boundary widths", () => {
    for (const r of runTerminalMatrix({ width: 31 })) {
      assert.equal(r.row, null, r.id);
      assert.equal(r.pass, true, r.id);
    }
    for (const r of runTerminalMatrix({ width: 32 })) {
      if (r.row !== null)
        assert.ok(visibleText(r.row).length <= 32, r.id);
    }
  });
});
