import assert from "node:assert/strict";
import { test } from "node:test";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";
import { EMPTY_POOL, type DailyPaidPool } from "../src/pool.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";
import { handleTransparency } from "../src/transparency.ts";
import { createD1UsageLedger } from "../src/usage-ledger.ts";
import {
  buildReserveEvent,
  buildSettleEvent,
  createD1LedgerEvents,
  validateLedgerEvent,
} from "../src/ledger.ts";

const TODAY = "2026-12-24";
const YESTERDAY = "2026-12-23";
let idCounter = 0;

const EVENT_COLUMNS = [
  "event_id", "request_id", "scope", "kind", "funding",
  "amount_usd_micros", "ceiling_usd_micros", "actual_usd_micros",
  "day", "provider_request_id", "model", "reason", "ts",
];

// In-memory D1 stand-in for both ledgers: primary-key ignore on
// insert (like SQLite), usage aggregate + ledger_events reads for
// transparency. failEventInserts simulates a D1 outage on the
// audit table only.
function fakeDb() {
  const usageRows = new Map<string, unknown[]>();
  const eventRows = new Map<string, unknown[]>();
  let eventInsertAttempts = 0;
  let failEventInserts = 0;
  const db = {
    usageRows,
    eventRows,
    get eventInsertAttempts() { return eventInsertAttempts; },
    failNextEventInserts(n: number) { failEventInserts = n; },
    events(): Record<string, unknown>[] {
      return [...eventRows.values()].map((v) =>
        Object.fromEntries(EVENT_COLUMNS.map((c, i) => [c, v[i]])));
    },
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          return {
            async run() {
              if (sql.includes("INSERT OR IGNORE INTO usage_ledger")) {
                const id = values[0] as string;
                if (!usageRows.has(id)) usageRows.set(id, values);
              }
              if (sql.includes("INSERT OR IGNORE INTO ledger_events")) {
                eventInsertAttempts++;
                if (failEventInserts > 0) {
                  failEventInserts--;
                  throw new Error("d1 down");
                }
                const id = values[0] as string;
                if (!eventRows.has(id)) eventRows.set(id, values);
              }
              return {};
            },
            async all<T>() {
              if (sql.includes("FROM ledger_events")) {
                const day = values[0] as string;
                return {
                  results: db.events().filter((e) =>
                    e.day === day &&
                    (!sql.includes("scope = 'global'") ||
                      e.scope === "global")) as T[],
                };
              }
              if (sql.includes("FROM usage_ledger") &&
                  sql.includes("GROUP BY route")) {
                const day = values[0] as string;
                const byRoute = new Map<string, Record<string, unknown>>();
                for (const v of usageRows.values()) {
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
      // Declared server model, as the real adapter exposes it.
      model: "acme/model-1",
      complete: async () => ({
        text: "done", model: "acme/model-1", provider: "acme",
        costUsdMicros: 290, inputTokens: 1000, cachedTokens: 800,
        outputTokens: 100,
      }),
    },
    usageLedger: createD1UsageLedger(db as never),
    ledgerEvents: createD1LedgerEvents(db as never),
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
  agent: "busker-godot@1",
  input: { type: "user_message", content: "add a save system" },
};

async function transparencyYesterday(db: ReturnType<typeof fakeDb>) {
  // Events/usage are stamped with the real clock + pool day;
  // re-stamp into yesterday so transparency reconciles them.
  for (const v of db.usageRows.values()) {
    v[2] = `${YESTERDAY}T12:00:00.000Z`;
  }
  for (const v of db.eventRows.values()) v[8] = YESTERDAY;
  const res = await handleTransparency({
    loadPool: async () => ({
      ...EMPTY_POOL, day: TODAY, poolUsdMicros: 50_000,
    }),
    db: db as never,
    today: () => TODAY,
  });
  return (await res.json()) as Record<string, unknown>;
}

test("e2e: paid completion -> reserve/settle events -> reconciliation matched", async () => {
  const db = fakeDb();
  const d = deps(db);
  const res = await handleCompletions(req(paidBody), d);
  assert.equal(res.status, 200);
  assert.equal(d.budgetState.spentUsdMicros, 290);

  const events = db.events();
  assert.equal(events.length, 2);
  const reserve = events.find((e) => e.kind === "reserve");
  const settle = events.find((e) => e.kind === "settle");
  assert.ok(reserve && settle);
  assert.equal(reserve.scope, "global");
  assert.equal(reserve.funding, "paid");
  assert.equal(reserve.amount_usd_micros, 10_000);
  assert.equal(reserve.ceiling_usd_micros, 10_000);
  assert.equal(reserve.actual_usd_micros, null);
  assert.equal(reserve.day, TODAY);
  assert.equal(reserve.model, "acme/model-1");
  assert.equal(settle.request_id, reserve.request_id);
  assert.equal(settle.amount_usd_micros, 290 - 10_000);
  assert.equal(settle.actual_usd_micros, 290);
  assert.equal(settle.reason, "cost_source:provider_reported");
  // Ids/amounts/model only: no prompt, session, or user id.
  const raw = JSON.stringify(events);
  assert.ok(!raw.includes("save system"));
  assert.ok(!raw.includes("user-1"));
  assert.ok(!raw.includes('"s1"'));

  const body = await transparencyYesterday(db);
  assert.deepEqual(body.cost_ledger_reconciliation, {
    day: YESTERDAY,
    matched: true,
    usage_spend_usd_micros: 290,
    ledger_paid_settled_usd_micros: 290,
    ledger_estimated_usd_micros: 0,
    ledger_estimated_settles: 0,
    delta_usd_micros: 0,
    discrepancy_count: 0,
    discrepancy_kinds: [],
  });
});

test("e2e: provider failure settles ceiling, estimated split labelled", async () => {
  const db = fakeDb();
  const d = deps(db, {
    provider: { complete: async () => { throw new Error("boom"); } },
  });
  const res = await handleCompletions(req(paidBody), d);
  assert.equal(res.status, 502);
  assert.equal(d.budgetState.spentUsdMicros, 10_000);
  const settle = db.events().find((e) => e.kind === "settle");
  assert.equal(settle?.actual_usd_micros, 10_000);
  assert.equal(settle?.reason, "cost_source:reserved_unknown");

  const body = await transparencyYesterday(db);
  const recon = body.cost_ledger_reconciliation as Record<string, unknown>;
  assert.equal(recon.matched, true);
  assert.equal(recon.ledger_paid_settled_usd_micros, 10_000);
  assert.equal(recon.ledger_estimated_usd_micros, 10_000);
  assert.equal(recon.ledger_estimated_settles, 1);
});

test("e2e: no provider settles $0 not_dispatched, books still match", async () => {
  const db = fakeDb();
  const d = deps(db, { provider: null });
  const res = await handleCompletions(req(paidBody), d);
  assert.equal(res.status, 501);
  assert.equal(d.budgetState.spentUsdMicros, 0);
  const settle = db.events().find((e) => e.kind === "settle");
  assert.equal(settle?.actual_usd_micros, 0);
  assert.equal(settle?.reason, "cost_source:not_dispatched");
  assert.equal(db.usageRows.size, 0);

  const body = await transparencyYesterday(db);
  const recon = body.cost_ledger_reconciliation as Record<string, unknown>;
  assert.equal(recon.matched, true);
  assert.equal(recon.ledger_paid_settled_usd_micros, 0);
});

test("e2e: promo and Plus events keep reconciliation matched", async () => {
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
    agent: "busker-godot@1",
    input: { type: "user_message", content: "hi" },
  }), promo);
  assert.equal(r1.status, 200);

  const plus = deps(db, {
    authenticate: async () =>
      ({ sub: "user-2", tier: "plus", typ: "session" }) as never,
  });
  const r2 = await handleCompletions(req(paidBody), plus);
  assert.equal(r2.status, 200);

  const events = db.events();
  assert.equal(events.length, 4);
  assert.equal(events.filter((e) => e.funding === "promo").length, 2);
  assert.equal(events.filter((e) => e.funding === "paid").length, 2);

  const body = await transparencyYesterday(db);
  const recon = body.cost_ledger_reconciliation as Record<string, unknown>;
  assert.equal(recon.matched, true);
  assert.equal(recon.usage_spend_usd_micros, 290);
  assert.equal(recon.ledger_paid_settled_usd_micros, 290);
});

test("audit write failure retries once, never breaks completion or settle", async () => {
  const db = fakeDb();
  db.failNextEventInserts(1);
  const d = deps(db);
  const res = await handleCompletions(req(paidBody), d);
  assert.equal(res.status, 200);
  assert.equal(db.eventRows.size, 2);
  assert.equal(db.eventInsertAttempts, 3); // reserve retry + settle

  const db2 = fakeDb();
  db2.failNextEventInserts(10);
  const d2 = deps(db2);
  const res2 = await handleCompletions(req(paidBody), d2);
  // Completion already settled: still 200, settle counted once,
  // and the missing audit rows surface as a reconciliation
  // disagreement rather than a fabricated match.
  assert.equal(res2.status, 200);
  assert.equal(d2.budgetState.spentUsdMicros, 290);
  assert.equal(db2.eventRows.size, 0);
  const body = await transparencyYesterday(db2);
  const recon = body.cost_ledger_reconciliation as Record<string, unknown>;
  assert.equal(recon.matched, false);
  assert.equal(recon.delta_usd_micros, 290);
});

test("writer: idempotent replay, junk refused before SQL, model slash ok", async () => {
  const db = fakeDb();
  const writer = createD1LedgerEvents(db as never);
  const reserve = buildReserveEvent({
    requestId: "res-x", ceilingUsdMicros: 10_000, funding: "paid",
    day: TODAY, model: "acme/model-1", ts: `${TODAY}T00:00:00.000Z`,
  });
  assert.ok(reserve);
  assert.equal(await writer.record(reserve), true);
  assert.equal(await writer.record(reserve), true);
  assert.equal(db.eventRows.size, 1);

  const settle = buildSettleEvent({
    requestId: "res-x", ceilingUsdMicros: 10_000,
    actualUsdMicros: 290, costSource: "provider_reported",
    funding: "paid", day: TODAY, model: "acme/model-1",
    ts: `${TODAY}T00:00:01.000Z`,
  });
  assert.ok(settle);
  assert.equal(await writer.record(settle), true);
  assert.equal(db.eventRows.size, 2);

  // Junk builders refuse rather than invent rows.
  assert.equal(buildReserveEvent({
    requestId: "bad id", ceilingUsdMicros: 1, funding: "paid",
    day: TODAY, ts: `${TODAY}T00:00:00.000Z`,
  }), null);
  assert.equal(buildSettleEvent({
    requestId: "res-y", ceilingUsdMicros: 100, actualUsdMicros: 50,
    costSource: "reserved_unknown", funding: "paid", day: TODAY,
    ts: `${TODAY}T00:00:00.000Z`,
  }), null); // estimated settle must be the full ceiling
  assert.equal(await writer.record(
    { ...reserve, event_id: "e-junk", prompt: "x" } as never), false);
  assert.equal(db.eventRows.size, 2);

  // Model charset: provider/model and :free suffix store;
  // traversal-ish shapes refuse.
  assert.ok(validateLedgerEvent({ ...reserve, model: "acme/model-1:free" }));
  assert.equal(validateLedgerEvent({ ...reserve, model: "a//b" }), null);
  assert.equal(validateLedgerEvent({ ...reserve, model: "a b" }), null);
  assert.equal(validateLedgerEvent({ ...reserve, model: "/abs" }), null);
});
