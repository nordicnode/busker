// Bidi/format-control parity (Space135 selective, adapted): Space
// cli/test/bidi-parity.test.mjs 7,372 B sha256 dacd5f43… compares
// Space ads.mjs vs backend house.mjs; ads.mjs is not on main, so
// this pins the same FORMAT set against main's two surfaces —
// backend validateCreative/renderSlot reject, CLI overlay strips
// the same characters from rendered text and refuses destinations
// carrying them. Legitimate ZWJ/ZWNJ, RTL, combining, CJK and
// NBSP-between-words text must keep rendering on both. Serving
// stays disabled; placeholder destinations render nothing.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { renderHouseAd, renderableHouseAd } from "../src/busker/overlay.mjs";
import {
  renderSlot, validateCreative,
} from "../../backend/src/ads/house.mjs";

const approved = (over = {}) => ({
  id: "house1", headline: "Join the Busker waitlist for launch updates",
  displayDomain: "busker.dev",
  destinationUrl: "https://busker.dev/waitlist",
  advertiser: "Busker", status: "approved",
  approvedBy: "reviewer", approvedAt: 1766505600,
  impressionId: "imp_A",
  ...over,
});
const overlayAd = (over = {}) => ({ type: "house", ...approved(), ...over });

const FORMAT = {
  "soft hyphen U+00AD": "\u00AD", "arabic letter mark U+061C": "\u061C",
  "zero-width space U+200B": "\u200B", "LRM U+200E": "\u200E",
  "RLM U+200F": "\u200F", "embedding U+202A": "\u202A",
  "embedding U+202B": "\u202B", "pop directional U+202C": "\u202C",
  "override U+202D": "\u202D", "override U+202E": "\u202E",
  "word joiner U+2060": "\u2060", "isolate U+2066": "\u2066",
  "isolate U+2067": "\u2067", "isolate U+2068": "\u2068",
  "pop isolate U+2069": "\u2069", "BOM U+FEFF": "\uFEFF",
  "C1 U+0080": "\u0080", "C1 NEL U+0085": "\u0085",
  "C1 CSI U+009B": "\u009B", "C1 U+009F": "\u009F",
  "DEL U+007F": "\u007F", "ESC U+001B": "\u001B",
  "newline": "\n", "tab": "\t",
};

describe("bidi parity: backend rejects format/control chars", () => {
  test("headline/advertiser/id/destination/impressionId", () => {
    const fields = [
      ["headline", (ch) => `Join${ch}the waitlist now`, "headline_control_chars"],
      ["advertiser", (ch) => `Busker${ch}evil`, "advertiser_missing_or_control"],
      ["id", (ch) => `house${ch}1`, "id_missing_or_control"],
      ["destinationUrl", (ch) => `https://busker.dev/wait${ch}list`, "url_control_or_too_long"],
      ["impressionId", (ch) => `imp${ch}A`, "impression_id_invalid"],
    ];
    for (const [field, make, code] of fields)
      for (const [name, ch] of Object.entries(FORMAT)) {
        const creative = approved({ [field]: make(ch) });
        assert.ok(validateCreative(creative).includes(code), `${field}/${name}`);
        assert.equal(renderSlot(creative, { width: 120, linkMode: "plain" }), null, `${field}/${name}`);
        assert.equal(renderSlot(creative, { width: 120, linkMode: "osc8" }), null, `${field}/${name}`);
      }
  });

  test("format char at headline edges still rejects (no trim escape)", () => {
    for (const headline of ["\u202EJoin the waitlist", "Join the waitlist\u202C",
      "\uFEFFJoin the waitlist", "Join the waitlist\u200B"])
      assert.ok(validateCreative(approved({ headline }))
        .includes("headline_control_chars"), JSON.stringify(headline));
  });

  test("blank headline/advertiser", () => {
    for (const headline of [" ", "   ", " \u00A0 ", "\u00A0"]) {
      assert.ok(validateCreative(approved({ headline })).includes("headline_blank"),
        JSON.stringify(headline));
      assert.equal(renderSlot(approved({ headline }), { width: 120 }), null);
    }
    assert.ok(validateCreative(approved({ headline: "" })).includes("headline_length"));
    assert.ok(!validateCreative(approved({ headline: "" })).includes("headline_blank"));
    for (const advertiser of ["", " ", "   ", "\u00A0"])
      assert.ok(validateCreative(approved({ advertiser }))
        .includes("advertiser_missing_or_control"), JSON.stringify(advertiser));
  });
});

describe("bidi parity: CLI overlay strips the same set", () => {
  test("rendered line never carries a format/control char", () => {
    for (const [name, ch] of Object.entries(FORMAT)) {
      for (const link of [true, false]) {
        const line = renderHouseAd(
          overlayAd({ headline: `Join${ch}the waitlist`, advertiser: `Busker${ch}x` }),
          { link });
        assert.ok(line, `${name}/${link}`);
        // OSC 8 framing itself uses ESC; check the visible text.
        const visible = line.replace(/\x1b\]8;;[^\x1b]*\x1b\\/g, "");
        assert.ok(!visible.includes(ch), `${name}/${link}`);
      }
      assert.equal(renderableHouseAd(
        overlayAd({ destinationUrl: `https://busker.dev/wait${ch}list` })), null, name);
    }
  });

  test("placeholder destination still renders nothing", () => {
    assert.equal(renderHouseAd(overlayAd({
      destinationUrl: "https://busker.example/waitlist",
    })), null);
  });
});

describe("bidi parity: legitimate text still renders", () => {
  test("ZWJ/ZWNJ, RTL, combining, CJK, NBSP between words", () => {
    const cases = [
      "Join the waitlist 👩‍💻 today",
      "می‌خواهم عضو شوم",
      "انضم إلى قائمة الانتظار الآن",
      "Cafe\u0301 launch updates for everyone",
      "日本語のウェイトリストに参加",
      "Join\u00A0the waitlist today",
    ];
    for (const headline of cases) {
      assert.deepEqual(validateCreative(approved({ headline })), [], headline);
      assert.ok(renderSlot(approved({ headline }), { width: 120 }), headline);
      const line = renderHouseAd(overlayAd({ headline }), { link: false });
      assert.ok(line && line.includes(headline.replace(/\u00A0/g, " ")), headline);
    }
  });
});
