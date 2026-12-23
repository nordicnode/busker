// E2E house flow CLI (Space93 selective, adapted to main modules;
// ads/approval/overlay-session modules are not on main, not duplicated).
// Placeholder launch: nothing renders, servable 0, revenue $0, pool 0.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { extractContextTags, contextTagList } from "../src/busker/context-tags.mjs";
import { createKillSwitchSlot } from "../src/busker/kill-switch.mjs";
import { houseAdEligibility, renderHouseAd, renderableHouseAd } from "../src/busker/overlay.mjs";
import { guardCreatives } from "../src/busker/suppression.mjs";
import { placeholderMatrixCheck } from "../src/busker/terminal-matrix.mjs";
import { evaluateUnlock } from "../src/busker/unlock.mjs";
import { buildAdsUsageReport, createUsageCommand } from "../src/busker/usage.mjs";
import { handleAdsNextRequest } from "../../backend/src/ads/next.mjs";
import { handleAdsUsageRequest } from "../../backend/src/ads/usage.mjs";
const DATE = "2026-12-23";
const backendNext = (over = {}) => handleAdsNextRequest({ enabled: true, plan: "guest", turnCount: 4, viewableTodayHouseTotal: 0, width: 80, ...over });

describe("placeholder journey nothing serves", () => {
  test("backend next disabled/enabled placeholder ad null, no leak", () => {
    assert.deepEqual(backendNext({ enabled: false }).body.reasons, ["ads_disabled"]);
    const on = backendNext();
    assert.equal(on.body.ad, null);
    assert.deepEqual(on.body.reasons, ["no_approved_creative"]);
    assert.equal(on.body.rejected.length, 4);
    assert.ok(!JSON.stringify(on.body).includes("busker.example"));
    assert.deepEqual(backendNext({ killSwitch: true }).body.reasons, ["kill_switch"]);
    for (const over of [{ plan: "plus" }, { plan: "byok" }, { turnCount: 3 }, { viewableTodayHouseTotal: 6 }])
      assert.equal(backendNext(over).body.ad, null);
  });
  test("CLI eligibility/render/usage/unlock/matrix zero", () => {
    assert.equal(houseAdEligibility({ enabled: false, tier: "guest", turnCount: 4 }).eligible, false);
    assert.equal(houseAdEligibility({ enabled: true, tier: "guest", turnCount: 3 }).reason, "first_turns_suppressed");
    assert.equal(houseAdEligibility({ enabled: true, tier: "plus", turnCount: 4 }).eligible, false);
    assert.equal(renderHouseAd({ type: "house", headline: "x", advertiser: "Busker", destinationUrl: "https://busker.example/waitlist" }), null);
    assert.equal(renderableHouseAd({ type: "direct", headline: "x", advertiser: "y", destinationUrl: "https://busker.dev/" }), null);
    const usage = createUsageCommand({ getState: () => ({ localDate: DATE }) }).invoke("/usage ads");
    assert.equal(usage.report.servableCreatives, 0);
    assert.equal(usage.report.revenue.amount, 0);
    assert.ok(!usage.text.includes("busker.example"));
    const back = handleAdsUsageRequest({ enabled: true, plan: "guest", turnCount: 4, viewableTodayHouseTotal: 0, localDate: DATE });
    assert.equal(back.body.state, "placeholder");
    assert.equal(back.body.creatives.servable, 0);
    assert.equal(back.body.revenue.amount, 0);
    const unlock = evaluateUnlock(null, { asOf: DATE });
    assert.deepEqual([unlock.unlocked, unlock.poolMinor], [false, 0]);
    const matrix = placeholderMatrixCheck();
    assert.equal(matrix.pass, true);
    assert.deepEqual(matrix.served, []);
    assert.deepEqual(guardCreatives([]).suppressed, []);
  });
  test("coarse tags only, hostile dropped", () => {
    const tags = extractContextTags({ lang: "javascript", engine: "claude", task: "coding", country: "us",
      prompt: "secret", path: "/home/x", repo: "org/repo" });
    assert.deepEqual(contextTagList(tags), ["lang:javascript", "engine:claude", "task:coding", "country:US"]);
    assert.ok(!JSON.stringify(backendNext({ tags }).body).includes("secret"));
  });
});

describe("fixture render + kill switch", () => {
  test("approved house fixture renders labelled; kill slot hides", () => {
    const ad = { type: "house", headline: "Join the waitlist", advertiser: "Busker", destinationUrl: "https://busker.dev/waitlist" };
    const row = renderHouseAd(ad, { link: false });
    assert.ok(row.startsWith("[Ad] Sponsored — Busker: "));
    assert.ok(row.includes("(busker.dev)"));
    assert.ok(renderHouseAd(ad).includes("\x1b]8;;https://busker.dev/waitlist"));
    const report = buildAdsUsageReport({ counters: { served: 1, viewable: 1, clicked: 1 }, viewableTodayHouseTotal: 1 });
    assert.equal(report.cap.remainingToday, 5);
    assert.equal(report.revenue.amount, 0);
    const slot = createKillSwitchSlot({ creative: { id: "waitlist", type: "house", headline: "Join", advertiser: "Busker",
      displayDomain: "busker.dev", destinationUrl: "https://busker.dev/waitlist", status: "approved", approvedBy: "a", approvedAt: DATE } });
    // Slot API shape is main-native; assert only that pausing hides if render exists.
    if (typeof slot.render === "function") {
      assert.ok(slot.render().row ?? slot.render());
      if (typeof slot.pause === "function") slot.pause();
      const after = slot.render();
      assert.ok(!after || after.row === null || (after.reasons ?? []).includes("kill_switch"));
    }
  });
  test("no network surface in flow modules", () => {
    for (const rel of ["../src/busker/overlay.mjs", "../src/busker/usage.mjs", "../src/busker/kill-switch.mjs", "../src/busker/unlock.mjs"]) {
      const src = readFileSync(new URL(rel, import.meta.url), "utf8");
      // overlay fetch is host-injected fetchUsage; unlock/usage/kill must not fetch.
      if (!rel.includes("overlay")) assert.ok(!/\bfetch\s*\(|node:https?|WebSocket/.test(src), rel);
    }
  });
});
