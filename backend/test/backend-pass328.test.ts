// PASS 328 selective hardening (nordicnode0012@gmail.com Space59
// PASS 328 tar 0bb78086 vs 8987c83; spec chunks completions
// e880a3ee / nightly b6be30ca vs main 0edd2d7; Space publishes no
// read/download actions, so repo-native landing, not verbatim).
// Admission RPCs and nightly write ops were unbounded: a hung
// auth/kill-switch/pool/alert/reserve/guest dep hung the request
// (post-reserve, wedging the hold), and a hung KV put or audit
// insert wedged the nightly cron. Now each races a 2000ms
// lower-only bound and fails closed on its existing shape.
import assert from "node:assert/strict";
import test from "node:test";
import {
  ADMISSION_RPC_TIMEOUT_MS,
  handleCompletions,
  resolveAdmissionRpcTimeoutMs,
  type RouteDeps,
} from "../src/routes.ts";
import {
  NIGHTLY_OP_TIMEOUT_MS,
  resolveNightlyOpTimeoutMs,
  runNightlyPool,
  type NightlyDb,
} from "../src/nightly.ts";

const TODAY = "2026-12-23";
const hang = <T>() => new Promise<T>(() => undefined);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errOf = async (res: Response) =>
  ((await res.json()) as { error: string }).error;

const base = {
  session_id: "s1", mode: "paid", max_cost_usd_micros: 10_000,
  agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
};
const req = () =>
  new Request("http://x/v1/agent/completions", {
    method: "POST", body: JSON.stringify(base),
    headers: { "content-type": "application/json" },
  });

const okResult = {
  text: "ok", model: "a/b", provider: "mock", costUsdMicros: 24,
  cachedTokens: 0, inputTokens: 1, outputTokens: 1,
};

function deps(overrides: Partial<RouteDeps> = {}) {
  const settled: [string, number][] = [];
  let providerCalls = 0;
  const d: RouteDeps = {
    loadKillSwitch: async () => ({
      paused: false, signupsEnabled: false, disabledRoutes: new Set<string>(),
    }),
    loadPool: async () => ({
      day: TODAY, poolUsdMicros: 500_000,
      yesterdayRevenueUsdMicros: 500_000, creditsAllottedUsdMicros: 0,
      fixedInfraUsdMicros: 0, providers: ["mock"],
    }),
    budget: {
      reserve: async () => ({
        allowed: true, reservationId: "res1", reason: "ok",
        message: "", reservedUsdMicros: 10_000,
      }) as never,
      settle: async (id: string, amt: number) => { settled.push([id, amt]); },
    },
    provider: {
      complete: async () => { providerCalls += 1; return okResult; },
    } as never,
    today: () => TODAY,
    newReservationId: () => "res1",
    poolEnabled: true,
    paidEnabled: true,
    admissionRpcTimeoutMs: 25,
    ...overrides,
  };
  return { d, settled, calls: () => providerCalls };
}

test("admission/nightly timeouts are 2000 and lower-only", () => {
  assert.equal(ADMISSION_RPC_TIMEOUT_MS, 2_000);
  assert.equal(NIGHTLY_OP_TIMEOUT_MS, 2_000);
  assert.equal(resolveAdmissionRpcTimeoutMs(undefined), 2_000);
  assert.equal(resolveAdmissionRpcTimeoutMs(25), 25);
  assert.equal(resolveNightlyOpTimeoutMs(undefined), 2_000);
  assert.equal(resolveNightlyOpTimeoutMs(25), 25);
  for (const bad of [0, -1, 2_001, 1.5, Number.NaN, "25", null]) {
    assert.throws(
      () => resolveAdmissionRpcTimeoutMs(bad),
      /completions_dep_not_accepted/,
      String(bad),
    );
    assert.throws(
      () => resolveNightlyOpTimeoutMs(bad),
      /pool_bad_op_timeout/,
      String(bad),
    );
  }
});

test("hung kill-switch/auth/pool fail closed 503, zero upstream", async () => {
  const kill = deps({ loadKillSwitch: () => hang() });
  let started = Date.now();
  let res = await handleCompletions(req(), kill.d);
  assert.equal(res.status, 503);
  assert.equal(await errOf(res), "kill_switch_unavailable");
  assert.ok(Date.now() - started < 1_000);
  assert.equal(kill.calls(), 0);

  const auth = deps({ authenticate: () => hang() as never });
  res = await handleCompletions(req(), auth.d);
  assert.equal(res.status, 503);
  assert.equal(await errOf(res), "auth_unavailable");
  assert.equal(auth.calls(), 0);

  const pool = deps({ loadPool: () => hang() });
  started = Date.now();
  res = await handleCompletions(req(), pool.d);
  assert.equal(res.status, 503);
  assert.equal(await errOf(res), "pool_unavailable");
  assert.ok(Date.now() - started < 1_000);
  assert.equal(pool.calls(), 0);
  assert.deepEqual(pool.settled, []);
});

test("hung alert gate refuses before reserve; junk bound fails closed", async () => {
  let reserves = 0;
  const gated = deps({
    alerts: {
      observe: async () => undefined,
      paidGateBlocked: () => hang(),
    } as never,
    budget: {
      reserve: async () => {
        reserves += 1;
        return {
          allowed: true, reservationId: "res1", reason: "ok",
          message: "", reservedUsdMicros: 10_000,
        } as never;
      },
      settle: async () => undefined,
    },
  });
  const res = await handleCompletions(req(), gated.d);
  assert.equal(res.status, 503);
  assert.equal(await errOf(res), "alert_gate_unavailable");
  assert.equal(reserves, 0);
  assert.equal(gated.calls(), 0);

  const junk = deps({ admissionRpcTimeoutMs: 2_001 });
  const res2 = await handleCompletions(req(), junk.d);
  assert.equal(res2.status, 503);
  assert.equal(junk.calls(), 0);
  assert.deepEqual(junk.settled, []);
});

test("hung budget reserve: 503 fast, late allowed landing released $0", async () => {
  let land: (v: unknown) => void = () => undefined;
  const { d, settled, calls } = deps({
    budget: {
      reserve: () => new Promise((resolve) => { land = resolve; }) as never,
      settle: async (id: string, amt: number) => { settled.push([id, amt]); },
    },
  });
  const started = Date.now();
  const res = await handleCompletions(req(), d);
  assert.equal(res.status, 503);
  assert.equal(await errOf(res), "budget_unavailable");
  assert.ok(Date.now() - started < 1_000);
  assert.equal(calls(), 0);
  assert.deepEqual(settled, []);
  // The reserve lands allowed after the refusal: no stranded
  // hold, released at $0 not_dispatched, provider never called.
  land({
    allowed: true, reservationId: "res1", reason: "ok",
    message: "", reservedUsdMicros: 10_000,
  });
  await sleep(20);
  assert.deepEqual(settled, [["res1", 0]]);
  assert.equal(calls(), 0);
});

test("late reserve rejection swallowed; slow in-time reserve admits", async () => {
  let fail: (e: unknown) => void = () => undefined;
  const late = deps({
    budget: {
      reserve: () =>
        new Promise((_resolve, reject) => { fail = reject; }) as never,
      settle: async () => undefined,
    },
  });
  const res = await handleCompletions(req(), late.d);
  assert.equal(res.status, 503);
  fail(new Error("late reserve failure"));
  await sleep(20);
  assert.equal(late.calls(), 0);

  const slow = deps({
    admissionRpcTimeoutMs: 1_000,
    budget: {
      reserve: async () => {
        await sleep(5);
        return {
          allowed: true, reservationId: "res1", reason: "ok",
          message: "", reservedUsdMicros: 10_000,
        } as never;
      },
      settle: async (id: string, amt: number) => {
        slow.settled.push([id, amt]);
      },
    },
  });
  const res2 = await handleCompletions(req(), slow.d);
  assert.equal(res2.status, 200);
  assert.deepEqual(slow.settled, [["res1", 24]]);
});

test("hung guest quota releases the pool hold and refuses 503", async () => {
  const { d, settled, calls } = deps({
    authenticate: async () => ({ sub: "g1", tier: "guest" }) as never,
    guestQuota: { reserve: () => hang() } as never,
  });
  const started = Date.now();
  const res = await handleCompletions(req(), d);
  assert.equal(res.status, 503);
  assert.equal(await errOf(res), "guest_quota_unavailable");
  assert.ok(Date.now() - started < 1_000);
  assert.deepEqual(settled, [["res1", 0]]);
  assert.equal(calls(), 0);
});

// --- Nightly write ops -------------------------------------------------

const sponsorRow = {
  source: "sponsor", amount_usd_micros: 10_000_000,
  refunded_usd_micros: 0, received_at: "2026-12-22T09:00:00Z",
  period_start: null, period_end: null,
};

function fakeDb(opts: { hangRun?: boolean; rows?: unknown[] } = {}): NightlyDb {
  const stmt = (sql: string) => ({
    bind: () => stmt(sql),
    all: async () => ({
      results: sql.includes("revenue_ledger") ? (opts.rows ?? []) : [],
    }),
    first: async () => null,
    run: () => (opts.hangRun ? hang() : Promise.resolve({})),
  });
  return { prepare: (sql: string) => stmt(sql) } as NightlyDb;
}

test("nightly hung KV put fails closed $0 fast, late reject swallowed", async () => {
  let fail: (e: unknown) => void = () => undefined;
  const started = Date.now();
  const result = await runNightlyPool(
    {
      DB: fakeDb({ rows: [sponsorRow] }),
      CONFIG: {
        put: () => new Promise((_resolve, reject) => { fail = reject; }),
      },
      FIXED_INFRA_USD_MICROS_PER_DAY: "0",
      PAID_PROVIDERS: "mock",
    },
    TODAY,
    { opTimeoutMs: 25 },
  );
  assert.ok(Date.now() - started < 1_000);
  assert.equal(result.poolUsdMicros, 0);
  assert.equal(result.ok, false);
  assert.equal(result.error, "nightly_op_timed_out");
  fail(new Error("late kv failure"));
  await sleep(20);
});

test("nightly hung audit insert loses rollover only, pool still written", async () => {
  const store = new Map<string, string>();
  const started = Date.now();
  const result = await runNightlyPool(
    {
      DB: fakeDb({ rows: [sponsorRow], hangRun: true }),
      CONFIG: {
        put: async (key: string, value: string) => { store.set(key, value); },
      },
      FIXED_INFRA_USD_MICROS_PER_DAY: "0",
      PAID_PROVIDERS: "mock",
    },
    TODAY,
    { opTimeoutMs: 25 },
  );
  assert.ok(Date.now() - started < 1_000);
  assert.equal(result.ok, true);
  // $10 sponsor less 20% reserve = $8 uncapped, capped at the
  // $1/day hard cap (PR #195); over-cap reported, not written.
  assert.equal(result.uncappedPoolUsdMicros, 8_000_000);
  assert.equal(result.overCapUsdMicros, 7_000_000);
  assert.equal(result.poolUsdMicros, 1_000_000);
  const record = JSON.parse(store.get("daily-paid-pool") ?? "{}");
  assert.equal(record.daily_paid_pool_usd_micros, 1_000_000);
});

test("nightly junk op timeout: $0 record, ledger never read", async () => {
  const store = new Map<string, string>();
  const result = await runNightlyPool(
    {
      DB: {
        prepare: () => { throw new Error("ledger must not be read"); },
      } as never,
      CONFIG: {
        put: async (key: string, value: string) => { store.set(key, value); },
      },
      FIXED_INFRA_USD_MICROS_PER_DAY: "0",
    },
    TODAY,
    { opTimeoutMs: 2_001 },
  );
  assert.equal(result.poolUsdMicros, 0);
  assert.equal(result.error, "pool_bad_op_timeout");
  const record = JSON.parse(store.get("daily-paid-pool") ?? "{}");
  assert.deepEqual(
    [record.day, record.daily_paid_pool_usd_micros],
    [TODAY, 0],
  );
});

test("nightly slow in-time KV put still publishes the funded pool", async () => {
  const store = new Map<string, string>();
  const result = await runNightlyPool(
    {
      DB: fakeDb({ rows: [sponsorRow] }),
      CONFIG: {
        put: async (key: string, value: string) => {
          await sleep(5);
          store.set(key, value);
        },
      },
      FIXED_INFRA_USD_MICROS_PER_DAY: "0",
      PAID_PROVIDERS: "mock",
    },
    TODAY,
    { opTimeoutMs: 1_000 },
  );
  assert.equal(result.ok, true);
  // $10 sponsor less 20% reserve = $8 uncapped, capped at the
  // $1/day hard cap (PR #195); over-cap reported, not written.
  assert.equal(result.uncappedPoolUsdMicros, 8_000_000);
  assert.equal(result.overCapUsdMicros, 7_000_000);
  assert.equal(result.poolUsdMicros, 1_000_000);
  const record = JSON.parse(store.get("daily-paid-pool") ?? "{}");
  assert.equal(record.daily_paid_pool_usd_micros, 1_000_000);
});
