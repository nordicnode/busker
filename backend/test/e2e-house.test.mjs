// E2E house flow (Space93 selective, adapted to main modules; approval/
// receipt modules are not on main and are not duplicated here).
// Placeholder launch: servable 0 everywhere, revenue $0, pool 0.
// Approved chain uses a test-only fixture destination, never shipped.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { createAdCommand, createStubOpener } from "../src/ads/ad-command.mjs";
import { PLACEHOLDER_HOUSE_CREATIVES, renderSlot, validateCreative } from "../src/ads/house.mjs";
import { createImpressionEndpoint } from "../src/ads/impression.mjs";
import { createKillSwitch } from "../src/ads/kill-switch.mjs";
import { createLedger } from "../src/ads/ledger.mjs";
import { createAdsNextHandler } from "../src/ads/next.mjs";
import { evaluateSponsorUnlock } from "../src/ads/unlock.mjs";
import { adsUsage } from "../src/ads/usage.mjs";
import { decideWaterfall } from "../src/ads/waterfall.mjs";
const DATE = "2026-12-23";
const ctx = { enabled: true, plan: "guest", turnCount: 4, viewableTodayHouseTotal: 0 };
const fixture = { ...PLACEHOLDER_HOUSE_CREATIVES[0], displayDomain: "busker.dev",
  destinationUrl: "https://busker.dev/waitlist", status: "approved",
  approvedBy: "approver-1", approvedAt: "2026-12-23T12:00:00Z" };
const ev = (type, impressionId, over = {}) => ({ type, impressionId, creativeId: "waitlist",
  localDate: DATE, installDayHash: "bucket-e2e", ...over });

describe("placeholder launch servable 0", () => {
  test("waterfall/next/render/ad/usage/ledger/unlock all zero", () => {
    for (const c of PLACEHOLDER_HOUSE_CREATIVES) {
      assert.ok(validateCreative(c).includes("not_approved"));
      assert.equal(renderSlot(c, { width: 80 }), null);
    }
    const w = decideWaterfall({ ...ctx });
    assert.equal(w.ad, null); assert.equal(w.reason, "no_approved_creative");
    const res = createAdsNextHandler({ ...ctx })({ method: "GET" });
    assert.equal(res.body.ad, null);
    assert.ok(!JSON.stringify(res.body).includes("busker.example"));
    const opener = createStubOpener();
    const cmd = createAdCommand({ open: opener.open });
    for (const c of PLACEHOLDER_HOUSE_CREATIVES) { cmd.remember(c); assert.equal(cmd.invoke("/ad").opened, false); }
    assert.deepEqual(opener.calls, []);
    const usage = adsUsage({ ...ctx, localDate: DATE, counters: { served: 0, viewable: 0, clicked: 0 } });
    assert.equal(usage.state, "placeholder");
    assert.equal(usage.creatives.servable, 0);
    assert.equal(usage.revenue.amount, 0);
    const ledger = createLedger();
    assert.equal(ledger.append({ entryId: "e2e-0", month: "2026-12", date: DATE, kind: "house_delivery",
      amountMinor: 0, served: 0, viewable: 0, clicked: 0, recordedBy: "hal", recordedAt: DATE }).ok, true);
    assert.equal(ledger.monthSummary("2026-12").revenueMinor, 0);
    const unlock = evaluateSponsorUnlock({ ledger, month: "2026-12", asOf: DATE });
    assert.deepEqual([unlock.unlocked, unlock.poolMinor], [false, 0]);
    // Hand-stamped placeholders still servable 0 in usage.
    const stamped = PLACEHOLDER_HOUSE_CREATIVES.map((c) => ({ ...c, status: "approved", approvedBy: "a", approvedAt: DATE }));
    assert.equal(adsUsage({ ...ctx, localDate: DATE, creatives: stamped, counters: { served: 0, viewable: 0, clicked: 0 } }).creatives.servable, 0);
  });
});

describe("approved fixture chain", () => {
  test("waterfall->next->render->impression->ad->usage->ledger->unlock", () => {
    const creatives = [fixture];
    const w = decideWaterfall({ ...ctx, creatives });
    assert.equal(w.tier, "house"); assert.equal(w.ad.id, "waitlist");
    const res = createAdsNextHandler({ ...ctx, creatives, impressionIdFactory: () => "imp-1" })({ method: "GET" });
    assert.equal(res.body.ad.label, "[Ad]");
    assert.equal(res.body.ad.impressionId, "imp-1");
    const served = { ...fixture, impressionId: "imp-1" };
    assert.ok(renderSlot(served, { width: 80 }).startsWith("[Ad] Busker: "));
    assert.ok(renderSlot(served, { width: 80 }).endsWith(" (/ad)"));
    const endpoint = createImpressionEndpoint({ creatives });
    assert.equal(endpoint.handle(ev("served", "imp-1")).status, 202);
    assert.equal(endpoint.handle(ev("viewable", "imp-1", { focusedContinuousMs: 999 })).status, 422);
    const view = endpoint.handle(ev("viewable", "imp-1", { focusedContinuousMs: 1000 }));
    assert.deepEqual(view.counters, { served: 1, viewable: 1, clicked: 0 });
    assert.equal(endpoint.handle(ev("viewable", "imp-1", { focusedContinuousMs: 1000 })).duplicate, true);
    const opener = createStubOpener();
    const cmd = createAdCommand({ open: opener.open });
    cmd.remember(served);
    assert.equal(cmd.invoke("/ad").opened, true);
    assert.deepEqual(opener.calls, ["https://busker.dev/waitlist"]);
    assert.equal(cmd.invoke("/ad").duplicate, true);
    const counters = endpoint.snapshot()[`bucket-e2e:${DATE}`];
    const usage = adsUsage({ ...ctx, localDate: DATE, creatives, counters });
    assert.equal(usage.state, "serving"); assert.equal(usage.revenue.amount, 0);
    const ledger = createLedger();
    ledger.append({ entryId: "e2e-1", month: "2026-12", date: DATE, kind: "house_delivery", amountMinor: 0, ...counters, recordedBy: "hal", recordedAt: DATE });
    ledger.append({ entryId: "recon", month: "2026-12", date: "2026-12-22", kind: "reconciliation", amountMinor: 0, recordedBy: "hal", recordedAt: DATE });
    const unlock = evaluateSponsorUnlock({ ledger, month: "2026-12", asOf: DATE,
      decision: { approvedBy: "mikey via hal", approvedAt: "2026-12-20", allowanceCapMinor: 20000 } });
    assert.deepEqual([unlock.unlocked, unlock.poolMinor, unlock.reason], [false, 0, "no_settled_funds"]);
  });
  test("cap 6 and kill switch mid-flow", () => {
    // Two creatives: per-ad cap 3 (Space165) + total cap 6 both bind.
    const github = { ...fixture, id: "github",
      destinationUrl: "https://busker.dev/github" };
    const creatives = [fixture, github];
    const endpoint = createImpressionEndpoint({ creatives });
    for (let i = 1; i <= 6; i++) {
      const total = endpoint.snapshot()[`bucket-e2e:${DATE}`]?.viewable ?? 0;
      const res = createAdsNextHandler({ ...ctx, creatives, viewableTodayHouseTotal: total,
        viewableByCreative: endpoint.perAdSnapshot()[`bucket-e2e:${DATE}`] ?? {},
        index: i - 1,
        impressionIdFactory: () => `imp-${i}` })({ method: "GET" });
      assert.equal(res.body.ad.impressionId, `imp-${i}`);
      assert.equal(endpoint.handle(ev("viewable", `imp-${i}`,
        { creativeId: res.body.ad.id, focusedContinuousMs: 1000 })).status, 202);
    }
    const seventh = createAdsNextHandler({ ...ctx, creatives, viewableTodayHouseTotal: 6 })({ method: "GET" });
    assert.equal(seventh.body.ad, null);
    assert.ok(seventh.body.reasons.includes("daily_cap_reached"));
    assert.equal(endpoint.handle(ev("viewable", "imp-7", { focusedContinuousMs: 1000 })).status, 409);
    const ks = createKillSwitch({ enabled: true });
    assert.ok(ks.decideNext({ ...ctx, creatives }).ad);
    ks.pause({ actor: "hal", at: "2026-12-23T12:00:00Z" });
    const hidden = ks.decideNext({ ...ctx, creatives });
    assert.equal(hidden.ad, null); assert.equal(hidden.reason, "kill_switch");
    assert.ok(!JSON.stringify(hidden).includes("busker.dev"));
  });
  test("eligibility spellings pinned; hostile context dropped; no network", () => {
    const creatives = [fixture];
    const cases = [[{ enabled: false }, "ads_disabled"], [{ plan: "plus" }, "plan_not_free_or_guest"],
      [{ plan: "byok" }, "plan_not_free_or_guest"], [{ turnCount: 3 }, "first_turns_suppressed"]];
    for (const [patch, reason] of cases) {
      const res = createAdsNextHandler({ ...ctx, creatives, ...patch })({ method: "GET" });
      assert.equal(res.body.ad, null);
      assert.ok(res.body.reasons.includes(reason), reason);
    }
    // Usage spelling decided first_turns_suppressed (Space93).
    assert.equal(adsUsage({ ...ctx, turnCount: 3, localDate: DATE, creatives,
      counters: { served: 0, viewable: 0, clicked: 0 } }).reason, "first_turns_suppressed");
    const res = createAdsNextHandler({ ...ctx, creatives,
      tags: { lang: "en", country: "us", prompt: "secret", path: "/home/x" } })({ method: "GET" });
    assert.deepEqual(res.body.tags, { lang: "en", country: "US" });
    assert.ok(!JSON.stringify(res.body).includes("secret"));
    const dir = new URL("../src/ads/", import.meta.url);
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".mjs")) continue;
      const src = readFileSync(new URL(name, dir), "utf8");
      for (const needle of ["fetch(", "node:http", "node:net", "child_process", "WebSocket"])
        assert.ok(!src.includes(needle), `${name}:${needle}`);
    }
  });
});
