// Accessibility harness (Space134 selective; source
// nordicnode009@gmail.com Space134 CLI635/backend575,
// backend/test/accessibility.test.mjs sha256 f5fe9bfb... adapted,
// not verbatim). Serving disabled, placeholders render nothing.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  LABEL, MIN_WIDTH, PLACEHOLDER_HOUSE_CREATIVES, PLAIN_SUFFIX,
  renderSlot, validateCreative,
} from "../src/ads/house.mjs";

const approved = (over = {}) => ({
  id: "plus", type: "house",
  headline: "Join the Busker Plus waitlist for early access",
  displayDomain: "busker.example",
  destinationUrl: "https://busker.example/plus",
  advertiser: "Busker", status: "approved",
  approvedBy: "test-approver", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null, ...over,
});
const ESC = "\x1b";

describe("accessibility: no color, textual meaning", () => {
  test("plain row complete text, zero escapes; label first", () => {
    const row = renderSlot(approved(), { width: 120, linkMode: "plain" });
    assert.equal(row,
      "[Ad] Busker: Join the Busker Plus waitlist for early access (/ad)");
    assert.ok(!row.includes(ESC));
  });
  test("OSC8 only link escapes, no CSI/SGR, label outside link", () => {
    const row = renderSlot(approved({ impressionId: "imp-1" }),
      { width: 120, linkMode: "osc8" });
    assert.ok(!/\x1b\[[0-9;:]*[A-Za-z]/.test(row));
    assert.equal(row.split(`${ESC}]8;`).length - 1, 2);
    assert.ok(row.startsWith(`${LABEL} Busker: ${ESC}]8;`));
  });
  test("placeholders render nothing either mode", () => {
    for (const c of PLACEHOLDER_HOUSE_CREATIVES)
      for (const linkMode of ["plain", "osc8"])
        assert.equal(renderSlot(c, { width: 120, linkMode }), null);
  });
  test("width <32 hides; 32 keeps label+suffix with ellipsis", () => {
    assert.equal(renderSlot(approved(), { width: MIN_WIDTH - 1, linkMode: "plain" }), null);
    const row = renderSlot(approved(), { width: MIN_WIDTH, linkMode: "plain" });
    assert.ok(row.startsWith(`${LABEL} Busker: `));
    assert.ok(row.endsWith(`…${PLAIN_SUFFIX}`));
  });
});

describe("accessibility: invisible/reordering chars rejected", () => {
  const FORMAT = ["\u202E", "\u202A", "\u2066", "\u2069", "\u200E",
    "\u061C", "\u200B", "\u2060", "\uFEFF", "\u00AD", "\u009B",
    "\u0085", "\u007F", "\u001B", "\n", "\t"];
  test("headline/advertiser format chars reject, render nothing", () => {
    for (const ch of FORMAT) {
      const c = approved({ headline: `Join${ch}the waitlist now` });
      assert.ok(validateCreative(c).includes("headline_control_chars"));
      assert.equal(renderSlot(c, { width: 120, linkMode: "plain" }), null);
      const a = approved({ advertiser: `Busker${ch}evil` });
      assert.ok(validateCreative(a).includes("advertiser_missing_or_control"));
    }
  });
  test("ZWJ/ZWNJ/RTL/combining/CJK still render", () => {
    for (const headline of ["Join the waitlist 👩‍💻 today",
      "می‌خواهم عضو شوم", "انضم إلى قائمة الانتظار الآن",
      "Café launch updates for everyone", "日本語のウェイトリストに参加"]) {
      assert.deepEqual(validateCreative(approved({ headline })), [], headline);
      assert.ok(renderSlot(approved({ headline }),
        { width: 120, linkMode: "plain" }).startsWith(`${LABEL} Busker: `));
    }
  });
  test("blank headline/advertiser never renders", () => {
    for (const headline of ["", " ", "   ", " \u00A0 "]) {
      assert.ok(validateCreative(approved({ headline })).length > 0);
      assert.equal(renderSlot(approved({ headline }),
        { width: 120, linkMode: "plain" }), null);
    }
    assert.ok(validateCreative(approved({ headline: "   " }))
      .includes("headline_blank"));
    assert.ok(validateCreative(approved({ advertiser: "   " }))
      .includes("advertiser_missing_or_control"));
  });
});
