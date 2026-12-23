// Space137 i18n label contract, adapted selective to main CLI
// surfaces (overlay/usage/suppression; Space ads.mjs not on main):
// [Ad] and nothing else in every locale, never Promoted/translated/
// creative-/host-/env-supplied; promoted markers suppress, never
// relabel. Source: nordicnode009@gmail.com Space
// busker-house-ad-package Space137; cli/test/i18n-label.test.mjs
// 18,512 B sha256 86c5cfb3…
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { renderHouseAd } from "../src/busker/overlay.mjs";
import { buildAdsUsageReport, formatAdsUsageReport } from "../src/busker/usage.mjs";
import { creativeType, isSuppressed, suppressionReason } from "../src/busker/suppression.mjs";

const approved = (over = {}) => ({
  id: "c1", type: "house", headline: "A headline",
  displayDomain: "busker.dev", destinationUrl: "https://busker.dev/x",
  advertiser: "Busker", status: "approved", ...over,
});

describe("i18n label", () => {
  test("[Ad] first outside OSC 8 for RTL/wide/combining copy; injection ignored", () => {
    for (const headline of ["مرحبا بالعالم", "こんにちは世界", "Cafe\u0301 tools"]) {
      for (const link of [true, false]) {
        const row = renderHouseAd(approved({ headline, label: "Promoted", locale: "ar" }), { link });
        assert.ok(row.startsWith("[Ad] "), row);
        assert.ok(!row.includes("Promoted"), row);
        if (link) assert.ok(row.indexOf("[Ad]") < row.indexOf("\x1b]8;"));
      }
    }
  });

  test("promoted markers suppress, never relabel", () => {
    for (const field of ["promoted", "isPromoted", "is_promoted"]) {
      const c = approved({ [field]: true });
      assert.equal(creativeType(c), "sponsor", field);
      assert.ok(isSuppressed(c), field);
      assert.equal(suppressionReason(c), "sponsor_suppressed_house_only_launch");
    }
    assert.equal(isSuppressed(approved({ promoted: false })), false);
  });

  test("forged/localized usage report label cannot replace [Ad]", () => {
    const forged = { ...buildAdsUsageReport(), label: "Publicité" };
    const text = formatAdsUsageReport(forged);
    assert.ok(text.includes("Label: [Ad] shown before every ad"), text);
    assert.ok(!text.includes("Publicité"));
    const hostile = { ...buildAdsUsageReport() };
    Object.defineProperty(hostile, "label", { get() { throw new Error("read"); } });
    assert.ok(formatAdsUsageReport(hostile).includes("Label: [Ad] "));
  });

  test("source scan: no Intl/locale-env label path on CLI ad surfaces", () => {
    for (const f of ["overlay", "usage", "suppression"]) {
      const src = readFileSync(new URL(`../src/busker/${f}.mjs`, import.meta.url), "utf8");
      assert.ok(!/Intl\.|gettext|process\.env\.(LANG|LC_|LANGUAGE)/.test(src), f);
    }
  });
});
