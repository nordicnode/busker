// Over-cap spend is a critical alert that pauses paid models
// (ADR-0009 amendment 2026-12-23). A provider_over_cap settle raises
// a critical alert, writes pool_enabled:false + a reason (request id
// and overage only) to the KV kill-switch, is idempotent per request,
// and fails closed when a write fails. Resume is manual only.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AlertStore,
  createD1AlertStore,
  createWebhookAlertSink,
  type Alert,
  type AlertPort,
} from "../src/alerts.ts";
import {
  KILL_SWITCH_KV_KEY,
  loadKillSwitchConfig,
  parseKillSwitchConfig,
  parseKillSwitchOverride,
} from "../src/kill-switch.ts";
import { loadRuntimeConfig, parseRuntimeConfig } from "../src/runtime-config.ts";
import {
  createKvPaidPauseWriter,
  OVER_CAP_ALERT_KIND,
  OverCapGuard,
  overCapScope,
  type PaidPauseWriter,
} from "../src/over-cap-guard.ts";
import type { DailyPaidPool } from "../src/pool.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";
import type { ProviderPort } from "../src/provider.ts";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";

type Json = Record<string, unknown>;
const TODAY = "2026-12-24";
const RESERVE = 10_000;
const SECRET_PROMPT = "SECRET-PROMPT-fix-the-bug";

const SEEDED = {
  paused: false,
  signups_enabled: false,
  pool_enabled: true,
  ads_enabled: false,
  global_daily_cap_micro_usd: 1_000_000,
  disabled_routes: [],
};

function fakeKv(initial: unknown = SEEDED, opts: { failGet?: boolean; failPut?: boolean } = {}) {
  let value: string | null = initial === null ? null : JSON.stringify(initial);
  const calls = { get: 0, put: 0 };
  const kv = {
    async get(key: string) {
      calls.get++;
      if (opts.failGet) throw new Error("kv get down");
      if (key !== KILL_SWITCH_KV_KEY || value === null) return null;
      return JSON.parse(value) as unknown;
    },
    async put(key: string, v: string) {
      calls.put++;
      if (opts.failPut) throw new Error("kv put down");
      assert.equal(key, KILL_SWITCH_KV_KEY);
      value = v;
    },
  };
  return {
    kv: kv as unknown as KVNamespace,
    calls,
    current: () => (value === null ? null : JSON.parse(value) as Json),
  };
}

/** Async AlertPort over the in-memory AlertStore (shared state =
 * one D1 table seen from several isolates). */
function memoryAlerts(store = new AlertStore()) {
  const calls = { raise: 0 };
  const port: AlertPort & { store: AlertStore } = {
    store,
    async observe(source, alerts) { store.observe(source, alerts); },
    async paidGateBlocked() { return store.paidGateBlocked(); },
    async raise(alert) { calls.raise++; return store.raise(alert); },
  };
  return { port, calls, store };
}

const event = (requestId = "res-1", reported = 25_000) => ({
  requestId,
  reservedUsdMicros: RESERVE,
  providerReportedUsdMicros: reported,
});

// ---------------- alert emission ----------------

test("over-cap raises one critical provider_over_cap alert with ids and money only", async () => {
  const a = memoryAlerts();
  const kv = fakeKv();
  const sent: Alert[] = [];
  const guard = new OverCapGuard({
    alerts: a.port,
    pause: createKvPaidPauseWriter(kv.kv),
    notify: async (al) => { sent.push(al); },
    nowMs: () => Date.UTC(2026, 11, 24, 12),
  });
  const v = await guard.onProviderOverCap(event());
  assert.equal(v.first, true);
  assert.equal(v.alert, "raised");
  assert.equal(v.pause, "paused");
  assert.equal(v.overageUsdMicros, 15_000);
  assert.equal(v.latched, false);
  const [al] = a.store.list();
  assert.ok(al);
  assert.equal(al.severity, "critical");
  assert.equal(al.kind, OVER_CAP_ALERT_KIND);
  assert.equal(al.source, "provider");
  assert.equal(al.scope, "req-res-1");
  assert.deepEqual(al.payload, {
    request_id: "res-1",
    overage_micro_usd: 15_000,
    reserved_micro_usd: RESERVE,
    provider_reported_micro_usd: 25_000,
    paid_pause: "paused",
  });
  // Critical blocks the existing paid gate until acked.
  assert.equal(await a.port.paidGateBlocked(), true);
  assert.equal(sent.length, 1);
  assert.equal(v.notified, true);
});

test("over-cap alert scope always fits the D1 CHECK", async () => {
  assert.equal(await overCapScope("0f8c2d9e-1111-4a4a-9b9b-123456789abc"), "req-0f8c2d9e-1111-4a4a-9b9b-123456789abc");
  for (const id of ["Res.With:Caps", "x".repeat(100)]) {
    const scope = await overCapScope(id);
    assert.match(scope, /^[a-z0-9_-]{1,64}$/);
  }
});

// ---------------- auto-pause ----------------

test("auto-pause writes pool_enabled:false + reason; both parsers read it closed", async () => {
  const kv = fakeKv();
  const guard = new OverCapGuard({
    alerts: memoryAlerts().port,
    pause: createKvPaidPauseWriter(kv.kv),
    nowMs: () => Date.UTC(2026, 11, 24, 12),
  });
  await guard.onProviderOverCap(event("res-9", 12_345));
  const stored = kv.current();
  assert.ok(stored);
  assert.equal(stored.pool_enabled, false);
  assert.equal(stored.paid_enabled, false, "every paid tier, Plus included");
  assert.equal(stored.paused, false, "only paid is paused, not BYOK/promo");
  assert.equal(
    stored.paid_pause_reason,
    "provider_over_cap request_id=res-9 overage_usd_micros=2345 at=2026-12-24T12:00:00.000Z",
  );
  assert.doesNotMatch(JSON.stringify(stored), /SECRET|fix the bug/);
  // Runtime config: valid, pool off -> routes gets poolEnabled false.
  const runtime = await loadRuntimeConfig({ CONFIG: kv.kv });
  assert.equal(runtime.valid, true);
  assert.equal(runtime.poolEnabled, false);
  assert.equal(runtime.paidEnabled, false);
  assert.equal(runtime.paused, false);
  // Kill-switch parser agrees: value is valid and not garbled-paused.
  const ks = await loadKillSwitchConfig({ CONFIG: kv.kv, SIGNUPS_ENABLED: "false", MODEL_ROUTES_DISABLED: "" });
  assert.equal(ks.paused, false);
});

test("pause is never undone by the guard (manual resume only)", async () => {
  // Both pool and paid already off: nothing to write, first reason kept.
  const both = fakeKv({ ...SEEDED, pool_enabled: false, paid_enabled: false, paid_pause_reason: "provider_over_cap request_id=res-0 overage_usd_micros=1 at=x" });
  const writer = createKvPaidPauseWriter(both.kv);
  assert.equal(await writer.pausePaid("provider_over_cap request_id=res-2 overage_usd_micros=5 at=y"), "already_paused");
  assert.equal(both.calls.put, 0);
  assert.equal(both.current()?.pool_enabled, false);
  assert.equal(both.current()?.paid_enabled, false);
  assert.match(String(both.current()?.paid_pause_reason), /res-0/, "first reason kept");
  // Pool off (e.g. an earlier pause or an operator) but paid still
  // on: Plus would keep spending, so paid_enabled is written off;
  // the first reason is still kept and nothing is turned back on.
  const poolOnly = fakeKv({ ...SEEDED, pool_enabled: false, paid_pause_reason: "provider_over_cap request_id=res-0 overage_usd_micros=1 at=x" });
  assert.equal(await createKvPaidPauseWriter(poolOnly.kv).pausePaid("provider_over_cap request_id=res-2 overage_usd_micros=5 at=y"), "paused");
  assert.equal(poolOnly.calls.put, 1);
  assert.equal(poolOnly.current()?.pool_enabled, false);
  assert.equal(poolOnly.current()?.paid_enabled, false);
  assert.equal(poolOnly.current()?.paused, false, "never the global pause");
  assert.match(String(poolOnly.current()?.paid_pause_reason), /res-0/);
});

test("KV writer: garbled value is already closed and never overwritten; absent key cannot be paused (throws -> latch)", async () => {
  for (const initial of [{ paused: "yes" }, { ...SEEDED, surprise: 1 }, { ...SEEDED, paid_enabled: "false" }]) {
    const kv = fakeKv(initial);
    const out = await createKvPaidPauseWriter(kv.kv).pausePaid("provider_over_cap x");
    assert.equal(out, "already_paused");
    assert.equal(kv.calls.put, 0);
  }
  // Absent key = bootstrap: Plus would be open and there is no
  // seeded value to add paid_enabled:false to (seeding would drop
  // bootstrap vars), so the writer refuses and the guard latches.
  const absent = fakeKv(null);
  await assert.rejects(createKvPaidPauseWriter(absent.kv).pausePaid("provider_over_cap x"));
  assert.equal(absent.calls.put, 0);
  const guard = new OverCapGuard({ alerts: memoryAlerts().port, pause: createKvPaidPauseWriter(absent.kv) });
  const v = await guard.onProviderOverCap(event("res-abs"));
  assert.equal(v.pause, "write_failed");
  assert.equal(v.alert, "raised");
  assert.equal(guard.paidBlocked(), true);
});

test("paid_pause_reason: junk fails the whole KV value closed in both parsers", () => {
  const fallback = parseKillSwitchConfig({});
  for (const reason of ["", 7, "x".repeat(257), "bad\nnewline", "caf\u00e9", ["a"]]) {
    const value = { ...SEEDED, paid_pause_reason: reason };
    assert.equal(parseRuntimeConfig(value).valid, false, JSON.stringify(reason));
    assert.equal(parseRuntimeConfig(value).poolEnabled, false);
    assert.equal(parseKillSwitchOverride(value, fallback).paused, true);
  }
  const ok = { ...SEEDED, pool_enabled: false, paid_pause_reason: "provider_over_cap request_id=r overage_usd_micros=1 at=t" };
  assert.equal(parseRuntimeConfig(ok).valid, true);
  assert.equal(parseKillSwitchOverride(ok, fallback).paused, false);
});

// ---------------- idempotency ----------------

test("idempotent per request: replay in one isolate writes and alerts once", async () => {
  const a = memoryAlerts();
  const kv = fakeKv();
  const notified: Alert[] = [];
  const pauseCalls: string[] = [];
  const inner = createKvPaidPauseWriter(kv.kv);
  const guard = new OverCapGuard({
    alerts: a.port,
    pause: { pausePaid: async (r) => { pauseCalls.push(r); return inner.pausePaid(r); } },
    notify: async (al) => { notified.push(al); },
  });
  const [v1, v2] = await Promise.all([
    guard.onProviderOverCap(event("res-1")),
    guard.onProviderOverCap(event("res-1")),
  ]);
  const v3 = await guard.onProviderOverCap(event("res-1"));
  assert.equal(v1.first, true);
  assert.equal(v2.first, false);
  assert.equal(v3.first, false);
  assert.equal(pauseCalls.length, 1);
  assert.equal(a.calls.raise, 1);
  assert.equal(notified.length, 1);
  assert.equal(kv.calls.put, 1);
  assert.equal(a.store.list().length, 1);
});

test("idempotent per request across isolates: shared alert row + KV, one webhook", async () => {
  const shared = new AlertStore();
  const kv = fakeKv();
  const notified: Alert[] = [];
  const mk = () => new OverCapGuard({
    alerts: memoryAlerts(shared).port,
    pause: createKvPaidPauseWriter(kv.kv),
    notify: async (al) => { notified.push(al); },
  });
  const v1 = await mk().onProviderOverCap(event("res-7"));
  const v2 = await mk().onProviderOverCap(event("res-7"));
  assert.equal(v1.alert, "raised");
  assert.equal(v2.alert, "already_raised");
  assert.equal(v2.pause, "already_paused");
  assert.equal(notified.length, 1);
  assert.equal(kv.calls.put, 1);
  // A different request is its own alert (one per request).
  const v3 = await mk().onProviderOverCap(event("res-8"));
  assert.equal(v3.alert, "raised");
  assert.equal(shared.list().length, 2);
});

test("an acked over-cap alert is not re-raised by a replay of the same request", async () => {
  const a = memoryAlerts();
  const guard = () => new OverCapGuard({ alerts: a.port, pause: createKvPaidPauseWriter(fakeKv().kv) });
  await guard().onProviderOverCap(event("res-3"));
  assert.equal(a.store.ack("provider:provider_over_cap:req-res-3", "mikey", "provider refunded; resumed"), true);
  assert.equal(await a.port.paidGateBlocked(), false);
  await guard().onProviderOverCap(event("res-3"));
  assert.equal(await a.port.paidGateBlocked(), false);
});

// ---------------- write-failure handling ----------------

test("pause write fails: alert still raised (records write_failed), paid latched closed", async () => {
  const a = memoryAlerts();
  const kv = fakeKv(SEEDED, { failPut: true });
  const guard = new OverCapGuard({ alerts: a.port, pause: createKvPaidPauseWriter(kv.kv) });
  assert.equal(guard.paidBlocked(), false);
  const v = await guard.onProviderOverCap(event());
  assert.equal(v.pause, "write_failed");
  assert.equal(v.alert, "raised");
  assert.equal(v.latched, true);
  assert.equal(guard.paidBlocked(), true);
  assert.equal(a.store.list()[0]?.payload.paid_pause, "write_failed");
  assert.equal(await a.port.paidGateBlocked(), true);
});

test("KV read error, missing writer, alert failure, missing raise: all latch closed", async () => {
  const throwingAlerts: AlertPort = {
    observe: async () => {},
    paidGateBlocked: async () => false,
    raise: async () => { throw new Error("d1 down"); },
  };
  const noRaise: AlertPort = { observe: async () => {}, paidGateBlocked: async () => false };
  const cases: [string, ConstructorParameters<typeof OverCapGuard>[0]][] = [
    ["kv get", { alerts: memoryAlerts().port, pause: createKvPaidPauseWriter(fakeKv(SEEDED, { failGet: true }).kv) }],
    ["no writer", { alerts: memoryAlerts().port, pause: null }],
    ["junk writer", { alerts: memoryAlerts().port, pause: { pausePaid: async () => "ok" } as unknown as PaidPauseWriter }],
    ["alert throws", { alerts: throwingAlerts, pause: createKvPaidPauseWriter(fakeKv().kv) }],
    ["no raise", { alerts: noRaise, pause: createKvPaidPauseWriter(fakeKv().kv) }],
    ["no alerts", { alerts: null, pause: createKvPaidPauseWriter(fakeKv().kv) }],
  ];
  for (const [name, deps] of cases) {
    const guard = new OverCapGuard(deps);
    const v = await guard.onProviderOverCap(event());
    assert.equal(v.latched, true, name);
    assert.equal(guard.paidBlocked(), true, name);
  }
});

test("alert write fails but webhook is configured: webhook still told", async () => {
  const sent: Alert[] = [];
  const guard = new OverCapGuard({
    alerts: { observe: async () => {}, paidGateBlocked: async () => false, raise: async () => { throw new Error("d1"); } },
    pause: createKvPaidPauseWriter(fakeKv().kv),
    notify: async (al) => { sent.push(al); },
  });
  const v = await guard.onProviderOverCap(event());
  assert.equal(v.alert, "write_failed");
  assert.equal(sent.length, 1);
});

test("webhook failure never changes the pause or the alert", async () => {
  const a = memoryAlerts();
  const kv = fakeKv();
  const guard = new OverCapGuard({
    alerts: a.port,
    pause: createKvPaidPauseWriter(kv.kv),
    notify: async () => { throw new Error("hook down"); },
  });
  const v = await guard.onProviderOverCap(event());
  assert.equal(v.notified, false);
  assert.equal(v.pause, "paused");
  assert.equal(v.alert, "raised");
  assert.equal(v.latched, false);
  assert.equal(kv.current()?.pool_enabled, false);
});

test("junk over-cap event records nothing and latches closed", async () => {
  const a = memoryAlerts();
  const kv = fakeKv();
  const guard = new OverCapGuard({ alerts: a.port, pause: createKvPaidPauseWriter(kv.kv) });
  for (const e of [
    { requestId: "res 1", reservedUsdMicros: 1, providerReportedUsdMicros: 2 },
    { requestId: "res-1", reservedUsdMicros: 5, providerReportedUsdMicros: 5 },
    { requestId: "res-1", reservedUsdMicros: 1.5, providerReportedUsdMicros: 9 },
  ]) {
    const v = await guard.onProviderOverCap(e);
    assert.equal(v.latched, true);
  }
  assert.equal(a.store.list().length, 0);
  assert.equal(kv.calls.put, 0);
});

// ---------------- webhook sink ----------------

test("webhook sink: https only; posts the allowlisted alert, no content", async () => {
  for (const bad of [undefined, "", "http://hooks.example/x", "https://u:p@hooks.example/x", "not a url", 5]) {
    assert.equal(createWebhookAlertSink(bad), null, String(bad));
  }
  const posted: { url: string; body: string }[] = [];
  const sink = createWebhookAlertSink("https://hooks.example/busker", (async (url: string, init: RequestInit) => {
    posted.push({ url, body: String(init.body) });
    return new Response("ok");
  }) as unknown as typeof fetch);
  assert.ok(sink);
  await sink({
    kind: OVER_CAP_ALERT_KIND, severity: "critical", source: "provider", scope: "req-res-1",
    payload: { request_id: "res-1", overage_micro_usd: 1 },
  });
  assert.equal(posted.length, 1);
  assert.equal(posted[0]?.url, "https://hooks.example/busker");
  const body = JSON.parse(posted[0]?.body ?? "{}") as Json;
  assert.deepEqual(Object.keys(body).sort(), ["kind", "payload", "scope", "service", "severity", "source"]);
  const failing = createWebhookAlertSink("https://hooks.example/busker", (async () => new Response("no", { status: 500 })) as unknown as typeof fetch);
  await assert.rejects(() => failing!({ kind: "k", severity: "critical", source: "provider", scope: "s", payload: {} }));
});

// ---------------- D1 raise SQL shape ----------------

test("D1 raise is ON CONFLICT DO NOTHING (never clears an ack) and reports creation", async () => {
  const sql: string[] = [];
  let returned: unknown = { alert_key: "k" };
  const db = {
    prepare(q: string) {
      sql.push(q);
      return {
        bind: () => ({
          run: async () => ({}),
          all: async () => ({ results: [] }),
          first: async () => returned,
        }),
      };
    },
  };
  const store = createD1AlertStore(db as unknown as Parameters<typeof createD1AlertStore>[0]);
  const al: Alert = { kind: OVER_CAP_ALERT_KIND, severity: "critical", source: "provider", scope: "req-a", payload: { overage_micro_usd: 1 } };
  assert.equal(await store.raise(al), true);
  returned = null;
  assert.equal(await store.raise(al), false);
  assert.match(sql[0] ?? "", /ON CONFLICT\(alert_key\) DO NOTHING/);
  assert.doesNotMatch(sql[0] ?? "", /ack_by|resolved_at_ms = NULL/);
});

// ---------------- routes integration ----------------

function routeHarness(provider: ProviderPort, guard?: OverCapGuard, alerts?: AlertPort) {
  const pool = {
    day: TODAY, poolUsdMicros: 1_000_000, yesterdayRevenueUsdMicros: 1_000_000,
    creditsAllottedUsdMicros: 0, fixedInfraUsdMicros: 0, providers: ["mock"],
  } as DailyPaidPool;
  const budgetState = new PoolBudget(TODAY, pool.poolUsdMicros);
  const calls = { reserve: 0, provider: 0 };
  let n = 0;
  const d: RouteDeps = {
    loadKillSwitch: async () => parseKillSwitchConfig({}),
    loadPool: async () => pool,
    budget: {
      reserve: async (input) => { calls.reserve++; return budgetState.reserve(input); },
      settle: async (id, amount, meta) => budgetState.settle(id, amount, meta?.costSource),
    },
    today: () => TODAY,
    newReservationId: () => `res-${++n}`,
    provider: { complete: async (r) => { calls.provider++; return provider.complete(r); } },
    poolEnabled: true,
    ...(guard ? { overCapGuard: guard } : {}),
    ...(alerts ? { alerts } : {}),
  };
  return { d, budgetState, calls };
}

const paidReq = () =>
  new Request("https://busker.test/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      session_id: "s1", mode: "paid", max_cost_usd_micros: RESERVE,
      agent: "busker-godot@1", input: { type: "user_message", content: SECRET_PROMPT },
    }),
  });

const overCapProvider: ProviderPort = {
  complete: async () => ({
    text: "done", model: "a/b", provider: "mock",
    costUsdMicros: RESERVE + 5_000, cachedTokens: 0, inputTokens: 3, outputTokens: 2,
  }),
};

test("route: provider_over_cap settle alerts + pauses; next paid request is refused", async () => {
  const a = memoryAlerts();
  const kv = fakeKv();
  const guard = new OverCapGuard({ alerts: a.port, pause: createKvPaidPauseWriter(kv.kv) });
  const h = routeHarness(overCapProvider, guard, a.port);
  const res = await handleCompletions(paidReq(), h.d);
  assert.equal(res.status, 502);
  assert.equal((await res.json() as Json).cost_source, "provider_over_cap");
  assert.equal(h.budgetState.spentUsdMicros, RESERVE);
  const [al] = a.store.list();
  assert.equal(al?.payload.request_id, "res-1");
  assert.equal(al?.payload.overage_micro_usd, 5_000);
  assert.equal(kv.current()?.pool_enabled, false);
  assert.doesNotMatch(JSON.stringify(a.store.list()) + JSON.stringify(kv.current()), new RegExp(SECRET_PROMPT));
  // The critical alert blocks the next paid request before reserve.
  const next = await handleCompletions(paidReq(), h.d);
  assert.equal(next.status, 503);
  assert.equal((await next.json() as Json).error, "alert_gate_blocked");
  assert.equal(h.calls.reserve, 1);
  assert.equal(h.calls.provider, 1);
});

test("route: failed pause/alert writes latch paid closed in this isolate", async () => {
  const guard = new OverCapGuard({ alerts: null, pause: createKvPaidPauseWriter(fakeKv(SEEDED, { failPut: true }).kv) });
  const h = routeHarness(overCapProvider, guard);
  assert.equal((await handleCompletions(paidReq(), h.d)).status, 502);
  const next = await handleCompletions(paidReq(), h.d);
  assert.equal(next.status, 503);
  assert.equal((await next.json() as Json).error, "paid_paused_over_cap");
  assert.equal(h.calls.reserve, 1);
});

test("route: a guard that throws is contained (no 500) and normal paid is untouched", async () => {
  const boom = {
    onProviderOverCap: async () => { throw new Error("bug"); },
    paidBlocked: () => false,
  };
  const h = routeHarness(overCapProvider, boom as unknown as OverCapGuard);
  assert.equal((await handleCompletions(paidReq(), h.d)).status, 502);
  const okGuard = new OverCapGuard({ alerts: memoryAlerts().port, pause: createKvPaidPauseWriter(fakeKv().kv) });
  let invoked = 0;
  const spy = { onProviderOverCap: async (e: never) => { invoked++; return okGuard.onProviderOverCap(e); }, paidBlocked: () => false };
  const h2 = routeHarness({
    complete: async () => ({ text: "ok", model: "a/b", provider: "mock", costUsdMicros: 700, cachedTokens: 0, inputTokens: 1, outputTokens: 1 }),
  }, spy as unknown as OverCapGuard);
  assert.equal((await handleCompletions(paidReq(), h2.d)).status, 200);
  assert.equal(invoked, 0, "only provider_over_cap triggers the guard");
});

test("route: a junk paidBlocked fails paid closed", async () => {
  const junk = { onProviderOverCap: async () => ({}), paidBlocked: () => "no" };
  const h = routeHarness(overCapProvider, junk as unknown as OverCapGuard);
  const res = await handleCompletions(paidReq(), h.d);
  assert.equal(res.status, 503);
  assert.equal(h.calls.reserve, 0);
});
