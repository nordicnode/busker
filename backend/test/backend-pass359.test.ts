// PASS 359 selective (nordicnode0012@gmail.com auth
// da976c00 body bounded, operator f48530a3 body/auth
// bounded; repo-native, not verbatim): operator/waitlist
// bodies stream under their caps, kill/auth/view/writer
// deps race lower-only bounds, junk timeout config fails
// closed before any dep is called. Coordinate PASS 355
// (crosscheck/revenue-pool) and PASS 357 (GitHub body,
// entitlement): no overlap. Zero-loss unchanged: writer
// hard-disabled, waitlist collects nothing, pool $0.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  handlePrepaidTopup,
  resolveOperatorRpcTimeoutMs,
  OPERATOR_RPC_TIMEOUT_MS,
} from "../src/prepaid-topup.ts";
import {
  handleWaitlistJoin,
  resolveWaitlistRpcTimeoutMs,
  WAITLIST_RPC_TIMEOUT_MS,
} from "../src/waitlist-join.ts";
import { authenticate, signJwt } from "../src/auth/index.ts";

const NOW_MS = 1_700_000_000_000;
const hang = () => new Promise<never>(() => undefined);

function topupBody() {
  return {
    topup_id: "topup-1", kind: "topup",
    amount_usd_micros: 500_000, evidence_ref: "receipt-1",
    writer_id: "op-1", created_at_ms: NOW_MS,
  };
}
function operatorDeps(over: Record<string, unknown> = {}) {
  return {
    writer: {
      record: async () => {
        throw new Error("writer must stay disabled");
      },
    },
    authenticate: async () => ({ sub: "op-1" }),
    loadKillSwitch: async () => ({ paused: false }),
    nowMs: () => NOW_MS,
    rpcTimeoutMs: 20,
    ...over,
  } as never;
}
const postTopup = (body: unknown) =>
  new Request("https://x/v1/prepaid/topup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const postWaitlist = (body: unknown) =>
  new Request("https://x/v1/waitlist/join", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("pass359 resolvers: lower-only, junk fails closed", () => {
  assert.equal(resolveOperatorRpcTimeoutMs(undefined),
    OPERATOR_RPC_TIMEOUT_MS);
  assert.equal(resolveOperatorRpcTimeoutMs(5), 5);
  for (const junk of [0, -1, 2_001, 1.5, "20", null, NaN]) {
    assert.equal(resolveOperatorRpcTimeoutMs(junk), null);
    assert.equal(resolveWaitlistRpcTimeoutMs(junk), null);
  }
  assert.equal(resolveWaitlistRpcTimeoutMs(undefined),
    WAITLIST_RPC_TIMEOUT_MS);
});

test("pass359 operator: hung kill/auth fail closed, junk config no dep", async () => {
  const hungKill = await handlePrepaidTopup(postTopup(topupBody()),
    operatorDeps({ loadKillSwitch: hang }));
  assert.equal(hungKill.status, 503);
  const hungAuth = await handlePrepaidTopup(postTopup(topupBody()),
    operatorDeps({ authenticate: hang }));
  assert.equal(hungAuth.status, 503);
  assert.equal((await hungAuth.json() as { error: string }).error,
    "operator_unavailable");
  let called = false;
  const junk = await handlePrepaidTopup(postTopup(topupBody()),
    operatorDeps({
      rpcTimeoutMs: 999_999,
      loadKillSwitch: async () => { called = true; return { paused: false }; },
    }));
  assert.equal(junk.status, 503);
  assert.equal(called, false);
  // Garbled kill value (no explicit paused:false) pauses.
  const garbled = await handlePrepaidTopup(postTopup(topupBody()),
    operatorDeps({ loadKillSwitch: async () => ({}) }));
  assert.equal(garbled.status, 503);
  // Valid preview still inert 501, writer never called.
  const ok = await handlePrepaidTopup(postTopup(topupBody()),
    operatorDeps());
  assert.equal(ok.status, 501);
  assert.equal((await ok.json() as { recorded: boolean }).recorded, false);
});

test("pass359 operator/waitlist: oversize stream refused, hung view paused", async () => {
  const big = "x".repeat(4_096);
  assert.equal((await handlePrepaidTopup(postTopup(big),
    operatorDeps())).status, 413);
  const waitDeps = (over: Record<string, unknown> = {}) => ({
    loadView: async () => ({ state: "waitlist", signups_available: false }),
    rpcTimeoutMs: 20,
    ...over,
  } as never);
  assert.equal((await handleWaitlistJoin(postWaitlist(big),
    waitDeps())).status, 413);
  const hung = await handleWaitlistJoin(
    postWaitlist({ consent: true, github_age_days: 90 }),
    waitDeps({ loadView: hang }));
  assert.equal(hung.status, 503);
  let called = false;
  const junk = await handleWaitlistJoin(
    postWaitlist({ consent: true, github_age_days: 90 }),
    waitDeps({
      rpcTimeoutMs: "20",
      loadView: async () => {
        called = true;
        return { state: "waitlist", signups_available: false };
      },
    }));
  assert.equal(junk.status, 503);
  assert.equal(called, false);
  const ok = await handleWaitlistJoin(
    postWaitlist({ consent: true, github_age_days: 90 }), waitDeps());
  assert.equal(ok.status, 202);
});

test("pass359 auth: junk rpc config never verifies a session", async () => {
  const secret = "s".repeat(32);
  const token = await signJwt(secret,
    { sub: "user-1", tier: "free", typ: "session" }, 1_700_000_000, 900);
  const deps = (rpcTimeoutMs: unknown) => ({
    githubClientId: "cid",
    jwtSecret: secret,
    fetchFn: async () => { throw new Error("no fetch"); },
    loadKillSwitch: async () => ({
      paused: false, signupsEnabled: true,
      disabledRoutes: [], disabledModels: [],
    }),
    users: {
      findByGithubId: async () => null,
      upsert: async () => ({ id: "user-1", tier: "free" }),
    },
    nowSeconds: () => 1_700_000_100,
    newUserId: () => "user-1",
    rpcTimeoutMs,
  } as never);
  const req = () => new Request("https://x/v1/usage", {
    headers: { authorization: `Bearer ${token}` },
  });
  const good = await authenticate(req(), deps(2_000));
  assert.ok(!(good instanceof Response));
  const junk = await authenticate(req(), deps(999_999));
  assert.ok(junk instanceof Response);
  assert.equal((junk as Response).status, 503);
});
