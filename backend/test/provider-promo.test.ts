import assert from "node:assert/strict";
import { test } from "node:test";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";
import { EMPTY_POOL, type DailyPaidPool } from "../src/pool.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";
import {
  createMockProvider,
  parsePromoConfig,
  providerFromEnv,
  SessionRoutePins,
} from "../src/provider.ts";
import { handleRefresh, signJwt, type RefreshStore } from "../src/auth/index.ts";

const TODAY = "2026-12-24";
function deps(poolUsdMicros = 0, overrides: Partial<RouteDeps> = {}) {
  const pool: DailyPaidPool = { ...EMPTY_POOL, day: TODAY, poolUsdMicros };
  const budgetState = new PoolBudget(TODAY, poolUsdMicros);
  const d: RouteDeps & { budgetState: PoolBudget } = {
    loadKillSwitch: async () => parseKillSwitchConfig({}),
    loadPool: async () => pool,
    budget: {
      reserve: async (i) => budgetState.reserve(i),
      settle: async (id, a) => budgetState.settle(id, a),
    },
    today: () => TODAY,
    newReservationId: () => "res-1",
    budgetState,
    ...overrides,
  };
  return d;
}
const req = (body: unknown) =>
  new Request("https://busker.test/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const base = {
  session_id: "s1",
  agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
};

test("promo config: paid/junk entry garbles whole allowlist off", () => {
  // Fail-closed tightening: entries were silently dropped, so
  // operator intent and the live allowlist could disagree.
  const c = parsePromoConfig("a/b:free, paid/model, x/promo-y, ");
  assert.deepEqual(c.models, []);
  assert.match(c.badge, /opt-in/i);
  assert.deepEqual(
    parsePromoConfig("a/b:free, x/promo-y").models,
    ["a/b:free", "x/promo-y"],
  );
  assert.equal(providerFromEnv({}), null);
  assert.ok(providerFromEnv({ BUSKER_MOCK_PROVIDER: "1" }));
});

test("promo needs opt-in + allowlisted model, costs $0, badge shown", async () => {
  const d = deps(0, {
    provider: createMockProvider(),
    promo: parsePromoConfig("a/b:free"),
  });
  let res = await handleCompletions(req({ ...base, mode: "promo" }), d);
  assert.equal(res.status, 403);
  assert.equal(((await res.json()) as Record<string, unknown>).error, "promo_opt_in_required");
  // The promo model is the server's (allowlist head): a client
  // naming any model is refused before promo terms are checked.
  res = await handleCompletions(
    req({ ...base, mode: "promo", promo_opt_in: true, model: "paid/x" }),
    d,
  );
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as Record<string, unknown>).reason, "client_model");
  res = await handleCompletions(
    req({ ...base, mode: "promo", promo_opt_in: true }),
    d,
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.cost_usd_micros, 0);
  assert.match(String(body.badge), /Promo/);
  assert.equal(d.budgetState.spentUsdMicros, 0);
});

test("promo off by default even with mock provider absent", async () => {
  const res = await handleCompletions(
    req({ ...base, mode: "promo", promo_opt_in: true }),
    deps(),
  );
  assert.equal(res.status, 501);
});

test("paid with mock provider settles actual <= reservation, route pinned", async () => {
  const pins = new SessionRoutePins();
  const d = deps(50_000, { provider: createMockProvider(), routePins: pins });
  const paid = { ...base, mode: "paid", max_cost_usd_micros: 10_000, route: "r1" };
  let res = await handleCompletions(req(paid), d);
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as Record<string, unknown>).route, "r1");
  res = await handleCompletions(req({ ...paid, route: "r2" }), d);
  assert.equal(((await res.json()) as Record<string, unknown>).route, "r1"); // pinned
  assert.equal(d.budgetState.reservedUsdMicros, 0);
  assert.equal(d.budgetState.spentUsdMicros, 0); // mock $0
});

// POLICY CHANGE (zero-loss settle): a provider error after dispatch
// may already have been billed, so it settles the FULL reservation
// (was $0); the reservation is still released from "reserved".
test("provider error after dispatch settles the full reservation", async () => {
  const d = deps(50_000, {
    provider: { complete: async () => { throw new Error("down"); } },
  });
  const res = await handleCompletions(
    req({ ...base, mode: "paid", max_cost_usd_micros: 10_000 }),
    d,
  );
  assert.equal(res.status, 502);
  assert.equal(d.budgetState.reservedUsdMicros, 0);
  assert.equal(d.budgetState.spentUsdMicros, 10_000);
});

test("refresh rotation revokes old jti; replay fails", async () => {
  const rows = new Map<string, { exp: number; revoked: boolean }>();
  const store: RefreshStore = {
    record: async (h, _u, exp) => { rows.set(h, { exp, revoked: false }); },
    isActive: async (h, now) => {
      const r = rows.get(h);
      return !!r && !r.revoked && r.exp > now;
    },
    revoke: async (h) => { const r = rows.get(h); if (r) r.revoked = true; },
  };
  let n = 0;
  const now = 1_800_000_000;
  const authDeps = {
    githubClientId: "cid",
    jwtSecret: "test-fixture-secret-not-a-credential",
    fetchFn: fetch,
    loadKillSwitch: async () => ({ paused: false, signupsEnabled: true, disabledRoutes: new Set<string>() }),
    users: { findByGithubId: async () => null, upsert: async () => ({ id: "u1", tier: "free" as const }) },
    nowSeconds: () => now,
    newUserId: () => "u1",
    refreshStore: store,
    newJti: () => `jti-${++n}`,
  };
  // Seed first refresh token via issue path: sign + record hash manually
  const { hashJti } = await import("../src/auth/index.ts");
  await store.record(await hashJti("jti-0"), "u1", now + 1000);
  const first = await signJwt("test-fixture-secret-not-a-credential", { sub: "u1", tier: "free", typ: "refresh", jti: "jti-0" }, now, 1000);
  const post = (t: string) => new Request("https://busker.test/v1/auth/refresh", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ refresh_token: t }),
  });
  const ok = await handleRefresh(post(first), authDeps);
  assert.equal(ok.status, 200);
  const replay = await handleRefresh(post(first), authDeps);
  assert.equal(replay.status, 401);
});
