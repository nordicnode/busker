import assert from "node:assert/strict";
import { test } from "node:test";
import {
  evaluateCapacity,
  loadKillSwitchConfig,
  parseKillSwitchConfig,
  parseKillSwitchOverride,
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

function fakeKv(stored: unknown): KVNamespace {
  return {
    get: async () => stored,
  } as unknown as KVNamespace;
}

test("KV override wins over deploy-time vars, no redeploy needed", async () => {
  const config = await loadKillSwitchConfig({
    CONFIG: fakeKv({ global_daily_spend_limit_usd: 0, signups_enabled: false }),
    GLOBAL_DAILY_SPEND_LIMIT_USD: "15",
    SIGNUPS_ENABLED: "true",
  });
  assert.equal(config.globalDailySpendLimitUsd, 0);
  assert.equal(config.signupsEnabled, false);
});

test("paused stops every tier, including plus", async () => {
  const config = await loadKillSwitchConfig({
    CONFIG: fakeKv({ paused: true }),
  });
  assert.deepEqual(
    evaluateCapacity(config, { tier: "plus", route: "any", spentTodayUsd: 0 }),
    { allowed: false, reason: "kill_switch_paused" },
  );
});

test("absent KV key falls back to bootstrap vars", async () => {
  const config = await loadKillSwitchConfig({
    CONFIG: fakeKv(null),
    GLOBAL_DAILY_SPEND_LIMIT_USD: "15",
  });
  assert.equal(config.paused, false);
  assert.equal(config.globalDailySpendLimitUsd, 15);
});

test("garbled KV value fails closed, never open", async () => {
  for (const stored of ["banana", 42, ["paused"]]) {
    const config = await loadKillSwitchConfig({ CONFIG: fakeKv(stored) });
    assert.equal(config.paused, true);
    assert.equal(config.globalDailySpendLimitUsd, 0);
    assert.equal(config.signupsEnabled, false);
  }
});

test("KV read error fails closed", async () => {
  const config = await loadKillSwitchConfig({
    CONFIG: {
      get: async () => {
        throw new Error("kv down");
      },
    } as unknown as KVNamespace,
  });
  assert.equal(config.paused, true);
});

test("invalid override fields fail closed per field, missing fields fall back", () => {
  const fallback = parseKillSwitchConfig({});
  const config = parseKillSwitchOverride(
    { global_daily_spend_limit_usd: "lots", paused: "yes" },
    fallback,
  );
  assert.equal(config.globalDailySpendLimitUsd, 0);
  assert.equal(config.paused, true);
  assert.equal(config.signupsEnabled, false);
});
