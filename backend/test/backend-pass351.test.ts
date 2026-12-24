// PASS 351 selective (nordicnode0012@gmail.com Space59
// PASS 351, byok-quota 0bb5517d, alerts 4e276cc7; repo-native,
// not verbatim): quota RPCs bounded in time/body, alert
// bodies bounded in size, all fail-closed.
import assert from "node:assert/strict";
import test from "node:test";
import {
  AbuseLimiter,
  createAbuseLimiterPort,
  resolveAbuseLimiterRpcTimeoutMs,
} from "../src/abuse-limiter.ts";
import {
  createD1AlertStore,
  createWebhookAlertSink,
  validateExternalAlert,
} from "../src/alerts.ts";
import { GuestQuota } from "../src/guest-quota.ts";

const hang = () => new Promise<never>(() => undefined);
const hangLateReject = () =>
  new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error("late")), 30));

function namespace(fetchFn: (url: string, init?: RequestInit) => Promise<Response>) {
  return {
    idFromName: () => "id",
    get: () => ({ fetch: fetchFn }),
  } as never;
}

test("hung abuse quota RPC fails closed; junk bound never calls", async () => {
  const hung = createAbuseLimiterPort({
    namespace: namespace(hang as never),
    hmacSecret: "fixture-secret",
    rpcTimeoutMs: 5,
  });
  const v = await hung.admit({ subject: "u1", estimatedCostMicros: 1 });
  assert.equal(v.allowed, false);
  assert.equal(await hung.settle({ leaseId: "l1", actualCostMicros: 0 }),
    false);

  let called = false;
  const junk = createAbuseLimiterPort({
    namespace: namespace(async () => {
      called = true;
      return Response.json({ allowed: true, leaseId: "x" });
    }),
    hmacSecret: "fixture-secret",
    rpcTimeoutMs: 999_999,
  });
  assert.equal(
    (await junk.admit({ subject: "u1", estimatedCostMicros: 1 })).allowed,
    false);
  assert.equal(called, false);
  assert.equal(resolveAbuseLimiterRpcTimeoutMs(undefined), 2000);
  assert.equal(resolveAbuseLimiterRpcTimeoutMs(0), null);
  assert.equal(resolveAbuseLimiterRpcTimeoutMs(2001), null);
});

test("oversize abuse quota response body fails closed", async () => {
  const big = createAbuseLimiterPort({
    namespace: namespace(async () =>
      new Response(JSON.stringify({
        allowed: true, leaseId: "x", pad: "y".repeat(8192),
      }), { headers: { "content-type": "application/json" } })),
    hmacSecret: "fixture-secret",
    rpcTimeoutMs: 50,
  });
  assert.equal(
    (await big.admit({ subject: "u1", estimatedCostMicros: 1 })).allowed,
    false);
});

test("abuse DO hung storage and oversize body deny, never admit", async () => {
  const ctx = {
    storage: { get: hangLateReject, put: hang },
  } as never;
  const limiter = new AbuseLimiter(ctx, {}, { rpcTimeoutMs: 5 });
  const res = await limiter.fetch(new Request("https://x/admit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      accountId: "a".repeat(64), deviceId: "b".repeat(64),
      estimatedCostMicros: 1,
    }),
  }));
  assert.equal(res.status, 503);
  await new Promise((r) => setTimeout(r, 60));

  const ctx2 = {
    storage: {
      get: async () => undefined,
      put: async () => undefined,
    },
  } as never;
  const limiter2 = new AbuseLimiter(ctx2, {}, { rpcTimeoutMs: 50 });
  const res2 = await limiter2.fetch(new Request("https://x/admit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pad: "y".repeat(8192) }),
  }));
  assert.equal(res2.status, 503);
});

test("guest quota DO oversize body refuses unavailable", async () => {
  const ctx = {
    storage: {
      get: async () => undefined,
      put: async () => undefined,
    },
  } as never;
  const quota = new GuestQuota(ctx, {});
  const res = await quota.fetch(new Request("https://x/reserve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pad: "y".repeat(8192) }),
  }));
  assert.equal(res.status, 400);
  const body = await res.json() as { reason: string };
  assert.equal(body.reason, "guest_quota_unavailable");
});

const alert = {
  kind: "provider_cap_exceeded",
  severity: "critical" as const,
  source: "provider_deepseek" as const,
  scope: "deepseek",
  payload: { used_micro_usd: 1, cap_micro_usd: 0 },
};

test("alert observe/raise oversize body refuses before any D1 write", async () => {
  let writes = 0;
  const db = {
    prepare: () => ({
      bind: () => ({
        run: async () => { writes += 1; },
        all: async () => ({ results: [] }),
        first: async () => null,
      }),
    }),
  } as never;
  const store = createD1AlertStore(db);
  await assert.rejects(
    store.observe("provider_deepseek",
      Array.from({ length: 65 }, () => alert)),
    /alert_body_too_large/);
  await assert.rejects(
    store.raise({ ...alert, payload: { route: "x".repeat(5000) } }),
    /alert_body_too_large/);
  assert.equal(writes, 0);
});

test("external alert oversize input refused before fetch", async () => {
  assert.equal(validateExternalAlert({
    ...alert, payload: { request_id: "x".repeat(5000) },
  }), null);
  assert.equal(validateExternalAlert({
    ...alert, extra: "y".repeat(5000),
  }), null);
  let fetched = false;
  const sink = createWebhookAlertSink(
    "https://alerts.example.com/hook",
    (async () => {
      fetched = true;
      return new Response(null, { status: 200 });
    }) as typeof fetch,
  );
  assert.ok(sink);
  await assert.rejects(
    sink({ ...alert, payload: { request_id: "x".repeat(5000) } }),
    /alert_sink_refused/);
  assert.equal(fetched, false);
});
