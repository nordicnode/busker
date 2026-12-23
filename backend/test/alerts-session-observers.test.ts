// Alerts/session observers (selective port, Space PASS 245 rules).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AlertStore,
  alertsFromCacheStats,
  alertsFromProviderCap,
  observeCacheAlerts,
  observeProviderCapAlerts,
  parseProviderCap,
} from "../src/alerts.ts";
import { SessionTracker } from "../src/session.ts";

test("provider cap: per-provider source, observing one never resolves another", async () => {
  const store = new AlertStore();
  const port = {
    observe: async (source: never, alerts: never) => store.observe(source, alerts),
    paidGateBlocked: async () => store.paidGateBlocked(),
  };
  const over = { provider: "fireworks", cap_micro_usd: 100, spent_micro_usd: 200 };
  assert.equal(alertsFromProviderCap(over)?.[0]?.source, "provider_fireworks");
  assert.equal((await observeProviderCapAlerts({ alerts: port, input: over })).ok, true);
  assert.equal(store.paidGateBlocked(), true);
  // Healthy deepseek observe must not resolve fireworks critical.
  const healthy = { provider: "deepseek", cap_micro_usd: 100, spent_micro_usd: 0 };
  assert.equal((await observeProviderCapAlerts({ alerts: port, input: healthy })).ok, true);
  assert.equal(store.paidGateBlocked(), true);
  // Malformed = 503 do-not-reconcile, standing alert untouched.
  const bad = await observeProviderCapAlerts({
    alerts: port,
    input: { provider: "fireworks", cap_micro_usd: 20_000_000, spent_micro_usd: 0 },
  });
  assert.deepEqual([bad.ok, bad.status, bad.error], [false, 503, "money_alert_unavailable"]);
  assert.equal(store.paidGateBlocked(), true);
  // Exact keys + day/month agreement; flipping getter cannot misroute.
  assert.equal(parseProviderCap({ ...healthy, prompt: "x" }), null);
  assert.equal(parseProviderCap({ ...healthy, day: "2026-12-23", month: "2026-11" }), null);
  let flip = 0;
  const evil = {
    get provider() { return flip++ === 0 ? "deepseek" : "fireworks"; },
    cap_micro_usd: 100, spent_micro_usd: 200,
  };
  const parsed = parseProviderCap(evil);
  assert.equal(parsed?.source, `provider_${parsed?.provider}`);
});

test("cache observer: per-session empty never resolves, aggregate does", async () => {
  const store = new AlertStore();
  const port = {
    observe: async (source: never, alerts: never) => store.observe(source, alerts),
    paidGateBlocked: async () => store.paidGateBlocked(),
  };
  const low = { turns: 5, input_tokens: 100, cached_tokens: 0 };
  assert.equal((await observeCacheAlerts({ alerts: port, stats: low })).observed, true);
  assert.equal(store.list().length, 1);
  assert.equal(store.paidGateBlocked(), false); // warning never blocks
  const healthy = { turns: 5, input_tokens: 100, cached_tokens: 100 };
  const noop = await observeCacheAlerts({ alerts: port, stats: healthy });
  assert.deepEqual([noop.ok, noop.observed], [true, false]);
  assert.equal(store.list().length, 1);
  const agg = await observeCacheAlerts({ alerts: port, stats: healthy, aggregate: true });
  assert.equal(agg.observed, true);
  assert.equal(store.list().length, 0);
  // Malformed: input < turns, wrong hit_rate_bps.
  assert.equal(alertsFromCacheStats({ turns: 5, input_tokens: 4, cached_tokens: 0 }), null);
  assert.equal(alertsFromCacheStats({ ...low, hit_rate_bps: 9999 }), null);
  const bad = await observeCacheAlerts({ alerts: port, stats: { turns: "x" } });
  assert.deepEqual([bad.ok, bad.status], [false, 503]);
});

test("session: pin copy, fallback resets window not cumulative, replay/conflict", () => {
  const t = new SessionTracker();
  const p1 = t.pin({ session_id: "s1", route: "a", now: 1000 });
  assert.equal(p1.ok, true);
  if (!p1.ok) return;
  p1.pin.route = "mutated";
  const p2 = t.pin({ session_id: "s1", route: "a", now: 2000 });
  assert.equal(p2.ok && p2.pin.route, "a");
  assert.equal(t.pin({ session_id: "s1", route: "a", now: Number.NaN }).ok, false);
  assert.equal(
    t.pin({ session_id: "s2", route: "a", now: 1, ttl_ms: 999_999_999 }).ok,
    false,
  );
  for (let turn = 1; turn <= 6; turn++) {
    const r = t.recordTurn({
      session_id: "s1", turn, input_tokens: 100, cached_tokens: 90,
    });
    assert.equal(r.ok, true);
  }
  const replay = t.recordTurn({
    session_id: "s1", turn: 6, input_tokens: 100, cached_tokens: 90,
  });
  assert.deepEqual([replay.ok, replay.ok && replay.replay], [true, true]);
  assert.equal(replay.ok && replay.stats.turns, 6);
  const conflict = t.recordTurn({
    session_id: "s1", turn: 6, input_tokens: 100, cached_tokens: 0,
  });
  assert.deepEqual(
    [conflict.ok, !conflict.ok && conflict.status, !conflict.ok && conflict.error],
    [false, 409, "turn_already_recorded"],
  );
  assert.equal(t.recordTurn({
    session_id: "s1", turn: 7, input_tokens: 0, cached_tokens: 0,
  }).ok, false);
  assert.equal(t.recordTurn({
    session_id: "s1", turn: 7, input_tokens: 10, cached_tokens: 0, prompt: "x",
  }).ok, false);
  const before = t.statsFor("s1");
  assert.equal(before?.window_input_tokens, 200); // turns 5,6
  const fb = t.pin({ session_id: "s1", route: "b", now: 3000 });
  assert.equal(fb.ok && fb.pin.epoch, 2);
  const after = t.statsFor("s1");
  assert.equal(after?.window_input_tokens, 0);
  assert.equal(after?.input_tokens, 600); // cumulative never resets
});
