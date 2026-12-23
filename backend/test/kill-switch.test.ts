import assert from "node:assert/strict";
import { test } from "node:test";
import {
  evaluateCapacity,
  loadKillSwitchConfig,
  parseKillSwitchConfig,
  parseKillSwitchOverride,
} from "../src/kill-switch.ts";

test("defaults: not paused, signups off, no disabled routes", () => {
  const config = parseKillSwitchConfig({});
  assert.equal(config.paused, false);
  assert.equal(config.signupsEnabled, false);
  assert.equal(config.disabledRoutes.size, 0);
});

test("pool = 0 blocks paid free/guest, plus and BYOK bypass the pool", () => {
  const config = parseKillSwitchConfig({});
  for (const tier of ["free", "guest"]) {
    assert.deepEqual(
      evaluateCapacity(config, {
        tier,
        route: "deepseek-direct",
        poolUsdMicros: 0,
        committedTodayUsdMicros: 0,
      }),
      { allowed: false, reason: "paid_pool_empty" },
    );
  }
  for (const tier of ["plus", "byok"]) {
    assert.deepEqual(
      evaluateCapacity(config, {
        tier,
        route: "deepseek-direct",
        poolUsdMicros: 0,
        committedTodayUsdMicros: 0,
      }),
      { allowed: true },
    );
  }
});

test("free tier blocked once committed spend reaches the pool", () => {
  const config = parseKillSwitchConfig({});
  assert.deepEqual(
    evaluateCapacity(config, {
      tier: "free",
      route: "deepseek-direct",
      poolUsdMicros: 100_000,
      committedTodayUsdMicros: 100_000,
    }),
    { allowed: false, reason: "paid_pool_exhausted" },
  );
  assert.deepEqual(
    evaluateCapacity(config, {
      tier: "free",
      route: "deepseek-direct",
      poolUsdMicros: 100_000,
      committedTodayUsdMicros: 99_999,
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
      poolUsdMicros: 0,
      committedTodayUsdMicros: 0,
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
    CONFIG: fakeKv({ signups_enabled: false }),
    SIGNUPS_ENABLED: "true",
  });
  assert.equal(config.signupsEnabled, false);
});

test("paused stops every tier, including plus", async () => {
  const config = await loadKillSwitchConfig({
    CONFIG: fakeKv({ paused: true }),
  });
  assert.deepEqual(
    evaluateCapacity(config, {
      tier: "plus",
      route: "any",
      poolUsdMicros: 0,
      committedTodayUsdMicros: 0,
    }),
    { allowed: false, reason: "kill_switch_paused" },
  );
});

test("absent KV key falls back to bootstrap vars", async () => {
  const config = await loadKillSwitchConfig({
    CONFIG: fakeKv(null),
    SIGNUPS_ENABLED: "true",
  });
  assert.equal(config.paused, false);
  assert.equal(config.signupsEnabled, true);
});

test("garbled KV value fails closed, never open", async () => {
  for (const stored of ["banana", 42, ["paused"]]) {
    const config = await loadKillSwitchConfig({ CONFIG: fakeKv(stored) });
    assert.equal(config.paused, true);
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
  const config = parseKillSwitchOverride({ paused: "yes" }, fallback);
  assert.equal(config.paused, true);
  assert.equal(config.signupsEnabled, false);
});
