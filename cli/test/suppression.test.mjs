// Affiliate/direct suppression guard: non-house creatives can never
// be selected/rendered in the CLI and never suppress house; no
// outreach/pricing surface. Placeholder house creatives still
// serve nothing. Adapted on landing to overlay.mjs rendering
// (Space version targeted ads.mjs/ads-command.mjs, not on main).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { renderHouseAd } from "../src/busker/overlay.mjs";
import { nextAd } from "../src/busker/ads-command.mjs";
import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/busker/usage.mjs";
import {
  SUPPRESSED_TYPES,
  SUPPRESSION_REASONS,
  creativeType,
  guardCreatives,
  guardLaunchContext,
  guardedNextAd,
  guardedRenderSlot,
  isHouseCreative,
  isSuppressed,
  suppressionReason,
} from "../src/busker/suppression.mjs";

// Renderable but for its type/markers: the gap the guard closes.
// busker.dev house fixture only, never shipped; reserved domains
// (example.com/.example) now serve nothing via overlay validation.
const approved = (over = {}) => ({
  id: "c1",
  headline: "A headline that would otherwise render",
  displayDomain: "busker.dev",
  destinationUrl: "https://busker.dev/landing",
  advertiser: "Busker",
  status: "approved",
  approvedBy: "test-approver",
  approvedAt: "2026-12-23T12:00:00Z",
  impressionId: null,
  ...over,
});
const house = (over = {}) => approved({ id: "house1", type: "house", ...over });
const PLACEHOLDERS = [
  { id: "waitlist", type: "house", headline: "Join the Busker waitlist", advertiser: "Busker", destinationUrl: "https://busker.example/waitlist", status: "pending" },
  { id: "github", type: "house", headline: "Star Busker on GitHub", advertiser: "Busker", destinationUrl: "https://busker.example/github", status: "pending" },
];

describe("suppression reasons", () => {
  test("every suppressed type maps to its launch reason", () => {
    for (const type of SUPPRESSED_TYPES) {
      assert.equal(creativeType(approved({ type })), type, type);
      assert.equal(suppressionReason(approved({ type })),
        SUPPRESSION_REASONS[type], type);
      assert.equal(isSuppressed(approved({ type })), true, type);
      assert.equal(isHouseCreative(approved({ type })), false, type);
    }
    assert.equal(SUPPRESSION_REASONS.direct,
      "direct_suppressed_house_only_launch");
    assert.equal(SUPPRESSION_REASONS.gravity,
      "gravity_research_only_suppressed");
    assert.equal(SUPPRESSION_REASONS.ethicalads,
      "ethicalads_research_only_suppressed");
    assert.equal(SUPPRESSION_REASONS.carbon,
      "carbon_research_only_suppressed");
  });

  test("type aliases and casing normalize; unknown types fail closed", () => {
    assert.equal(creativeType({ kind: "Affiliate" }), "affiliate");
    assert.equal(creativeType({ advertiserType: "DIRECT" }), "direct");
    assert.equal(creativeType({ advertiser_type: "Ethical_Ads" }), "ethicalads");
    assert.equal(creativeType({ type: "sponsored-post" }), "unknown");
    assert.equal(suppressionReason({ type: "whatever" }),
      "unknown_creative_type_suppressed");
    assert.equal(creativeType(null), "unknown");
    assert.equal(creativeType("direct"), "unknown");
    assert.equal(isSuppressed(undefined), true);
  });

  test("any non-house marker wins over a house marker", () => {
    assert.equal(creativeType({ type: "house", kind: "direct" }), "direct");
    assert.equal(creativeType({ type: "house", network: "gravity" }), "gravity");
    assert.equal(creativeType({ type: "house", provider: "some-network" }),
      "network");
    assert.equal(creativeType({ type: "house", paid: true }), "paid");
    assert.equal(creativeType({ type: "house", isAffiliate: true }), "affiliate");
    assert.equal(creativeType({ type: "house", sponsored: true }), "sponsor");
    for (const f of ["affiliateUrl", "affiliate_id", "cpm", "cpc", "pricing"])
      assert.equal(creativeType({ type: "house", [f]: "x" }), "paid", f);
    assert.equal(creativeType({ type: "house", cpm: null }), "house");
  });

  test("untyped and house creatives pass the guard (render rules still apply)", () => {
    assert.equal(suppressionReason(approved()), null);
    assert.equal(suppressionReason(house()), null);
    for (const c of PLACEHOLDERS) {
      assert.equal(suppressionReason(c), null, c.id);
      assert.equal(renderHouseAd(c), null, c.id);
    }
  });
});

describe("guardCreatives", () => {
  test("splits house from suppressed, allowlist-only entries", () => {
    const direct = approved({ id: "d1", type: "direct", cpm: 9 });
    const aff = approved({ id: "a1", type: "affiliate",
      destinationUrl: "https://example.com/?ref=secret" });
    const { allowed, suppressed, reasons } =
      guardCreatives([house(), direct, aff, ...PLACEHOLDERS]);
    assert.deepEqual(reasons, []);
    assert.deepEqual(allowed.map((c) => c.id),
      ["house1", "waitlist", "github"]);
    assert.deepEqual(suppressed, [
      { id: "d1", type: "direct", reason: "direct_suppressed_house_only_launch" },
      { id: "a1", type: "affiliate", reason: "affiliate_suppressed_house_only_launch" },
    ]);
    const json = JSON.stringify(suppressed);
    assert.ok(!json.includes("example.com"), "no destination echoed");
    assert.ok(!json.includes("secret"), "no affiliate code echoed");
    assert.ok(!json.includes("headline"), "no headline echoed");
  });

  test("non-array input fails closed; bad ids are nulled", () => {
    for (const bad of [null, "x", 42, {}]) {
      const g = guardCreatives(bad);
      assert.deepEqual(g.allowed, []);
      assert.deepEqual(g.reasons, ["invalid_creatives"]);
    }
    const { suppressed } = guardCreatives([
      approved({ id: "bad\nid", type: "direct" }), null,
    ]);
    assert.deepEqual(suppressed.map((s) => s.id), [null, null]);
  });
});

describe("guarded rendering and selection", () => {
  test("house-typed paid markers would render unguarded, never guarded", () => {
    const c = house({ cpm: 9 });
    assert.notEqual(renderHouseAd(c), null);
    assert.equal(guardedRenderSlot(c), null);
    assert.equal(guardedRenderSlot(c, { link: false }), null);
    const d = guardedNextAd({ creatives: [c] });
    assert.equal(d.row, null);
    assert.equal(d.creativeId, null);
    assert.deepEqual(d.reasons, ["no_approved_creative"]);
    assert.deepEqual(d.rejected, [{
      id: "house1",
      errors: ["not_house_creative", SUPPRESSION_REASONS.paid],
    }]);
  });

  test("every suppressed type renders/selects nothing guarded", () => {
    for (const type of SUPPRESSED_TYPES) {
      const c = approved({ type });
      assert.equal(guardedRenderSlot(c), null, type);
      const d = guardedNextAd({ creatives: [c] });
      assert.equal(d.row, null, type);
      assert.deepEqual(d.rejected, [{
        id: "c1",
        errors: ["not_house_creative", SUPPRESSION_REASONS[type]],
      }], type);
    }
  });

  test("suppressed paid never suppresses house; house still serves", () => {
    const d = guardedNextAd({
      creatives: [approved({ id: "d1", type: "direct" }), house()],
    });
    assert.equal(d.eligible, true);
    assert.equal(d.creativeId, "house1");
    assert.ok(d.row.startsWith("[Ad] Sponsored"));
    assert.equal(d.suppressed.length, 1);
  });

  test("placeholder launch serves nothing through the guard", () => {
    const d = guardedNextAd({ creatives: PLACEHOLDERS });
    assert.equal(d.row, null);
    assert.deepEqual(d.reasons, ["no_approved_creative"]);
    assert.deepEqual(d.suppressed, []);
    assert.equal(d.rejected.length, PLACEHOLDERS.length);
    assert.ok(d.rejected.every((r) => r.errors.includes("not_approved")));
    assert.equal(guardedNextAd({}).row, null);
  });
});

describe("guardLaunchContext", () => {
  test("forces hasEligiblePaid false and records suppressed paid", () => {
    const ctx = guardLaunchContext({
      creatives: [house(), approved({ id: "a1", type: "affiliate" })],
      paidCandidates: [approved({ id: "d1", type: "direct" })],
      hasEligiblePaid: true,
      plan: "guest",
    });
    assert.equal(ctx.hasEligiblePaid, false);
    assert.equal(ctx.paidClaimedEligible, true);
    assert.equal(ctx.plan, "guest");
    assert.deepEqual(ctx.creatives.map((c) => c.id), ["house1"]);
    assert.deepEqual(ctx.suppressed.map((s) => s.id), ["a1", "d1"]);
  });
});

describe("no outreach/pricing/network surface", () => {
  test("source scan: no network, contact or pricing machinery", () => {
    const src = readFileSync(
      new URL("../src/busker/suppression.mjs", import.meta.url), "utf8");
    for (const banned of ["fetch(", "node:http", "node:net", "node:dns",
      "child_process",
      "mailto", "sendMail", "outreach(", "quotePrice", "process.env"])
      assert.ok(!src.includes(banned), banned);
  });
});

describe("Space153: guard wired into nextAd, eligibility parity", () => {
  test("approved non-house never renders through nextAd itself", () => {
    for (const type of SUPPRESSED_TYPES) {
      const c = approved({ type });
      assert.equal(nextAd({ creatives: [c], plan: "guest", turnCount: 9, width: 80 }).row,
        null, type);
      const d = guardedNextAd({ creatives: [c], plan: "guest", turnCount: 9, width: 80 });
      assert.equal(d.row, null, type);
      assert.deepEqual(d.reasons, ["no_approved_creative"], type);
      assert.deepEqual(d.rejected, [{
        id: "c1",
        errors: ["not_house_creative", SUPPRESSION_REASONS[type]],
      }], type);
    }
  });

  test("placeholder launch serves nothing through the guard", () => {
    const d = guardedNextAd({
      creatives: PLACEHOLDER_HOUSE_CREATIVES,
      plan: "guest", turnCount: 9, width: 80,
    });
    assert.equal(d.row, null);
    assert.deepEqual(d.reasons, ["no_approved_creative"]);
    assert.deepEqual(d.suppressed, []);
    assert.equal(d.rejected.length, 4);
    assert.ok(d.rejected.every((r) => r.errors.includes("not_approved")));
  });

  test("eligibility parity: Plus/BYOK/first-3/cap unchanged", () => {
    for (const opts of [
      { plan: "plus" }, { plan: "byok" }, { route: "byok" },
      { turnCount: 3 }, { viewableTodayHouseTotal: 6 },
    ]) {
      const d = guardedNextAd({
        creatives: [house()], plan: "guest", turnCount: 9,
        viewableTodayHouseTotal: 0, width: 80, ...opts,
      });
      assert.equal(d.row, null, JSON.stringify(opts));
      assert.equal(d.eligible, false, JSON.stringify(opts));
    }
    assert.notEqual(guardedNextAd({
      creatives: [house()], plan: "guest", turnCount: 9,
      viewableTodayHouseTotal: 5, width: 80,
    }).row, null);
  });
});
