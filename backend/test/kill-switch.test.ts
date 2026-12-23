import assert from "node:assert/strict";
import { test } from "node:test";
import {
  evaluateCapacity,
  parseKillSwitchConfig,
} from "../src/kill-switch.ts";

test("defaults: $15 cap, signups off, no disabled routes", () => {
  const config = parseKillSwitchConfig({});
  assert.equal(config.globalDailySpendLimitUsd, 15);
  assert.equal(config.signupsEnabled, false);
  assert.equal(config.disabledRoutes.size, 0);
});

test("unparseable spend limit fails closed to $0", () => {
  const config = parseKillSwitchConfig({
    GLOBAL_DAILY_SPEND_LIMIT_USD: "banana",
  });
  assert.equal(config.globalDailySpendLimitUsd, 0);
});

test("free tier blocked at the global cap, plus bypasses it", () => {
  const config = parseKillSwitchConfig({});
  assert.deepEqual(
    evaluateCapacity(config, {
      tier: "free",
      route: "deepseek-direct",
      spentTodayUsd: 15,
    }),
    { allowed: false, reason: "global_daily_spend_limit" },
  );
  assert.deepEqual(
    evaluateCapacity(config, {
      tier: "plus",
      route: "deepseek-direct",
      spentTodayUsd: 15,
    }),
    { allowed: true },
  );
});

test("disabled route blocked for every tier", () => {
  const config = parseKillSwitchConfig({
    MODEL_ROUTES_DISABLED: "fireworks-flex, deepseek-direct",
  });
  assert.deepEqual(
    evaluateCapacity(config, {
      tier: "plus",
      route: "fireworks-flex",
      spentTodayUsd: 0,
    }),
    { allowed: false, reason: "route_disabled" },
  );
});
