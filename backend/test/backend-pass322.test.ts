// PASS 322 selective core hardening (nordicnode0012@gmail.com
// Space59 vs main d805ca5; Space publishes no read/download
// actions, so repo-native landing, not verbatim). Kill-switch
// KV, abuse rate-limit and promo shaping gaps, each reproduced
// before fixing: garbled "paused" still reported signups on,
// an unbounded lease TTL bricked admit/settle, flipping
// getters validated one limit and admitted under another, and
// uppercase promo naming ran on the paid route.
import assert from "node:assert/strict";
import test from "node:test";
import {
  parseKillSwitchConfig,
  parseKillSwitchOverride,
} from "../src/kill-switch.ts";
import { parseRuntimeConfig } from "../src/runtime-config.ts";
import { isPromoShapedModel } from "../src/provider.ts";
import { parseCompletionRequest } from "../src/routes.ts";
import { parseAgentEnvelope } from "../src/agent/envelope.ts";
import {
  abuseActionForDecision,
  createRateLimiter,
  InMemoryRateLimitStore,
  rateLimitConfigFromEnv,
  rateLimitConfigValid,
  type AdmissionInput,
  type RateLimitConfig,
} from "../src/abuse/rate-limit.ts";

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const config: RateLimitConfig = {
  deviceRequestsPerMinute: 1000, accountRequestsPerMinute: 1000,
  networkLayerEnabled: false, networkRequestsPerMinute: null,
  deviceConcurrency: 100, accountConcurrency: 100,
  accountDailyCostMicros: 100_000_000,
  cohortDailyCostMicros: {
    probationary: 3_000_000, established: 3_000_000, restricted: 3_000_000,
  },
  tightenBpsThrottled: 5_000, tightenBpsDegraded: 2_500,
  watchBps: 8_000, leaseTtlMs: 60_000,
};
const input: AdmissionInput = {
  accountId: "acct_12345", deviceId: "dev_123456",
  cohort: "established", estimatedCostMicros: 1_000,
  spendState: "normal", accountSuspended: false,
};
let seq = 0;
const limiter = (cfg = config, store = new InMemoryRateLimitStore()) =>
  createRateLimiter(cfg, store, () => `lease_${++seq}`);

test("garbled paused fails the whole kill-switch value closed", () => {
  const fallback = parseKillSwitchConfig({});
  for (const value of [
    { signups_enabled: true },
    { paused: "false", signups_enabled: true, disabled_routes: ["x-route"] },
    { paused: 0, signups_enabled: true },
  ]) {
    const kill = parseKillSwitchOverride(value, fallback);
    assert.equal(kill.paused, true);
    // Agrees with runtime-config on the same KV value: a garbled
    // switch never reports signups on or routes disabled.
    assert.equal(kill.signupsEnabled, false);
    assert.equal(kill.disabledRoutes.size, 0);
    assert.equal(parseRuntimeConfig(value).signupsEnabled, false);
  }
  const ok = parseKillSwitchOverride(
    { paused: false, signups_enabled: true }, fallback);
  assert.equal(ok.paused, false);
  assert.equal(ok.signupsEnabled, true);
});

test("unbounded lease TTL is params_unset, never a bricked lease", () => {
  for (const leaseTtlMs of [86_400_001, Number.MAX_SAFE_INTEGER]) {
    const cfg = { ...config, leaseTtlMs };
    assert.equal(rateLimitConfigValid(cfg), false);
    const store = new InMemoryRateLimitStore();
    assert.equal(limiter(cfg, store).admit(input, NOW).reasonCode,
      "params_unset");
    assert.equal(store.getLeases().length, 0);
  }
  // At the cap the lease is written sane and settles normally.
  const store = new InMemoryRateLimitStore();
  const rl = limiter({ ...config, leaseTtlMs: 86_400_000 }, store);
  const admitted = rl.admit(input, NOW);
  assert.equal(admitted.allowed, true);
  assert.equal(admitted.leaseExpiresAtMs, NOW + 86_400_000);
  assert.equal(rl.settle(admitted.leaseId as string, 1_000, NOW).ok, true);
});

test("junk/flipping getters deny instead of throwing or flipping", () => {
  // Throwing config getter: invalid, not an exception.
  const evilCfg = { ...config };
  Object.defineProperty(evilCfg, "leaseTtlMs", {
    get() { throw new Error("boom"); },
  });
  assert.equal(rateLimitConfigValid(evilCfg), false);
  assert.equal(limiter(evilCfg).admit(input, NOW).reasonCode, "params_unset");
  // Throwing input getter: invalid_input, not an exception.
  const evilInput = { ...input };
  Object.defineProperty(evilInput, "accountId", {
    get() { throw new Error("boom"); },
  });
  assert.equal(limiter().admit(evilInput, NOW).reasonCode, "invalid_input");
  // Mutating the caller's config after construction cannot
  // loosen the snapshotted limits.
  const mutable = { ...config, deviceConcurrency: 1 };
  const rl = limiter(mutable);
  mutable.deviceConcurrency = 100;
  assert.equal(rl.admit(input, NOW).allowed, true);
  assert.equal(rl.admit(input, NOW).reasonCode, "device_concurrency");
  // Junk env values are unset, never a throw on .trim.
  const fromEnv = rateLimitConfigFromEnv({
    ABUSE_LEASE_TTL_MS: 42 as never,
  });
  assert.equal(fromEnv.leaseTtlMs, null);
  // Audit row builder: throwing decision getter is null.
  const evilDecision = {};
  Object.defineProperty(evilDecision, "signalCode", {
    get() { throw new Error("boom"); },
  });
  assert.equal(abuseActionForDecision(
    evilDecision as never, input, NOW), null);
});

test("uppercase promo naming is promo-shaped, never paid", () => {
  for (const model of [
    "x/model:FREE", "x/PROMO", "Promo/model-x", "x/Promo-Y",
  ]) {
    assert.equal(isPromoShapedModel(model), true, model);
    assert.equal(parseCompletionRequest({
      session_id: "s1", mode: "paid", model,
      max_cost_usd_micros: 50_000,
      messages: [{ role: "user", content: "hi" }],
    }), null, model);
  }
  // On the server-owned agent envelope the route uses, no client
  // model is accepted at all on paid, promo-shaped or not.
  for (const model of ["x/model:FREE", "vendor/Promotional-1"]) {
    const r = parseAgentEnvelope({
      session_id: "s1", mode: "paid", model, max_cost_usd_micros: 50_000,
      agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
    });
    assert.equal(r.ok, false, model);
    assert.equal(!r.ok && r.rejection.reason, "client_model", model);
  }
  // Segment boundary still holds in any case.
  assert.equal(isPromoShapedModel("vendor/Promotional-1"), false);
  assert.ok(parseCompletionRequest({
    session_id: "s1", mode: "paid", model: "vendor/Promotional-1",
    max_cost_usd_micros: 50_000,
    messages: [{ role: "user", content: "hi" }],
  }));
});
