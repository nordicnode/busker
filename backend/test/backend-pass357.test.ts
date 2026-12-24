// PASS 357 selective (nordicnode0012@gmail.com Space59
// PASS 357, auth c627761f GitHub body bounded, entitlement
// 1937b9af body/auth bounded; repo-native, not verbatim):
// GitHub/entitlement bodies stream under a byte cap instead
// of buffering whole before the size check, and entitlement
// kill/auth/store deps are time-bounded, all fail-closed.
// Coordinate PASS 353 (auth request bodies) / PASS 355
// (crosscheck/revenue-pool): no overlap with either slice.
import assert from "node:assert/strict";
import test from "node:test";
import {
  handleDeviceStart,
  type AuthDeps,
} from "../src/auth/index.ts";
import {
  handleEntitlementStatus,
  handlePlusSignup,
  resolveEntitlementRpcTimeoutMs,
  type EntitlementDeps,
} from "../src/entitlement.ts";
import {
  handleEntitlementGrant,
  type EntitlementGrantDeps,
} from "../src/entitlement-grant.ts";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";

const NOW = 1_800_000_000;
const hang = () => new Promise<never>(() => undefined);
const hangLateReject = () =>
  new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error("late")), 30));

function streamOf(chunks: string[], hangAfter = false): ReadableStream {
  const enc = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i < chunks.length) controller.enqueue(enc.encode(chunks[i++]));
      else if (!hangAfter) controller.close();
      // hangAfter: never enqueue/close again — a hung body.
    },
  });
}

function authDeps(fetchFn: typeof fetch, over: Partial<AuthDeps> = {}): AuthDeps {
  return {
    githubClientId: "client-id-fixture",
    jwtSecret: "test-fixture-secret-not-a-credential",
    fetchFn,
    loadKillSwitch: async () => ({
      ...parseKillSwitchConfig({}),
      signupsEnabled: true,
    }),
    users: {
      findByGithubId: async () => null,
      upsert: async (input: { id: string }) =>
        ({ id: input.id, tier: "free" as const }),
    } as never,
    nowSeconds: () => Math.floor(Date.now() / 1000),
    newUserId: () => "user-1",
    ...over,
  };
}

const deviceStart = () => new Request("https://busker.test/v1/auth/device/start", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: "{}",
});

test("oversize GitHub body streams to github_unavailable, never buffered whole", async () => {
  const big = JSON.stringify({
    device_code: "d", user_code: "ABCD-EFGH",
    verification_uri: "https://github.com/login/device",
    expires_in: 900, interval: 5, pad: "y".repeat(70_000),
  });
  const res = await handleDeviceStart(deviceStart(), authDeps(
    async () => new Response(streamOf([big.slice(0, 40_000), big.slice(40_000)]),
      { headers: { "content-type": "application/json" } })));
  assert.equal(res.status, 502);
  assert.equal(((await res.json()) as { error: string }).error,
    "github_unavailable");
});

test("hung GitHub body fails closed within the session bound", async () => {
  const res = await handleDeviceStart(deviceStart(), authDeps(
    async () => new Response(streamOf(['{"device_code":'], true),
      { headers: { "content-type": "application/json" } }),
    { rpcTimeoutMs: 5 } as Partial<AuthDeps>));
  assert.equal(res.status, 502);
});

function entDeps(over: Partial<EntitlementDeps> = {}): EntitlementDeps {
  return {
    store: { findByUserId: async () => null },
    authenticate: async () => ({ sub: "u1" }),
    loadKillSwitch: async () => ({ paused: false }),
    nowSeconds: () => NOW,
    rpcTimeoutMs: 5,
    ...over,
  };
}
const statusReq = () => new Request("https://x/v1/entitlement/status");

test("entitlement kill/auth/store hangs fail closed 503; junk bound calls nothing", async () => {
  assert.equal((await handleEntitlementStatus(statusReq(),
    entDeps({ loadKillSwitch: hangLateReject as never }))).status, 503);
  assert.equal((await handleEntitlementStatus(statusReq(),
    entDeps({ authenticate: hang as never }))).status, 503);
  assert.equal((await handleEntitlementStatus(statusReq(),
    entDeps({ store: { findByUserId: hangLateReject as never } }))).status,
    503);
  // Junk paused shape never proceeds.
  assert.equal((await handleEntitlementStatus(statusReq(),
    entDeps({ loadKillSwitch: async () => ({ paused: 0 }) as never }))).status,
    503);
  let called = false;
  const junk = await handleEntitlementStatus(statusReq(), entDeps({
    rpcTimeoutMs: 999_999,
    loadKillSwitch: async () => { called = true; return { paused: false }; },
  }));
  assert.equal(junk.status, 503);
  assert.equal(called, false);
  assert.equal(resolveEntitlementRpcTimeoutMs(undefined), 2000);
  assert.equal(resolveEntitlementRpcTimeoutMs(0), null);
  assert.equal(resolveEntitlementRpcTimeoutMs(2001), null);
});

test("plus-signup body is size/time bounded, empty still 501", async () => {
  const signup = (body: BodyInit) => new Request(
    "https://x/v1/entitlement/plus/signup",
    { method: "POST", body, duplex: "half" } as RequestInit);
  const big = await handlePlusSignup(
    signup(JSON.stringify({ plan: "plus", pad: "y".repeat(4096) })),
    entDeps());
  assert.equal(big.status, 413);
  const hung = await handlePlusSignup(
    signup(streamOf(['{"plan":'], true)), entDeps());
  assert.equal(hung.status, 400);
  const empty = await handlePlusSignup(
    new Request("https://x/v1/entitlement/plus/signup", { method: "POST" }),
    entDeps());
  assert.equal(empty.status, 501);
});

function grantDeps(over: Partial<EntitlementGrantDeps> = {}): EntitlementGrantDeps {
  return {
    writer: {
      grant: async () => {
        throw new Error("writer must not be called");
      },
    } as never,
    authenticate: async () => ({ sub: "u1" }),
    loadKillSwitch: async () => ({ paused: false }),
    nowSeconds: () => NOW,
    rpcTimeoutMs: 5,
    ...over,
  };
}
const grantBody = {
  user_id: "u1", source: "operator_comp", grant_ref: "grant-1",
  starts_at: NOW - 10, expires_at: NOW + 86_400,
};
const grantReq = (body: BodyInit) => new Request(
  "https://x/v1/entitlement/grant", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body, duplex: "half",
  } as RequestInit);

test("grant body streams under cap; hung auth/body fail closed, writer uncalled", async () => {
  const big = JSON.stringify({ ...grantBody, pad: "y".repeat(4096) });
  const oversize = await handleEntitlementGrant(
    grantReq(streamOf([big.slice(0, 2000), big.slice(2000)])), grantDeps());
  assert.equal(oversize.status, 413);
  assert.equal(((await oversize.json()) as { error: string }).error,
    "body_too_large");

  const hungAuth = await handleEntitlementGrant(
    grantReq(JSON.stringify(grantBody)),
    grantDeps({ authenticate: hang as never }));
  assert.equal(hungAuth.status, 503);

  const hungBody = await handleEntitlementGrant(
    grantReq(streamOf(['{"user_id":'], true)), grantDeps());
  assert.equal(hungBody.status, 400);

  let called = false;
  const junk = await handleEntitlementGrant(
    grantReq(JSON.stringify(grantBody)), grantDeps({
      rpcTimeoutMs: "5" as never,
      loadKillSwitch: async () => { called = true; return { paused: false }; },
    }));
  assert.equal(junk.status, 503);
  assert.equal(called, false);

  // Normal preview path unchanged: 501, writer never called.
  const ok = await handleEntitlementGrant(
    grantReq(JSON.stringify(grantBody)), grantDeps());
  assert.equal(ok.status, 501);
});
