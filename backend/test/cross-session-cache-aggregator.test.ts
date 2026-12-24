// Cross-session cache aggregator wiring e2e: live sessions on
// one pinned route sum into the aggregate proof that resolves
// that route's cache alert (docs/CACHING.md: alert when a
// route's sustained hit rate drops below 85%). Before this,
// recordCacheTurn observed per-session only and no aggregate
// existed, so a raised cache alert could never resolve except
// by ack, however healthy the route became.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AlertStore,
  alertsFromCacheStats,
  createD1AlertStore,
  observeCacheAlerts,
} from "../src/alerts.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";
import { EMPTY_POOL, type DailyPaidPool } from "../src/pool.ts";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";
import { SessionTracker } from "../src/session.ts";

const TODAY = "2026-12-24";
let idCounter = 0;

test("aggregateStats sums live sessions on the route, any owner", () => {
  const t = new SessionTracker();
  const pin = (id: string, route: string, owner: string, ttl = 60_000) =>
    t.pin({ session_id: id, route, now: 1000, ttl_ms: ttl, owner });
  assert.equal(pin("s1", "route-a", "user-1").ok, true);
  assert.equal(pin("s2", "route-a", "user-2").ok, true);
  assert.equal(pin("s3", "route-b", "user-1").ok, true);
  assert.equal(pin("s4", "route-a", "user-3", 500).ok, true); // expires 1500
  for (let turn = 1; turn <= 6; turn++) {
    t.recordTurn({
      session_id: "s1", turn, input_tokens: 100, cached_tokens: 0,
      owner: "user-1",
    });
    t.recordTurn({
      session_id: "s2", turn, input_tokens: 100, cached_tokens: 100,
      owner: "user-2",
    });
  }
  t.recordTurn({
    session_id: "s3", turn: 1, input_tokens: 999, cached_tokens: 999,
    owner: "user-1",
  });
  t.recordTurn({
    session_id: "s4", turn: 1, input_tokens: 999, cached_tokens: 0,
    owner: "user-3",
  });
  const agg = t.aggregateStats("route-a", 2000);
  assert.deepEqual(agg, {
    sessions: 2, // s4 expired and purged, s3 is another route
    route: "route-a",
    turns: 12,
    input_tokens: 1200,
    cached_tokens: 600,
    window_input_tokens: 400, // turns 5-6 of s1+s2
    window_cached_tokens: 200,
    hit_rate_bps: 5000,
    compaction_turns: 0,
    // Unlabelled turns bucket under epoch 0, split by label.
    epoch_stats: [{
      compaction_epoch: 0, sessions: 2, turns: 12,
      input_tokens: 1200, cached_tokens: 600, hit_rate_bps: 5000,
    }],
  });
  assert.equal(t.size, 3); // expired lease purged by the aggregate
  assert.equal(t.aggregateStats("route-a", Number.NaN), null);
  assert.equal(t.aggregateStats("bad route", 2000), null);
  assert.equal(t.aggregateStats("route-none", 2000)?.sessions, 0);
});

test("observer: aggregate resolves only its own route's alert", async () => {
  const store = new AlertStore();
  const port = {
    observe: async (source: never, alerts: never, scope?: string) =>
      store.observe(source, alerts, scope),
    paidGateBlocked: async () => store.paidGateBlocked(),
  };
  const low = { turns: 5, input_tokens: 100, cached_tokens: 0 };
  await observeCacheAlerts({ alerts: port, stats: low, route: "route-a" });
  await observeCacheAlerts({ alerts: port, stats: low, route: "route-b" });
  // Both standing: raising route-b must not reconcile route-a away.
  assert.deepEqual(
    store.list().map((a) => a.scope).sort(),
    ["route-a", "route-b"],
  );
  const healthy = { turns: 5, input_tokens: 100, cached_tokens: 100 };
  // Per-session healthy still never resolves.
  const noop = await observeCacheAlerts({
    alerts: port, stats: healthy, route: "route-a",
  });
  assert.equal(noop.observed, false);
  assert.equal(store.list().length, 2);
  // Aggregate proof for route-a resolves route-a only.
  const agg = await observeCacheAlerts({
    alerts: port, stats: healthy, aggregate: true, route: "route-a",
  });
  assert.equal(agg.observed, true);
  assert.deepEqual(store.list().map((a) => a.scope), ["route-b"]);
  // Junk route = malformed, do-not-reconcile.
  const bad = await observeCacheAlerts({
    alerts: port, stats: healthy, aggregate: true, route: "bad route",
  });
  assert.deepEqual([bad.ok, bad.status], [false, 503]);
  assert.equal(store.list().length, 1);
});

test("D1 store: scope-exact reconcile leaves other routes standing", async () => {
  const rows = new Map<string, { source: string; scope: string; resolved: boolean }>();
  const db = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          return {
            async run() {
              if (sql.includes("INSERT INTO alert_state")) {
                rows.set(values[0] as string, {
                  source: values[1] as string,
                  scope: values[3] as string,
                  resolved: false,
                });
              } else if (sql.includes("UPDATE alert_state")) {
                const row = rows.get(values[1] as string);
                if (row) row.resolved = true;
              }
              return {};
            },
            async all<T>() {
              const [source, scope] = values as [string, string?];
              const results = [...rows.entries()]
                .filter(([, r]) => r.source === source && !r.resolved &&
                  (scope === undefined || r.scope === scope))
                .map(([alert_key]) => ({ alert_key }));
              return { results: results as T[] };
            },
            async first<T>() { return null as T | null; },
          };
        },
      };
    },
  };
  const store = createD1AlertStore(db as never, () => 1000);
  const low = { turns: 5, input_tokens: 100, cached_tokens: 0 };
  await store.observe("cache", alertsFromCacheStats(low, "route-a"), "route-a");
  await store.observe("cache", alertsFromCacheStats(low, "route-b"), "route-b");
  await store.observe("cache", [], "route-a");
  const active = [...rows.values()].filter((r) => !r.resolved);
  assert.deepEqual(active.map((r) => r.scope), ["route-b"]);
});

// --- completions e2e -------------------------------------------------

function harness(tokens: { input: number; cached: number }) {
  const pool: DailyPaidPool = {
    ...EMPTY_POOL, day: TODAY, poolUsdMicros: 50_000,
  };
  const budgetState = new PoolBudget(TODAY, 50_000);
  const store = new AlertStore();
  const sessionTracker = new SessionTracker();
  const deps: RouteDeps = {
    loadKillSwitch: async () => parseKillSwitchConfig({}),
    loadPool: async () => pool,
    budget: {
      reserve: async (i) => budgetState.reserve(i),
      settle: async (id, a) => budgetState.settle(id, a),
    },
    today: () => TODAY,
    newReservationId: () => `res-${++idCounter}`,
    authenticate: async (request: Request) => ({
      sub: request.headers.get("x-user") ?? "user-1",
      tier: "free", typ: "session",
    }) as never,
    provider: {
      complete: async () => ({
        text: "done", model: "acme/model-1", provider: "acme",
        costUsdMicros: 100, inputTokens: tokens.input,
        cachedTokens: tokens.cached, outputTokens: 10,
      }),
    },
    alerts: {
      observe: async (source, alerts, scope) =>
        store.observe(source, alerts, scope),
      paidGateBlocked: async () => store.paidGateBlocked(),
    },
    sessionTracker,
  };
  const run = async (session: string, route: string, user: string) => {
    const res = await handleCompletions(new Request(
      "https://busker.test/v1/agent/completions",
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-user": user },
        body: JSON.stringify({
          session_id: session, mode: "paid",
          max_cost_usd_micros: 10_000, route,
          agent: "busker-godot@1",
          input: { type: "user_message", content: "add a save system" },
        }),
      },
    ), deps);
    assert.equal(res.status, 200);
  };
  return { store, sessionTracker, run, tokens };
}

test("e2e: low session raises, cross-session aggregate resolves its route only", async () => {
  const h = harness({ input: 100, cached: 0 });
  // Another route goes low first and must stay standing throughout.
  for (let i = 0; i < 5; i++) await h.run("low-b", "route-b", "user-9");
  // Route-a: one low session, 5 turns at 0% cached.
  for (let i = 0; i < 5; i++) await h.run("low-a", "route-a", "user-1");
  assert.deepEqual(
    h.store.list().map((a) => a.scope).sort(),
    ["route-a", "route-b"],
  );
  // A healthy session on route-a (different owner): aggregate
  // cumulative recovers by turn 4 but the turns 5-20 window is
  // still the low session's, so the alert must stay.
  h.tokens.input = 1000;
  h.tokens.cached = 1000;
  for (let i = 0; i < 4; i++) await h.run("good-a", "route-a", "user-2");
  assert.deepEqual(
    h.store.list().map((a) => a.scope).sort(),
    ["route-a", "route-b"],
  );
  // Turn 5: aggregate cumulative 5000/5500 and window 5000/5100
  // both clear 85% — aggregate proof resolves route-a only.
  await h.run("good-a", "route-a", "user-2");
  assert.deepEqual(h.store.list().map((a) => a.scope), ["route-b"]);
  const agg = h.sessionTracker.aggregateStats("route-a", Date.now());
  assert.equal(agg?.sessions, 2);
  assert.equal(agg?.turns, 10);
});

test("e2e: ineligible aggregate (<5 turns) never resolves a standing alert", async () => {
  const h = harness({ input: 1000, cached: 1000 });
  // Standing alert for route-c (e.g. raised before an isolate
  // restart emptied the tracker).
  h.store.observe(
    "cache",
    alertsFromCacheStats(
      { turns: 5, input_tokens: 100, cached_tokens: 0 }, "route-c",
    ),
    "route-c",
  );
  assert.equal(h.store.list().length, 1);
  // One healthy turn: aggregate has 1 turn, proves nothing.
  await h.run("fresh-c", "route-c", "user-1");
  assert.deepEqual(h.store.list().map((a) => a.scope), ["route-c"]);
});
