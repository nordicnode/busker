import assert from "node:assert/strict";
import { test } from "node:test";
import {
  authenticate,
  githubAccountAgeDays,
  handleDevicePoll,
  handleDeviceStart,
  handleRefresh,
  isAccountOldEnough,
  signJwt,
  verifyJwt,
  SESSION_TTL_SECONDS,
  type AuthDeps,
  type StoredUser,
  type Tier,
} from "../src/auth/index.ts";
import { parseKillSwitchConfig, type KillSwitchConfig } from "../src/kill-switch.ts";
import { EMPTY_POOL } from "../src/pool.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";
import { handleCompletions, handleUsage, type RouteDeps } from "../src/routes.ts";

// Mock GitHub only: no real signup, keys, or network. The secret below
// is a test fixture, not a credential.
const SECRET = "test-fixture-secret-not-a-credential";
// Real now: routes refuse future-dated claims (PASS 281), so a
// fixed future fixture clock no longer admits spend.
const NOW = Math.floor(Date.now() / 1000);
const OLD_ACCOUNT = "2020-01-01T00:00:00Z";

interface Json {
  error?: string;
  status?: string;
  interval?: number;
  device_code?: string;
  user_code?: string;
  session_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user_id?: string;
  tier?: string | null;
  min_account_age_days?: number;
}

function memoryUsers(seed: Map<number, StoredUser> = new Map()) {
  return {
    seed,
    async findByGithubId(githubId: number) {
      return seed.get(githubId) ?? null;
    },
    async upsert(input: { id: string; githubId: number }) {
      const existing = seed.get(input.githubId);
      const user = existing ?? { id: input.id, tier: "free" as Tier };
      seed.set(input.githubId, user);
      return user;
    },
  };
}

function mockGithub(options: {
  pollBody?: Record<string, unknown>;
  userBody?: Record<string, unknown>;
} = {}): typeof fetch {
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
      return Response.json(
        options.pollBody ?? { access_token: "github-token-fixture" },
      );
    }
    if (url === "https://api.github.com/user") {
      return Response.json(
        options.userBody ?? { id: 42, login: "octo", created_at: OLD_ACCOUNT },
      );
    }
    return new Response("not found", { status: 404 });
  };
}

function deps(overrides: Partial<AuthDeps> = {}): AuthDeps {
  return {
    githubClientId: "client-id-fixture",
    jwtSecret: SECRET,
    fetchFn: mockGithub(),
    loadKillSwitch: async (): Promise<KillSwitchConfig> => ({
      ...parseKillSwitchConfig({}),
      signupsEnabled: true,
    }),
    users: memoryUsers(),
    nowSeconds: () => NOW,
    newUserId: () => "user-1",
    ...overrides,
  };
}

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`https://busker.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

test("JWT round-trip carries tier claim and 15-minute expiry", async () => {
  const token = await signJwt(
    SECRET,
    { sub: "user-1", tier: "plus", typ: "session" },
    NOW,
    SESSION_TTL_SECONDS,
  );
  const claims = await verifyJwt(SECRET, token, NOW, "session");
  assert.equal(claims?.sub, "user-1");
  assert.equal(claims?.tier, "plus");
  assert.equal(claims?.exp, NOW + 900);
});

test("JWT rejects tamper, wrong secret, expiry, and wrong type", async () => {
  const token = await signJwt(
    SECRET,
    { sub: "user-1", tier: "free", typ: "session" },
    NOW,
    SESSION_TTL_SECONDS,
  );
  const [header, , signature] = token.split(".");
  const forgedPayload = Buffer.from(
    JSON.stringify({ sub: "user-1", tier: "plus", typ: "session", iat: NOW, exp: NOW + 900 }),
  ).toString("base64url");
  assert.equal(
    await verifyJwt(SECRET, `${header}.${forgedPayload}.${signature}`, NOW, "session"),
    null,
  );
  assert.equal(await verifyJwt("other-secret", token, NOW, "session"), null);
  assert.equal(await verifyJwt(SECRET, token, NOW + 901, "session"), null);
  assert.equal(await verifyJwt(SECRET, token, NOW, "refresh"), null);
  assert.equal(await verifyJwt(SECRET, "not-a-jwt", NOW, "session"), null);
});

test("account-age gate: 29 days rejected, 30 days accepted", () => {
  const day = 86_400;
  const created29 = new Date((NOW - 29 * day) * 1000).toISOString();
  const created30 = new Date((NOW - 30 * day) * 1000).toISOString();
  assert.equal(githubAccountAgeDays(created29, NOW), 29);
  assert.equal(isAccountOldEnough(created29, NOW), false);
  assert.equal(isAccountOldEnough(created30, NOW), true);
  assert.equal(isAccountOldEnough("not-a-date", NOW), false);
});

test("device start returns user code from GitHub", async () => {
  const res = await handleDeviceStart(post("/v1/auth/device/start", {}), deps());
  assert.equal(res.status, 200);
  const body = (await res.json()) as Json;
  assert.equal(body.user_code, "ABCD-EFGH");
  assert.equal(body.device_code, "device-code-fixture");
});

test("device poll pending and slow_down are 202, denied is 400", async () => {
  for (const [error, status] of [
    ["authorization_pending", 202],
    ["slow_down", 202],
    ["access_denied", 400],
    ["expired_token", 400],
  ] as const) {
    const res = await handleDevicePoll(
      post("/v1/auth/device/poll", { device_code: "device-code-fixture" }),
      deps({ fetchFn: mockGithub({ pollBody: { error, interval: 10 } }) }),
    );
    assert.equal(res.status, status, error);
  }
});

test("device poll success issues verifiable session + refresh, no GitHub token leaked", async () => {
  const res = await handleDevicePoll(
    post("/v1/auth/device/poll", { device_code: "device-code-fixture" }),
    deps(),
  );
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(!text.includes("github-token-fixture"));
  const body = JSON.parse(text) as Json;
  assert.equal(body.tier, "free");
  assert.equal(body.expires_in, 900);
  const claims = await verifyJwt(SECRET, body.session_token as string, NOW, "session");
  assert.equal(claims?.sub, "user-1");
  assert.equal(claims?.tier, "free");

  const refreshed = await handleRefresh(
    post("/v1/auth/refresh", { refresh_token: body.refresh_token }),
    deps(),
  );
  assert.equal(refreshed.status, 200);
  const refreshedBody = (await refreshed.json()) as Json;
  assert.ok(refreshedBody.session_token);
  // A session token is not a refresh token.
  const badRefresh = await handleRefresh(
    post("/v1/auth/refresh", { refresh_token: body.session_token }),
    deps(),
  );
  assert.equal(badRefresh.status, 401);
});

test("young GitHub account is rejected and no user is created", async () => {
  const users = memoryUsers();
  const young = new Date((NOW - 10 * 86_400) * 1000).toISOString();
  const res = await handleDevicePoll(
    post("/v1/auth/device/poll", { device_code: "device-code-fixture" }),
    deps({
      users,
      fetchFn: mockGithub({
        userBody: { id: 7, login: "newbie", created_at: young },
      }),
    }),
  );
  assert.equal(res.status, 403);
  const body = (await res.json()) as Json;
  assert.equal(body.error, "account_too_new");
  assert.equal(body.min_account_age_days, 30);
  assert.equal(users.seed.size, 0);
});

test("signups disabled blocks new users, existing users still log in", async () => {
  const signupsOff = async (): Promise<KillSwitchConfig> => ({
    paused: false,
    signupsEnabled: false,
    disabledRoutes: new Set<string>(),
  });
  const blocked = await handleDevicePoll(
    post("/v1/auth/device/poll", { device_code: "device-code-fixture" }),
    deps({ loadKillSwitch: signupsOff }),
  );
  assert.equal(blocked.status, 403);
  assert.equal(((await blocked.json()) as Json).error, "signups_disabled");

  const existing = memoryUsers(new Map([[42, { id: "user-9", tier: "plus" }]]));
  const allowed = await handleDevicePoll(
    post("/v1/auth/device/poll", { device_code: "device-code-fixture" }),
    deps({ loadKillSwitch: signupsOff, users: existing }),
  );
  assert.equal(allowed.status, 200);
  const body = (await allowed.json()) as Json;
  assert.equal(body.user_id, "user-9");
  assert.equal(body.tier, "plus");
});

test("banned user never gets a session", async () => {
  const banned = memoryUsers(new Map([[42, { id: "user-2", tier: "banned" }]]));
  const res = await handleDevicePoll(
    post("/v1/auth/device/poll", { device_code: "device-code-fixture" }),
    deps({ users: banned }),
  );
  assert.equal(res.status, 403);
  assert.equal(((await res.json()) as Json).error, "account_banned");
});

test("kill-switch paused stops non-BYOK poll/refresh and middleware", async () => {
  const paused = async (): Promise<KillSwitchConfig> => ({
    paused: true,
    signupsEnabled: true,
    disabledRoutes: new Set<string>(),
  });
  const d = deps({ loadKillSwitch: paused });
  // ADR-0004 amendment (2026-12-23): starting the device flow costs
  // nothing and the tier is unknown until poll, so start is allowed;
  // poll issues no session to a new or non-BYOK user while paused.
  assert.equal((await handleDeviceStart(post("/v1/auth/device/start", {}), d)).status, 200);
  assert.equal(
    (await handleDevicePoll(post("/v1/auth/device/poll", { device_code: "x" }), d)).status,
    503,
  );
  assert.equal(
    (await handleRefresh(post("/v1/auth/refresh", { refresh_token: "x" }), d)).status,
    503,
  );
  const auth = await authenticate(
    new Request("https://busker.test/v1/usage"),
    d,
  );
  assert.ok(auth instanceof Response);
  assert.equal(auth.status, 503);
});

test("missing client id or secret fails closed, never invents a session", async () => {
  for (const overrides of [{ githubClientId: undefined }, { jwtSecret: undefined }]) {
    const res = await handleDeviceStart(
      post("/v1/auth/device/start", {}),
      deps(overrides),
    );
    assert.equal(res.status, 503);
    assert.equal(((await res.json()) as Json).error, "auth_not_configured");
  }
});

function routeDeps(authDeps: AuthDeps): RouteDeps {
  const pool = { ...EMPTY_POOL, day: "2026-12-24" };
  const budgetState = new PoolBudget(pool.day, pool.poolUsdMicros);
  return {
    loadKillSwitch: authDeps.loadKillSwitch,
    loadPool: async () => pool,
    budget: {
      reserve: async (input) => budgetState.reserve(input),
      settle: async (id, actual) => budgetState.settle(id, actual),
    },
    today: () => pool.day,
    newReservationId: () => "res-1",
    authenticate: (request) => authenticate(request, authDeps),
  };
}

test("middleware: completions and usage require a session JWT", async () => {
  const d = routeDeps(deps());
  const paid = {
    session_id: "s1",
    mode: "paid",
    tier: "free",
    max_cost_usd_micros: 10_000,
    agent: "busker-godot@1", input: { type: "user_message", content: "fix the bug" },
  };
  const unauth = await handleCompletions(
    post("/v1/agent/completions", paid),
    d,
  );
  assert.equal(unauth.status, 401);
  const unauthUsage = await handleUsage(
    new Request("https://busker.test/v1/usage"),
    d,
  );
  assert.equal(unauthUsage.status, 401);

  const token = await signJwt(
    SECRET,
    { sub: "user-1", tier: "free", typ: "session" },
    NOW,
    SESSION_TTL_SECONDS,
  );
  const headers = { authorization: `Bearer ${token}` };
  // Pool is $0, so an authenticated paid request gets the pool
  // fallback (402), proving auth passed and zero-loss still holds.
  const authed = await handleCompletions(
    post("/v1/agent/completions", paid, headers),
    d,
  );
  assert.equal(authed.status, 402);
  const usage = await handleUsage(
    new Request("https://busker.test/v1/usage", { headers }),
    d,
  );
  assert.equal(usage.status, 200);
  const usageBody = (await usage.json()) as Json;
  assert.equal(usageBody.user_id, "user-1");
  assert.equal(usageBody.tier, "free");
});

test("JWT tier overrides client-claimed tier; plus never draws the pool", async () => {
  const d = routeDeps(deps());
  const plusToken = await signJwt(
    SECRET,
    { sub: "user-3", tier: "plus", typ: "session" },
    NOW,
    SESSION_TTL_SECONDS,
  );
  const res = await handleCompletions(
    post(
      "/v1/agent/completions",
      {
        session_id: "s1",
        mode: "paid",
        tier: "free",
        max_cost_usd_micros: 10_000,
        agent: "busker-godot@1", input: { type: "user_message", content: "fix the bug" },
      },
      { authorization: `Bearer ${plusToken}` },
    ),
    d,
  );
  // Pool is $0; a free claim would 402. Plus bypasses the pool and
  // hits provider_not_configured instead, spending nothing.
  assert.equal(res.status, 501);
  assert.equal(((await res.json()) as Json).tier, "plus");
});
