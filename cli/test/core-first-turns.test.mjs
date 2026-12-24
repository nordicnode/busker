// Core: first-turns slot hidden, end to end (Space153 selective).
//
// Section 8: no ads in a new user's first 3 turns (turnCount
// <= 3 suppressed, turn 4 first eligible). Serving is disabled
// as shipped (placeholder creatives, pending, .example), so
// this harness proves the first-turns gate on its own:
// shipped placeholders hide on first_turns_suppressed, stamped
// approved fixtures (test-only, busker.dev) that WOULD render
// at turn 4 still hide at turns 0-3 and on junk counts, a
// session progressing 1 -> 4 shows first at turn 4, a rewind
// clears the stored ad, and no client spoof surface lifts it.
// Adapted on landing to main APIs (ads-command nextAd/runAdsNext,
// kill-switch slot, overlay eligibility, usage report); the
// Space version drove its overlay session adapter, which is
// not on main. No network; backend handler runs in-process.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { nextAd, runAdsNext } from "../src/busker/ads-command.mjs";
import { createKillSwitchSlot } from "../src/busker/kill-switch.mjs";
import {
  HOUSE_AD_FIRST_TURNS_SUPPRESSED,
  houseAdEligibility,
  turnCountReason,
} from "../src/busker/overlay.mjs";
import {
  PLACEHOLDER_HOUSE_CREATIVES,
  buildAdsUsageReport,
  createUsageCommand,
  formatAdsUsageReport,
} from "../src/busker/usage.mjs";
import { createAdsNextHandler } from "../../backend/src/ads/next.mjs";

const REASON = "first_turns_suppressed";
// Test-only stamped fixtures: approved house shape with a real
// destination, so they render at turn 4 (contrast below) and
// any hiding at turns 0-3 is the first-turns gate alone.
const stamped = PLACEHOLDER_HOUSE_CREATIVES.map((c) => ({
  ...c,
  type: "house",
  displayDomain: "busker.dev",
  destinationUrl: `https://busker.dev/${c.id}`,
  status: "approved",
  approvedBy: "test",
  approvedAt: 1,
}));

const slot = (turnCount, over = {}) => createKillSwitchSlot({
  creatives: stamped,
  enabled: true,
  tier: "guest",
  turnCount,
  viewableToday: 0,
  link: false,
  ...over,
});

describe("core first-turns: shipped placeholders, serving disabled", () => {
  test("turns 0-3 hide on the first-turns reason, everything zero", () => {
    assert.equal(HOUSE_AD_FIRST_TURNS_SUPPRESSED, 3);
    for (const turnCount of [0, 1, 2, 3]) {
      const d = nextAd({ plan: "guest", turnCount, width: 200 });
      assert.equal(d.row, null, `turn ${turnCount}`);
      assert.deepEqual(d.reasons, [REASON], `turn ${turnCount}`);
      assert.equal(d.creativeId, null, `turn ${turnCount}`);

      const s = slot(turnCount, { creatives: PLACEHOLDER_HOUSE_CREATIVES });
      assert.equal(s.render().row, null, `turn ${turnCount}`);
      assert.deepEqual(s.render().reasons, [REASON], `turn ${turnCount}`);
      assert.equal(s.invokeAd("/ad").opened, false, `turn ${turnCount}`);

      const usage = createUsageCommand({
        getState: () => ({
          plan: "guest", turnCount, localDate: "2026-12-23",
          counters: { served: 0, viewable: 0, clicked: 0 },
        }),
      }).invoke("/usage ads");
      assert.equal(usage.report.turnCount, turnCount);
      assert.equal(usage.report.eligible, false, `turn ${turnCount}`);
      assert.deepEqual(usage.report.eligibilityReasons,
        [REASON], `turn ${turnCount}`);
      assert.equal(usage.report.firstTurnsSuppressed, 3);
      assert.equal(usage.report.servableCreatives, 0);
      assert.equal(usage.report.revenue.amount, 0);
      assert.match(usage.text, /First 3 turns: no ads/);
      assert.ok(!usage.text.includes("busker.example"));
    }
  });
});

describe("core first-turns: approved fixture would render, gate hides it", () => {
  test("contrast: turn 4 renders the fixture, turns 0-3 never do", () => {
    for (const plan of ["guest", "free"]) {
      const d = nextAd({ creatives: stamped, plan, turnCount: 4, width: 200 });
      assert.match(d.row, /^\[Ad\] Sponsored — Busker: /, plan);
      assert.equal(d.eligible, true, plan);
    }
    for (const turnCount of [0, 1, 2, 3]) {
      for (const width of [32, 80, 200]) {
        for (const linkMode of ["plain", "osc8"]) {
          const d = nextAd({
            creatives: stamped, plan: "guest", turnCount, width, linkMode,
          });
          assert.equal(d.row, null, `turn ${turnCount}/${width}/${linkMode}`);
          assert.deepEqual(d.reasons, [REASON]);
          assert.equal(d.creativeId, null);
        }
      }
      const s = slot(turnCount);
      assert.equal(s.render().row, null, `turn ${turnCount}`);
      assert.equal(s.invokeAd("/ad").opened, false, `turn ${turnCount}`);
      assert.equal(s.snapshot().storedCreativeId, null, `turn ${turnCount}`);
    }
  });

  test("junk turn counts fail closed, never render", () => {
    for (const turnCount of [-1, -100, "4", "99", "", NaN, Infinity,
        -Infinity, null, true, false, {}, [99]]) {
      const d = nextAd({ creatives: stamped, plan: "guest", turnCount, width: 200 });
      assert.equal(d.row, null, JSON.stringify(turnCount));
      assert.deepEqual(d.reasons, [REASON], JSON.stringify(turnCount));
      assert.equal(houseAdEligibility({
        enabled: true, tier: "guest", turnCount,
      }).eligible, false, JSON.stringify(turnCount));
      assert.equal(turnCountReason(turnCount),
        Number.isInteger(turnCount) && turnCount >= 0
          ? REASON : "invalid_turn_count",
        JSON.stringify(turnCount));
    }
    // Omitted count is the documented host default (4); hosts
    // must pass the real count for a new user.
    assert.match(nextAd({ creatives: stamped, plan: "guest", width: 200 }).row,
      /^\[Ad\] /);
  });
});

describe("core first-turns: session progression and rewind", () => {
  test("1 -> 2 -> 3 -> 4: first row exactly at turn 4", () => {
    const s = slot(1);
    for (const turnCount of [1, 2, 3]) {
      s.update({ turnCount });
      const r = s.render();
      assert.equal(r.row, null, `turn ${turnCount}`);
      assert.deepEqual(r.reasons, [REASON], `turn ${turnCount}`);
    }
    s.update({ turnCount: 4 });
    const shown = s.render();
    assert.match(shown.row, /^\[Ad\] Sponsored — Busker: /);
    assert.equal(shown.eligible, true);
    assert.equal(s.snapshot().storedCreativeId, shown.creativeId);
  });

  test("rewind into first turns clears the stored ad", () => {
    const opened = [];
    const s = slot(99, { open: (url) => opened.push(url) });
    assert.match(s.render().row, /^\[Ad\] /);
    s.update({ turnCount: 2 });
    // Render tick re-checks eligibility and clears stored ad;
    // /ad then refuses and opens nothing.
    assert.deepEqual(s.render().reasons, [REASON]);
    assert.equal(s.snapshot().storedCreativeId, null);
    assert.equal(s.invokeAd("/ad").opened, false);
    assert.deepEqual(opened, []);
    s.update({ turnCount: 4 });
    assert.match(s.render().row, /^\[Ad\] /);
  });
});

describe("core first-turns: no spoof surface", () => {
  test("backend: server-context turnCount wins over query", () => {
    const next = createAdsNextHandler({
      enabled: true, plan: "guest", turnCount: 2,
      viewableTodayHouseTotal: 0, width: 200, creatives: stamped,
    });
    for (const query of [{}, { turnCount: "99" },
                         { turn_count: "99", plan: "guest" }]) {
      const res = next({ query });
      assert.equal(res.body.ad, null, JSON.stringify(query));
      assert.deepEqual(res.body.reasons, [REASON]);
      assert.ok(!JSON.stringify(res.body).includes("busker.dev"));
    }
    const disabled = createAdsNextHandler({
      enabled: false, plan: "guest", turnCount: 2, width: 200,
    });
    assert.deepEqual(disabled({ query: { turnCount: "99" } }).body.reasons,
      ["ads_disabled"]);
    const at4 = createAdsNextHandler({
      enabled: true, plan: "guest", turnCount: 4,
      viewableTodayHouseTotal: 0, width: 200, creatives: stamped,
    });
    assert.notEqual(at4({ query: { turnCount: "1" } }).body.ad, null);
    const missing = createAdsNextHandler({
      enabled: true, plan: "guest",
      viewableTodayHouseTotal: 0, width: 200, creatives: stamped,
    });
    assert.equal(missing({ query: {} }).body.ad, null);
    assert.deepEqual(missing({ query: {} }).body.reasons,
      ["invalid_turn_count"]);
  });

  test("CLI: --turn-count 3 silent, --turn-count 4 renders fixture", () => {
    let out = "", err = "";
    const io = {
      stdout: (s) => { out += s; }, stderr: (s) => { err += s; },
      env: { COLUMNS: "200" }, isTTY: false, columns: 200,
      readFile: () => JSON.stringify(stamped),
    };
    for (const turnCount of ["0", "1", "2", "3"]) {
      out = ""; err = "";
      assert.equal(runAdsNext(
        ["--turn-count", turnCount, "--width", "200",
         "--creatives", "fixture.json"], io), 0, turnCount);
      assert.equal(out, "", turnCount);
      assert.equal(err, "", turnCount);
      assert.equal(runAdsNext(
        ["--turn-count", turnCount, "--width", "200",
         "--creatives", "fixture.json", "--json"], io), 0, turnCount);
      const decision = JSON.parse(out);
      assert.equal(decision.row, null, turnCount);
      assert.deepEqual(decision.reasons, [REASON], turnCount);
    }
    out = "";
    assert.equal(runAdsNext(
      ["--turn-count", "4", "--width", "200",
       "--creatives", "fixture.json"], io), 0);
    assert.match(out, /^\[Ad\] Sponsored — Busker: .*\n$/);
  });

  test("usage report cannot be forged eligible in first turns", () => {
    for (const turnCount of [0, 1, 2, 3]) {
      const report = buildAdsUsageReport({
        plan: "guest", turnCount, eligible: true,
        eligibilityReasons: [], revenue: { amount: 999 },
        counters: { served: 0, viewable: 0, clicked: 0 },
        creatives: PLACEHOLDER_HOUSE_CREATIVES,
      });
      assert.equal(report.eligible, false, `turn ${turnCount}`);
      assert.deepEqual(report.eligibilityReasons, [REASON],
        `turn ${turnCount}`);
      assert.equal(report.firstTurnsSuppressed, 3);
      assert.equal(report.servableCreatives, 0, `turn ${turnCount}`);
      assert.equal(report.revenue.amount, 0, `turn ${turnCount}`);
      assert.equal(report.label, "[Ad]", `turn ${turnCount}`);
      assert.match(formatAdsUsageReport(report), /First 3 turns: no ads/);
    }
  });
});
