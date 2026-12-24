// PASS 318 selective core hardening (nordicnode0012@gmail.com
// Space59 vs main 4e3d83f; Space publishes no read/download
// actions, so repo-native landing, not verbatim). Completions
// parse + abuse rate-limit gaps, each reproduced before fixing.
import assert from "node:assert/strict";
import test from "node:test";
import { parseCompletionRequest } from "../src/routes.ts";
import { createMockProvider } from "../src/provider.ts";
import {
  createRateLimiter,
  HARD_CAP_MONTH_MICROS,
  InMemoryRateLimitStore,
  type AdmissionInput,
  type RateLimitConfig,
} from "../src/abuse/rate-limit.ts";

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const config: RateLimitConfig = {
  deviceRequestsPerMinute: 10, accountRequestsPerMinute: 10,
  networkLayerEnabled: false, networkRequestsPerMinute: null,
  deviceConcurrency: 2, accountConcurrency: 2,
  accountDailyCostMicros: 100_000,
  cohortDailyCostMicros: {
    probationary: 100_000, established: 100_000, restricted: 100_000,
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

test("lone surrogates in message content are garbled, refused", async () => {
  const req = (content: string) => parseCompletionRequest({
    session_id: "s1", mode: "paid", max_cost_usd_micros: 10_000,
    messages: [{ role: "user", content }],
  });
  assert.equal(req("hi \ud800 there"), null);
  assert.equal(req("hi \udc00 there"), null);
  assert.equal(req("trailing \ud800"), null);
  assert.ok(req("hi 😀 there"));
  assert.ok(req("plain code: const x = 1;"));
  // The mock agrees: it refuses the same garbled prompt.
  await assert.rejects(createMockProvider().complete({
    sessionId: "s1", route: "r1", mode: "paid", model: null,
    maxCostUsdMicros: 10_000,
    messages: [{ role: "user", content: "hi \ud800" }],
  }));
});

test("prune drops a corrupt lease instead of bricking the limiter", () => {
  const store = new InMemoryRateLimitStore();
  const rl = limiter(config, store);
  const live = rl.admit(input, NOW);
  assert.equal(live.allowed, true);
  store.setLeases([
    ...store.getLeases(),
    { bogus: true } as never,
  ]);
  assert.equal(rl.admit(input, NOW).reasonCode, "store_unavailable");
  store.prune(NOW);
  // Corrupt lease gone, live lease kept, limiter works again.
  assert.equal(store.getLeases().length, 1);
  assert.equal(store.getLeases()[0]?.leaseId, live.leaseId);
  assert.equal(rl.admit(input, NOW).allowed, true);
});

test("future-dated velocity bucket retry-after includes the freeze", () => {
  const store = new InMemoryRateLimitStore();
  const rl = limiter({ ...config, deviceRequestsPerMinute: 1 }, store);
  store.setBucket("vel:device:dev_123456",
    { usedMilli: 1_000, updatedAtMs: NOW + 3_600_000 });
  const denied = rl.admit(input, NOW);
  assert.equal(denied.reasonCode, "device_velocity");
  assert.ok((denied.retryAfterSeconds ?? 0) >= 3_600,
    `retry ${denied.retryAfterSeconds}`);
  // Ordinary full bucket still promises about a minute, not an hour.
  const store2 = new InMemoryRateLimitStore();
  const rl2 = limiter({ ...config, deviceRequestsPerMinute: 1 }, store2);
  assert.equal(rl2.admit(input, NOW).allowed, true);
  const denied2 = rl2.admit(input, NOW);
  assert.equal(denied2.reasonCode, "device_velocity");
  assert.ok((denied2.retryAfterSeconds ?? 999) <= 60);
});

test("concurrency tightened to zero does not promise a 1s retry", () => {
  const rl = limiter({ ...config, deviceConcurrency: 1 });
  const denied = rl.admit({ ...input, spendState: "degraded" }, NOW);
  assert.equal(denied.reasonCode, "device_concurrency");
  assert.equal(denied.limit, 0);
  assert.ok((denied.retryAfterSeconds ?? 0) >= 60);
});

test("settle actual above the $10/month hard cap is garbled", () => {
  const store = new InMemoryRateLimitStore();
  const rl = limiter(config, store);
  const admitted = rl.admit(input, NOW);
  assert.equal(admitted.allowed, true);
  const junk = rl.settle(
    admitted.leaseId!, HARD_CAP_MONTH_MICROS + 1, NOW);
  assert.deepEqual(junk, {
    ok: false, reasonCode: "invalid_input",
    refundedMicros: 0, extraMicros: 0,
  });
  // Lease still unsettled with its reservation counting, and a
  // sane actual still settles afterwards.
  const settled = rl.settle(admitted.leaseId!, 400, NOW);
  assert.equal(settled.ok, true);
  assert.equal(settled.refundedMicros, 600);
  // At the cap exactly is a figure, not garble (extra reported).
  const second = rl.admit(input, NOW);
  assert.equal(second.allowed, true);
  const atCap = rl.settle(second.leaseId!, HARD_CAP_MONTH_MICROS, NOW);
  assert.equal(atCap.ok, true);
  assert.equal(atCap.extraMicros, HARD_CAP_MONTH_MICROS - 1_000);
});
