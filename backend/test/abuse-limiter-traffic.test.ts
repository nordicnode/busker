import assert from "node:assert/strict";
import test from "node:test";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";
import { EMPTY_POOL, type DailyPaidPool } from "../src/pool.ts";
import {
  AbuseLimiter,
  createAbuseLimiterPort,
  type AbuseLimiterPort,
} from "../src/abuse-limiter.ts";
import type { SessionClaims } from "../src/auth/index.ts";

// Abuse limiter traffic wiring e2e: real DO class + real port +
// real completions route, fake storage/budget/provider only.

const DAY = new Date().toISOString().slice(0, 10);
const pool = (micros: number): DailyPaidPool => ({
  ...EMPTY_POOL,
  day: DAY,
  poolUsdMicros: micros,
});
const claims = (tier: SessionClaims["tier"]): SessionClaims => {
  const now = Math.floor(Date.now() / 1000);
  return { sub: "user-1", tier, typ: "session", iat: now, exp: now + 900 };
};
const request = (tier = "free", mode = "paid") =>
  new Request("https://busker.example/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(mode === "byok"
      ? {
        session_id: "s1",
        mode,
        tier,
        max_cost_usd_micros: 1000,
        messages: [{ role: "user", content: "hi" }],
      }
      : {
        session_id: "s1",
        mode,
        tier,
        max_cost_usd_micros: mode === "promo" ? 0 : 1000,
        agent: "busker-godot@1",
        input: { type: "user_message", content: "hi" },
      }),
  });

const LIMITS: Record<string, string> = {
  ABUSE_DEVICE_REQ_PER_MIN: "60",
  ABUSE_ACCOUNT_REQ_PER_MIN: "60",
  ABUSE_NETWORK_LAYER_ENABLED: "false",
  ABUSE_DEVICE_CONCURRENCY: "4",
  ABUSE_ACCOUNT_CONCURRENCY: "4",
  ABUSE_ACCOUNT_DAILY_COST_MICROS: "100000",
  ABUSE_COHORT_PROBATIONARY_DAILY_MICROS: "3000000",
  ABUSE_COHORT_ESTABLISHED_DAILY_MICROS: "3000000",
  ABUSE_COHORT_RESTRICTED_DAILY_MICROS: "3000000",
  ABUSE_TIGHTEN_BPS_THROTTLED: "5000",
  ABUSE_TIGHTEN_BPS_DEGRADED: "2500",
  ABUSE_WATCH_BPS: "8000",
  ABUSE_LEASE_TTL_MS: "600000",
};

function fakeNamespace(
  env: Record<string, string | undefined>,
  storage = new Map<string, string>(),
): { namespace: DurableObjectNamespace; storage: Map<string, string> } {
  const ctx = {
    storage: {
      get: async (key: string) => storage.get(key),
      put: async (key: string, value: string) => {
        storage.set(key, value);
      },
    },
  } as unknown as DurableObjectState;
  const durable = new AbuseLimiter(ctx, env);
  const namespace = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: (url: string, init: RequestInit) =>
        durable.fetch(new Request(url, init)),
    }),
  } as unknown as DurableObjectNamespace;
  return { namespace, storage };
}

const portFor = (
  env: Record<string, string | undefined> = LIMITS,
  storage?: Map<string, string>,
) =>
  createAbuseLimiterPort({
    namespace: fakeNamespace(env, storage).namespace,
    hmacSecret: "test-secret",
  });

function deps(over: Partial<RouteDeps> = {}): RouteDeps & {
  reserves: number;
  providerCalls: number;
  settled: [string, number][];
} {
  const state = { reserves: 0, providerCalls: 0, settled: [] as [string, number][] };
  let n = 0;
  return {
    ...state,
    get reserves() { return state.reserves; },
    get providerCalls() { return state.providerCalls; },
    settled: state.settled,
    loadKillSwitch: async () => ({
      paused: false,
      signupsEnabled: false,
      disabledRoutes: new Set<string>(),
    }),
    loadPool: async () => pool(100_000),
    budget: {
      reserve: async (input) => {
        state.reserves += 1;
        return { allowed: true as const, reservationId: input.reservationId };
      },
      settle: async (id, actual) => {
        state.settled.push([id, actual]);
      },
    },
    today: () => DAY,
    newReservationId: () => `r${++n}`,
    authenticate: async () => claims("free"),
    provider: {
      complete: async () => {
        state.providerCalls += 1;
        return {
          text: "ok", model: "mock", provider: "mock",
          costUsdMicros: 500, inputTokens: 10, outputTokens: 5,
          cachedTokens: 0,
        };
      },
    },
    poolEnabled: true,
    abuseLimiter: portFor(),
    ...over,
  } as RouteDeps & typeof state;
}

test("paid completion admitted, lease settles at actual not estimate", async () => {
  // Daily ceiling 1500, estimate 1000, actual 500: two requests
  // fit only if the first lease settled at 500 (500+1000<=1500);
  // a third is over the daily ceiling.
  const env = { ...LIMITS, ABUSE_ACCOUNT_DAILY_COST_MICROS: "1500" };
  const d = deps({ abuseLimiter: portFor(env) });
  assert.equal((await handleCompletions(request(), d)).status, 200);
  assert.equal((await handleCompletions(request(), d)).status, 200);
  const third = await handleCompletions(request(), d);
  assert.equal(third.status, 429);
  const body = await third.json() as { error: string; reason: string };
  assert.equal(body.error, "abuse_rate_limited");
  assert.equal(body.reason, "account_daily_cost");
  assert.equal(d.providerCalls, 2);
  assert.equal(d.reserves, 2);
});

test("velocity denial burns no pool reserve and calls no provider", async () => {
  const env = {
    ...LIMITS,
    ABUSE_DEVICE_REQ_PER_MIN: "1",
    ABUSE_ACCOUNT_REQ_PER_MIN: "1",
  };
  const d = deps({ abuseLimiter: portFor(env) });
  assert.equal((await handleCompletions(request(), d)).status, 200);
  const second = await handleCompletions(request(), d);
  assert.equal(second.status, 429);
  const body = await second.json() as {
    error: string; reason: string; retry_after_seconds: number;
  };
  assert.equal(body.error, "abuse_rate_limited");
  assert.match(body.reason, /velocity/);
  assert.ok(body.retry_after_seconds >= 1);
  assert.equal(d.reserves, 1);
  assert.equal(d.providerCalls, 1);
});

test("concurrency lease held during provider run, freed on settle", async () => {
  const env = {
    ...LIMITS,
    ABUSE_DEVICE_CONCURRENCY: "1",
    ABUSE_ACCOUNT_CONCURRENCY: "1",
  };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const d = deps({
    abuseLimiter: portFor(env),
    provider: {
      complete: async () => {
        await gate;
        return {
          text: "ok", model: "mock", provider: "mock",
          costUsdMicros: 500, inputTokens: 10, outputTokens: 5,
          cachedTokens: 0,
        };
      },
    },
  });
  const first = handleCompletions(request(), d);
  // Let the first request reach the provider.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const second = await handleCompletions(request(), d);
  assert.equal(second.status, 429);
  assert.match(
    ((await second.json()) as { reason: string }).reason,
    /concurrency/,
  );
  release();
  assert.equal((await first).status, 200);
  assert.equal((await handleCompletions(request(), d)).status, 200);
});

test("params unset denies paid fail-closed, BYOK exempt", async () => {
  const d = deps({ abuseLimiter: portFor({}) });
  const res = await handleCompletions(request(), d);
  assert.equal(res.status, 503);
  assert.equal(
    ((await res.json()) as { error: string }).error,
    "abuse_params_unset",
  );
  assert.equal(d.reserves, 0);
  assert.equal(d.providerCalls, 0);
  const byok = deps({
    abuseLimiter: portFor({}),
    authenticate: async () => claims("byok"),
  });
  const byokRes = await handleCompletions(request("free", "byok"), byok);
  assert.equal(byokRes.status, 200);
  assert.equal(
    ((await byokRes.json()) as { status: string }).status,
    "byok_direct",
  );
});

test("absent binding or secret denies, never admits raw identity", async () => {
  for (const abuseLimiter of [
    createAbuseLimiterPort({ hmacSecret: "test-secret" }),
    createAbuseLimiterPort({ namespace: fakeNamespace(LIMITS).namespace }),
    createAbuseLimiterPort({}),
  ]) {
    const d = deps({ abuseLimiter });
    const res = await handleCompletions(request(), d);
    assert.equal(res.status, 503);
    assert.equal(
      ((await res.json()) as { error: string }).error,
      "abuse_unavailable",
    );
    assert.equal(d.providerCalls, 0);
  }
});

test("network layer enabled without a bucket source is params_unset", async () => {
  const env = {
    ...LIMITS,
    ABUSE_NETWORK_LAYER_ENABLED: "true",
    ABUSE_NETWORK_REQ_PER_MIN: "60",
  };
  const d = deps({ abuseLimiter: portFor(env) });
  const res = await handleCompletions(request(), d);
  assert.equal(res.status, 503);
  assert.equal(
    ((await res.json()) as { error: string }).error,
    "abuse_params_unset",
  );
  assert.equal(d.providerCalls, 0);
});

test("pool refusal after abuse admit refunds the lease at $0", async () => {
  const env = { ...LIMITS, ABUSE_ACCOUNT_DAILY_COST_MICROS: "1000" };
  let reserveCalls = 0;
  const d = deps({
    abuseLimiter: portFor(env),
    budget: {
      reserve: async (input) => {
        reserveCalls += 1;
        return reserveCalls === 1
          ? {
              allowed: false as const,
              reason: "paid_pool_exhausted" as const,
              message: "exhausted",
            }
          : { allowed: true as const, reservationId: input.reservationId };
      },
      settle: async () => {},
    },
  });
  assert.equal((await handleCompletions(request(), d)).status, 402);
  // Estimate 1000 against a 1000 ceiling: only admitted if the
  // first lease was refunded.
  assert.equal((await handleCompletions(request(), d)).status, 200);
});

test("abuse denial burns no guest quota", async () => {
  let guestReserves = 0;
  const d = deps({
    abuseLimiter: portFor({}),
    authenticate: async () => claims("guest"),
    guestQuota: {
      reserve: async () => {
        guestReserves += 1;
        return {
          allowed: true as const, replay: false, remaining: 2,
          spend_authorized: false as const, pool_micro_usd: 0 as const,
        };
      },
    },
  });
  const res = await handleCompletions(request("guest"), d);
  assert.equal(res.status, 503);
  assert.equal(guestReserves, 0);
  assert.equal(d.reserves, 0);
});

test("corrupt DO state denies store_unavailable, never resets", async () => {
  const storage = new Map([["abuse-limiter-v1", "{junk"]]);
  const d = deps({ abuseLimiter: portFor(LIMITS, storage) });
  const res = await handleCompletions(request(), d);
  assert.equal(res.status, 503);
  const body = await res.json() as { error: string; reason: string };
  assert.equal(body.error, "abuse_unavailable");
  assert.equal(body.reason, "store_unavailable");
  assert.equal(storage.get("abuse-limiter-v1"), "{junk");
  assert.equal(d.providerCalls, 0);
});

test("state persists across DO instances (restart keeps counters)", async () => {
  const storage = new Map<string, string>();
  const env = {
    ...LIMITS,
    ABUSE_DEVICE_REQ_PER_MIN: "1",
    ABUSE_ACCOUNT_REQ_PER_MIN: "1",
  };
  const first = deps({ abuseLimiter: portFor(env, storage) });
  assert.equal((await handleCompletions(request(), first)).status, 200);
  // Fresh DO over the same storage: velocity bucket survives.
  const second = deps({ abuseLimiter: portFor(env, storage) });
  assert.equal((await handleCompletions(request(), second)).status, 429);
  // Stored state carries hashes only, never the raw subject.
  assert.ok(![...storage.values()].join("").includes("user-1"));
});

test("junk or throwing port decision denies, junk reason not echoed", async () => {
  const junk: AbuseLimiterPort[] = [
    {
      admit: async () =>
        ({ allowed: true, leaseId: "bad lease!" }) as never,
      settle: async () => true,
    },
    {
      admit: async () => {
        throw new Error("boom");
      },
      settle: async () => true,
    },
    {
      admit: async () =>
        ({
          allowed: false,
          reason: "\x1b[31mEVIL",
          retryAfterSeconds: 5,
        }) as never,
      settle: async () => true,
    },
  ];
  for (const abuseLimiter of junk) {
    const d = deps({ abuseLimiter });
    const res = await handleCompletions(request(), d);
    assert.equal(res.status, 503);
    const text = await res.text();
    assert.ok(!text.includes("EVIL"));
    assert.equal(d.providerCalls, 0);
  }
});

test("unauthenticated paid request cannot slip past the limiter", async () => {
  const d = deps({ authenticate: undefined });
  const res = await handleCompletions(request(), d);
  assert.equal(res.status, 503);
  assert.equal(
    ((await res.json()) as { error: string }).error,
    "abuse_unavailable",
  );
  assert.equal(d.providerCalls, 0);
});

test("hung abuse admit times out fail-closed, late lease settled $0", async () => {
  const lateSettles: [string, number][] = [];
  const d = deps({
    admissionRpcTimeoutMs: 50,
    abuseLimiter: {
      admit: async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return { allowed: true as const, leaseId: "late-lease" };
      },
      settle: async ({ leaseId, actualCostMicros }) => {
        lateSettles.push([leaseId, actualCostMicros]);
        return true;
      },
    },
  });
  const res = await handleCompletions(request(), d);
  assert.equal(res.status, 503);
  assert.equal(d.providerCalls, 0);
  assert.equal(d.reserves, 0);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(lateSettles, [["late-lease", 0]]);
});

test("hung abuse settle is bounded, completion still returns", async () => {
  const d = deps({
    postAdmissionRpcTimeoutMs: 50,
    abuseLimiter: {
      admit: async () => ({ allowed: true as const, leaseId: "lease-1" }),
      settle: async () => {
        await new Promise((resolve) => setTimeout(resolve, 500));
        return true;
      },
    },
  });
  const started = Date.now();
  const res = await handleCompletions(request(), d);
  assert.equal(res.status, 200);
  assert.ok(Date.now() - started < 400);
  assert.deepEqual(d.settled.map(([, actual]) => actual), [500]);
});
