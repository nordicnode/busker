// Space137 i18n label contract, adapted selective to main surfaces:
// disclosure is exactly [Ad], first and outside any OSC 8 link, on
// every surface; never localized, creative-/host-/report-supplied.
// Source: nordicnode009@gmail.com Space busker-house-ad-package
// Space137 (137 files, CLI666/backend592/Python31 claimed);
// backend/test/i18n-label.test.mjs 19,441 B sha256 c703c377…
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { LABEL, PLACEHOLDER_HOUSE_CREATIVES, renderSlot } from "../src/ads/house.mjs";
import { adsUsage, formatAdsUsage } from "../src/ads/usage.mjs";
import { runAdCommand } from "../src/ads/ad-command.mjs";

const approved = (over = {}) => ({
  id: "c1", headline: "A headline", displayDomain: "busker.dev",
  destinationUrl: "https://busker.dev/x", advertiser: "Busker",
  status: "approved", approvedBy: "mikey", approvedAt: 1,
  impressionId: null, ...over,
});

describe("i18n label", () => {
  test("label is exactly [Ad] and first, outside OSC 8, for RTL/CJK/combining copy", () => {
    assert.equal(LABEL, "[Ad]");
    for (const headline of ["مرحبا بالعالم", "こんにちは世界", "Cafe\u0301 tools", "हिन्दी शीर्षक"]) {
      for (const linkMode of ["plain", "osc8"]) {
        const row = renderSlot(approved({ headline }), { width: 80, linkMode });
        assert.ok(row.startsWith("[Ad] Busker: "), row);
        if (linkMode === "osc8") assert.ok(row.indexOf("[Ad]") < row.indexOf("\x1b]8;"));
      }
    }
  });

  test("creative label/locale injection never relabels or echoes", () => {
    for (const over of [
      { label: "Promoted" }, { label: "Publicité" }, { disclosure: "Sponsored" },
      { locale: "ar-EG" }, { language: "ja" },
    ]) {
      const row = renderSlot(approved(over), { width: 80 });
      assert.ok(row.startsWith("[Ad] "), row);
      assert.ok(!row.includes("Promoted") && !row.includes("Publicité"));
    }
    const report = adsUsage({ label: "Promoted", locale: "fr" });
    assert.equal(report.label, "[Ad]");
  });

  test("forged/localized usage report label cannot replace [Ad]", () => {
    const forged = { ...adsUsage(), label: "Promoted" };
    const text = formatAdsUsage(forged);
    assert.ok(text.startsWith("[Ad] House ads"), text);
    assert.ok(!text.includes("Promoted"));
    // Throwing label getter is never read.
    const hostile = { ...adsUsage() };
    Object.defineProperty(hostile, "label", { get() { throw new Error("read"); } });
    assert.ok(formatAdsUsage(hostile).startsWith("[Ad] "));
  });

  test("/ad announcement is [Ad]-only; placeholders render nothing", () => {
    let out = "";
    const code = runAdCommand([], {
      stored: approved({ label: "Promoted" }),
      open: () => ({ opened: true }),
      stdout: (s) => { out += s; }, stderr: () => {},
    });
    assert.equal(code, 0);
    assert.ok(out.startsWith("Opening [Ad] Busker: "), out);
    assert.ok(!out.includes("Promoted"));
    for (const p of PLACEHOLDER_HOUSE_CREATIVES)
      assert.equal(renderSlot(p, { width: 80 }), null);
  });

  test("source scan: one LABEL definition, no locale label path in ads modules", () => {
    for (const f of ["house", "usage", "ad-command", "next"]) {
      const src = readFileSync(new URL(`../src/ads/${f}.mjs`, import.meta.url), "utf8");
      assert.ok(!/Intl\.|Accept-Language|process\.env\.(LANG|LC_)/.test(src), f);
    }
    const house = readFileSync(new URL("../src/ads/house.mjs", import.meta.url), "utf8");
    assert.equal(house.match(/export const LABEL = "\[Ad\]";/g).length, 1);
  });
});
