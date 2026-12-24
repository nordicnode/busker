// PASS 320 selective core hardening (nordicnode0012@gmail.com
// Space59 vs main e9f36fd; Space publishes no read/download
// actions, so repo-native landing, not verbatim). Completions
// parse + abuse rate-limit gaps, each reproduced before fixing:
// settled/expired leases accumulated without bound on admit,
// prune could not clear corrupt buckets/counters, and a promo
// request naming a paid ceiling parsed as valid.
import assert from "node:assert/strict";
import test from "node:test";
import { parseCompletionRequest } from "../src/routes.ts";
import { parseAgentEnvelope } from "../src/agent/envelope.ts";
import {
  createRateLimiter,
  InMemoryRateLimitStore,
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

test("admit drops settled/expired leases instead of retaining all", () => {
  const store = new InMemoryRateLimitStore();
  const rl = limiter(config, store);
  for (let i = 0; i < 50; i++) {
    const d = rl.admit(input, NOW + i * 1000);
    assert.equal(d.allowed, true);
    assert.equal(rl.settle(d.leaseId as string, 1_000, NOW + i * 1000).ok, true);
  }
  // Only the most recent (settled, not yet swept by an admit)
  // lease may remain — never all 50.
  assert.ok(store.getLeases().length <= 1, `retained ${store.getLeases().length}`);
  const live = rl.admit(input, NOW + 60_000);
  assert.equal(live.allowed, true);
  assert.deepEqual(store.getLeases().map((l) => l.leaseId), [live.leaseId]);
  // Expired unsettled lease is swept by the next admit too; its
  // reserved cost stays in the daily counters (fail-closed).
  const next = rl.admit(input, NOW + 121_000);
  assert.equal(next.allowed, true);
  assert.deepEqual(store.getLeases().map((l) => l.leaseId), [next.leaseId]);
  assert.equal(
    rl.settle(live.leaseId as string, 0, NOW + 121_000).reasonCode,
    "unknown_lease",
  );
});

test("prune drops corrupt buckets/counters instead of bricking", () => {
  const store = new InMemoryRateLimitStore();
  store.setBucket("vel:device:dev_123456", null as never);
  store.setBucket("vel:account:acct_12345", { usedMilli: "junk" } as never);
  store.setCounter("cost:account:acct_12345:2026-12-23", { usedMicros: "junk" } as never);
  store.setCounter("cost:cohort:established:2026-12-23", null as never);
  const rl = limiter(config, store);
  assert.equal(rl.admit(input, NOW).reasonCode, "store_unavailable");
  store.prune(NOW);
  assert.equal(store.getBucket("vel:device:dev_123456"), undefined);
  assert.equal(store.getCounter("cost:account:acct_12345:2026-12-23"), undefined);
  assert.equal(rl.admit(input, NOW).allowed, true);
});

test("promo request naming a paid ceiling is refused at parse", () => {
  const req = (maxCost: number) => parseCompletionRequest({
    session_id: "s1", mode: "promo", promo_opt_in: true,
    model: "x/model:free", max_cost_usd_micros: maxCost,
    messages: [{ role: "user", content: "hi" }],
  });
  assert.equal(req(50_000), null);
  assert.equal(req(1), null);
  assert.ok(req(0));
  // Paid still requires a positive ceiling; byok unchanged.
  assert.ok(parseCompletionRequest({
    session_id: "s1", mode: "paid", max_cost_usd_micros: 50_000,
    messages: [{ role: "user", content: "hi" }],
  }));
  // Same rule on the server-owned agent envelope the route uses.
  const env = (maxCost: number) => parseAgentEnvelope({
    session_id: "s1", mode: "promo", promo_opt_in: true,
    max_cost_usd_micros: maxCost, agent: "busker-godot@1",
    input: { type: "user_message", content: "hi" },
  }).ok;
  assert.equal(env(50_000), false);
  assert.equal(env(1), false);
  assert.equal(env(0), true);
});
