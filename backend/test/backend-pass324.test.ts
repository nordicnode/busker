// PASS 324 selective core hardening (nordicnode0012@gmail.com
// Space59 vs main d805ca5, tar ce371244; Space publishes no
// read/download actions, so repo-native landing, not verbatim).
// Two gaps, each reproduced before fixing: the pool KV read was
// unbounded (a hanging CONFIG.get hung the request path), and a
// paid attempt whose lease/hold died mid-flight kept running
// against money it no longer held.
import assert from "node:assert/strict";
import test from "node:test";
import {
  loadDailyPaidPool,
  POOL_KV_READ_TIMEOUT_MS,
  resolvePoolKvReadTimeoutMs,
} from "../src/pool.ts";
import {
  definitiveHoldLossCode,
  handleCompletions,
  HEARTBEAT_MS,
  resolveHeartbeatMs,
  type RouteDeps,
} from "../src/routes.ts";

const TODAY = "2026-12-23";
const funded = JSON.stringify({
  day: TODAY,
  daily_paid_pool_usd_micros: 500_000,
  yesterday_revenue_usd_micros: 500_000,
  credits_allotted_usd_micros: 0,
  fixed_infra_usd_micros: 0,
  providers: ["mock"],
});
const envWith = (get: unknown) =>
  ({ CONFIG: { get } }) as never;

test("pool KV read is bounded: hang reads $0 fast, late landing ignored", async () => {
  assert.equal(POOL_KV_READ_TIMEOUT_MS, 2_000);
  let land: (v: unknown) => void = () => undefined;
  const hanging = () => new Promise((resolve) => { land = resolve; });
  const started = Date.now();
  const pool = await loadDailyPaidPool(envWith(hanging), TODAY, {
    kvReadTimeoutMs: 25,
  });
  assert.equal(pool.poolUsdMicros, 0);
  assert.ok(Date.now() - started < 1_000, "timeout must not hang");
  // Late landing after the timeout changes nothing already read.
  land(funded);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pool.poolUsdMicros, 0);
  // Late rejection is swallowed, never unhandled.
  let fail: (e: unknown) => void = () => undefined;
  const rejecting = () => new Promise((_resolve, reject) => { fail = reject; });
  const pool2 = await loadDailyPaidPool(envWith(rejecting), TODAY, {
    kvReadTimeoutMs: 25,
  });
  assert.equal(pool2.poolUsdMicros, 0);
  fail(new Error("late kv failure"));
  await new Promise((r) => setTimeout(r, 10));
  // A slow-but-in-time read still funds the pool.
  const slow = () =>
    new Promise((resolve) => setTimeout(() => resolve(funded), 5));
  const pool3 = await loadDailyPaidPool(envWith(slow), TODAY, {
    kvReadTimeoutMs: 1_000,
  });
  assert.equal(pool3.poolUsdMicros, 500_000);
});

test("pool KV timeout is lower-only: junk options throw", async () => {
  for (const bad of [0, -1, 2_001, 1.5, Number.NaN, "25", null]) {
    assert.throws(
      () => resolvePoolKvReadTimeoutMs(bad),
      /pool_bad_kv_timeout/,
      String(bad),
    );
    await assert.rejects(
      () =>
        loadDailyPaidPool(envWith(async () => funded), TODAY, {
          kvReadTimeoutMs: bad as never,
        }),
      /pool_bad_kv_timeout/,
    );
  }
  assert.equal(resolvePoolKvReadTimeoutMs(undefined), 2_000);
  assert.equal(resolvePoolKvReadTimeoutMs(25), 25);
});

const base = {
  session_id: "s1", mode: "paid", max_cost_usd_micros: 10_000,
  agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
};
const req = () =>
  new Request("http://x/v1/agent/completions", {
    method: "POST", body: JSON.stringify(base),
    headers: { "content-type": "application/json" },
  });

function deps(overrides: Partial<RouteDeps>) {
  const settled: [string, number][] = [];
  const d: RouteDeps = {
    loadKillSwitch: async () => ({
      paused: false, signupsEnabled: false, disabledRoutes: new Set<string>(),
    }),
    loadPool: async () => ({
      day: TODAY, poolUsdMicros: 500_000,
      yesterdayRevenueUsdMicros: 500_000, creditsAllottedUsdMicros: 0,
      fixedInfraUsdMicros: 0, providers: ["mock"],
    }),
    budget: {
      reserve: async () => ({
        allowed: true, reservationId: "res1", reason: "ok",
        message: "", reservedUsdMicros: 10_000,
      }) as never,
      settle: async (id: string, amt: number) => { settled.push([id, amt]); },
    },
    today: () => TODAY,
    newReservationId: () => "res1",
    poolEnabled: true,
    paidEnabled: true,
    ...overrides,
  };
  return { d, settled };
}

const okResult = {
  text: "ok", model: "a/b", provider: "mock", costUsdMicros: 24,
  cachedTokens: 0, inputTokens: 1, outputTokens: 1,
};

test("definitive hold loss mid-attempt aborts and settles the ceiling", async () => {
  assert.equal(HEARTBEAT_MS, 200_000);
  let sawAbort = false;
  const provider = {
    complete: (request: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        request.signal?.addEventListener("abort", () => {
          sawAbort = true;
          reject(new Error("aborted"));
        });
      }),
  };
  const { d, settled } = deps({
    provider: provider as never,
    heartbeatMs: 5,
    holdHeartbeat: async () => ({
      ok: false, status: 409, code: "session_lease_lost",
    }),
  });
  const res = await handleCompletions(req(), d);
  assert.equal(sawAbort, true);
  assert.equal(res.status, 409);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.error, "session_lease_lost");
  assert.equal(body.retryable, false);
  assert.equal(body.cost_usd_micros, 10_000);
  // Ceiling settled exactly once; never released at $0.
  assert.deepEqual(settled, [["res1", 10_000]]);
});

test("transient heartbeat failure never aborts a healthy attempt", async () => {
  const provider = {
    complete: async () => {
      await new Promise((r) => setTimeout(r, 30));
      return okResult;
    },
  };
  for (const verdict of [
    async () => ({ ok: false, status: 503, code: "session_lease_lost" }),
    async () => ({ ok: false, status: 409, code: "something_else" }),
    async () => { throw new Error("heartbeat down"); },
  ]) {
    const { d, settled } = deps({
      provider: provider as never,
      heartbeatMs: 5,
      holdHeartbeat: verdict,
    });
    const res = await handleCompletions(req(), d);
    assert.equal(res.status, 200);
    assert.deepEqual(settled, [["res1", 24]]);
  }
});

test("hold loss after generation does not convert actual to ceiling", async () => {
  // Provider ignores the abort signal and returns a valid result:
  // generation completed, so settle the actual cost, not ceiling.
  const provider = {
    complete: async () => {
      await new Promise((r) => setTimeout(r, 30));
      return okResult;
    },
  };
  const { d, settled } = deps({
    provider: provider as never,
    heartbeatMs: 5,
    holdHeartbeat: async () => ({
      ok: false, status: 404, code: "hold_unknown",
    }),
  });
  const res = await handleCompletions(req(), d);
  assert.equal(res.status, 200);
  assert.deepEqual(settled, [["res1", 24]]);
});

test("heartbeat period is lower-only and definitive codes are exact", async () => {
  for (const bad of [200_001, 0, "5", 1.5]) {
    assert.throws(
      () => resolveHeartbeatMs(bad),
      /completions_dep_not_accepted/,
      String(bad),
    );
    const { d, settled } = deps({
      provider: { complete: async () => okResult } as never,
      heartbeatMs: bad as never,
    });
    const res = await handleCompletions(req(), d);
    assert.equal(res.status, 503);
    // Refused pre-dispatch: hold released at $0, nothing spent.
    assert.deepEqual(settled, [["res1", 0]]);
  }
  assert.equal(resolveHeartbeatMs(undefined), 200_000);
  assert.equal(resolveHeartbeatMs(5), 5);
  for (const code of [
    "session_lease_lost", "session_lease_expired",
    "reservation_unknown", "reservation_quarantined",
    "reservation_max_lifetime", "hold_unknown", "hold_quarantined",
    "hold_max_lifetime", "byok_quota_hold_not_found",
    "byok_quota_hold_terminal", "byok_quota_hold_max_lifetime",
  ]) {
    assert.equal(
      definitiveHoldLossCode({ ok: false, status: 404, code }), code);
    assert.equal(
      definitiveHoldLossCode({ ok: false, status: 409, code }), code);
    assert.equal(
      definitiveHoldLossCode({ ok: true, status: 409, code }), null);
    assert.equal(
      definitiveHoldLossCode({ ok: false, status: 503, code }), null);
  }
  assert.equal(definitiveHoldLossCode(null), null);
  assert.equal(definitiveHoldLossCode("session_lease_lost"), null);
});
