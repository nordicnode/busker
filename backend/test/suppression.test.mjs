// Affiliate/direct suppression guard: house-only launch, suppression
// by signal not label, no outreach/pricing, placeholders serve nothing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/ads/house.mjs";
import { adsNext } from "../src/ads/next.mjs";
import { decideWaterfall } from "../src/ads/waterfall.mjs";
import {
  SUPPRESSED_KINDS,
  SUPPRESSION_REASONS,
  classifyCreative,
  guardAction,
  guardConfig,
  guardCreatives,
  guardDecision,
  isSuppressedCreative,
} from "../src/ads/suppression.mjs";

// Test-only approved house creative (.example + test approver).
const approvedHouse = (id = "a") => ({
  id,
  type: "house",
  headline: `House headline ${id}`,
  displayDomain: "busker.example",
  destinationUrl: `https://busker.example/${id}`,
  advertiser: "Busker",
  status: "approved",
  approvedBy: "test-approver",
  approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
});
const base = {
  enabled: true,
  plan: "guest",
  turnCount: 4,
  viewableTodayHouseTotal: 0,
};

describe("classification by kind", () => {
  test("kinds and reasons are the settled launch set", () => {
    assert.deepEqual(SUPPRESSED_KINDS, [
      "direct", "sponsor", "affiliate", "gravity",
      "ethicalads", "carbon", "network", "paid",
    ]);
    for (const kind of SUPPRESSED_KINDS)
      assert.match(SUPPRESSION_REASONS[kind], /suppressed/);
  });

  test("house: explicit, unlabelled and placeholder creatives pass", () => {
    assert.equal(classifyCreative(approvedHouse()).kind, "house");
    assert.equal(isSuppressedCreative(approvedHouse()), false);
    const unlabelled = { ...approvedHouse() };
    delete unlabelled.type;
    assert.equal(classifyCreative(unlabelled).suppressed, false);
    for (const placeholder of PLACEHOLDER_HOUSE_CREATIVES)
      assert.equal(classifyCreative(placeholder).kind, "house");
  });

  test("every non-house kind label is suppressed with its reason", () => {
    for (const kind of SUPPRESSED_KINDS) {
      const verdict = classifyCreative({ ...approvedHouse(), type: kind });
      assert.equal(verdict.suppressed, true, kind);
      assert.ok(verdict.reasons.includes(SUPPRESSION_REASONS[kind]), kind);
    }
    // Aliases and alternate fields normalise to the same verdict.
    assert.equal(classifyCreative({ type: "EthicalAds" }).kind, "ethicalads");
    assert.equal(classifyCreative({ network: "trygravity" }).kind, "gravity");
    assert.equal(classifyCreative({ advertiser_type: "direct-sold" }).kind, "direct");
    assert.equal(classifyCreative({ source: "programmatic" }).kind, "network");
  });

  test("unknown kind words fail closed, never assumed house", () => {
    const verdict = classifyCreative({ ...approvedHouse(), type: "native" });
    assert.equal(verdict.suppressed, true);
    assert.equal(verdict.kind, "unknown");
    assert.deepEqual(verdict.reasons, ["unknown_creative_kind_suppressed"]);
    for (const junk of [null, undefined, 42, "house", []])
      assert.equal(classifyCreative(junk).suppressed, true);
  });
});

describe("disguised non-house signals", () => {
  test("third-party advertiser dressed as house is direct", () => {
    const verdict = classifyCreative({ ...approvedHouse(), advertiser: "Sponsor Inc" });
    assert.equal(verdict.kind, "direct");
    assert.ok(verdict.signals.includes("third_party_advertiser"));
  });

  test("commercial fields suppress whatever the label says", () => {
    for (const field of ["cpm", "price", "revShare", "commissionRate", "budget"]) {
      const verdict = classifyCreative({ ...approvedHouse(), [field]: 1 });
      assert.equal(verdict.suppressed, true, field);
      assert.ok(verdict.signals.includes(`commercial_field:${field}`), field);
    }
    // Null/absent terms are not a signal.
    assert.equal(
      classifyCreative({ ...approvedHouse(), cpm: null }).suppressed, false);
  });

  test("affiliate fields and destinations suppress as affiliate", () => {
    assert.equal(
      classifyCreative({ ...approvedHouse(), affiliateTag: "x-20" }).kind,
      "affiliate");
    for (const url of [
      "https://busker.example/a?tag=busker-20",
      "https://busker.example/a?ref=friend",
      "https://busker.example/a?clickid=abc",
      "https://busker.example/referral/abc",
    ])
      assert.equal(
        classifyCreative({ ...approvedHouse(), destinationUrl: url }).kind,
        "affiliate", url);
    // House analytics parameters are not an affiliate placement.
    assert.equal(classifyCreative({
      ...approvedHouse(),
      destinationUrl: "https://busker.example/a?utm_source=cli",
    }).suppressed, false);
  });

  test("signals carry names only, never values or destinations", () => {
    const verdict = classifyCreative({
      ...approvedHouse(),
      advertiser: "Secret Sponsor",
      cpm: 999,
      destinationUrl: "https://busker.example/a?tag=secret-20",
    });
    const text = JSON.stringify(verdict);
    assert.ok(!text.includes("Secret"));
    assert.ok(!text.includes("999"));
    assert.ok(!text.includes("secret-20"));
    assert.ok(!text.includes("busker.example"));
  });
});

describe("guardCreatives", () => {
  test("placeholders proceed as house; nothing is suppressed", () => {
    const guarded = guardCreatives();
    assert.equal(guarded.ok, true);
    assert.equal(guarded.house.length, 4);
    assert.equal(guarded.suppressed.length, 0);
  });

  test("mixed list: house proceeds, rest reported without destinations", () => {
    const direct = {
      ...approvedHouse("d1"), type: "direct", advertiser: "Sponsor",
      displayDomain: "sponsor.example",
      destinationUrl: "https://sponsor.example/landing?tag=x",
    };
    const guarded = guardCreatives([approvedHouse("h1"), direct, null]);
    assert.deepEqual(guarded.house.map((c) => c.id), ["h1"]);
    assert.equal(guarded.suppressed.length, 2);
    assert.equal(guarded.suppressed[0].id, "d1");
    assert.ok(!JSON.stringify(guarded.suppressed).includes("sponsor.example"));
    assert.equal(guarded.suppressed[1].id, null);
  });

  test("non-array input fails closed", () => {
    for (const junk of [null, "creatives", 42, {}]) {
      const guarded = guardCreatives(junk);
      assert.equal(guarded.ok, false);
      assert.equal(guarded.house.length, 0);
    }
  });

  test("suppressed candidates do not suppress house serving", () => {
    const direct = {
      ...approvedHouse("d1"), type: "direct", advertiser: "Sponsor",
      displayDomain: "sponsor.example",
      destinationUrl: "https://sponsor.example/landing",
    };
    const { house } = guardCreatives([direct, approvedHouse("h1")]);
    const decision = adsNext({ ...base, creatives: house });
    assert.equal(decision.ad.id, "h1");
    // And through the waterfall, paid candidates fall through to house.
    const waterfall = decideWaterfall({
      ...base, creatives: house, paidCandidates: [direct],
      hasEligiblePaid: true,
    });
    assert.equal(waterfall.tier, "house");
    assert.equal(waterfall.ad.id, "h1");
  });

  test("placeholder launch still serves nothing after the guard", () => {
    const { house } = guardCreatives();
    const decision = adsNext({ ...base, creatives: house });
    assert.equal(decision.ad, null);
    assert.equal(decision.reason, "no_approved_creative");
  });
});

describe("guardConfig", () => {
  test("enabling non-house tiers/outreach/pricing is stripped", () => {
    const { config, stripped, reasons } = guardConfig({
      enabled: true,
      directEnabled: true,
      affiliateEnabled: true,
      gravityEnabled: true,
      outreachEnabled: true,
      pricingEnabled: true,
      cpm: 5,
    });
    assert.equal(config.enabled, true); // HAL house flag untouched
    assert.equal(config.directEnabled, false);
    assert.equal(config.affiliateEnabled, false);
    assert.equal(config.gravityEnabled, false);
    assert.equal(config.outreachEnabled, false);
    assert.equal(config.pricingEnabled, false);
    assert.equal(config.cpm, undefined);
    assert.ok(stripped.includes("directEnabled"));
    assert.deepEqual(reasons, ["non_house_config_suppressed"]);
  });

  test("clean config passes, input never mutated, junk fails soft", () => {
    const input = { enabled: false, killSwitch: true, directEnabled: false };
    const { config, stripped } = guardConfig(input);
    assert.deepEqual(config, input);
    assert.deepEqual(stripped, []);
    assert.deepEqual(guardConfig(null).config, {});
    assert.deepEqual(guardConfig("x").config, {});
  });
});

describe("guardAction: no outreach, no pricing", () => {
  test("outreach/apply/pricing/billing actions are refused", () => {
    for (const action of ["outreach", "contact", "email"])
      assert.deepEqual(guardAction(action).reasons, ["outreach_requires_mikey"]);
    for (const action of ["apply", "signup"])
      assert.deepEqual(
        guardAction(action).reasons, ["network_application_requires_mikey"]);
    for (const action of ["pricing", "quote", "negotiate"])
      assert.deepEqual(guardAction(action).reasons, ["pricing_requires_mikey"]);
    assert.equal(guardAction("invoice").allowed, false);
  });

  test("house-internal actions pass; unknown actions fail closed", () => {
    for (const action of ["serve", "approve", "record", "check"])
      assert.equal(guardAction(action).allowed, true, action);
    assert.equal(guardAction("teleport").allowed, false);
    assert.equal(guardAction("").allowed, false);
    assert.equal(guardAction(null).allowed, false);
  });
});

describe("guardDecision", () => {
  test("non-house tier decisions are rewritten to serve nothing", () => {
    const guarded = guardDecision({
      tier: "direct",
      ad: { ...approvedHouse("d1"), type: "direct" },
      reason: null, reasons: [],
    });
    assert.equal(guarded.ad, null);
    assert.equal(guarded.tier, null);
    assert.equal(guarded.reason, "direct_suppressed_house_only_launch");
    assert.ok(!JSON.stringify(guarded).includes("busker.example"));
  });

  test("disguised ad in a house decision is suppressed, not echoed", () => {
    const guarded = guardDecision({
      tier: "house",
      ad: { ...approvedHouse("x"), affiliateTag: "secret-20" },
      reason: null, reasons: [],
    });
    assert.equal(guarded.ad, null);
    assert.equal(guarded.reason, "affiliate_suppressed_no_cli_placement_approval");
    assert.ok(!JSON.stringify(guarded).includes("secret-20"));
  });

  test("house and empty decisions pass through; junk fails closed", () => {
    const house = { tier: "house", ad: approvedHouse(), reasons: [] };
    assert.equal(guardDecision(house), house);
    const empty = { tier: null, ad: null, reason: "no_approved_creative" };
    assert.equal(guardDecision(empty), empty);
    assert.equal(guardDecision(null).ad, null);
    assert.equal(guardDecision("x").reason, "decision_invalid");
  });
});

test("source scan: no network, mail, env or clock", () => {
  const source = readFileSync(
    new URL("../src/ads/suppression.mjs", import.meta.url), "utf8");
  for (const banned of [
    "fetch(", "http", "net.", "dns", "child_process", "WebSocket",
    "process.env", "Date.now", "sendMail", "smtp",
  ])
    assert.ok(!source.includes(banned), banned);
});
