// ADR-0004 amendment (2026-12-23): BYOK costs Busker $0, so the
// operator pause must not lock BYOK-tier users out of sign-in,
// /v1/usage or their byok_direct answers. The pause still stops
// every pool/provider path for every tier, and banned stays blocked.
// Real auth (signed JWTs + device flow against a mock GitHub), no
// network, no keys.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  authenticate,
  handleDevicePoll,
  handleDeviceStart,
  handleRefresh,
  signJwt,
  REFRESH_TTL_SECONDS,
  SESSION_TTL_SECONDS,
  type AuthDeps,
  type StoredUser,
  type Tier,
} from "../src/auth/index.ts";
import type { KillSwitchConfig } from "../src/kill-switch.ts";
import type { DailyPaidPool } from "../src/pool.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";
import {
  handleCompletions,
  handleUsage,
  type RouteDeps,
} from "../src/routes.ts";

const SECRET = "test-fixture-secret-not-a-credential";
const NOW = Math.floor(Date.now() / 1000);
const TODAY = new Date(NOW * 1000).toISOString().slice(0, 10);
const OLD_ACCOUNT = "2019-12-31T00:00:00Z";

type Json = Record<string, unknown>;

const PAUSED = async (): Promise<KillSwitchConfig> => ({
  paused: true,
  signupsEnabled: true,
  disabledRoutes: new Set<string>(),
});

function memoryUsers(seed: Map<number, StoredUser> = new Map()) {
  const calls = { upsert: 0 };
  return {
    seed,
    calls,
    async findByGithubId(githubId: number) {
      return seed.get(githubId) ?? null;
    },
    async upsert(input: { id: string; githubId: number }) {
      calls.upsert++;
      const existing = seed.get(input.githubId);
      const user = existing ?? { id: input.id, tier: "free" as Tier };
      seed.set(input.githubId, user);
      return user;
    },
  };
}

function mockGithub(): typeof fetch {
  return async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "https://github.com/login/device/code") {
      return Response.json({
        device_code: "device-code-fixture",
        user_code: "ABCD-EFGH",
        verification_uri: "https://github.com/login/device",
        expires_in: 900,
        interval: 5,
      });
    }
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: "github-token-fixture" });
    }
    if (url === "https://api.github.com/user") {
      return Response.json({ id: 42, login: "octo", created_at: OLD_ACCOUNT });
    }
    return new Response("not found", { status: 404 });
  };
}

function authDeps(overrides: Partial<AuthDeps> = {}): AuthDeps {
  return {
    githubClientId: "client-id-fixture",
    jwtSecret: SECRET,
    fetchFn: mockGithub(),
    loadKillSwitch: PAUSED,
    users: memoryUsers(),
    nowSeconds: () => NOW,
    newUserId: () => "user-new",
    ...overrides,
  };
}

function routeHarness(a: AuthDeps) {
  const pool: DailyPaidPool = {
    day: TODAY,
    poolUsdMicros: 1_000_000,
    yesterdayRevenueUsdMicros: 1_000_000,
    creditsAllottedUsdMicros: 0,
    fixedInfraUsdMicros: 0,
    providers: ["mock"],
  } as DailyPaidPool;
  const budgetState = new PoolBudget(TODAY, pool.poolUsdMicros);
  const calls = { poolLoads: 0, reserve: 0, settle: 0, provider: 0, guest: 0 };
  const d: RouteDeps = {
    loadKillSwitch: a.loadKillSwitch,
    loadPool: async () => { calls.poolLoads++; return pool; },
    budget: {
      reserve: async (input) => { calls.reserve++; return budgetState.reserve(input); },
      settle: async (id, actual) => { calls.settle++; budgetState.settle(id, actual); },
    },
    today: () => TODAY,
    newReservationId: () => "res-1",
    authenticate: (request) => authenticate(request, a),
    poolEnabled: true,
    provider: {
      complete: async () => {
        calls.provider++;
        return {
          text: "ok", model: "m1", provider: "mock",
          inputTokens: 1, outputTokens: 1, cachedTokens: 0, costUsdMicros: 5,
        };
      },
    } as never,
    promo: { models: ["promo-model"] } as never,
    guestQuota: {
      reserve: async () => { calls.guest++; return { allowed: true, remaining: 1 }; },
    } as never,
    loadActiveFreeUsers: async () => 4,
  };
  const untouched = () =>
    calls.reserve + calls.settle + calls.provider + calls.guest === 0 &&
    budgetState.reservedUsdMicros === 0 &&
    budgetState.spentUsdMicros === 0;
  return { d, calls, budgetState, untouched };
}

async function session(tier: Tier, sub = "u-1"): Promise<string> {
  return signJwt(SECRET, { sub, tier, typ: "session" }, NOW - 5, SESSION_TTL_SECONDS);
}

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`https://busker.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

const base = {
  session_id: "s1",
  max_cost_usd_micros: 10_000,
  agent: "busker-godot@1", input: { type: "user_message", content: "fix the bug" },
};

test("paused + BYOK: device-flow sign-in issues a BYOK session", async () => {
  const users = memoryUsers(new Map([[42, { id: "u-byok", tier: "byok" as Tier }]]));
  const a = authDeps({ users });
  assert.equal((await handleDeviceStart(post("/v1/auth/device/start", {}), a)).status, 200);
  const res = await handleDevicePoll(
    post("/v1/auth/device/poll", { device_code: "device-code-fixture" }), a,
  );
  assert.equal(res.status, 200);
  const body = await res.json() as Json;
  assert.equal(body.tier, "byok");
  assert.equal(body.user_id, "u-byok");
  assert.ok(typeof body.session_token === "string");
});

test("paused + BYOK: refresh rotates a BYOK refresh token", async () => {
  const refresh = await signJwt(
    SECRET, { sub: "u-byok", tier: "byok", typ: "refresh", jti: "j1" },
    NOW - 5, REFRESH_TTL_SECONDS,
  );
  const res = await handleRefresh(
    post("/v1/auth/refresh", { refresh_token: refresh }), authDeps(),
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json() as Json).tier, "byok");
});

test("paused + BYOK: /v1/usage answers, with no pool share", async () => {
  const { d } = routeHarness(authDeps());
  const headers = { authorization: `Bearer ${await session("byok")}` };
  const res = await handleUsage(new Request("https://busker.test/v1/usage", { headers }), d);
  assert.equal(res.status, 200);
  const body = await res.json() as Json;
  assert.equal(body.tier, "byok");
  assert.equal(body.byok_direct, true);
  assert.equal(body.your_share_usd_micros, null);
});

test("paused + BYOK: mode byok gets byok_direct 200, nothing spent", async () => {
  const { d, untouched } = routeHarness(authDeps());
  const headers = { authorization: `Bearer ${await session("byok")}` };
  const res = await handleCompletions(
    post("/v1/agent/completions", { ...base, mode: "byok" }, headers), d,
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json() as Json).status, "byok_direct");
  assert.ok(untouched());
});

test("paused + BYOK requesting paid: 409 byok_direct, no pool access at all", async () => {
  for (const bodyTier of [undefined, "free", "guest"]) {
    const { d, calls, untouched } = routeHarness(authDeps());
    const headers = { authorization: `Bearer ${await session("byok")}` };
    const res = await handleCompletions(
      post(
        "/v1/agent/completions",
        { ...base, mode: "paid", ...(bodyTier ? { tier: bodyTier } : {}) },
        headers,
      ),
      d,
    );
    assert.equal(res.status, 409);
    const body = await res.json() as Json;
    assert.equal(body.error, "byok_direct");
    assert.deepEqual(body.fallback, ["byok"]);
    assert.equal(calls.poolLoads, 0);
    assert.ok(untouched());
  }
});

test("paused + BYOK: promo is not BYOK-direct and stays paused", async () => {
  const { d, untouched } = routeHarness(authDeps());
  const headers = { authorization: `Bearer ${await session("byok")}` };
  const res = await handleCompletions(
    post(
      "/v1/agent/completions",
      { ...base, mode: "promo", max_cost_usd_micros: 0, promo_opt_in: true },
      headers,
    ),
    d,
  );
  assert.equal(res.status, 503);
  assert.ok(untouched());
});

test("paused + Free/Guest/Plus paid: still refused, nothing reserved", async () => {
  for (const tier of ["free", "guest", "plus"] as const) {
    const { d, calls, untouched } = routeHarness(authDeps());
    const headers = { authorization: `Bearer ${await session(tier)}` };
    for (const mode of ["paid", "promo", "byok"]) {
      const res = await handleCompletions(
        post("/v1/agent/completions", { ...base, mode, tier }, headers), d,
      );
      assert.equal(res.status, 503, `${tier}/${mode}`);
      assert.equal((await res.json() as Json).error, "kill_switch_paused");
    }
    const usage = await handleUsage(
      new Request("https://busker.test/v1/usage", { headers }), d,
    );
    assert.equal(usage.status, 503, `${tier} usage`);
    assert.equal(calls.poolLoads, 0);
    assert.ok(untouched());
  }
});

test("paused + non-BYOK sign-in: no session, no signup, no upsert", async () => {
  for (const seed of [
    new Map<number, StoredUser>(),
    new Map([[42, { id: "u-free", tier: "free" as Tier }]]),
    new Map([[42, { id: "u-plus", tier: "plus" as Tier }]]),
    new Map([[42, { id: "u-guest", tier: "guest" as Tier }]]),
  ]) {
    const users = memoryUsers(seed);
    const res = await handleDevicePoll(
      post("/v1/auth/device/poll", { device_code: "device-code-fixture" }),
      authDeps({ users }),
    );
    assert.equal(res.status, 503);
    assert.equal((await res.json() as Json).error, "kill_switch_paused");
    assert.equal(users.calls.upsert, 0);
  }
  for (const tier of ["free", "guest", "plus"] as const) {
    const refresh = await signJwt(
      SECRET, { sub: "u-x", tier, typ: "refresh", jti: "j2" },
      NOW - 5, REFRESH_TTL_SECONDS,
    );
    const res = await handleRefresh(
      post("/v1/auth/refresh", { refresh_token: refresh }), authDeps(),
    );
    assert.equal(res.status, 503, tier);
  }
});

test("paused: banned stays blocked, invalid/missing tokens get the pause", async () => {
  const users = memoryUsers(new Map([[42, { id: "u-ban", tier: "banned" as Tier }]]));
  const poll = await handleDevicePoll(
    post("/v1/auth/device/poll", { device_code: "device-code-fixture" }),
    authDeps({ users }),
  );
  assert.equal(poll.status, 403);
  assert.equal((await poll.json() as Json).error, "account_banned");

  const banned = await authenticate(
    new Request("https://busker.test/v1/usage", {
      headers: { authorization: `Bearer ${await session("banned")}` },
    }),
    authDeps(),
  );
  assert.ok(banned instanceof Response);
  assert.ok(banned.status >= 400);

  for (const headers of [{}, { authorization: "Bearer not.a.jwt" }] as Record<string, string>[]) {
    const res = await authenticate(
      new Request("https://busker.test/v1/usage", { headers }), authDeps(),
    );
    assert.ok(res instanceof Response);
    assert.equal(res.status, 503);
    assert.equal((await res.json() as Json).error, "kill_switch_paused");
  }
});

test("paused: a throwing kill-switch dep is not a pause and exempts nobody", async () => {
  const a = authDeps({
    loadKillSwitch: async () => { throw new Error("kv down"); },
  });
  const res = await authenticate(
    new Request("https://busker.test/v1/usage", {
      headers: { authorization: `Bearer ${await session("byok")}` },
    }),
    a,
  );
  assert.ok(res instanceof Response);
  assert.equal(res.status, 503);
  assert.equal((await res.json() as Json).error, "auth_unavailable");
});
