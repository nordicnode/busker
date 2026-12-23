// PASS 293 selective hardening (nordicnode0012@gmail.com Space
// 52 files PASS 293 tar a030b982 vs 2268295, config 459ad37e /
// provider 1b81f483 / completions 6015d915; Space publishes no
// read/download actions, so repo-native port, not verbatim):
// runtime daily cap binds the effective pool, session pins are
// owner-bound, whitespace-only provider text never settles.
// PASS255-287 (and PASS290 PR #116) not duplicated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleCompletions, handleUsage } from "../src/routes.ts";
import {
  createMockProvider,
  SessionRoutePins,
  validateProviderResult,
} from "../src/provider.ts";
import { SessionTracker } from "../src/session.ts";

const TODAY = "2026-12-23";
const POOL = {
  day: TODAY,
  poolUsdMicros: 500_000,
  yesterdayRevenueUsdMicros: 600_000,
  creditsAllottedUsdMicros: null,
  fixedInfraUsdMicros: null,
  providers: ["a-direct"],
};

function deps(extra: Record<string, unknown> = {}, calls = {
  reserve: [] as Record<string, unknown>[],
  settle: [] as number[],
}) {
  return {
    loadKillSwitch: async () => ({
      paused: false,
      signupsEnabled: false,
      disabledRoutes: new Set<string>(),
    }),
    loadPool: async () => ({ ...POOL }),
    budget: {
      reserve: async (input: Record<string, unknown>) => {
        calls.reserve.push(input);
        return { allowed: true, reservationId: "res1" };
      },
      settle: async (_id: string, amount: number) => {
        calls.settle.push(amount);
      },
    },
    today: () => TODAY,
    newReservationId: () => "res1",
    poolEnabled: true,
    ...extra,
  };
}

function paidReq(maxCost = 200_000, extra: Record<string, unknown> = {}) {
  return new Request("http://x/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      session_id: "s1",
      mode: "paid",
      max_cost_usd_micros: maxCost,
      messages: [{ role: "user", content: "hi" }],
      ...extra,
    }),
  });
}

test("runtime daily cap binds the pool completions reserve against", async () => {
  // Cap below the pool record: a hold above the cap never
  // reserves, however large today's pool record claims to be.
  const calls = { reserve: [] as Record<string, unknown>[], settle: [] as number[] };
  const res = await handleCompletions(
    paidReq(200_000),
    deps({ dailyCapUsdMicros: 100_000 }, calls) as never,
  );
  assert.equal(res.status, 402);
  assert.equal(
    ((await res.json()) as Record<string, unknown>)
      .daily_paid_pool_usd_micros,
    100_000,
  );
  assert.equal(calls.reserve.length, 0);

  // Inside the cap: reserve sees the capped pool, not the record.
  const calls2 = { reserve: [] as Record<string, unknown>[], settle: [] as number[] };
  const ok = await handleCompletions(
    paidReq(50_000),
    deps({ dailyCapUsdMicros: 100_000 }, calls2) as never,
  );
  assert.equal(ok.status, 501); // admitted, no provider configured
  assert.equal(calls2.reserve[0]?.poolUsdMicros, 100_000);
  assert.deepEqual(calls2.settle, [0]);

  // Cap $0 is a shut gate, not an ignored display value.
  const calls3 = { reserve: [] as Record<string, unknown>[], settle: [] as number[] };
  const shut = await handleCompletions(
    paidReq(1),
    deps({ dailyCapUsdMicros: 0 }, calls3) as never,
  );
  assert.equal(shut.status, 402);
  assert.equal(calls3.reserve.length, 0);
});

test("junk daily cap fails closed, never ignored into a bigger pool", async () => {
  for (const cap of [Number.NaN, -1, 1.5, 1_000_001, "100000", null]) {
    const calls = {
      reserve: [] as Record<string, unknown>[],
      settle: [] as number[],
    };
    const res = await handleCompletions(
      paidReq(50_000),
      deps({ dailyCapUsdMicros: cap }, calls) as never,
    );
    assert.equal(res.status, 503, String(cap));
    assert.equal(calls.reserve.length, 0, String(cap));
  }
  const evil = deps();
  Object.defineProperty(evil, "dailyCapUsdMicros", {
    get() {
      throw new Error("boom");
    },
  });
  assert.equal(
    (await handleCompletions(paidReq(50_000), evil as never)).status,
    503,
  );
});

test("usage reports the capped pool and share", async () => {
  const res = await handleUsage(
    new Request("http://x/v1/usage"),
    deps({
      dailyCapUsdMicros: 100_000,
      loadActiveFreeUsers: async () => 4,
    }) as never,
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.daily_paid_pool_usd_micros, 100_000);
  assert.equal(body.your_share_usd_micros, 25_000);
});

test("session pins are bound to the authenticated owner", async () => {
  const pins = new SessionRoutePins();
  assert.equal(pins.pin("s1", "route-a", "user-1"), "route-a");
  // Same client-chosen session id, another subject: own pin.
  assert.equal(pins.pin("s1", "route-b", "user-2"), "route-b");
  assert.equal(pins.pin("s1", "route-c", "user-1"), "route-a");
  assert.equal(pins.size, 2);
  // Junk owner stores nothing.
  assert.equal(pins.pin("s2", "route-a", "bad owner!"), "route-a");
  assert.equal(pins.size, 2);

  const tracker = new SessionTracker();
  const p1 = tracker.pin({
    session_id: "s1", route: "route-a", now: 1000, owner: "user-1",
  });
  const p2 = tracker.pin({
    session_id: "s1", route: "route-b", now: 1000, owner: "user-2",
  });
  assert.equal(p1.ok && p1.pin.route, "route-a");
  assert.equal(p2.ok && p2.pin.route, "route-b");
  assert.equal(tracker.size, 2);
  // Stats never cross owners.
  assert.equal(tracker.recordUsage("s1", 100, 90, "user-1").ok, true);
  assert.equal(tracker.statsFor("s1", "user-1")?.turns, 1);
  assert.equal(tracker.statsFor("s1", "user-2")?.turns, 0);
  assert.equal(tracker.statsFor("s1"), null);
  assert.equal(
    tracker.pin({
      session_id: "s1", route: "route-a", now: 1000, owner: "bad owner!",
    }).ok,
    false,
  );
});

test("completions: another user cannot pin my session id", async () => {
  const routePins = new SessionRoutePins();
  const sessionTracker = new SessionTracker();
  const seenRoutes: string[] = [];
  const provider = {
    complete: async (request: { route: string; model?: string | null }) => {
      seenRoutes.push(request.route);
      return {
        text: "ok",
        model: request.model ?? "a/b",
        provider: "mock",
        costUsdMicros: 10,
        cachedTokens: 0,
        inputTokens: 2,
        outputTokens: 1,
      };
    },
  };
  const asUser = (sub: string) =>
    deps({
      routePins,
      sessionTracker,
      provider,
      authenticate: async () => ({ sub, tier: "free", typ: "session" }),
    });
  const first = await handleCompletions(
    paidReq(1000, { route: "route-a", model: "a/b" }),
    asUser("user-1") as never,
  );
  assert.equal(first.status, 200);
  // user-2 reuses session_id s1 asking route-b: not forced onto
  // user-1's pinned route-a.
  const second = await handleCompletions(
    paidReq(1000, { route: "route-b", model: "a/b" }),
    asUser("user-2") as never,
  );
  assert.equal(second.status, 200);
  assert.deepEqual(seenRoutes, ["route-a", "route-b"]);
  assert.equal(sessionTracker.size, 2);
});

test("whitespace-only provider text never echoes; junk result settles full reservation (ADR-0009)", async () => {
  const good = {
    text: "ok", model: "a/b", provider: "mock", costUsdMicros: 5,
    cachedTokens: 0, inputTokens: 2, outputTokens: 1,
  };
  assert.ok(validateProviderResult(good));
  for (const text of ["", " ", "  \n\t ", "\r\n"]) {
    assert.equal(validateProviderResult({ ...good, text }), null);
  }
  const calls = { reserve: [] as Record<string, unknown>[], settle: [] as number[] };
  const res = await handleCompletions(
    paidReq(1000, { model: "a/b" }),
    deps({
      provider: {
        complete: async () => ({ ...good, text: "   " }),
      },
    }, calls) as never,
  );
  assert.equal(res.status, 502);
  assert.deepEqual(calls.settle, [1000]);
});

test("mock refuses promo under a paid name and paid at a $0 ceiling", async () => {
  const mock = createMockProvider();
  const base = {
    sessionId: "s1",
    route: "r1",
    messages: [{ role: "user", content: "hi" }],
  };
  await assert.rejects(() =>
    mock.complete({
      ...base, mode: "promo", model: "paid/model", maxCostUsdMicros: 0,
    }),
  );
  await assert.rejects(() =>
    mock.complete({ ...base, mode: "paid", maxCostUsdMicros: 0 }),
  );
  const promo = await mock.complete({
    ...base, mode: "promo", model: "a/b:free", maxCostUsdMicros: 0,
  });
  assert.equal(promo.costUsdMicros, 0);
  const paid = await mock.complete({
    ...base, mode: "paid", maxCostUsdMicros: 100,
  });
  assert.equal(paid.costUsdMicros, 0);
});
