// PASS 349 selective (nordicnode0012@gmail.com Space59 PASS 349
// tar 8e13583c, alerts af903ead, session e937d053; repo-native,
// not verbatim): alerts-client (over-cap guard) and session
// (auth) RPCs bounded, fail-closed.
import assert from "node:assert/strict";
import test from "node:test";
import {
  createD1RefreshStore,
  createD1UserStore,
  handleDevicePoll,
  handleDeviceStart,
  handleRefresh,
  resolveSessionRpcTimeoutMs,
  signJwt,
  REFRESH_TTL_SECONDS,
  type AuthDeps,
} from "../src/auth/index.ts";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";
import {
  createKvPaidPauseWriter,
  OverCapGuard,
  resolveOverCapRpcTimeoutMs,
} from "../src/over-cap-guard.ts";
import { createWebhookAlertSink } from "../src/alerts.ts";

const SECRET = "test-fixture-secret-not-a-credential";
const NOW = Math.floor(Date.now() / 1000);
const hang = () => new Promise<never>(() => undefined);
const hangLateReject = () =>
  new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error("late")), 30));

function deps(overrides: Partial<AuthDeps> = {}): AuthDeps {
  return {
    githubClientId: "client-id-fixture",
    jwtSecret: SECRET,
    fetchFn: (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/login/device/code")) {
        return Response.json({
          device_code: "device-code-fixture",
          user_code: "ABCD-EFGH",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5,
        });
      }
      if (url.endsWith("/login/oauth/access_token")) {
        return Response.json({ access_token: "token-fixture" });
      }
      return Response.json({
        id: 42, login: "octo", created_at: "2020-01-01T00:00:00Z",
      });
    }) as typeof fetch,
    loadKillSwitch: async () => ({
      ...parseKillSwitchConfig({}),
      signupsEnabled: true,
    }),
    users: {
      findByGithubId: async () => ({ id: "user-1", tier: "free" as const }),
      upsert: async () => ({ id: "user-1", tier: "free" as const }),
    },
    nowSeconds: () => NOW,
    newUserId: () => "user-1",
    rpcTimeoutMs: 5,
    ...overrides,
  };
}

const post = (body: unknown) =>
  new Request("https://busker.test/x", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("hung GitHub fetch and hung kill-switch fail closed", async () => {
  const hungFetch = deps({ fetchFn: hang as never });
  assert.equal((await handleDeviceStart(post({}), hungFetch)).status, 502);
  const hungKill = deps({ loadKillSwitch: hang as never });
  const res = await handleDeviceStart(post({}), hungKill);
  assert.equal(res.status, 503);
  assert.equal(((await res.json()) as { error: string }).error,
    "auth_unavailable");
});

test("hung user store in poll fails closed, no session", async () => {
  const d = deps({
    users: {
      findByGithubId: hang as never,
      upsert: async () => ({ id: "user-1", tier: "free" as const }),
    },
  });
  const res = await handleDevicePoll(post({ device_code: "x" }), d);
  assert.equal(res.status, 503);
});

test("hung refresh store fails closed; late rejection swallowed", async () => {
  const refresh = await signJwt(
    SECRET,
    { sub: "user-1", tier: "free", typ: "refresh", jti: "jti-1" },
    NOW,
    REFRESH_TTL_SECONDS,
  );
  const d = deps({
    refreshStore: {
      record: async () => undefined,
      isActive: hangLateReject as never,
      revoke: async () => undefined,
    },
  });
  const res = await handleRefresh(post({ refresh_token: refresh }), d);
  assert.equal(res.status, 503);
  await new Promise((r) => setTimeout(r, 60));
});

test("junk session bound fails closed without calling deps", async () => {
  let called = false;
  const d = deps({
    rpcTimeoutMs: 999_999,
    fetchFn: (async () => {
      called = true;
      return Response.json({});
    }) as typeof fetch,
  });
  assert.equal((await handleDeviceStart(post({}), d)).status, 503);
  assert.equal(called, false);
  assert.throws(() => resolveSessionRpcTimeoutMs(0),
    /session_bad_rpc_timeout/);
  assert.throws(() => resolveSessionRpcTimeoutMs(2001),
    /session_bad_rpc_timeout/);
  assert.equal(resolveSessionRpcTimeoutMs(undefined), 2000);
});

test("hung D1 user/refresh stores time out; junk wiring refused", async () => {
  const db = {
    prepare: () => ({
      bind: () => ({ run: hang, all: hang, first: hang }),
    }),
  } as never;
  await assert.rejects(
    createD1UserStore(db, { rpcTimeoutMs: 5 }).findByGithubId(42),
    /session_rpc_timed_out/);
  await assert.rejects(
    createD1RefreshStore(db, { rpcTimeoutMs: 5 }).isActive("h", NOW),
    /session_rpc_timed_out/);
  assert.throws(() => createD1UserStore(db, { rpcTimeoutMs: 0 }),
    /session_bad_rpc_timeout/);
});

const event = {
  requestId: "res-1",
  reservedUsdMicros: 100,
  providerReportedUsdMicros: 150,
};

test("hung guard pause/raise latch write_failed, never wedge", async () => {
  const hungPause = new OverCapGuard({
    alerts: {
      observe: async () => undefined,
      paidGateBlocked: async () => false,
      raise: async () => true,
    },
    pause: { pausePaid: hang as never },
    opTimeoutMs: 5,
  });
  const v1 = await hungPause.onProviderOverCap(event);
  assert.equal(v1.pause, "write_failed");
  assert.equal(v1.latched, true);
  assert.equal(hungPause.paidBlocked(), true);

  const hungRaise = new OverCapGuard({
    alerts: {
      observe: async () => undefined,
      paidGateBlocked: async () => false,
      raise: hangLateReject as never,
    },
    pause: { pausePaid: async () => "paused" as const },
    notify: hang as never,
    opTimeoutMs: 5,
  });
  const v2 = await hungRaise.onProviderOverCap(event);
  assert.equal(v2.alert, "write_failed");
  assert.equal(v2.notified, false);
  assert.equal(v2.latched, true);
  await new Promise((r) => setTimeout(r, 60));
});

test("junk guard bound latches without calling deps", async () => {
  let called = false;
  const guard = new OverCapGuard({
    alerts: {
      observe: async () => undefined,
      paidGateBlocked: async () => false,
      raise: async () => {
        called = true;
        return true;
      },
    },
    pause: {
      pausePaid: async () => {
        called = true;
        return "paused" as const;
      },
    },
    opTimeoutMs: -1,
  });
  const v = await guard.onProviderOverCap(event);
  assert.equal(v.pause, "write_failed");
  assert.equal(v.alert, "write_failed");
  assert.equal(v.latched, true);
  assert.equal(called, false);
  assert.throws(() => resolveOverCapRpcTimeoutMs(2001),
    /over_cap_bad_rpc_timeout/);
});

test("hung KV pause get/put time out; junk wiring refused", async () => {
  const kv = { get: hang, put: hang } as never;
  await assert.rejects(
    createKvPaidPauseWriter(kv, { rpcTimeoutMs: 5 })
      .pausePaid("provider_over_cap x"),
    /over_cap_rpc_timed_out/);
  assert.throws(
    () => createKvPaidPauseWriter(kv, { rpcTimeoutMs: 0 }),
    /over_cap_bad_rpc_timeout/);
});

test("webhook sink hung body cancel does not wedge delivery", async () => {
  const sink = createWebhookAlertSink(
    "https://alerts.example.com/hook",
    (async () =>
      new Response(new ReadableStream({
        cancel: () => hang(),
      }), { status: 200 })) as typeof fetch,
    { timeoutMs: 5 },
  );
  assert.ok(sink);
  await sink({
    kind: "provider_cap_exceeded",
    severity: "critical",
    source: "provider_deepseek",
    scope: "deepseek",
    payload: { used_micro_usd: 1, cap_micro_usd: 0 },
  });
});
