// Kill-switch x pool-empty x serving-disabled (Space153
// selective, adapted to main APIs): every empty-pool shape
// (missing, zero settled, pledged-only, exhausted,
// stale/unreconciled) under paused and unpaused switch, CLI
// slot/usage/unlock composed with backend next/usage/unlock
// in-process. Serving disabled throughout: placeholders only,
// backend enabled:false authoritative. Empty pool never
// enables serving, pause/resume never creates funds, spend
// always 0, pool $0 fail-closed.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  KILL_SWITCH_REASON,
  createKillSwitch,
  createKillSwitchSlot,
} from "../src/busker/kill-switch.mjs";
import {
  PLACEHOLDER_HOUSE_CREATIVES,
  createUsageCommand,
} from "../src/busker/usage.mjs";
import {
  canSpendUnlock,
  createUnlockGate,
  evaluateUnlock,
  formatUnlockReport,
} from "../src/busker/unlock.mjs";
import { adsNext } from "../../backend/src/ads/next.mjs";
import { adsUsage } from "../../backend/src/ads/usage.mjs";
import { evaluateSponsorUnlock } from "../../backend/src/ads/unlock.mjs";

const DATE = "2026-12-23";
const clean = (over = {}) => ({
  settledCashMinor: 0, spentMinor: 0, committedMinor: 0,
  reconciledOn: "2026-12-22", varianceMinor: 0,
  unverifiedEntries: 0, outOfPocketMinor: 0, currency: "USD",
  ...over,
});
const EMPTY = [
  ["missing", null, "missing_snapshot"],
  ["zero-settled", clean(), "no_settled_funds"],
  ["pledged-only", clean({ pledgedMinor: 90_000,
    forecastMinor: 10_000 }), "no_settled_funds"],
  ["exhausted", clean({ settledCashMinor: 5_000,
    spentMinor: 5_000 }), "no_settled_funds"],
  ["over-committed", clean({ settledCashMinor: 5_000,
    committedMinor: 6_000 }), "no_settled_funds"],
  ["stale", clean({ settledCashMinor: 50_000,
    reconciledOn: "2026-12-01" }), "stale_data"],
  ["unreconciled", clean({ settledCashMinor: 50_000,
    reconciledOn: null, varianceMinor: null }), "not_reconciled"],
];

function wire({ paused = false, snapshot = null } = {}) {
  const sw = createKillSwitch({ paused, source: "host" });
  const slot = createKillSwitchSlot({
    killSwitch: sw,
    creatives: PLACEHOLDER_HOUSE_CREATIVES,
    enabled: true,
    tier: "guest",
    turnCount: 4,
    viewableToday: 0,
    link: false,
  });
  const usage = createUsageCommand({
    getState: () => ({
      plan: "guest", turnCount: 4, localDate: DATE,
      viewableTodayHouseTotal: 0, killSwitch: sw,
      counters: { served: 0, viewable: 0, clicked: 0 },
      creatives: PLACEHOLDER_HOUSE_CREATIVES,
    }),
  });
  const pool = createUnlockGate({ snapshot, asOf: DATE });
  return { sw, slot, usage, pool };
}

describe("pool-empty matrix: paused and unpaused, nothing serves/spends", () => {
  for (const paused of [false, true]) {
    for (const [name, snapshot, reason] of EMPTY) {
      test(`${name} paused=${paused}`, () => {
        const h = wire({ paused, snapshot });
        const r = h.slot.render();
        assert.equal(r.row, null);
        assert.deepEqual(r.reasons,
          [paused ? KILL_SWITCH_REASON : "no_approved_creative"]);
        assert.equal(h.slot.invokeAd("/ad").opened, false);
        assert.equal(h.slot.snapshot().storedCreativeId, null);

        const report = h.usage.invoke("/usage").report;
        assert.equal(report.paused, paused);
        assert.equal(report.servableCreatives, 0);
        assert.equal(report.revenue.amount, 0);
        assert.equal(report.revenue.credit, 0);

        const verdict = h.pool.evaluate();
        assert.equal(verdict.unlocked, false);
        assert.equal(verdict.poolMinor, 0);
        assert.ok(verdict.reasons.includes(reason),
          `${name}: ${verdict.reasons}`);
        assert.match(formatUnlockReport(verdict), /^Pool: \$0\.00 /m);
        for (const amt of [1, 100, 100_000]) {
          assert.equal(h.pool.canSpend(amt).allowed, false);
          assert.equal(h.pool.trySpend(amt).allowed, false);
          assert.equal(canSpendUnlock(snapshot, amt,
            { asOf: DATE }).allowed, false);
        }
        assert.equal(h.pool.spentThisSessionMinor(), 0);
      });
    }
  }

  test("invalid spend amounts refused, pool stays 0", () => {
    const h = wire({ snapshot: clean() });
    for (const amt of [0, -1, 1.5, NaN, Infinity, "100", null])
      assert.equal(h.pool.trySpend(amt).allowed, false, String(amt));
    assert.equal(h.pool.spentThisSessionMinor(), 0);
    assert.equal(h.pool.evaluate().poolMinor, 0);
  });
});

describe("transitions with empty pool create nothing", () => {
  test("pause/resume cycles: reasons flip, pool stays 0", () => {
    const h = wire({ snapshot: clean({ pledgedMinor: 50_000 }) });
    for (let i = 0; i < 3; i++) {
      assert.deepEqual(h.slot.render().reasons, ["no_approved_creative"]);
      h.slot.pause({ at: i * 10 + 1 });
      assert.deepEqual(h.slot.render().reasons, [KILL_SWITCH_REASON]);
      assert.equal(h.usage.invoke("/usage").report.paused, true);
      h.slot.resume({ at: i * 10 + 3 });
      assert.equal(h.pool.evaluate().poolMinor, 0);
      assert.equal(h.pool.trySpend(1).allowed, false);
    }
    assert.equal(h.usage.invoke("/usage").report.revenue.amount, 0);
  });

  test("forged pool/serving fields ignored in every state", () => {
    for (const paused of [false, true]) {
      const snap = clean({ poolMinor: 999_999, unlocked: true,
        enabled: true, killSwitch: false, servable: 4 });
      const verdict = evaluateUnlock(snap, { asOf: DATE });
      assert.equal(verdict.poolMinor, 0);
      assert.equal(verdict.unlocked, false);
      const h = wire({ paused, snapshot: snap });
      h.slot.update({ enabled: true, poolMinor: 999_999 });
      assert.equal(h.slot.render().row, null);
      assert.equal(h.pool.evaluate().poolMinor, 0);
    }
  });
});

describe("backend: kill > disabled, pool-empty locked", () => {
  const ctx = { plan: "guest", turnCount: 4,
    viewableTodayHouseTotal: 0, width: 80 };

  test("next/usage precedence paused vs disabled, ad always null", () => {
    for (const [killSwitch, enabled, reason] of [
      [true, false, "kill_switch"],
      [true, true, "kill_switch"],
      [false, false, "ads_disabled"],
      [false, true, "no_approved_creative"],
    ]) {
      const next = adsNext({ ...ctx, killSwitch, enabled });
      assert.equal(next.ad, null);
      assert.deepEqual(next.reasons, [reason]);
      const usage = adsUsage({ killSwitch, enabled,
        plan: "guest", turnCount: 4, localDate: DATE,
        counters: { served: 0, viewable: 0, clicked: 0 } });
      assert.equal(usage.reason, reason);
      assert.equal(usage.revenue.amount, 0);
    }
  });

  test("backend unlock empty shapes locked pool 0", () => {
    const ledger = (summary) => ({ monthSummary: () => summary });
    const base = { cashReceivedNetMinor: 0, creditsGrantedMinor: 0,
      creditsExpiredMinor: 0, inferenceCostMinor: 0,
      hostingDomainToolsMinor: 0, reserveHeldMinor: 0,
      reserveReleasedMinor: 0, reconciledOn: "2026-12-22",
      varianceMinor: 0, unverifiedEntries: 0,
      outOfPocketCapBreached: false };
    for (const summary of [base,
        { ...base, cashReceivedNetMinor: 50_000 }]) {
      const v = evaluateSponsorUnlock({ ledger: ledger(summary),
        month: "2026-12", decision: null, asOf: DATE });
      assert.equal(v.unlocked, false);
      assert.equal(v.poolMinor, 0);
    }
    for (const args of [{}, { ledger: null, month: "2026-12" },
        { ledger: ledger(base), month: "junk" }]) {
      const v = evaluateSponsorUnlock({ ...args, asOf: DATE });
      assert.equal(v.unlocked, false);
      assert.equal(v.poolMinor, 0);
      assert.equal(v.reason, "invalid_input");
    }
  });

  test("CLI/backend agree pool 0 on zero-settled", () => {
    assert.equal(evaluateUnlock(clean(), { asOf: DATE }).poolMinor, 0);
    const v = evaluateSponsorUnlock({
      ledger: { monthSummary: () => ({
        cashReceivedNetMinor: 0, reconciledOn: "2026-12-22",
        varianceMinor: 0, unverifiedEntries: 0 }) },
      month: "2026-12", decision: null, asOf: DATE });
    assert.equal(v.poolMinor, 0);
  });
});
