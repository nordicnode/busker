// PASS 331 selective core hardening (nordicnode0012@gmail.com
// Space59 PASS 331 tar 8be214ea vs 0edd2d7, completions
// 9aa74013 post-admission RPC bounded + alerts 8e064815
// config observe bounded; Space publishes no read/download
// actions, so repo-native landing, not verbatim). A hung
// post-admission dep (settle, alert observe, usage ledger,
// over-cap guard) previously hung the response forever after
// money had already moved.
import assert from "node:assert/strict";
import test from "node:test";
import {
  ALERT_OBSERVE_TIMEOUT_MS,
  createD1AlertStore,
  observeCacheAlerts,
  observeProviderCapAlerts,
  resolveAlertObserveTimeoutMs,
} from "../src/alerts.ts";
import {
  handleCompletions,
  POST_ADMISSION_RPC_TIMEOUT_MS,
  resolvePostAdmissionRpcTimeoutMs,
  type RouteDeps,
} from "../src/routes.ts";

const TODAY = "2026-12-23";
const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));
const req = () =>
  new Request("http://x/v1/agent/completions", {
    method: "POST",
    body: JSON.stringify({
      session_id: "s1", mode: "paid", max_cost_usd_micros: 10_000,
      agent: "busker-godot@1",
      input: { type: "user_message", content: "hi" },
    }),
    headers: { "content-type": "application/json" },
  });
const okResult = {
  text: "ok", model: "a/b", provider: "mock", costUsdMicros: 24,
  cachedTokens: 0, inputTokens: 1, outputTokens: 1,
};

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
    provider: { complete: async () => okResult } as never,
    postAdmissionRpcTimeoutMs: 25,
    ...overrides,
  };
  return { d, settled };
}

test("post-admission bound is lower-only: junk deps not accepted", () => {
  assert.equal(POST_ADMISSION_RPC_TIMEOUT_MS, 2_000);
  assert.equal(ALERT_OBSERVE_TIMEOUT_MS, 2_000);
  assert.equal(resolvePostAdmissionRpcTimeoutMs(undefined), 2_000);
  assert.equal(resolveAlertObserveTimeoutMs(25), 25);
  for (const bad of [0, -1, 2_001, 1.5, Number.NaN, "25", null]) {
    assert.throws(
      () => resolvePostAdmissionRpcTimeoutMs(bad),
      /completions_dep_not_accepted/,
      String(bad),
    );
    assert.throws(
      () => resolveAlertObserveTimeoutMs(bad),
      /alert_bad_observe_timeout/,
      String(bad),
    );
  }
});

test("hung settle is a failed settle at the bound, never retried", async () => {
  let attempts = 0;
  const { d } = deps({
    budget: {
      reserve: async () => ({
        allowed: true, reservationId: "res1", reason: "ok",
        message: "", reservedUsdMicros: 10_000,
      }) as never,
      settle: async () => {
        attempts++;
        await sleep(60);
        throw new Error("late settle failure");
      },
    },
  });
  const started = Date.now();
  const res = await handleCompletions(req(), d);
  assert.ok(Date.now() - started < 1_000);
  assert.equal(res.status, 502);
  assert.equal(((await res.json()) as { error: string }).error, "budget_unavailable");
  assert.equal(attempts, 1);
  // Late rejection swallowed, never unhandled, no second settle.
  await sleep(90);
  assert.equal(attempts, 1);
});

test("slow settle within the bound still completes ok", async () => {
  const { d, settled } = deps({
    postAdmissionRpcTimeoutMs: 1_000,
    budget: {
      reserve: async () => ({
        allowed: true, reservationId: "res1", reason: "ok",
        message: "", reservedUsdMicros: 10_000,
      }) as never,
      settle: async (id: string, amt: number) => {
        await sleep(5);
        settled.push([id, amt]);
      },
    },
  });
  const res = await handleCompletions(req(), d);
  assert.equal(res.status, 200);
  assert.deepEqual(settled, [["res1", 24]]);
});

test("hung pool-alert status/observe never hang the response", async () => {
  const { d, settled } = deps({
    budget: {
      reserve: async () => ({
        allowed: true, reservationId: "res1", reason: "ok",
        message: "", reservedUsdMicros: 10_000,
      }) as never,
      settle: async (id: string, amt: number) => { settled.push([id, amt]); },
      status: async () => {
        await sleep(60);
        throw new Error("late status failure");
      },
    },
    alerts: {
      observe: async () => { await sleep(60); },
      paidGateBlocked: async () => false,
    },
  });
  const started = Date.now();
  const res = await handleCompletions(req(), d);
  assert.ok(Date.now() - started < 1_000);
  assert.equal(res.status, 200);
  assert.deepEqual(settled, [["res1", 24]]);
  await sleep(90);
});

test("hung usage-ledger record never hangs a settled completion", async () => {
  const { d } = deps({
    authenticate: async () =>
      ({ sub: "u1", tier: "free" }) as never,
    usageLedger: {
      record: async () => {
        await sleep(60);
        throw new Error("late ledger failure");
      },
    } as never,
  });
  const started = Date.now();
  const res = await handleCompletions(req(), d);
  assert.ok(Date.now() - started < 1_000);
  assert.equal(res.status, 200);
  await sleep(90);
});

test("hung over-cap guard never hangs the refusal; ceiling settles", async () => {
  const { d, settled } = deps({
    provider: {
      complete: async () => ({ ...okResult, costUsdMicros: 99_999 }),
    } as never,
    overCapGuard: {
      paidBlocked: () => false,
      onProviderOverCap: async () => {
        await sleep(60);
        throw new Error("late guard failure");
      },
    } as never,
  });
  const started = Date.now();
  const res = await handleCompletions(req(), d);
  assert.ok(Date.now() - started < 1_000);
  assert.equal(res.status, 502);
  assert.deepEqual(settled, [["res1", 10_000]]);
  await sleep(90);
});

test("alerts observe config: hung observe is do-not-reconcile 503", async () => {
  let calls = 0;
  const port = {
    observe: async () => {
      calls++;
      await sleep(60);
      throw new Error("late observe failure");
    },
    paidGateBlocked: async () => false,
  };
  const over = { provider: "fireworks", cap_micro_usd: 100, spent_micro_usd: 200 };
  const started = Date.now();
  const verdict = await observeProviderCapAlerts({
    alerts: port, input: over, observeTimeoutMs: 25,
  });
  assert.ok(Date.now() - started < 1_000);
  assert.deepEqual(
    [verdict.ok, verdict.observed, verdict.status, verdict.error],
    [false, false, 503, "money_alert_unavailable"],
  );
  const low = { turns: 5, input_tokens: 100, cached_tokens: 0 };
  const cache = await observeCacheAlerts({
    alerts: port, stats: low, observeTimeoutMs: 25,
  });
  assert.deepEqual(
    [cache.ok, cache.status, cache.error],
    [false, 503, "cache_alert_unavailable"],
  );
  assert.equal(calls, 2);
  await sleep(90);
  // Junk config never observes at all.
  for (const observeTimeoutMs of [0, 2_001, 1.5, "25"]) {
    const bad = await observeProviderCapAlerts({
      alerts: port, input: over, observeTimeoutMs,
    });
    assert.equal(bad.ok, false);
    const badCache = await observeCacheAlerts({
      alerts: port, stats: low, observeTimeoutMs,
    });
    assert.equal(badCache.ok, false);
  }
  assert.equal(calls, 2);
  // Slow observe within the bound still observes.
  const slowPort = {
    observe: async () => { await sleep(5); },
    paidGateBlocked: async () => false,
  };
  const ok = await observeProviderCapAlerts({
    alerts: slowPort, input: over, observeTimeoutMs: 1_000,
  });
  assert.deepEqual([ok.ok, ok.observed], [true, true]);
});

test("D1 alert store observe is bounded at wiring; junk refused", async () => {
  const stmt = {
    bind: () => stmt,
    run: async () => {
      await sleep(60);
      throw new Error("late d1 failure");
    },
    all: async () => ({ results: [] }),
    first: async () => null,
  };
  const db = { prepare: () => stmt };
  const store = createD1AlertStore(
    db as never, () => 1_000, { observeTimeoutMs: 25 },
  );
  const started = Date.now();
  await assert.rejects(
    () => store.observe("pool_status", [{
      kind: "pool_exhausted", severity: "warning",
      source: "pool_status", scope: "pool", payload: {},
    }]),
    /alert_observe_timed_out/,
  );
  assert.ok(Date.now() - started < 1_000);
  await sleep(90);
  for (const observeTimeoutMs of [0, 2_001, 1.5, Number.NaN]) {
    assert.throws(
      () => createD1AlertStore(db as never, () => 1_000, { observeTimeoutMs }),
      /alert_bad_observe_timeout/,
    );
  }
  // Null observe still reconciles nothing and never touches D1.
  await store.observe("pool_status", null);
});
