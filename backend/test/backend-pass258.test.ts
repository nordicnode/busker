import assert from "node:assert/strict";
import { test } from "node:test";
import {
  authenticate,
  handleDevicePoll,
  handleDeviceStart,
  handleRefresh,
  signJwt,
  verifyJwt,
  type AuthDeps,
  type StoredUser,
  type Tier,
} from "../src/auth/index.ts";
import { parseKillSwitchConfig, type KillSwitchConfig } from "../src/kill-switch.ts";

// PASS258 selective auth hardening. Mock GitHub only; fixture secret.
const SECRET = "test-fixture-secret-not-a-credential";
const NOW = Math.floor(Date.parse("2026-12-24T00:00:00Z") / 1000);
const OLD_ACCOUNT = "2020-01-01T00:00:00Z";

function b64url(text: string): string {
  return Buffer.from(text).toString("base64url");
}

async function signRaw(header: unknown, payload: unknown): Promise<string> {
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(input));
  return `${input}.${Buffer.from(sig).toString("base64url")}`;
}

function memoryUsers(seed = new Map<number, StoredUser>()) {
  return {
    async findByGithubId(id: number) {
      return seed.get(id) ?? null;
    },
    async upsert(input: { id: string; githubId: number }) {
      const user = seed.get(input.githubId) ?? { id: input.id, tier: "free" as Tier };
      seed.set(input.githubId, user);
      return user;
    },
  };
}

function githubFetch(overrides: {
  startBody?: unknown;
  startStatus?: number;
  pollBody?: unknown;
  pollStatus?: number;
  userBody?: unknown;
  userStatus?: number;
} = {}): typeof fetch {
  return async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/login/device/code")) {
      return Response.json(
        overrides.startBody ?? {
          device_code: "device-code-fixture",
          user_code: "ABCD-EFGH",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5,
        },
        { status: overrides.startStatus ?? 200 },
      );
    }
    if (url.endsWith("/login/oauth/access_token")) {
      return Response.json(
        overrides.pollBody ?? { access_token: "github-token-fixture" },
        { status: overrides.pollStatus ?? 200 },
      );
    }
    if (url.endsWith("/user")) {
      return Response.json(
        overrides.userBody ?? { id: 42, login: "octo", created_at: OLD_ACCOUNT },
        { status: overrides.userStatus ?? 200 },
      );
    }
    return new Response("not found", { status: 404 });
  };
}

function deps(overrides: Partial<AuthDeps> = {}): AuthDeps {
  return {
    githubClientId: "client-id-fixture",
    jwtSecret: SECRET,
    fetchFn: githubFetch(),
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

function post(body: unknown): Request {
  return new Request("https://busker.test/v1/auth/device/poll", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("JWT rejects junk header, extra claims, fractional/unbounded times, junk jti", async () => {
  const good = { sub: "user-1", tier: "free", typ: "session", iat: NOW, exp: NOW + 900 };
  assert.ok(await verifyJwt(SECRET, await signRaw({ alg: "HS256", typ: "JWT" }, good), NOW, "session"));
  for (const [header, payload] of [
    [{ alg: "none", typ: "JWT" }, good],
    [{ alg: "HS256", typ: "JWT", kid: "x" }, good],
    [{ alg: "HS256", typ: "JWT" }, { ...good, admin: true }],
    [{ alg: "HS256", typ: "JWT" }, { ...good, iat: NOW + 0.5 }],
    [{ alg: "HS256", typ: "JWT" }, { ...good, exp: NOW + 400 * 86_400 }],
    [{ alg: "HS256", typ: "JWT" }, { ...good, sub: "user 1" }],
    [{ alg: "HS256", typ: "JWT" }, { ...good, jti: 42 }],
  ] as const) {
    assert.equal(
      await verifyJwt(SECRET, await signRaw(header, payload), NOW, "session"),
      null,
    );
  }
  const token = await signJwt(SECRET, { sub: "user-1", tier: "free", typ: "session" }, NOW, 900);
  assert.equal(await verifyJwt(SECRET, `${token}x`.repeat(200), NOW, "session"), null);
  assert.equal(await verifyJwt(SECRET, token, Number.NaN, "session"), null);
});

test("device start pins verification URI and bounds codes/timers", async () => {
  const req = () => post({});
  assert.equal((await handleDeviceStart(req(), deps())).status, 200);
  for (const startBody of [
    { device_code: "d", user_code: "U", verification_uri: "https://github.example/login/device" },
    { device_code: "d", user_code: "U", verification_uri: "https://github.com/login/device", expires_in: -1 },
    { device_code: "d", user_code: "U", verification_uri: "https://github.com/login/device", interval: 9999 },
    { device_code: "d d", user_code: "U", verification_uri: "https://github.com/login/device" },
  ]) {
    const res = await handleDeviceStart(req(), deps({ fetchFn: githubFetch({ startBody }) }));
    assert.equal(res.status, 502);
  }
  const down = await handleDeviceStart(
    req(),
    deps({ fetchFn: githubFetch({ startStatus: 500 }) }),
  );
  assert.equal(down.status, 502);
});

test("device poll: exact body, error allowlist, GitHub shape/status checks", async () => {
  assert.equal(
    (await handleDevicePoll(post({ device_code: "d", tier: "plus" }), deps())).status,
    400,
  );
  const junkError = await handleDevicePoll(
    post({ device_code: "d" }),
    deps({ fetchFn: githubFetch({ pollBody: { error: "<script>marker</script>" } }) }),
  );
  assert.equal(junkError.status, 502);
  assert.ok(!(await junkError.text()).includes("marker"));
  const denied = await handleDevicePoll(
    post({ device_code: "d" }),
    deps({ fetchFn: githubFetch({ pollBody: { error: "access_denied" } }) }),
  );
  assert.equal(denied.status, 400);
  for (const userBody of [
    { id: 4.2, login: "octo", created_at: OLD_ACCOUNT },
    { id: -1, login: "octo", created_at: OLD_ACCOUNT },
    { id: 42, login: "-bad-", created_at: OLD_ACCOUNT },
    { id: 42, login: "octo", created_at: "x".repeat(100) },
  ]) {
    const res = await handleDevicePoll(
      post({ device_code: "d" }),
      deps({ fetchFn: githubFetch({ userBody }) }),
    );
    assert.equal(res.status, 502);
  }
  const userDown = await handleDevicePoll(
    post({ device_code: "d" }),
    deps({ fetchFn: githubFetch({ userStatus: 401 }) }),
  );
  assert.equal(userDown.status, 502);
});

test("store/kill-switch failures and corrupt tier fail closed 503", async () => {
  const throwingUsers = {
    async findByGithubId(): Promise<StoredUser | null> {
      throw new Error("db down");
    },
    async upsert(): Promise<StoredUser> {
      throw new Error("db down");
    },
  };
  assert.equal(
    (await handleDevicePoll(post({ device_code: "d" }), deps({ users: throwingUsers }))).status,
    503,
  );
  assert.equal(
    (
      await handleDeviceStart(
        post({}),
        deps({
          loadKillSwitch: async () => {
            throw new Error("kv down");
          },
        }),
      )
    ).status,
    503,
  );
  const corrupt = memoryUsers(
    new Map([[42, { id: "user-1", tier: "admin" as Tier }]]),
  );
  assert.equal(
    (await handleDevicePoll(post({ device_code: "d" }), deps({ users: corrupt }))).status,
    503,
  );
});

test("refresh/authenticate reject junk shapes; weak secret unconfigured", async () => {
  const refresh = await signJwt(
    SECRET,
    { sub: "user-1", tier: "free", typ: "refresh", jti: "jti-1" },
    NOW,
    3600,
  );
  assert.equal(
    (await handleRefresh(post({ refresh_token: refresh, extra: 1 }), deps())).status,
    400,
  );
  assert.equal((await handleRefresh(post({ refresh_token: refresh }), deps())).status, 200);

  const session = await signJwt(
    SECRET,
    { sub: "user-1", tier: "free", typ: "session" },
    NOW,
    900,
  );
  const spaced = new Request("https://busker.test/v1/usage", {
    headers: { authorization: `Bearer ${session} extra` },
  });
  const result = await authenticate(spaced, deps());
  assert.ok(result instanceof Response && result.status === 401);

  assert.equal(
    (await handleDeviceStart(post({}), deps({ jwtSecret: "short" }))).status,
    503,
  );
  assert.equal(
    (await handleDeviceStart(post({}), deps({ githubClientId: "  " }))).status,
    503,
  );
});
