// Space159 selective: usage/pool fail-closed (backend).
import { test } from "node:test";
import assert from "node:assert/strict";
import { adsUsage, formatAdsUsage } from "../src/ads/usage.mjs";

const live = { enabled: true, plan: "free", turnCount: 10,
  counters: { served: 3, viewable: 2, clicked: 1 } };

test("pool missing/junk/over-cap is $0 unfunded, revenue $0", () => {
  for (const poolUsdMicros of [undefined, null, "500000", -1, 1.5,
      NaN, Infinity, 1_000_001, {}, []]) {
    const r = adsUsage({ ...live, poolUsdMicros });
    assert.equal(r.pool.dailyPaidPoolUsdMicros, 0, String(poolUsdMicros));
    assert.equal(r.pool.funded, false);
    assert.equal(r.pool.valid, false);
    assert.equal(r.pool.reason, "pool_unknown_fail_closed");
    assert.equal(r.revenue.amount, 0);
  }
  assert.equal(adsUsage({ ...live, poolUsdMicros: 0 }).pool.reason,
    "pool_empty");
  const funded = adsUsage({ ...live, poolUsdMicros: 500_000 });
  assert.equal(funded.pool.funded, true);
  assert.match(formatAdsUsage(funded), /Daily paid pool: \$0\.50 \(funded/);
  assert.match(formatAdsUsage(adsUsage(live)),
    /Daily paid pool: \$0\.00 \(fail-closed/);
  const disabled = adsUsage({ ...live, enabled: false,
    poolUsdMicros: 500_000 });
  assert.equal(disabled.pool.funded, false);
  assert.equal(disabled.pool.reason, "ads_disabled");
});

test("junk kill-switch shape pauses, never serving", () => {
  for (const killSwitch of ["paused", "true", 1, {}, { paused: false }]) {
    const r = adsUsage({ ...live, killSwitch, poolUsdMicros: 500_000 });
    assert.equal(r.state, "paused", JSON.stringify(killSwitch));
    assert.equal(r.pool.funded, false);
  }
});

test("inconsistent counters flagged, cap fails closed", () => {
  const r = adsUsage({ ...live,
    counters: { served: 0, viewable: 0, clicked: 99 } });
  assert.equal(r.countersValid, false);
  assert.equal(r.cap.viewableToday, 99);
  assert.equal(r.cap.remaining, 0);
  assert.equal(r.cap.reached, true);
});

test("forged report cannot inject terminal text via format", () => {
  const text = formatAdsUsage({ state: "x\nFAKE", reason: "\x1b[31m",
    today: { served: "1\nFAKE", viewable: -1, clicked: 1.5 },
    cap: { viewableToday: "6", remaining: 99 },
    creatives: { servable: "9", house: null, suppressed: "2" },
    pool: { dailyPaidPoolUsdMicros: 999_999_999, funded: true },
    countersValid: true });
  assert.ok(!text.includes("FAKE"));
  assert.ok(!text.includes("\x1b"));
  assert.match(text, /Daily paid pool: \$0\.00 \(fail-closed/);
  assert.match(formatAdsUsage(null), /State: disabled/);
});
