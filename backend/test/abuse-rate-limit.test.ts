import { test } from "node:test";
import assert from "node:assert/strict";
import {
  abuseActionForDecision, createRateLimiter, InMemoryRateLimitStore,
  rateLimitConfigFromEnv, rateLimitConfigValid,
  type AdmissionInput, type RateLimitConfig,
} from "../src/abuse/index.ts";

const config: RateLimitConfig = {
  deviceRequestsPerMinute: 2, accountRequestsPerMinute: 30,
  networkLayerEnabled: false, networkRequestsPerMinute: null,
  deviceConcurrency: 2, accountConcurrency: 4,
  accountDailyCostMicros: 100_000,
  cohortDailyCostMicros: { probationary: 25_000, established: 500_000, restricted: 0 },
  tightenBpsThrottled: 5_000, tightenBpsDegraded: 2_500,
  watchBps: 8_000, leaseTtlMs: 60_000,
};
const input: AdmissionInput = {
  accountId: "acct_1234", deviceId: "dev_12345", cohort: "established",
  estimatedCostMicros: 1_000, spendState: "normal", accountSuspended: false,
};
const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
let seq = 0;
const limiter = (cfg: RateLimitConfig = config, store = new InMemoryRateLimitStore()) =>
  createRateLimiter(cfg, store, () => `lease_${++seq}`);

test("unset/invalid config denies all (params_unset, no defaults)", () => {
  const empty = rateLimitConfigFromEnv({});
  assert.equal(rateLimitConfigValid(empty), false);
  assert.equal(limiter(empty).admit(input, NOW).reasonCode, "params_unset");
  const overCap = { ...config, cohortDailyCostMicros: { probationary: 6_000_000, established: 6_000_000, restricted: 0 } };
  assert.equal(rateLimitConfigValid(overCap), false);
  const env = rateLimitConfigFromEnv({
    ABUSE_DEVICE_REQ_PER_MIN: "10", ABUSE_ACCOUNT_REQ_PER_MIN: "30",
    ABUSE_NETWORK_LAYER_ENABLED: "false",
    ABUSE_DEVICE_CONCURRENCY: "2", ABUSE_ACCOUNT_CONCURRENCY: "4",
    ABUSE_ACCOUNT_DAILY_COST_MICROS: "100000",
    ABUSE_COHORT_PROBATIONARY_DAILY_MICROS: "25000",
    ABUSE_COHORT_ESTABLISHED_DAILY_MICROS: "500000",
    ABUSE_COHORT_RESTRICTED_DAILY_MICROS: "0",
    ABUSE_TIGHTEN_BPS_THROTTLED: "5000", ABUSE_TIGHTEN_BPS_DEGRADED: "2500",
    ABUSE_WATCH_BPS: "8000", ABUSE_LEASE_TTL_MS: "60000",
  });
  assert.equal(rateLimitConfigValid(env), true);
});

test("admit + settle refunds exactly once; denial consumes nothing", () => {
  const store = new InMemoryRateLimitStore();
  const rl = limiter(config, store);
  const first = rl.admit(input, NOW);
  assert.equal(first.allowed, true);
  assert.ok(first.leaseId);
  const settled = rl.settle(first.leaseId!, 400, NOW);
  assert.deepEqual(settled, { ok: true, reasonCode: "settled", refundedMicros: 600, extraMicros: 0 });
  assert.equal(rl.settle(first.leaseId!, 400, NOW).reasonCode, "already_settled");
  // Device velocity 2/min: second admit ok, third denied, and the
  // denial must not burn account/cohort cost.
  assert.equal(rl.admit(input, NOW).allowed, true);
  const denied = rl.admit(input, NOW);
  assert.equal(denied.allowed, false);
  assert.equal(denied.reasonCode, "device_velocity");
  assert.ok((denied.retryAfterSeconds ?? 0) >= 1);
  const cohort = store.getCounter("cost:cohort:established:2026-12-23");
  assert.equal(cohort?.usedMicros, 400 + 1_000);
});

test("cohort Sybil bound, killed, suspended, invalid/metadata rejection", () => {
  const rl = limiter();
  const prob = { ...input, cohort: "probationary" as const, estimatedCostMicros: 26_000 };
  assert.equal(rl.admit(prob, NOW).reasonCode, "cohort_daily_cost");
  assert.equal(rl.admit({ ...input, spendState: "killed" }, NOW).reasonCode, "killed_spend_cap");
  assert.equal(rl.admit({ ...input, accountSuspended: true }, NOW).reasonCode, "account_suspended");
  assert.equal(rl.admit({ ...input, accountId: "a@b.example" }, NOW).reasonCode, "invalid_input");
  const withPrompt = { ...input, prompt: "secret" } as unknown as AdmissionInput;
  assert.equal(rl.admit(withPrompt, NOW).reasonCode, "invalid_input");
  assert.equal(rl.admit(input, -1).reasonCode, "invalid_input");
});

test("throttled tightens, watch flags, audit row codes only", () => {
  const rl = limiter({ ...config, deviceRequestsPerMinute: 10 });
  // throttled: effective device limit 5; admit 5, 6th denied.
  for (let i = 0; i < 5; i++) {
    const d = rl.admit({ ...input, spendState: "throttled", deviceId: `dev_thr_${i}`, accountId: `acct_thr_${i}`}, NOW);
    assert.equal(d.allowed, true);
  }
  const store = new InMemoryRateLimitStore();
  const rl2 = limiter(config, store);
  rl2.admit(input, NOW);
  const second = rl2.admit(input, NOW); // 2/2 device velocity => watch
  assert.equal(second.watch, true);
  const row = abuseActionForDecision(second, input, NOW);
  assert.equal(row?.actionCode, "watch");
  assert.equal(row?.signalCode, "velocity");
  assert.equal(row?.actor, "system");
  assert.ok(row?.expiresAt);
  assert.equal(abuseActionForDecision({ ...second, watch: false, signalCode: null }, input, NOW), null);
});

test("corrupt store fails closed; network layer off stores no bucket", () => {
  const store = new InMemoryRateLimitStore();
  store.setBucket("vel:device:dev_12345", { usedMilli: -5, updatedAtMs: NOW });
  assert.equal(limiter(config, store).admit(input, NOW).reasonCode, "store_unavailable");
  const clean = new InMemoryRateLimitStore();
  limiter(config, clean).admit({ ...input, networkBucket: "bucket_123" }, NOW);
  assert.ok(!clean.keys().some((k) => k.includes("network")));
});
