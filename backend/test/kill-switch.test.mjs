// Kill-switch integration: paused hides ALL ads surfaces (next,
// waterfall, impression, render, /ad), normalization is
// fail-closed and consistent, placeholders serve nothing either way.
// Adapted on landing (HAL): receipt surface dropped (receipt.mjs
// not on main); everything else verbatim from the Space package.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { createStubOpener } from "../src/ads/ad-command.mjs";
import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/ads/house.mjs";
import { createImpressionEndpoint } from "../src/ads/impression.mjs";
import {
  ADS_KILL_SWITCH_REASON,
  applyKillSwitch,
  createKillSwitch,
  hideAdsDecision,
  normalizeKillSwitch,
  parseKillSwitchValue,
  renderSlotUnlessPaused,
  resolveAdsGate,
} from "../src/ads/kill-switch.mjs";

// Test-only approved creative (.example + test approver), as in
// next.test.mjs: proves the serving path, never a shipped creative.
const approved = (id = "plus") => ({
  id,
  type: "house",
  headline: "Join the Busker Plus waitlist for early access",
  displayDomain: "busker.example",
  destinationUrl: `https://busker.example/${id}`,
  advertiser: "Busker",
  status: "approved",
  approvedBy: "test-approver",
  approvedAt: "2026-12-23T00:00:00Z",
  impressionId: "imp-1",
});
const base = {
  enabled: true,
  plan: "guest",
  turnCount: 4,
  viewableTodayHouseTotal: 0,
  creatives: [approved()],
};

describe("normalization, fail-closed", () => {
  test("spellings parse; unknown is null", () => {
    for (const v of [true, 1, "true", " TRUE ", "1", "yes", "on", "paused"])
      assert.equal(parseKillSwitchValue(v), true, String(v));
    for (const v of [false, 0, "false", "0", "no", "off", "active", "running"])
      assert.equal(parseKillSwitchValue(v), false, String(v));
    for (const v of ["maybe", "", 2, null, {}, []])
      assert.equal(parseKillSwitchValue(v), null, String(v));
  });

  test("any true wins; unparseable explicit pauses; unset does not", () => {
    assert.equal(normalizeKillSwitch({}).paused, false);
    assert.equal(normalizeKillSwitch({}).explicit, false);
    assert.equal(normalizeKillSwitch({ killSwitch: false }).paused, false);
    assert.equal(
      normalizeKillSwitch({ killSwitch: false, paused: true }).paused, true);
    assert.equal(
      normalizeKillSwitch({ BUSKER_ADS_KILL_SWITCH: "true" }).paused, true);
    const bad = normalizeKillSwitch({ killSwitch: "maybe" });
    assert.equal(bad.paused, true);
    assert.equal(bad.valid, false);
    assert.equal(normalizeKillSwitch(null).paused, true);
    assert.equal(normalizeKillSwitch("off").paused, false);
  });

  test("gate: kill beats enabled; only boolean true enables", () => {
    assert.deepEqual(resolveAdsGate({ enabled: true }), {
      allowed: true, enabled: true, paused: false,
      killSwitch: false, reason: null,
    });
    assert.equal(
      resolveAdsGate({ enabled: true, killSwitch: "true" }).reason,
      "kill_switch");
    assert.equal(resolveAdsGate({}).reason, "ads_disabled");
    assert.equal(resolveAdsGate({ enabled: "true" }).reason, "ads_disabled");
    assert.equal(
      resolveAdsGate({ enabled: true, paused: "junk" }).allowed, false);
  });

  test("applyKillSwitch forces booleans, never mutates, can clear", () => {
    const ctx = { ...base, killSwitch: "true", extra: 1 };
    const applied = applyKillSwitch(ctx);
    assert.equal(applied.killSwitch, true);
    assert.equal(applied.paused, true);
    assert.equal(applied.enabled, false);
    assert.equal(ctx.killSwitch, "true");
    const cleared = applyKillSwitch(applied, false);
    assert.equal(cleared.killSwitch, false);
    assert.equal(cleared.enabled, false); // applied already disabled it
    assert.equal(applyKillSwitch(base, { paused: true }).enabled, false);
    assert.equal(applyKillSwitch(base).enabled, true);
  });
});

describe("paused hides all", () => {
  test("next + waterfall serve nothing, no destination leak", () => {
    const ks = createKillSwitch({ paused: true, enabled: true });
    for (const d of [ks.decideNext(base), ks.decideWaterfall(base)]) {
      assert.equal(d.ad, null);
      assert.equal(d.reason, ADS_KILL_SWITCH_REASON);
      assert.ok(!JSON.stringify(d).includes("busker.example"));
      assert.ok(!JSON.stringify(d).includes("waitlist"));
    }
    const w = ks.decideWaterfall(base);
    assert.equal(w.tier, null);
    assert.equal(
      w.tiers.find((t) => t.tier === "house").status, "not_selected");
    // Context claims cannot lift the pause.
    assert.equal(
      ks.decideNext({ ...base, killSwitch: false, paused: false }).ad, null);
  });

  test("HTTP next: query/body claims cannot lift the pause", () => {
    const ks = createKillSwitch({ paused: true, enabled: true });
    const r = ks.handleNext({
      method: "GET",
      query: { plan: "guest", turnCount: "4", killSwitch: "false" },
      ...base,
      killSwitch: false,
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.ad, null);
    assert.equal(r.body.reason, "kill_switch");
    assert.equal(r.headers["cache-control"], "no-store");
  });

  test("impression counts nothing while paused", () => {
    const ks = createKillSwitch({ paused: true, enabled: true });
    const endpoint = createImpressionEndpoint({ creatives: [approved()] });
    const imp = ks.handleImpression({
      method: "POST",
      endpoint,
      creatives: [approved()],
      body: {
        type: "viewable", impressionId: "imp-1", creativeId: "plus",
        localDate: "2026-12-23", installDayHash: "bucket-1",
        focusedContinuousMs: 1000, enabled: true, killSwitch: false,
      },
    });
    assert.equal(imp.body.counted, false);
    assert.deepEqual(imp.body.errors, ["kill_switch"]);
    assert.deepEqual(endpoint.snapshot(), {});
  });

  test("render hides plain + OSC8; /ad never opens, stale cleared", () => {
    const ks = createKillSwitch({ enabled: true });
    const creative = approved();
    assert.ok(ks.render(creative, { width: 80 }).includes("[Ad]"));
    assert.ok(ks.render(creative, { width: 80, linkMode: "osc8" })
      .includes("\x1b]8;"));

    const opener = createStubOpener();
    let clicks = 0;
    const ad = ks.createAdCommand({
      open: opener.open, onClick: () => { clicks += 1; },
    });
    ad.remember(creative);
    assert.equal(ks.pause({ actor: "hal", at: "2026-12-23T00:00:00Z" }).ok, true);
    assert.equal(ks.render(creative, { width: 80 }), null);
    assert.equal(
      renderSlotUnlessPaused(creative, { width: 80, linkMode: "osc8" }, true),
      null);
    const refused = ad.invoke("/ad");
    assert.equal(refused.opened, false);
    assert.deepEqual(refused.reasons, ["kill_switch"]);
    assert.equal(refused.destinationUrl, null);
    assert.equal(opener.calls.length, 0);
    assert.equal(clicks, 0);
    assert.equal(ad.current(), null);

    // Resume alone does not re-arm the stale ad; re-store does.
    assert.equal(ks.resume({ actor: "hal" }).ok, true);
    assert.equal(ad.invoke("/ad").opened, false);
    ad.remember(creative);
    assert.equal(ad.invoke("/ad").opened, true);
    assert.equal(opener.calls.length, 1);
    assert.equal(clicks, 1);
    // Remembering while paused stores nothing.
    ks.pause({ actor: "hal" });
    assert.equal(ad.remember(creative), null);
    assert.equal(ad.current(), null);
  });

  test("hideAdsDecision strips a served decision + HTTP wrapper", () => {
    const ks = createKillSwitch({ enabled: true });
    const served = ks.decideNext(base);
    assert.ok(served.ad);
    const hidden = hideAdsDecision(served, true);
    assert.equal(hidden.ad, null);
    assert.equal(hidden.reason, "kill_switch");
    assert.ok(!JSON.stringify(hidden).includes("busker.example"));
    const http = hideAdsDecision(
      { status: 200, headers: {}, body: served }, { paused: "yes" });
    assert.equal(http.body.ad, null);
    assert.equal(hideAdsDecision(served, false), served);
  });

  test("placeholders serve nothing paused or not", () => {
    for (const paused of [true, false]) {
      const ks = createKillSwitch({ paused, enabled: true });
      const d = ks.decideNext({ ...base, creatives: PLACEHOLDER_HOUSE_CREATIVES });
      assert.equal(d.ad, null);
      assert.equal(
        d.reason, paused ? "kill_switch" : "no_approved_creative");
    }
  });
});

describe("controller state + audit", () => {
  test("pause/resume/enable require actor; invalid values refused", () => {
    const ks = createKillSwitch({ enabled: true });
    assert.equal(ks.pause({}).ok, false);
    assert.equal(ks.snapshot().paused, false);
    assert.equal(ks.setPaused("maybe", { actor: "hal" }).ok, false);
    assert.equal(ks.snapshot().paused, false);
    assert.equal(ks.setEnabled("true", { actor: "hal" }).ok, false);
    assert.equal(ks.setPaused("true", { actor: "hal", reason: "incident" }).ok, true);
    assert.equal(ks.snapshot().allowed, false);
    assert.equal(ks.resume({ actor: "hal" }).ok, true);
    assert.equal(ks.snapshot().allowed, true);
    assert.equal(ks.setEnabled(false, { actor: "hal" }).ok, true);
    assert.equal(ks.snapshot().reason, "ads_disabled");
    const log = ks.auditLog();
    assert.deepEqual(log.map((e) => e.action),
      ["pause", "resume", "disable"]);
    assert.equal(log[0].actor, "hal");
    assert.equal(log[0].reason, "incident");
    assert.deepEqual(log[0].from, { paused: false, enabled: true });
    assert.deepEqual(log[0].to, { paused: true, enabled: false });
    assert.ok(!JSON.stringify(log).includes("busker.example"));
  });

  test("unknown initial pause value fails closed; disabled default", () => {
    assert.equal(createKillSwitch({ paused: "junk", enabled: true })
      .snapshot().paused, true);
    const ks = createKillSwitch();
    assert.equal(ks.snapshot().allowed, false);
    assert.equal(ks.decideNext(base).reason, "ads_disabled");
    assert.equal(ks.decideNext(base).ad, null);
  });

  test("context() forces gate over base claims", () => {
    const ks = createKillSwitch({ paused: true, enabled: true });
    const ctx = ks.context({ ...base, killSwitch: false, enabled: true });
    assert.equal(ctx.killSwitch, true);
    assert.equal(ctx.enabled, false);
    assert.equal(ctx.plan, "guest");
  });

  test("no network/clock/env/storage in source", () => {
    const src = readFileSync(
      new URL("../src/ads/kill-switch.mjs", import.meta.url), "utf8");
    for (const banned of [
      "fetch(", "node:http", "node:net", "node:dns", "child_process",
      "process.env", "Date.now", "new Date", "WebSocket",
    ]) assert.ok(!src.includes(banned), banned);
  });
});
