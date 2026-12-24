// Zero-loss settle policy (ADR-0007 "never spend more than earned;
// fail closed", ADR-0008 zero overshoot). Replaces PASS255's "junk
// provider result settles $0":
// - provably pre-dispatch failure (validation, kill-switch, pool $0,
//   no provider config, adapter ProviderNotDispatchedError) -> $0;
// - anything after dispatch without a trustworthy cost (junk result,
//   throw, timeout, network error after send) -> FULL reservation,
//   cost_source=reserved_unknown, junk figures never echoed;
// - provider-reported cost above the reservation -> refused, FULL
//   reservation, cost_source=provider_over_cap;
// - valid result -> actual cost (<= reservation), provider_reported.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";
import type { DailyPaidPool } from "../src/pool.ts";
import {
  COST_SOURCES,
  PoolBudget,
} from "../src/budget/pool-budget.ts";
import {
  createMockProvider,
  isProviderNotDispatched,
  ProviderNotDispatchedError,
  type ProviderPort,
} from "../src/provider.ts";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";
import {
  costSourceReason,
  reconcileLedger,
  SETTLE_COST_SOURCES,
  validateLedgerEvent,
} from "../src/ledger.ts";
import { alertsFromPoolStatus } from "../src/alerts.ts";

const TODAY = "2026-12-24";
const RESERVE = 10_000;

type Json = Record<string, unknown>;

function harness(provider: ProviderPort | null, over: Partial<RouteDeps> = {}) {
  const pool = {
    day: TODAY,
    poolUsdMicros: 1_000_000,
    yesterdayRevenueUsdMicros: 1_000_000,
    creditsAllottedUsdMicros: 0,
    fixedInfraUsdMicros: 0,
    providers: ["mock"],
  } as DailyPaidPool;
  const budgetState = new PoolBudget(TODAY, pool.poolUsdMicros);
  const settles: { id: string; amount: number; costSource: unknown }[] = [];
  let providerCalls = 0;
  const wrapped: ProviderPort | null = provider
    ? {
        complete: async (r) => {
          providerCalls++;
          return provider.complete(r);
        },
      }
    : null;
  const d: RouteDeps = {
    loadKillSwitch: async () => parseKillSwitchConfig({}),
    loadPool: async () => pool,
    budget: {
      reserve: async (input) => budgetState.reserve(input),
      settle: async (id, amount, meta) => {
        settles.push({ id, amount, costSource: meta?.costSource });
        budgetState.settle(id, amount, meta?.costSource);
      },
    },
    today: () => TODAY,
    newReservationId: () => "res-1",
    provider: wrapped,
    poolEnabled: true,
    ...over,
  };
  return { d, budgetState, settles, providerCalls: () => providerCalls };
}

const req = (body: Json = {}) =>
  new Request("https://busker.test/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      session_id: "s1",
      mode: "paid",
      max_cost_usd_micros: RESERVE,
      agent: "busker-godot@1", input: { type: "user_message", content: "fix the bug" },
      ...body,
    }),
  });

const good = {
  text: "done", model: "a/b", provider: "mock",
  costUsdMicros: 700, cachedTokens: 0, inputTokens: 3, outputTokens: 2,
};

// ---------- pre-dispatch: $0 ----------

test("pre-dispatch: no provider configured settles $0 (not_dispatched)", async () => {
  const h = harness(null);
  const res = await handleCompletions(req(), h.d);
  assert.equal(res.status, 501);
  assert.deepEqual(h.settles, [{ id: "res-1", amount: 0, costSource: "not_dispatched" }]);
  assert.equal(h.budgetState.spentUsdMicros, 0);
  assert.equal(h.budgetState.reservedUsdMicros, 0);
});

test("pre-dispatch: validation / kill-switch / pool $0 never reserve or call the provider", async () => {
  const cases: [Request, Partial<RouteDeps>][] = [
    [req({ max_cost_usd_micros: -1 }), {}],
    [req(), { loadKillSwitch: async () => ({ paused: true, signupsEnabled: false, disabledRoutes: new Set<string>() }) as never }],
    [req(), { loadPool: async () => ({ day: TODAY, poolUsdMicros: 0, yesterdayRevenueUsdMicros: 0, creditsAllottedUsdMicros: 0, fixedInfraUsdMicros: 0, providers: [] }) as never }],
    [req(), { poolEnabled: false }],
  ];
  for (const [r, over] of cases) {
    const h = harness({ complete: async () => good }, over);
    const res = await handleCompletions(r, h.d);
    assert.ok(res.status >= 400);
    assert.equal(h.providerCalls(), 0);
    assert.equal(h.budgetState.spentUsdMicros, 0);
    assert.equal(h.budgetState.reservedUsdMicros, 0);
    assert.ok(h.settles.every((s) => s.amount === 0));
  }
});

test("pre-dispatch: adapter-proven ProviderNotDispatchedError settles $0", async () => {
  const h = harness({
    complete: async () => { throw new ProviderNotDispatchedError("bad request shape"); },
  });
  const res = await handleCompletions(req(), h.d);
  assert.equal(res.status, 502);
  const body = await res.json() as Json;
  assert.equal(body.cost_source, "not_dispatched");
  assert.equal(body.cost_usd_micros, 0);
  assert.deepEqual(h.settles, [{ id: "res-1", amount: 0, costSource: "not_dispatched" }]);
  assert.equal(h.budgetState.spentUsdMicros, 0);
});

test("a look-alike error is NOT proof of non-dispatch (full reservation)", async () => {
  const fake = new Error("not dispatched, honest");
  fake.name = "ProviderNotDispatchedError";
  const forged = Object.create(ProviderNotDispatchedError.prototype);
  for (const thrown of [fake, forged, { notDispatched: true }, "not_dispatched"]) {
    assert.equal(isProviderNotDispatched(thrown), false);
    const h = harness({ complete: async () => { throw thrown; } });
    await handleCompletions(req(), h.d);
    assert.deepEqual(h.settles, [{ id: "res-1", amount: RESERVE, costSource: "reserved_unknown" }]);
  }
});

test("mock provider's own request validation is proven pre-dispatch", async () => {
  const mock = createMockProvider();
  await assert.rejects(
    mock.complete({ sessionId: "s 1", route: "r", mode: "paid", messages: [], maxCostUsdMicros: 1 }),
    (e: unknown) => isProviderNotDispatched(e),
  );
});

// ---------- post-dispatch, cost unknown: FULL reservation ----------

const junkResults: [string, unknown][] = [
  ["NaN cost", { ...good, costUsdMicros: Number.NaN }],
  ["negative cost", { ...good, costUsdMicros: -5 }],
  ["fractional cost", { ...good, costUsdMicros: 1.5 }],
  ["string cost", { ...good, costUsdMicros: "700" }],
  ["missing cost", { ...good, costUsdMicros: undefined }],
  ["empty text", { ...good, text: "" }],
  ["null", null],
  ["array", [good]],
  ["throwing getter", Object.defineProperty({ ...good }, "costUsdMicros", { get() { throw new Error("boom"); } })],
];

for (const [label, junk] of junkResults) {
  test(`post-dispatch junk result (${label}) settles the full reservation, flagged`, async () => {
    const h = harness({ complete: async () => junk as never });
    const res = await handleCompletions(req(), h.d);
    assert.equal(res.status, 502);
    const text = await res.text();
    const body = JSON.parse(text) as Json;
    assert.equal(body.error, "provider_error");
    assert.equal(body.cost_source, "reserved_unknown");
    assert.equal(body.cost_usd_micros, RESERVE);
    assert.equal("completion" in body, false);
    // Never echo junk numbers or junk text.
    assert.doesNotMatch(text, /NaN|"700"|1\.5|-5|done/);
    assert.deepEqual(h.settles, [{ id: "res-1", amount: RESERVE, costSource: "reserved_unknown" }]);
    assert.equal(h.budgetState.spentUsdMicros, RESERVE);
    assert.equal(h.budgetState.reservedUsdMicros, 0);
    assert.equal(h.budgetState.snapshot().estimatedSpentUsdMicros, RESERVE);
    assert.equal(h.budgetState.snapshot().estimatedSettles, 1);
  });
}

test("post-dispatch provider error / timeout / network error settles the full reservation", async () => {
  const errors: (() => Promise<never>)[] = [
    async () => { throw new Error("HTTP 500 from provider"); },
    async () => { throw new DOMException("The operation timed out.", "TimeoutError"); },
    async () => { throw new TypeError("fetch failed: socket hang up"); },
    async () => { throw new DOMException("aborted", "AbortError"); },
    async () => { throw undefined; },
  ];
  for (const complete of errors) {
    const h = harness({ complete });
    const res = await handleCompletions(req(), h.d);
    assert.equal(res.status, 502);
    const body = await res.json() as Json;
    assert.equal(body.cost_source, "reserved_unknown");
    assert.deepEqual(h.settles, [{ id: "res-1", amount: RESERVE, costSource: "reserved_unknown" }]);
    assert.equal(h.budgetState.spentUsdMicros, RESERVE);
  }
});

test("post-dispatch failure with a failing settle never retries, never $0", async () => {
  const amounts: number[] = [];
  const h = harness({ complete: async () => { throw new Error("down"); } }, {
    budget: {
      reserve: async () => ({ allowed: true, reservationId: "res-1" }),
      settle: async (_id, amount) => { amounts.push(amount); throw new Error("DO down"); },
    },
  });
  const res = await handleCompletions(req(), h.d);
  assert.equal(res.status, 502);
  assert.equal((await res.json() as Json).error, "budget_unavailable");
  assert.deepEqual(amounts, [RESERVE]);
});

// ---------- provider reported above the reservation ----------

test("provider cost above reservation: refused, full reservation, provider_over_cap", async () => {
  const h = harness({ complete: async () => ({ ...good, costUsdMicros: 50_000 }) });
  const res = await handleCompletions(req(), h.d);
  assert.equal(res.status, 502);
  const text = await res.text();
  assert.doesNotMatch(text, /50000|done/);
  const body = JSON.parse(text) as Json;
  assert.equal(body.cost_source, "provider_over_cap");
  assert.equal(body.cost_usd_micros, RESERVE);
  assert.deepEqual(h.settles, [{ id: "res-1", amount: RESERVE, costSource: "provider_over_cap" }]);
  assert.equal(h.budgetState.spentUsdMicros, RESERVE);
});

// ---------- valid result ----------

test("valid result settles the actual cost, provider_reported", async () => {
  const h = harness({ complete: async () => good });
  const res = await handleCompletions(req(), h.d);
  assert.equal(res.status, 200);
  const body = await res.json() as Json;
  assert.equal(body.cost_usd_micros, 700);
  assert.equal(body.cost_source, "provider_reported");
  assert.deepEqual(h.settles, [{ id: "res-1", amount: 700, costSource: "provider_reported" }]);
  assert.equal(h.budgetState.spentUsdMicros, 700);
  assert.equal(h.budgetState.snapshot().estimatedSpentUsdMicros, undefined);
});

test("valid result exactly at the reservation settles it (boundary)", async () => {
  const h = harness({ complete: async () => ({ ...good, costUsdMicros: RESERVE }) });
  const res = await handleCompletions(req(), h.d);
  assert.equal(res.status, 200);
  assert.deepEqual(h.settles, [{ id: "res-1", amount: RESERVE, costSource: "provider_reported" }]);
});

test("(#91) model mismatch settles the real reported cost, refuses the completion", async () => {
  // Server-owned agent: the client can no longer name a model, so
  // the mismatch is a provider answering on one the paid route never
  // requests (promo-shaped); same settle-real-cost-and-refuse path.
  const h = harness({ complete: async () => ({ ...good, model: "a/b:free" }) });
  const res = await handleCompletions(req(), h.d);
  assert.equal(res.status, 502);
  const body = await res.json() as Json;
  assert.equal("completion" in body, false);
  assert.deepEqual(h.settles, [{ id: "res-1", amount: 700, costSource: "provider_reported" }]);
});

// ---------- budget / ledger / alerts consumers ----------

test("PoolBudget: estimated settles charge the full reservation whatever amount is passed", () => {
  const b = new PoolBudget(TODAY, 100_000);
  b.reserve({ reservationId: "a", tier: "free", maxCostUsdMicros: 10_000 });
  b.settle("a", 0, "reserved_unknown");
  assert.equal(b.spentUsdMicros, 10_000);
  b.reserve({ reservationId: "b", tier: "free", maxCostUsdMicros: 5_000 });
  b.settle("b", 999_999, "provider_reported");
  assert.equal(b.spentUsdMicros, 15_000, "never above the reservation");
  b.reserve({ reservationId: "c", tier: "free", maxCostUsdMicros: 5_000 });
  b.settle("c", 0, "not_dispatched");
  assert.equal(b.spentUsdMicros, 15_000);
  const snap = b.snapshot();
  assert.equal(snap.estimatedSpentUsdMicros, 10_000);
  assert.equal(snap.estimatedSettles, 1);
  // Survives persistence (GlobalBudget stores snapshots).
  assert.equal(PoolBudget.fromState(snap).snapshot().estimatedSpentUsdMicros, 10_000);
  // Alerts see worst-case spend as used (fail closed toward alerting).
  const alerts = alertsFromPoolStatus({
    daily_pool_micro_usd: 16_000, daily_cap_micro_usd: 1_000_000,
    settled_micro_usd: snap.spentUsdMicros, reserved_micro_usd: 0,
  });
  assert.equal(alerts?.[0]?.kind, "pool_threshold_80");
});

test("ledger: cost_source reasons validated, estimates summed separately", () => {
  assert.deepEqual([...SETTLE_COST_SOURCES], [...COST_SOURCES]);
  const ev = (o: Json) => ({
    event_id: "e1", request_id: "q1", scope: "global", kind: "reserve",
    funding: "paid", amount_usd_micros: 10_000, ceiling_usd_micros: 10_000,
    actual_usd_micros: null, day: "2026-12-24", provider_request_id: null,
    model: null, reason: null, ts: "2026-12-24T00:00:00Z", ...o,
  });
  const unknownSettle = ev({
    event_id: "e2", kind: "settle", amount_usd_micros: 0,
    actual_usd_micros: 10_000, reason: costSourceReason("reserved_unknown"),
  });
  assert.ok(validateLedgerEvent(unknownSettle));
  // An "estimated" settle below the full reservation is the old
  // fail-open $0 under a new label: refused.
  assert.equal(validateLedgerEvent({ ...unknownSettle, amount_usd_micros: -10_000, actual_usd_micros: 0 }), null);
  assert.equal(validateLedgerEvent({ ...unknownSettle, reason: "cost_source:made_up" }), null);
  assert.equal(validateLedgerEvent({ ...unknownSettle, kind: "release", amount_usd_micros: -10_000 }), null);
  const realSettle = ev({
    event_id: "e4", request_id: "q2", kind: "settle", amount_usd_micros: -9_300,
    actual_usd_micros: 700, reason: costSourceReason("provider_reported"),
  });
  const r = reconcileLedger(
    [ev({}), unknownSettle, ev({ event_id: "e3", request_id: "q2" }), realSettle],
    "2026-12-24",
  );
  assert.equal(r.paidSettledMicros, 10_700);
  assert.equal(r.paidEstimatedMicros, 10_000);
  assert.equal(r.paidEstimatedSettles, 1);
  assert.deepEqual(r.discrepancies, []);
});
