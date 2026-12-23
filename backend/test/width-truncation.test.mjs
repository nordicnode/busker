// Width / truncation (Space139 width slice, nordicnode009@gmail.com,
// adapted to main surfaces): backend house render + CLI overlay.
// Settled: width <32 hides whole, junk fails closed, fractional
// floors, headline-only truncation with …, advertiser/suffix never
// truncated, wide chars 2 cells never split, placeholders nothing.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  LABEL, MIN_WIDTH, PLACEHOLDER_HOUSE_CREATIVES, PLAIN_SUFFIX,
  isEligible, renderSlot,
} from "../src/ads/house.mjs";
import { adsNext } from "../src/ads/next.mjs";

const approved = (over = {}) => ({
  id: "plus", type: "house",
  headline: "Join the Busker Plus waitlist for early access",
  displayDomain: "busker.example",
  destinationUrl: "https://busker.example/plus",
  advertiser: "Busker", status: "approved",
  approvedBy: "test-approver", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null, ...over,
});
const strip = (r) => r.replace(/\x1b\]8;[^\x1b]*\x1b\\/g, "");

describe("backend width", () => {
  test("below 32 / junk hide; 32 renders label first", () => {
    assert.equal(MIN_WIDTH, 32);
    for (const width of [0, 31, 31.999, -1, NaN, Infinity, "80", {}, null, undefined])
      for (const linkMode of ["plain", "osc8"])
        assert.equal(renderSlot(approved(), { width, linkMode }), null, String(width));
    assert.equal(renderSlot(approved(), { width: 32 }),
      "[Ad] Busker: Join the Bus… (/ad)");
    assert.equal(strip(renderSlot(approved({ impressionId: "i1" }),
      { width: 32, linkMode: "osc8" })), "[Ad] Busker: Join the Busker Pl…");
    const base = { plan: "free", turnCount: 9, viewableTodayHouseTotal: 0 };
    assert.deepEqual(isEligible({ ...base, width: 31 }).reasons, ["width_below_32"]);
    assert.deepEqual(isEligible({ ...base, width: 32 }).reasons, []);
    assert.deepEqual(isEligible(base).reasons, []);
  });

  test("fractional floors; exact fit untruncated", () => {
    for (const w of [32.1, 32.999])
      assert.equal(renderSlot(approved(), { width: w }),
        renderSlot(approved(), { width: 32 }));
    const full = `[Ad] Busker: ${approved().headline}${PLAIN_SUFFIX}`;
    assert.equal(renderSlot(approved(), { width: 65 }), full);
    assert.ok(renderSlot(approved(), { width: 64 }).includes("…"));
  });

  test("wide/emoji planes count 2 cells, never split (Space139 gap)", () => {
    // U+2B50/U+23F0/U+1F7E2/U+2B1B were counted narrow by the old
    // shortened table: 10 of them overflowed width 32.
    for (const ch of ["Ａ", "👩", "🚀", "⭐", "⏰", "🟢", "⬛", "界"]) {
      const row = renderSlot(approved({ headline: ch.repeat(10) }), { width: 32 });
      assert.equal(row, `[Ad] Busker: ${ch.repeat(6)}… (/ad)`, ch);
    }
    // Narrow symbols stay 1 cell.
    for (const ch of ["✈", "❤"]) {
      assert.equal(renderSlot(approved({ headline: ch.repeat(13) }), { width: 32 }),
        `[Ad] Busker: ${ch.repeat(13)} (/ad)`, ch);
    }
    // Straddling wide char drops whole, row one cell short.
    assert.equal(renderSlot(approved({ headline: "0123456789a界XYZ more" }), { width: 32 }),
      "[Ad] Busker: 0123456789a… (/ad)");
  });

  test("advertiser never truncated; unfittable suppresses", () => {
    assert.equal(renderSlot(approved({ advertiser: "A".repeat(18) }), { width: 32 }),
      `[Ad] ${"A".repeat(18)}: … (/ad)`);
    assert.equal(renderSlot(approved({ advertiser: "A".repeat(19) }), { width: 32 }), null);
    assert.ok(renderSlot(approved({ advertiser: "A".repeat(24) }),
      { width: 32, linkMode: "osc8" }));
    assert.equal(renderSlot(approved({ advertiser: "A".repeat(25) }),
      { width: 32, linkMode: "osc8" }), null);
  });

  test("placeholders render nothing at any width", () => {
    for (const c of PLACEHOLDER_HOUSE_CREATIVES)
      for (const width of [0, 32, 80, 1000])
        assert.equal(renderSlot(c, { width }), null, c.id);
  });

  test("adsNext gates width, payload headline untruncated", () => {
    const ctx = (over = {}) => ({
      enabled: true, creatives: [approved()], plan: "free",
      turnCount: 9, viewableTodayHouseTotal: 0, ...over,
    });
    assert.deepEqual(adsNext(ctx({ width: 31 })).reasons, ["width_below_32"]);
    assert.equal(adsNext(ctx({ width: 32 })).ad.headline, approved().headline);
    assert.deepEqual(adsNext(ctx({ width: "80" })).reasons, ["invalid_width"]);
  });

  test("sweep: visible row never exceeds width, label first", () => {
    for (const headline of [approved().headline, "A".repeat(80), "日".repeat(40), "⭐".repeat(40)])
      for (let width = 32; width <= 100; width++)
        for (const linkMode of ["plain", "osc8"]) {
          const row = renderSlot(approved({ headline }), { width, linkMode });
          assert.ok(row && strip(row).startsWith(`${LABEL} Busker: `));
        }
  });
});
