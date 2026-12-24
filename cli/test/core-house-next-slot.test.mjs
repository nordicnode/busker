// House-only next -> slot, end to end, serving disabled
// (Space153 selective, adapted to main APIs).
//
// Backend waterfall + GET /v1/ads/next decision -> CLI guarded
// nextAd / kill-switch slot. House is the only tier that may
// ever occupy the slot: direct/affiliate/sponsor/paid/network/
// Gravity/EthicalAds/Carbon creatives — honestly labelled or
// disguised as house with commercial markers — are suppressed
// on every surface, never render, never open, and never
// suppress house. Serving is disabled as shipped (enabled:false
// host deps, placeholder creatives); an enabled fixture layer
// with test-only approved house creatives (busker.dev) proves
// selection picks house and only house. No network: backend
// handlers run in-process, opener is a stub.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { nextAd, runAdsNext } from "../src/busker/ads-command.mjs";
import { createKillSwitchSlot } from "../src/busker/kill-switch.mjs";
import {
  SUPPRESSED_TYPES,
  guardedNextAd,
} from "../src/busker/suppression.mjs";
import {
  PLACEHOLDER_HOUSE_CREATIVES,
} from "../src/busker/usage.mjs";
import { adsNext, createAdsNextHandler } from "../../backend/src/ads/next.mjs";
import {
  SUPPRESSED_TIERS,
  decideWaterfall,
} from "../../backend/src/ads/waterfall.mjs";
import { directBlockReason } from "../../backend/src/ads/house.mjs";

const CTX = {
  plan: "guest", turnCount: 99, viewableTodayHouseTotal: 0, width: 200,
};
// Approved-shape non-house creatives: backend validateCreative
// alone passes every one, so only the house-only guard stops them.
const nonHouse = (type, over = {}) => ({
  id: `nh-${type}`, type,
  headline: `MARKER headline ${type}`,
  displayDomain: "ads.example",
  destinationUrl: `https://ads.example/${type}`,
  advertiser: "MarkerCo", status: "approved",
  approvedBy: "marker", approvedAt: 1, ...over,
});
const NON_HOUSE = SUPPRESSED_TYPES.map((t) => nonHouse(t));
const DISGUISED = [
  nonHouse("house", { id: "dg-kind", kind: "direct" }),
  nonHouse("house", { id: "dg-cpm", cpm: 9 }),
  nonHouse("house", { id: "dg-promoted", promoted: true }),
  nonHouse("house", { id: "dg-affiliate", affiliateUrl: "https://x.example" }),
  nonHouse("house", { id: "dg-provider", provider: "gravity" }),
  nonHouse("premium", { id: "dg-unknown" }),
  nonHouse("DIRECT", { id: "dg-case" }),
  nonHouse("ethical_ads", { id: "dg-underscore" }),
];
const MIXED = [...NON_HOUSE, ...DISGUISED, ...PLACEHOLDER_HOUSE_CREATIVES];
// Test-only approved house fixtures (real destination shape).
const HOUSE = ["waitlist", "github"].map((id) => ({
  ...PLACEHOLDER_HOUSE_CREATIVES.find((c) => c.id === id),
  type: "house",
  displayDomain: "busker.dev",
  destinationUrl: `https://busker.dev/${id}`,
  status: "approved", approvedBy: "fixture", approvedAt: 1,
}));
const noLeak = (value) => {
  const s = JSON.stringify(value);
  assert.ok(!s.includes("MARKER"), s);
  assert.ok(!s.includes("ads.example"), s);
  assert.ok(!s.includes("MarkerCo"), s);
};

describe("house-only next-slot: shipped journey, serving disabled", () => {
  test("waterfall + next: disabled, every non-house tier suppressed", () => {
    const w = decideWaterfall({
      enabled: false, creatives: MIXED, paidCandidates: NON_HOUSE,
      hasEligiblePaid: true, ...CTX,
    });
    assert.equal(w.ad, null);
    assert.equal(w.tier, null);
    assert.deepEqual(w.reasons, ["ads_disabled"]);
    assert.deepEqual(
      w.tiers.filter((t) => t.status === "suppressed").map((t) => t.tier),
      [...SUPPRESSED_TIERS]);
    assert.equal(w.tiers.at(-1).tier, "house");
    assert.equal(w.tiers.at(-1).status, "not_selected");
    noLeak(w);

    const handler = createAdsNextHandler({ enabled: false, ...CTX });
    for (const req of [
      { query: {} },
      { query: { enabled: "true", type: "direct" } },
      { enabled: true, creatives: NON_HOUSE, query: {} },
      { method: "POST", query: {} },
    ]) {
      const res = handler(req);
      assert.equal(res.body.ad, null);
      noLeak(res.body);
    }
    assert.equal(handler({ method: "POST", query: {} }).status, 405);
  });

  test("CLI slot: mixed list renders nothing, opens nothing", () => {
    const d = nextAd({ creatives: MIXED, ...CTX });
    assert.equal(d.row, null);
    assert.deepEqual(d.reasons, ["no_approved_creative"]);
    const notHouse = d.rejected.filter(
      (r) => r.errors.includes("not_house_creative"));
    assert.equal(notHouse.length, NON_HOUSE.length + DISGUISED.length);
    assert.equal(
      d.rejected.filter((r) => r.errors.includes("not_approved")).length, 4);
    noLeak(d);
    assert.equal(guardedNextAd({ creatives: MIXED, ...CTX }).row, null);

    const opened = [];
    const slot = createKillSwitchSlot({
      creatives: MIXED, enabled: true, tier: "guest", turnCount: 99,
      viewableToday: 0, link: false,
      open: (url) => opened.push(url),
    });
    const r = slot.render();
    assert.equal(r.row, null);
    assert.equal(r.creativeId, null);
    assert.equal(slot.invokeAd("/ad").opened, false);
    assert.deepEqual(opened, []);
    assert.equal(slot.snapshot().storedCreativeId, null);
    noLeak(slot.snapshot());
  });

  test("one-shot --creatives file cannot smuggle a direct creative", () => {
    for (const argv of [
      ["--creatives", "x.json", "--plan", "guest", "--turn-count", "99",
       "--width", "200"],
      ["--creatives", "x.json", "--plan", "guest", "--turn-count", "99",
       "--width", "200", "--json"],
    ]) {
      let out = "", err = "";
      const code = runAdsNext(argv, {
        stdout: (s) => { out += s; }, stderr: (s) => { err += s; },
        env: {}, isTTY: false, columns: 200,
        readFile: () => JSON.stringify(MIXED),
      });
      assert.equal(code, 0);
      assert.equal(err, "");
      assert.ok(!out.includes("[Ad]"), out);
      noLeak(out);
      if (argv.includes("--json"))
        assert.equal(JSON.parse(out).row, null);
      else assert.equal(out, "");
    }
  });

  test("direct aggregate cap stays undecided, never invented", () => {
    assert.equal(directBlockReason({
      aggregateCap: null, aggregateToday: 0, campaignToday: 0,
    }), "aggregate_cap_undecided");
  });
});

describe("house-only next-slot: enabled fixture picks house only", () => {
  const creatives = [...NON_HOUSE, ...DISGUISED, ...HOUSE];

  test("backend: waterfall falls through suppressed tiers to house", () => {
    const w = decideWaterfall({
      enabled: true, creatives, paidCandidates: NON_HOUSE,
      hasEligiblePaid: true, ...CTX,
    });
    assert.equal(w.tier, "house");
    assert.equal(w.ad.type, "house");
    assert.equal(w.ad.label, "[Ad]");
    assert.ok(HOUSE.some((c) => c.id === w.ad.id));
    assert.equal(w.tiers.at(-1).status, "selected");
    assert.ok(w.rejected.every(
      (r) => r.errors.includes("not_house_creative")));
    assert.equal(w.rejected.length, NON_HOUSE.length + DISGUISED.length);
    noLeak(w);

    for (let index = -4; index < 8; index++) {
      const d = adsNext({ enabled: true, creatives, index, ...CTX });
      assert.ok(HOUSE.some((c) => c.id === d.ad.id), `index ${index}`);
    }
    for (const after of [...HOUSE, ...NON_HOUSE].map((c) => c.id)) {
      const d = adsNext({ enabled: true, creatives, after, ...CTX });
      assert.ok(HOUSE.some((c) => c.id === d.ad.id), `after ${after}`);
    }
  });

  test("backend: disguised house alone serves nothing", () => {
    for (const c of DISGUISED) {
      const d = adsNext({ enabled: true, creatives: [c], ...CTX });
      assert.equal(d.ad, null, c.id);
      assert.deepEqual(d.rejected,
        [{ id: c.id, errors: ["not_house_creative"] }], c.id);
    }
    for (const c of [
      nonHouse("house", { id: "dg-adv" }),
      { ...HOUSE[0], id: "dg-ref",
        destinationUrl: "https://busker.dev/waitlist?ref=partner" },
      { ...HOUSE[0], id: "dg-budget", budget: 100 },
    ]) {
      const d = adsNext({ enabled: true, creatives: [c], ...CTX });
      assert.equal(d.ad, null, c.id);
    }
  });

  test("CLI slot: selection and /ad stay on house creatives", () => {
    const opened = [];
    const slot = createKillSwitchSlot({
      creatives, enabled: true, tier: "guest", turnCount: 99,
      viewableToday: 0, link: false,
      open: (url) => opened.push(url),
    });
    const r = slot.render();
    assert.match(r.row, /^\[Ad\] Sponsored — Busker: /);
    assert.ok(HOUSE.some((c) => c.id === r.creativeId), r.creativeId);
    noLeak(r);
    const ad = slot.invokeAd("/ad");
    assert.equal(ad.opened, true);
    assert.equal(opened.length, 1);
    assert.ok(opened[0].startsWith("https://busker.dev/"), opened[0]);
    // One open per stored slot; repeat is a duplicate.
    assert.equal(slot.invokeAd("/ad").duplicate, true);
    assert.equal(opened.length, 1);

    for (let index = -4; index < 8; index++) {
      const d = nextAd({ creatives, index, ...CTX });
      assert.ok(HOUSE.some((c) => c.id === d.creativeId), `index ${index}`);
      assert.match(d.row, /^\[Ad\] Sponsored — Busker: /);
    }
  });

  test("suppressed paid never suppresses house on either surface", () => {
    const d = guardedNextAd({ creatives, ...CTX });
    assert.equal(d.eligible, true);
    assert.ok(HOUSE.some((c) => c.id === d.creativeId));
    const w = decideWaterfall({
      enabled: true, creatives: HOUSE, paidCandidates: NON_HOUSE,
      hasEligiblePaid: true, ...CTX,
    });
    assert.equal(w.tier, "house");
  });
});
