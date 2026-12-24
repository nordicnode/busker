// Over-cap pauses EVERY paid tier, Plus included (ADR-0009
// amendment, 2026-12-23, Mikey-approved). A provider_over_cap settle
// writes paid_enabled:false (with pool_enabled:false and the reason)
// to the KV kill-switch; routes.ts refuses paid for Free, Guest and
// Plus while paused stays false, so BYOK (byok_direct) and the $0
// promo route keep working. Junk paid_enabled fails the whole value
// closed in both parsers. Resume is a manual KV write (+ ack for
// Free/Guest), never code.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AlertStore, type AlertPort } from "../src/alerts.ts";
import {
  KILL_SWITCH_KV_KEY,
  loadKillSwitchConfig,
  parseKillSwitchConfig,
  parseKillSwitchOverride,
} from "../src/kill-switch.ts";
import {
  BOOTSTRAP_RUNTIME_CONFIG,
  loadRuntimeConfig,
  parseRuntimeConfig,
} from "../src/runtime-config.ts";
import { createKvPaidPauseWriter, OverCapGuard } from "../src/over-cap-guard.ts";
import type { DailyPaidPool } from "../src/pool.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";
import type { ProviderPort } from "../src/provider.ts";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";

type Json = Record<string, unknown>;
type Tier = "free" | "guest" | "plus";
const TODAY = "2026-12-24";
const RESERVE = 10_000;
const PROMO_BADGE = "Promo: may log/train. Opt-in only.";

const SEEDED = {
  paused: false,
  signups_enabled: false,
  pool_enabled: true,
  ads_enabled: false,
  global_daily_cap_micro_usd: 1_000_000,
  disabled_routes: [],
};

function fakeKv(initial: unknown = SEEDED, opts: { failPut?: boolean } = {}) {
  let value: string | null = initial === null ? null : JSON.stringify(initial);
  const kv = {
    async get(key: string) {
      if (key !== KILL_SWITCH_KV_KEY || value === null) return null;
      return JSON.parse(value) as unknown;
    },
    async put(key: string, v: string) {
      if (opts.failPut) throw new Error("kv put down");
      assert.equal(key, KILL_SWITCH_KV_KEY);
      value = v;
    },
  };
  return {
    kv: kv as unknown as KVNamespace,
    current: () => (value === null ? null : JSON.parse(value) as Json),
    /** Operator write (wrangler kv key put). */
    set: (v: unknown) => { value = JSON.stringify(v); },
  };
}

function memoryAlerts(store = new AlertStore()) {
  const port: AlertPort = {
    async observe(source, alerts) { store.observe(source, alerts); },
    async paidGateBlocked() { return store.paidGateBlocked(); },
    async raise(alert) { return store.raise(alert); },
  };
  return { port, store };
}

/** Provider that over-reports on the first call only, then is sane. */
function overCapOnce() {
  const calls = { n: 0 };
  const provider: ProviderPort = {
    complete: async (r) => {
      calls.n++;
      return {
        text: "done", model: r.model ?? "a/b", provider: "mock",
        costUsdMicros: calls.n === 1 && r.mode === "paid" ? RESERVE + 5_000 : 0,
        cachedTokens: 0, inputTokens: 3, outputTokens: 2,
      };
    },
  };
  return { provider, calls };
}

/** Deps built per request from the live KV value, as index.ts does. */
function harness(opts: { kv?: ReturnType<typeof fakeKv>; failPut?: boolean } = {}) {
  const kv = opts.kv ?? fakeKv(SEEDED, { failPut: opts.failPut });
  const a = memoryAlerts();
  const guard = new OverCapGuard({ alerts: a.port, pause: createKvPaidPauseWriter(kv.kv) });
  const pool = {
    day: TODAY, poolUsdMicros: 1_000_000, yesterdayRevenueUsdMicros: 1_000_000,
    creditsAllottedUsdMicros: 0, fixedInfraUsdMicros: 0, providers: ["mock"],
  } as DailyPaidPool;
  const budgetState = new PoolBudget(TODAY, pool.poolUsdMicros);
  const p = overCapOnce();
  const calls = { reserve: 0 };
  let n = 0;
  const deps = async (tier: Tier): Promise<RouteDeps> => {
    const runtime = await loadRuntimeConfig({ CONFIG: kv.kv });
    return {
      loadKillSwitch: () => loadKillSwitchConfig({ CONFIG: kv.kv }),
      loadPool: async () => pool,
      budget: {
        reserve: async (input) => { calls.reserve++; return budgetState.reserve(input); },
        settle: async (id, amount, meta) => budgetState.settle(id, amount, meta?.costSource),
      },
      today: () => TODAY,
      newReservationId: () => `res-${++n}`,
      authenticate: async () => ({
        sub: `user-${tier}`, tier, typ: "session" as const,
        iat: Math.floor(Date.now() / 1000) - 10,
        exp: Math.floor(Date.now() / 1000) + 600,
      }),
      provider: p.provider,
      promo: { models: ["a/b:free"], badge: PROMO_BADGE },
      poolEnabled: runtime.valid && runtime.poolEnabled,
      paidEnabled: runtime.valid && runtime.paidEnabled,
      alerts: a.port,
      overCapGuard: guard,
    };
  };
  return { kv, a, guard, deps, budgetState, provider: p, calls };
}

const req = (body: Json) =>
  new Request("https://busker.test/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer x" },
    body: JSON.stringify({ session_id: "s1", agent: "busker-godot@1", input: { type: "user_message", content: "hi" }, ...body }),
  });
const paid = () => req({ mode: "paid", max_cost_usd_micros: RESERVE });
const byok = () => req({ mode: "byok" });
const promo = () => req({ mode: "promo", promo_opt_in: true });

async function call(h: ReturnType<typeof harness>, tier: Tier, r: Request) {
  const res = await handleCompletions(r, await h.deps(tier));
  return { status: res.status, body: await res.json() as Json };
}

async function triggerOverCap(h: ReturnType<typeof harness>) {
  const first = await call(h, "free", paid());
  assert.equal(first.status, 502);
  assert.equal(first.body.cost_source, "provider_over_cap");
}

test("before any over-cap: Plus paid is served (baseline)", async () => {
  const h = harness();
  h.provider.calls.n = 1; // skip the over-reporting first call
  const plus = await call(h, "plus", paid());
  assert.equal(plus.status, 200);
  assert.equal(plus.body.tier, "plus");
});

test("after over-cap: Plus paid refused before any provider call", async () => {
  const h = harness();
  await triggerOverCap(h);
  assert.equal(h.kv.current()?.paid_enabled, false);
  assert.equal(h.kv.current()?.paused, false);
  const before = h.provider.calls.n;
  const plus = await call(h, "plus", paid());
  assert.equal(plus.status, 503);
  assert.equal(plus.body.error, "paid_paused");
  assert.deepEqual(plus.body.fallback, ["promo", "byok"]);
  assert.equal(h.provider.calls.n, before, "no paid provider call for Plus");
});

test("after over-cap: Free and Guest paid refused before reserve", async () => {
  const h = harness();
  await triggerOverCap(h);
  const reserves = h.calls.reserve;
  for (const tier of ["free", "guest"] as const) {
    const r = await call(h, tier, paid());
    assert.equal(r.status, 503, tier);
    assert.equal(r.body.error, "paid_paused", tier);
  }
  assert.equal(h.calls.reserve, reserves, "no new reservation");
});

test("after over-cap: BYOK stays byok_direct and $0 promo still works, every tier", async () => {
  const h = harness();
  await triggerOverCap(h);
  for (const tier of ["free", "guest", "plus"] as const) {
    const b = await call(h, tier, byok());
    assert.equal(b.status, 200, tier);
    assert.equal(b.body.status, "byok_direct", tier);
    const p = await call(h, tier, promo());
    assert.equal(p.status, 200, `promo ${tier}`);
    assert.equal(p.body.mode, "promo");
  }
});

test("resume is manual: KV paid_enabled:true restores Plus; Free also needs pool + ack", async () => {
  const h = harness();
  await triggerOverCap(h);
  assert.equal((await call(h, "plus", paid())).status, 503);
  // Nothing in code un-pauses: a second over-cap or time does not.
  assert.equal(h.kv.current()?.paid_enabled, false);
  // Operator resume: drop the reason, paid + pool back on.
  h.kv.set({ ...SEEDED, pool_enabled: true, paid_enabled: true });
  const plus = await call(h, "plus", paid());
  assert.equal(plus.status, 200);
  assert.equal(plus.body.tier, "plus");
  // Free/Guest still need the critical alert acked (existing gate).
  const free = await call(h, "free", paid());
  assert.equal(free.status, 503);
  assert.equal(free.body.error, "alert_gate_blocked");
  const [al] = h.a.store.list();
  assert.ok(al);
  assert.equal(h.a.store.ack(`${al.source}:${al.kind}:${al.scope}`, "mikey", "investigated"), true);
  assert.equal((await call(h, "free", paid())).status, 200);
  // Removing the field entirely also resumes (absent = not paused).
  h.kv.set({ ...SEEDED });
  assert.equal((await call(h, "plus", paid())).status, 200);
});

test("pause write fails: in-isolate latch refuses Plus too; BYOK/promo unaffected", async () => {
  const h = harness({ failPut: true });
  await triggerOverCap(h);
  assert.equal(h.kv.current()?.paid_enabled, undefined, "write failed");
  assert.equal(h.guard.paidBlocked(), true);
  const plus = await call(h, "plus", paid());
  assert.equal(plus.status, 503);
  assert.equal(plus.body.error, "paid_paused_over_cap");
  assert.equal((await call(h, "plus", byok())).body.status, "byok_direct");
  assert.equal((await call(h, "plus", promo())).status, 200);
});

test("junk paid_enabled fails the whole KV value closed in both parsers", async () => {
  const fallback = parseKillSwitchConfig({});
  for (const junk of ["false", "true", 0, 1, null, {}, [], "no"]) {
    const value = { ...SEEDED, paid_enabled: junk };
    const runtime = parseRuntimeConfig(value);
    assert.equal(runtime.valid, false, JSON.stringify(junk));
    assert.equal(runtime.paidEnabled, false);
    assert.equal(runtime.poolEnabled, false);
    assert.equal(runtime.paused, true);
    assert.equal(parseKillSwitchOverride(value, fallback).paused, true, JSON.stringify(junk));
    // End to end: Plus paid refused (whole switch closed).
    const h = harness({ kv: fakeKv(value) });
    const plus = await call(h, "plus", paid());
    assert.equal(plus.status, 503);
    assert.equal(plus.body.error, "kill_switch_paused");
  }
});

test("paid_enabled: strict booleans; absent keeps pre-flag KV valid; parsers agree", () => {
  const fallback = parseKillSwitchConfig({});
  assert.equal(parseRuntimeConfig(SEEDED).paidEnabled, true);
  assert.equal(BOOTSTRAP_RUNTIME_CONFIG.paidEnabled, true);
  const off = parseRuntimeConfig({ ...SEEDED, paid_enabled: false });
  assert.equal(off.valid, true);
  assert.equal(off.paidEnabled, false);
  assert.equal(off.paused, false, "paid pause is never the global pause");
  assert.equal(off.poolEnabled, true, "pool flag independent");
  assert.equal(parseKillSwitchOverride({ ...SEEDED, paid_enabled: false }, fallback).paused, false);
  assert.equal(parseRuntimeConfig({ ...SEEDED, paid_enabled: true }).paidEnabled, true);
  // 16 KiB boundary: both parsers size the same snapshot, now
  // including paid_enabled, so they flip valid->closed together.
  const route = (i: number) => `r${i}-${"x".repeat(110)}`;
  const full = Array.from({ length: 128 }, (_, i) => route(i));
  let sawValid = false;
  let sawClosed = false;
  for (let n = 0; n <= 128; n++) {
    const v = {
      ...SEEDED, paid_enabled: false,
      disabled_routes: full,
      model_routes_disabled: full.slice(0, n),
    };
    const rt = parseRuntimeConfig(v).valid;
    const ks = !parseKillSwitchOverride(v, fallback).paused;
    assert.equal(rt, ks, `n=${n}`);
    if (rt) sawValid = true; else sawClosed = true;
  }
  assert.ok(sawValid && sawClosed, "boundary crossed");
});

test("route: a junk paidEnabled dep fails Plus and Free paid closed", async () => {
  for (const junk of ["true", 1, null, {}]) {
    const h = harness();
    const base = await h.deps("plus");
    const d = { ...base, paidEnabled: junk } as unknown as RouteDeps;
    const res = await handleCompletions(paid(), d);
    assert.equal(res.status, 503, JSON.stringify(junk));
    assert.equal((await res.json() as Json).error, "paid_paused");
    const freeDeps = { ...(await h.deps("free")), paidEnabled: junk } as unknown as RouteDeps;
    assert.equal((await handleCompletions(paid(), freeDeps)).status, 503);
    // BYOK never sees the paid gate.
    assert.equal((await handleCompletions(byok(), d)).status, 200);
  }
});
