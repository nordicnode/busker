import assert from "node:assert/strict";
import { test } from "node:test";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";
import { EMPTY_POOL, type DailyPaidPool } from "../src/pool.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";
import {
  authorizePrepaid,
  createD1PrepaidStore,
  createPrepaidAdmission,
  evaluatePrepaid,
  parsePrepaidCaps,
  type PrepaidCaps,
  type PrepaidRow,
} from "../src/prepaid.ts";

// Prepaid completions admission e2e: the prepaid evaluator/store
// existed (src/prepaid.ts, migration 0009) but nothing wired it
// into completions, so a funded pool could dispatch paid requests
// with $0 manually topped-up provider prepaid behind them. These
// tests drive handleCompletions with the real D1 store reader +
// admission port over a fake D1, a PoolBudget reserve that adopts
// the pool figure like GlobalBudget.load, and a counting provider.

const TODAY = "2026-12-24";
let idCounter = 0;

interface PrepaidDbRow {
  kind: string;
  amount_usd_micros: number;
  auto_recharge: number;
  evidence_ref: string;
  writer_id: string;
  confirmer_id: string | null;
}

const topupRow = (
  amount: number,
  extra: Partial<PrepaidDbRow> = {},
): PrepaidDbRow => ({
  kind: "topup",
  amount_usd_micros: amount,
  auto_recharge: 0,
  evidence_ref: "receipt-1",
  writer_id: "operator-a",
  confirmer_id: "operator-b",
  ...extra,
});

function fakePrepaidDb(rows: PrepaidDbRow[]) {
  const sqlSeen: string[] = [];
  return {
    sqlSeen,
    prepare(sql: string) {
      sqlSeen.push(sql);
      const statement = {
        bind() {
          return statement;
        },
        async all<T>() {
          return { results: rows as T[] };
        },
      };
      return statement;
    },
  };
}

function makeDeps(options: {
  rows?: PrepaidDbRow[];
  caps?: PrepaidCaps;
  tier?: string;
  poolUsdMicros?: number;
  providerCostUsdMicros?: number;
  overrides?: Partial<RouteDeps>;
} = {}) {
  const pool: DailyPaidPool = {
    ...EMPTY_POOL,
    day: TODAY,
    poolUsdMicros: options.poolUsdMicros ?? 50_000,
  };
  // Mimic GlobalBudget.load: the reserve pool figure is adopted
  // (shrunk or restored) on every reserve call.
  let budgetState = new PoolBudget(TODAY, pool.poolUsdMicros);
  const reservePoolFigures: number[] = [];
  let providerCalls = 0;
  let guestQuotaCalls = 0;
  const db = fakePrepaidDb(options.rows ?? []);
  const deps: RouteDeps = {
    loadKillSwitch: async () => parseKillSwitchConfig({}),
    loadPool: async () => pool,
    budget: {
      reserve: async (input) => {
        reservePoolFigures.push(input.poolUsdMicros);
        budgetState = PoolBudget.fromState({
          ...budgetState.snapshot(),
          poolUsdMicros: input.poolUsdMicros,
        });
        return budgetState.reserve(input);
      },
      settle: async (id, amount, meta) =>
        budgetState.settle(id, amount, meta?.costSource),
    },
    today: () => TODAY,
    newReservationId: () => `res-${++idCounter}`,
    authenticate: async () =>
      ({ sub: "user-1", tier: options.tier ?? "free", typ: "session" }) as never,
    provider: {
      complete: async () => {
        providerCalls++;
        return {
          text: "done",
          model: "acme/model-1",
          provider: "acme",
          costUsdMicros: options.providerCostUsdMicros ?? 290,
          inputTokens: 1000,
          cachedTokens: 800,
          outputTokens: 100,
        };
      },
    },
    guestQuota: {
      reserve: async () => {
        guestQuotaCalls++;
        return { allowed: true, remaining: 2 };
      },
    } as never,
    prepaid: createPrepaidAdmission(
      createD1PrepaidStore(db as never),
      options.caps ?? parsePrepaidCaps({}),
    ),
    ...options.overrides,
  };
  return {
    deps,
    db,
    reservePoolFigures,
    get providerCalls() { return providerCalls; },
    get guestQuotaCalls() { return guestQuotaCalls; },
    get spentUsdMicros() { return budgetState.spentUsdMicros; },
  };
}

const req = (body: unknown) =>
  new Request("https://busker.test/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const paidBody = (maxCostUsdMicros = 10_000) => ({
  session_id: "s1",
  mode: "paid",
  max_cost_usd_micros: maxCostUsdMicros,
  route: "deepseek-direct",
  agent: "busker-godot@1",
  input: { type: "user_message", content: "add a save system" },
});

test("e2e: prepaid net shrinks spendable pool, cumulative reserve bound", async () => {
  // Pool $0.05, prepaid net $0.03: spendable today is $0.03, so
  // three $0.01-max requests settle, the fourth is refused by the
  // reserve bound even though the revenue pool alone had room.
  const h = makeDeps({
    rows: [topupRow(30_000)],
    providerCostUsdMicros: 10_000,
  });
  for (let i = 0; i < 3; i++) {
    const res = await handleCompletions(req(paidBody()), h.deps);
    assert.equal(res.status, 200, `request ${i + 1}`);
  }
  const fourth = await handleCompletions(req(paidBody()), h.deps);
  assert.equal(fourth.status, 402);
  assert.equal(h.providerCalls, 3);
  assert.equal(h.spentUsdMicros, 30_000);
  // Every reserve saw the prepaid-shrunk pool, never the raw pool.
  assert.deepEqual(h.reservePoolFigures, [30_000, 30_000, 30_000, 30_000]);
  // The D1 reader really queried the prepaid table, bounded.
  assert.ok(
    h.db.sqlSeen.every(
      (sql) =>
        sql.includes("provider_prepaid_topups") && sql.includes("LIMIT ?"),
    ),
  );
});

test("e2e: empty prepaid refuses paid Free before reserve/provider", async () => {
  const h = makeDeps({ rows: [] });
  const res = await handleCompletions(req(paidBody()), h.deps);
  assert.equal(res.status, 402);
  const body = (await res.json()) as {
    error: string;
    daily_paid_pool_usd_micros: number;
    fallback: string[];
  };
  assert.equal(body.error, "prepaid_empty");
  assert.equal(body.daily_paid_pool_usd_micros, 0);
  assert.deepEqual(body.fallback, ["promo", "byok"]);
  assert.equal(h.providerCalls, 0);
  assert.deepEqual(h.reservePoolFigures, []);
});

test("e2e: guest prepaid refusal burns no guest quota", async () => {
  const h = makeDeps({ rows: [], tier: "guest" });
  const res = await handleCompletions(
    req({ ...paidBody(), tier: "guest" }),
    h.deps,
  );
  assert.equal(res.status, 402);
  assert.equal(
    ((await res.json()) as { error: string }).error,
    "prepaid_empty",
  );
  assert.equal(h.guestQuotaCalls, 0);
  assert.equal(h.providerCalls, 0);
});

test("e2e: frozen prepaid (auto-recharge row) fails closed 503", async () => {
  const h = makeDeps({ rows: [topupRow(50_000, { auto_recharge: 1 })] });
  const res = await handleCompletions(req(paidBody()), h.deps);
  assert.equal(res.status, 503);
  assert.equal(
    ((await res.json()) as { error: string }).error,
    "prepaid_frozen",
  );
  assert.equal(h.providerCalls, 0);
  assert.deepEqual(h.reservePoolFigures, []);
});

test("e2e: invalid prepaid caps fail closed, never clamped", async () => {
  const h = makeDeps({
    rows: [topupRow(50_000)],
    caps: parsePrepaidCaps({ PREPAID_DAILY_CAP_USD_MICROS: "1000001" }),
  });
  const res = await handleCompletions(req(paidBody()), h.deps);
  assert.equal(res.status, 503);
  assert.equal(
    ((await res.json()) as { error: string }).error,
    "prepaid_caps_invalid",
  );
  assert.equal(h.providerCalls, 0);
});

test("e2e: lower prepaid daily cap shrinks spendable pool", async () => {
  const h = makeDeps({
    rows: [topupRow(5_000_000)],
    caps: parsePrepaidCaps({ PREPAID_DAILY_CAP_USD_MICROS: "20000" }),
  });
  const res = await handleCompletions(req(paidBody()), h.deps);
  assert.equal(res.status, 200);
  assert.deepEqual(h.reservePoolFigures, [20_000]);
});

test("e2e: broken/hung prepaid store fails closed 503, late rejection swallowed", async () => {
  const broken = makeDeps({
    overrides: {
      prepaid: createPrepaidAdmission(
        {
          listRows: async () => {
            throw new Error("d1 down");
          },
        },
        parsePrepaidCaps({}),
      ),
    },
  });
  const res = await handleCompletions(req(paidBody()), broken.deps);
  assert.equal(res.status, 503);
  assert.equal(
    ((await res.json()) as { error: string }).error,
    "prepaid_unavailable",
  );
  assert.equal(broken.providerCalls, 0);

  const hung = makeDeps({
    overrides: {
      admissionRpcTimeoutMs: 30,
      prepaid: {
        authorize: () =>
          new Promise((_resolve, reject) => {
            setTimeout(() => reject(new Error("late d1 failure")), 60);
          }),
      },
    },
  });
  const hungRes = await handleCompletions(req(paidBody()), hung.deps);
  assert.equal(hungRes.status, 503);
  assert.equal(
    ((await hungRes.json()) as { error: string }).error,
    "prepaid_unavailable",
  );
  assert.equal(hung.providerCalls, 0);
  // Let the late rejection land; boundedAdmission swallows it.
  await new Promise((resolve) => setTimeout(resolve, 90));
});

test("e2e: junk prepaid decision never admits spend", async () => {
  for (const decision of [
    { allowed: true, maxUsdMicros: Number.NaN },
    { allowed: true, maxUsdMicros: 999_999_999 },
    { allowed: true, maxUsdMicros: 10.5 },
    { allowed: false, reason: "whatever", maxUsdMicros: 0 },
    { allowed: "yes", maxUsdMicros: 10_000 },
    null,
  ]) {
    const h = makeDeps({
      overrides: {
        prepaid: { authorize: async () => decision as never },
      },
    });
    const res = await handleCompletions(req(paidBody()), h.deps);
    assert.equal(res.status, 503, JSON.stringify(decision));
    assert.equal(
      ((await res.json()) as { error: string }).error,
      "prepaid_unavailable",
    );
    assert.equal(h.providerCalls, 0);
    assert.deepEqual(h.reservePoolFigures, []);
  }
  // Explicitly-null port (index regression) fails closed too;
  // only an absent dep (unit tests of pool logic) skips the gate.
  const nulled = makeDeps({ overrides: { prepaid: null } });
  const res = await handleCompletions(req(paidBody()), nulled.deps);
  assert.equal(res.status, 503);
  assert.equal(nulled.providerCalls, 0);
});

test("e2e: Plus paid is bounded by prepaid per request", async () => {
  const short = makeDeps({ rows: [topupRow(5_000)], tier: "plus" });
  const shortRes = await handleCompletions(req(paidBody(10_000)), short.deps);
  assert.equal(shortRes.status, 402);
  assert.equal(
    ((await shortRes.json()) as { error: string }).error,
    "prepaid_insufficient",
  );
  assert.equal(short.providerCalls, 0);

  const empty = makeDeps({ rows: [], tier: "plus" });
  const emptyRes = await handleCompletions(req(paidBody()), empty.deps);
  assert.equal(emptyRes.status, 402);
  assert.equal(
    ((await emptyRes.json()) as { error: string }).error,
    "prepaid_empty",
  );
  assert.equal(empty.providerCalls, 0);

  const funded = makeDeps({ rows: [topupRow(20_000)], tier: "plus" });
  const okRes = await handleCompletions(req(paidBody(10_000)), funded.deps);
  assert.equal(okRes.status, 200);
  assert.equal(funded.providerCalls, 1);
});

test("e2e: BYOK exempt from prepaid gate", async () => {
  const h = makeDeps({ rows: [], tier: "byok" });
  const res = await handleCompletions(
    req({
      session_id: "s1",
      mode: "byok",
      messages: [{ role: "user", content: "hi" }],
    }),
    h.deps,
  );
  assert.equal(res.status, 200);
  assert.equal(h.providerCalls, 0);
});

test("authorizePrepaid junk caps/rows fail closed, never throw/NaN-admit", () => {
  const row: PrepaidRow = {
    kind: "topup",
    amountUsdMicros: 50_000,
    autoRecharge: false,
    evidenceRef: "receipt-1",
    writerId: "operator-a",
    confirmerId: "operator-b",
  };
  for (const caps of [
    { valid: true, dailyCapUsdMicros: Number.NaN, monthlyCapUsdMicros: 10_000_000 },
    { valid: true, dailyCapUsdMicros: 2_000_000, monthlyCapUsdMicros: 10_000_000 },
    { valid: true, dailyCapUsdMicros: 1_000_000, monthlyCapUsdMicros: -1 },
    { valid: true, dailyCapUsdMicros: 10.5, monthlyCapUsdMicros: 10_000_000 },
  ]) {
    const decision = authorizePrepaid({
      rows: [row],
      caps,
      poolUsdMicros: 50_000,
      requestedUsdMicros: 10_000,
    });
    assert.equal(decision.allowed, false, JSON.stringify(caps));
    assert.equal(decision.maxUsdMicros, 0);
  }
  const frozen = evaluatePrepaid([null as never, row]);
  assert.equal(frozen.frozen, true);
  assert.equal(frozen.usableUsdMicros, 0);
});

test("D1 prepaid store over row bound throws, never truncates", async () => {
  const db = fakePrepaidDb(
    Array.from({ length: 100_001 }, () => topupRow(1)),
  );
  await assert.rejects(
    createD1PrepaidStore(db as never).listRows(),
    /prepaid_rows_unbounded/,
  );
});
