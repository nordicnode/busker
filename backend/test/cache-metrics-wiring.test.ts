import assert from "node:assert/strict";
import { test } from "node:test";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";
import { EMPTY_POOL, type DailyPaidPool } from "../src/pool.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";
import { handleTransparency } from "../src/transparency.ts";
import {
  createD1UsageLedger,
  validateUsageLedgerEntry,
  type UsageLedgerEntry,
} from "../src/usage-ledger.ts";

const TODAY = "2026-12-24";
const YESTERDAY = "2026-12-23";
let idCounter = 0;

// In-memory D1 stand-in: captures usage_ledger inserts (primary
// key ignore, like SQLite) and answers the transparency
// GROUP BY route aggregate from exactly those rows.
function fakeDb() {
  const rows = new Map<string, unknown[]>();
  let insertAttempts = 0;
  let failInserts = 0;
  const db = {
    rows,
    get insertAttempts() { return insertAttempts; },
    failNextInserts(n: number) { failInserts = n; },
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          return {
            async run() {
              if (sql.includes("INSERT OR IGNORE INTO usage_ledger")) {
                insertAttempts++;
                if (failInserts > 0) {
                  failInserts--;
                  throw new Error("d1 down");
                }
                const id = values[0] as string;
                if (!rows.has(id)) rows.set(id, values);
              }
              return {};
            },
            async all<T>() {
              if (sql.includes("FROM revenue_ledger")) {
                return { results: [] as T[] };
              }
              if (sql.includes("FROM usage_ledger")) {
                const day = values[0] as string;
                const byRoute = new Map<string, Record<string, unknown>>();
                for (const v of rows.values()) {
                  if (String(v[2]).slice(0, 10) !== day) continue;
                  const route = v[3] as string;
                  const agg = byRoute.get(route) ?? {
                    route, requests: 0, input_tokens: 0,
                    cached_tokens: 0, output_tokens: 0, cost: 0,
                  };
                  agg.requests = (agg.requests as number) + 1;
                  agg.input_tokens =
                    (agg.input_tokens as number) + (v[5] as number);
                  agg.cached_tokens =
                    (agg.cached_tokens as number) + (v[6] as number);
                  agg.output_tokens =
                    (agg.output_tokens as number) + (v[7] as number);
                  agg.cost = (agg.cost as number) + (v[8] as number);
                  byRoute.set(route, agg);
                }
                return { results: [...byRoute.values()] as T[] };
              }
              return { results: [] as T[] };
            },
            async first<T>() { return null as T | null; },
          };
        },
        async all<T>() { return { results: [] as T[] }; },
        async first<T>() { return null as T | null; },
        async run() { return {}; },
      };
    },
  };
  return db;
}

function deps(
  db: ReturnType<typeof fakeDb>,
  overrides: Partial<RouteDeps> = {},
) {
  const pool: DailyPaidPool = {
    ...EMPTY_POOL, day: TODAY, poolUsdMicros: 50_000,
  };
  const budgetState = new PoolBudget(TODAY, 50_000);
  const d: RouteDeps & { budgetState: PoolBudget } = {
    loadKillSwitch: async () => parseKillSwitchConfig({}),
    loadPool: async () => pool,
    budget: {
      reserve: async (i) => budgetState.reserve(i),
      settle: async (id, a) => budgetState.settle(id, a),
    },
    today: () => TODAY,
    newReservationId: () => `res-${++idCounter}`,
    authenticate: async () =>
      ({ sub: "user-1", tier: "free", typ: "session" }) as never,
    provider: {
      complete: async () => ({
        text: "done", model: "acme/model-1", provider: "acme",
        costUsdMicros: 290, inputTokens: 1000, cachedTokens: 800,
        outputTokens: 100,
      }),
    },
    usageLedger: createD1UsageLedger(db),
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
const paidBody = {
  session_id: "s1", mode: "paid", max_cost_usd_micros: 10_000,
  route: "deepseek-direct",
  agent: "busker-godot@1", input: { type: "user_message", content: "add a save system" },
};

test("e2e: paid completion -> usage_ledger -> cache_metrics aggregate", async () => {
  const db = fakeDb();
  const d = deps(db);
  const res = await handleCompletions(req(paidBody), d);
  assert.equal(res.status, 200);
  assert.equal(d.budgetState.spentUsdMicros, 290);
  // Exactly one ledger row, keyed on the reservation id, carrying
  // token counts + settled cost and no prompt/session content.
  assert.equal(db.rows.size, 1);
  const row = [...db.rows.values()][0] as unknown[];
  assert.match(String(row[0]), /^res-\d+$/);
  assert.equal(row[1], "user-1");
  assert.equal(row[3], "deepseek-direct");
  assert.equal(row[4], "acme/model-1");
  assert.deepEqual(row.slice(5), [1000, 800, 100, 290]);
  assert.ok(!JSON.stringify(row).includes("save system"));
  assert.ok(!JSON.stringify(row).includes("s1"));

  // The same rows feed transparency the next day: cache hit
  // rate, uncached tokens and spend all aggregate from them.
  // Rows are stamped with the real clock, not TODAY; re-stamp
  // into yesterday to prove the aggregate path deterministically.
  const stamped = [...db.rows.values()][0] as unknown[];
  stamped[2] = `${YESTERDAY}T12:00:00.000Z`;
  const t2 = await handleTransparency({
    loadPool: async () => ({
      ...EMPTY_POOL, day: TODAY, poolUsdMicros: 50_000,
    }),
    db: db as never,
    today: () => TODAY,
  });
  const body = (await t2.json()) as Record<string, unknown>;
  assert.equal(body.inference_spend_usd_micros, 290);
  const metrics = body.cache_metrics as unknown as {
    totals: Record<string, number>;
    belowAlertFloor: boolean;
    routes: Array<Record<string, unknown>>;
  };
  assert.equal(metrics.totals.requests, 1);
  assert.equal(metrics.totals.inputTokens, 1000);
  assert.equal(metrics.totals.cachedTokens, 800);
  assert.equal(metrics.totals.uncachedTokens, 200);
  assert.equal(metrics.totals.cacheHitRateBps, 8000);
  assert.equal(metrics.belowAlertFloor, true); // < 8500 floor
  assert.equal(metrics.routes[0]?.route, "deepseek-direct");
  // Row was re-stamped to yesterday, so today's pool is unspent:
  // remaining is pool - spent TODAY (PR #190 semantics), not
  // pool - yesterday's inference spend.
  assert.equal(body.pool_spent_today_usd_micros, 0);
  assert.equal(body.pool_remaining_usd_micros, 50_000);
});

test("promo $0 and Plus completions record cache usage too", async () => {
  const db = fakeDb();
  const promo = deps(db, {
    promo: { models: ["acme/model-1:free"], badge: "may log/train, opt-in only" },
    provider: {
      complete: async () => ({
        text: "ok", model: "acme/model-1:free", provider: "acme",
        costUsdMicros: 0, inputTokens: 500, cachedTokens: 450,
        outputTokens: 10,
      }),
    },
  });
  const r1 = await handleCompletions(req({
    session_id: "s1", mode: "promo", promo_opt_in: true,
    route: "promo-route",
    agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
  }), promo);
  assert.equal(r1.status, 200);

  const plus = deps(db, {
    authenticate: async () =>
      ({ sub: "user-2", tier: "plus", typ: "session" }) as never,
  });
  const r2 = await handleCompletions(req(paidBody), plus);
  assert.equal(r2.status, 200);

  assert.equal(db.rows.size, 2);
  const costs = [...db.rows.values()].map((r) => r[8]).sort();
  assert.deepEqual(costs, [0, 290]);
  const cached = [...db.rows.values()].map((r) => r[6]).sort(
    (a, b) => (a as number) - (b as number),
  );
  assert.deepEqual(cached, [450, 800]);
});

test("settled provider failure records spend, no invented tokens", async () => {
  const db = fakeDb();
  const d = deps(db, {
    provider: {
      complete: async () => { throw new Error("boom"); },
    },
  });
  const res = await handleCompletions(req(paidBody), d);
  assert.equal(res.status, 502);
  assert.equal(d.budgetState.spentUsdMicros, 10_000);
  assert.equal(db.rows.size, 1);
  const row = [...db.rows.values()][0] as unknown[];
  assert.deepEqual(row.slice(5), [0, 0, 0, 10_000]);
});

test("ledger write failure retries once, never breaks completion", async () => {
  const db = fakeDb();
  db.failNextInserts(1);
  const d = deps(db);
  const res = await handleCompletions(req(paidBody), d);
  assert.equal(res.status, 200);
  assert.equal(db.insertAttempts, 2);
  assert.equal(db.rows.size, 1);

  const db2 = fakeDb();
  db2.failNextInserts(10);
  const d2 = deps(db2);
  const res2 = await handleCompletions(req(paidBody), d2);
  // Completion already settled: still 200, settle counted once.
  assert.equal(res2.status, 200);
  assert.equal(d2.budgetState.spentUsdMicros, 290);
  assert.equal(db2.rows.size, 0);
});

test("junk entries and aggregate-poisoning routes refuse before SQL", async () => {
  const db = fakeDb();
  const ledger = createD1UsageLedger(db);
  const good: UsageLedgerEntry = {
    id: "res-1", userId: "user-1", ts: "2026-12-23T12:00:00.000Z",
    route: "deepseek-direct", model: "acme/model-1",
    inputTokens: 1000, cachedTokens: 800, outputTokens: 100,
    costUsdMicros: 290,
  };
  assert.equal(await ledger.record(good), true);
  // Idempotent replay: same id, no double count.
  assert.equal(await ledger.record(good), true);
  assert.equal(db.rows.size, 1);
  for (const bad of [
    { ...good, id: "res-2", cachedTokens: 1001 },
    { ...good, id: "res-3", route: "Has Space" },
    { ...good, id: "res-4", route: "UPPER" },
    { ...good, id: "res-5", costUsdMicros: -1 },
    { ...good, id: "res-6", inputTokens: 1.5 },
    { ...good, id: "res-7", ts: "yesterday" },
    { ...good, id: "bad id" },
    null, "x",
  ]) {
    assert.equal(
      await ledger.record(bad as never), false, JSON.stringify(bad),
    );
    assert.equal(validateUsageLedgerEntry(bad), null);
  }
  assert.equal(db.rows.size, 1);
});
