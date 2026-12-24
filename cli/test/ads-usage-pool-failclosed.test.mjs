// Space159 selective: usage/pool fail-closed (CLI).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAdsUsageReport, createUsageCommand, formatAdsUsageReport }
  from "../src/busker/usage.mjs";
import { formatUsage } from "../src/busker/overlay.mjs";

test("pool missing/junk/negative/fractional/over-cap is $0 unfunded", () => {
  for (const poolUsdMicros of [undefined, null, "500000", -1, 1.5,
      NaN, Infinity, 1_000_001, {}, []]) {
    const r = buildAdsUsageReport({ poolUsdMicros });
    assert.equal(r.pool.dailyPaidPoolUsdMicros, 0, String(poolUsdMicros));
    assert.equal(r.pool.funded, false);
    assert.equal(r.pool.valid, false);
    assert.equal(r.pool.reason, "pool_unknown_fail_closed");
    assert.equal(r.revenue.amount, 0);
  }
  const empty = buildAdsUsageReport({ poolUsdMicros: 0 });
  assert.deepEqual(empty.pool, { dailyPaidPoolUsdMicros: 0,
    valid: true, funded: false, reason: "pool_empty" });
  const funded = buildAdsUsageReport({ poolUsdMicros: 500_000 });
  assert.equal(funded.pool.funded, true);
  assert.match(formatAdsUsageReport(funded), /Daily paid pool: \$0\.50 \(funded/);
  const killed = buildAdsUsageReport(
    { poolUsdMicros: 500_000, killSwitch: true });
  assert.equal(killed.pool.funded, false);
  assert.equal(killed.pool.reason, "kill_switch");
  assert.match(formatAdsUsageReport(buildAdsUsageReport()),
    /Daily paid pool: \$0\.00 \(fail-closed/);
});

test("junk cap counter / clicked>viewable never reopens cap", () => {
  const junk = buildAdsUsageReport({ plan: "free", turnCount: 9,
    counters: { served: 6, viewable: 6, clicked: 0 },
    viewableTodayHouseTotal: "junk" });
  assert.equal(junk.cap.viewableToday, 6);
  assert.equal(junk.cap.remainingToday, 0);
  assert.equal(junk.countersValid, false);
  assert.equal(junk.eligible, false);
  const clicked = buildAdsUsageReport(
    { counters: { served: 2, viewable: 2, clicked: 6 } });
  assert.equal(clicked.cap.remainingToday, 0);
  assert.equal(clicked.countersValid, false);
});

test("negative turnCount and fake localDate read unknown", () => {
  const r = buildAdsUsageReport({ turnCount: -5, localDate: "2026-99-99" });
  assert.equal(r.turnCount, null);
  assert.equal(r.localDate, null);
});

test("throwing getState fails closed paused, revenue $0", () => {
  const cmd = createUsageCommand(
    { getState: () => { throw new Error("boom"); } });
  const out = cmd.invoke("/usage ads");
  assert.equal(out.handled, true);
  assert.equal(out.report.paused, true);
  assert.equal(out.report.pool.funded, false);
});

test("formatUsage: junk pool/share/providers fail closed, BYOK case", () => {
  const junk = formatUsage({ tier: "free",
    daily_paid_pool_usd_micros: -5_000_000,
    yesterday_revenue_usd_micros: 1.5,
    your_share_usd_micros: 999_999_999,
    paid_providers: ["paidco"] });
  assert.match(junk, /Daily paid pool: unknown/);
  assert.match(junk, /Your share \/ daily cap: unknown/);
  assert.match(junk, /Paid providers: none/);
  assert.ok(!junk.includes("paidco"));
  const zeroPool = formatUsage({ tier: "free",
    daily_paid_pool_usd_micros: 0, yesterday_revenue_usd_micros: 0,
    your_share_usd_micros: 55_000, paid_providers: ["paidco"] });
  assert.match(zeroPool, /Paid providers: none/);
  assert.match(zeroPool, /Your share \/ daily cap: unknown/);
  const byok = formatUsage({ tier: "BYOK",
    daily_paid_pool_usd_micros: 500_000,
    your_share_usd_micros: 55_000, paid_providers: ["x"] });
  assert.match(byok, /not applicable \(BYOK/);
  const funded = formatUsage({ tier: "free",
    daily_paid_pool_usd_micros: 500_000,
    yesterday_revenue_usd_micros: 600_000,
    your_share_usd_micros: 55_000,
    paid_providers: ["deepseek", "deepseek"] });
  assert.match(funded, /Daily paid pool: \$0\.50/);
  assert.match(funded, /Paid providers: deepseek$/m);
  assert.match(formatUsage(null), /Tier: unknown/);
  assert.match(formatUsage([]), /Daily paid pool: unknown/);
});
