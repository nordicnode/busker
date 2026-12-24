// Bug hunt a3fc477..77274be: a provider overspend on a Plus request
// itself returned a silent 502. No critical alert, no paid pause,
// although ADR-0009's amendment pauses every paid tier on over-cap
// and Plus is comp-only (Busker's money, no pool or settle behind
// it). Free/Guest over-cap already alerted and paused.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AlertStore, type AlertPort } from "../src/alerts.ts";
import { KILL_SWITCH_KV_KEY, loadKillSwitchConfig } from "../src/kill-switch.ts";
import { loadRuntimeConfig } from "../src/runtime-config.ts";
import { createKvPaidPauseWriter, OverCapGuard } from "../src/over-cap-guard.ts";
import type { ProviderPort } from "../src/provider.ts";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";

const LIMIT = 10_000;
const SEEDED = {
  paused: false, signups_enabled: false, pool_enabled: true,
  ads_enabled: false, global_daily_cap_micro_usd: 1_000_000,
  disabled_routes: [],
};

function harness(reportedCost: number, newId: () => string = () => "plus-req-1") {
  let value = JSON.stringify(SEEDED);
  const kv = {
    async get(key: string) {
      return key === KILL_SWITCH_KV_KEY ? JSON.parse(value) as unknown : null;
    },
    async put(_key: string, v: string) { value = v; },
  } as unknown as KVNamespace;
  const store = new AlertStore();
  const alerts: AlertPort = {
    async observe(source, list) { store.observe(source, list); },
    async paidGateBlocked() { return store.paidGateBlocked(); },
    async raise(alert) { return store.raise(alert); },
  };
  const guard = new OverCapGuard({ alerts, pause: createKvPaidPauseWriter(kv) });
  const calls = { n: 0 };
  const provider: ProviderPort = {
    complete: async (r) => {
      calls.n++;
      return {
        text: "done", model: r.model ?? "a/b", provider: "mock",
        costUsdMicros: reportedCost, cachedTokens: 0,
        inputTokens: 3, outputTokens: 2,
      };
    },
  };
  const deps = async (): Promise<RouteDeps> => {
    const runtime = await loadRuntimeConfig({ CONFIG: kv });
    return {
      loadKillSwitch: () => loadKillSwitchConfig({ CONFIG: kv }),
      loadPool: async () => { throw new Error("Plus never reads the pool"); },
      budget: {
        reserve: async () => { throw new Error("Plus never reserves"); },
        settle: async () => { throw new Error("Plus never settles"); },
      },
      today: () => "2026-12-24",
      newReservationId: newId,
      authenticate: async () => ({
        sub: "user-plus", tier: "plus", typ: "session" as const,
        iat: Math.floor(Date.now() / 1000) - 10,
        exp: Math.floor(Date.now() / 1000) + 600,
      }),
      provider,
      poolEnabled: runtime.valid && runtime.poolEnabled,
      paidEnabled: runtime.valid && runtime.paidEnabled,
      alerts,
      overCapGuard: guard,
    };
  };
  return { deps, guard, store, calls, kv: () => JSON.parse(value) as Record<string, unknown> };
}

const paid = () => new Request("https://busker.test/v1/agent/completions", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: "Bearer x" },
  body: JSON.stringify({
    session_id: "s1", mode: "paid", max_cost_usd_micros: LIMIT,
    agent: "busker-godot@1", input: { type: "user_message", content: "hi" },
  }),
});

test("Plus over-cap raises a critical alert and pauses paid", async () => {
  const h = harness(LIMIT + 5_000);
  const res = await handleCompletions(paid(), await h.deps());
  assert.equal(res.status, 502);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.cost_source, "provider_over_cap");
  assert.equal(body.completion, undefined, "no completion echoed");
  assert.equal(h.kv().paid_enabled, false, "paid paused in KV");
  assert.equal(h.kv().paused, false, "BYOK not paused");
  assert.equal(await h.store.paidGateBlocked(), true, "critical alert raised");
  // Next Plus paid request is refused before any provider call.
  const before = h.calls.n;
  const next = await handleCompletions(paid(), await h.deps());
  assert.equal(next.status, 503);
  assert.equal(h.calls.n, before);
});

test("Plus over-cap with a junk request id still fails paid closed", async () => {
  const h = harness(LIMIT + 1, () => "bad id with spaces");
  const res = await handleCompletions(paid(), await h.deps());
  assert.equal(res.status, 502);
  assert.equal(h.guard.paidBlocked(), true, "guard latched closed");
});

test("Plus within its limit is served, nothing paused", async () => {
  const h = harness(LIMIT);
  const res = await handleCompletions(paid(), await h.deps());
  assert.equal(res.status, 200);
  assert.equal(h.kv().paid_enabled, undefined);
  assert.equal(h.guard.paidBlocked(), false);
});
